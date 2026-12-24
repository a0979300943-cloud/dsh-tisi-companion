import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { abortable, buildPetInteractionPrompt, sessionBusy } from './interaction.js'

const MAX_WAIT_MESSAGES = 200

function pause(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('已取消'))
      return
    }
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal?.addEventListener('abort', finish, { once: true })
  })
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function sessionMissing(error) {
  return /session[^\n]*(not[ -]?found|不存在)|not-found|会话[^\n]*(不存在|找不到)/i.test(errorMessage(error))
}

export function buildDesktopPrompt(text) {
  const body = typeof text === 'string' ? text.trim() : ''
  if (body === '') throw new TypeError('桌面聊天内容不能为空')
  return '【来自蒂西桌宠的桌面文字聊天，不是微信。沿用当前会话的设定，像平常聊天一样简短、口语、纯文字。】\n\n' + body
}

export function pickAssistantReply(records) {
  if (!Array.isArray(records)) return ''
  for (const record of records) {
    const event = record?.type === 'event' ? record.event : record
    if (event?.type !== 'assistant/message') continue
    const message = event.data?.message ?? event.message ?? event.data
    const content = Array.isArray(message?.content) ? message.content : []
    if (content.some(block => block?.type === 'tool-call' || block?.type === 'tool_call')) continue
    const text = content
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
      .trim()
    if (text !== '') return text
  }
  return ''
}

export class PetChat {
  constructor({
    controller,
    registry,
    workspaceDir,
    preset = 'tisi-community',
    sessionFile,
    replyTimeoutMs = 180000,
    waitSliceMs = 10000,
    now = Date.now,
    sleep = pause,
  }) {
    if (!controller || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
      throw new TypeError('桌宠聊天需要 DSH 的会话接口')
    }
    this.controller = controller
    this.registry = registry
    this.workspaceDir = workspaceDir
    this.preset = preset
    this.sessionFile = sessionFile
    this.replyTimeoutMs = replyTimeoutMs
    this.waitSliceMs = waitSliceMs
    this.now = now
    this.sleep = sleep
    this.sessionId = null
    this.loaded = false
    this.turnTail = Promise.resolve()
    this._petTail = Promise.resolve()
    this._petSession = null
    this._petSource = null
    this._petSourceCursor = null
    this.petInteractionDebug = { stage: 'idle', sessionId: null, updatedAt: null }
  }

  async withTurn(task) {
    const previous = this.turnTail
    let release
    this.turnTail = new Promise(resolve => { release = resolve })
    await previous
    try {
      return await task()
    } finally {
      release()
    }
  }

  loadSession() {
    if (this.loaded) return
    this.loaded = true
    if (!this.sessionFile) return
    try {
      const value = JSON.parse(fs.readFileSync(this.sessionFile, 'utf8'))
      if (typeof value?.sessionId === 'string' && value.sessionId !== '') this.sessionId = value.sessionId
    } catch {
      // 第一次启动、或文件损坏时直接新建会话。
    }
  }

  saveSession(sessionId) {
    this.sessionId = sessionId
    if (!this.sessionFile) return
    try {
      fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true })
      const temporary = `${this.sessionFile}.${process.pid}.tmp`
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, sessionId }), { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(temporary, this.sessionFile)
    } catch {
      // 会话仍能在本次运行里继续用，只是下次启动不能恢复。
    }
  }

  clearSession() {
    this.sessionId = null
    if (!this.sessionFile) return
    try {
      fs.rmSync(this.sessionFile, { force: true })
    } catch {
      // 下一次 create 会给出新的会话并覆盖它。
    }
  }

  createRequest() {
    const request = { agentPreset: this.preset }
    if (this.workspaceDir) {
      let workspace = null
      try {
        const target = path.resolve(this.workspaceDir).toLowerCase()
        workspace = (this.registry?.list?.() ?? []).find(entry => typeof entry?.path === 'string'
          && path.resolve(entry.path).toLowerCase() === target && entry.id)
      } catch {
        // 工作区列表不可用时退回 cwd。
      }
      if (workspace) request.workspaceId = workspace.id
      else request.cwd = path.resolve(this.workspaceDir)
    }
    return request
  }

  async newSession() {
    const created = await this.controller.create(this.createRequest())
    if (typeof created?.sessionId !== 'string' || created.sessionId === '') {
      throw new Error('DSH 没有返回新会话的 sessionId')
    }
    return created.sessionId
  }

  async ensureSession() {
    this.loadSession()
    if (this.sessionId) return this.sessionId
    const sessionId = await this.newSession()
    this.saveSession(sessionId)
    return sessionId
  }

  async chat(text, signal) {
    const body = typeof text === 'string' ? text.trim() : ''
    if (body === '') throw new TypeError('桌面聊天内容不能为空')
    return this.withTurn(async () => {
      if (signal?.aborted) throw signal.reason ?? new Error('桌面聊天已取消')
      let retried = false
      for (;;) {
        let sessionId = null
        try {
          sessionId = await this.ensureSession()
          const beforeSeq = await this.freshCursor(sessionId, signal)
          signal?.throwIfAborted()
          await this.controller.prompt({
            requestId: randomUUID(),
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text: buildDesktopPrompt(body) }],
            clientTimeZone: 'Asia/Shanghai',
          }, signal)
          const result = await this.collectReply(sessionId, beforeSeq, signal)
          return { text: result, sessionId }
        } catch (error) {
          if (signal?.aborted && sessionId) await this.drainTurn(sessionId)
          if (!retried && signal?.aborted !== true && sessionMissing(error)) {
            retried = true
            this.clearSession()
            continue
          }
          throw error
        }
      }
    })
  }

  async ensurePetSession(signal) {
    this.petInteractionDebug = { stage: 'checking-main', sessionId: null, updatedAt: new Date(this.now()).toISOString() }
    this.loadSession()
    const controller = this.controller
    if (typeof controller?.fork !== 'function') throw new Error('当前 DSH 不支持另起点击闲聊会话')
    signal?.throwIfAborted()
    const ownerSessionId = this.sessionId
    let cursor = null
    let sourceBusy = false
    if (!ownerSessionId) {
      // 还没有文字聊天主会话时，给第一次点击一个独立的临时会话；之后一旦有了主会话，就改从主会话的分支带上上下文。
      if (this._petSession && this._petSource === null) return this._petSession
      const detached = await abortable(this.newSession(), signal)
      this._petSession = detached
      this._petSource = null
      this._petSourceCursor = null
      return detached
    }
    try {
      const sourceState = await controller.state({ sessionId: ownerSessionId }, signal)
      if (Number.isSafeInteger(sourceState?.cursor)) cursor = sourceState.cursor
      sourceBusy = sessionBusy(sourceState)
    } catch (error) {
      if (signal?.aborted) throw error
      if (this._petSession && this._petSource === ownerSessionId) return this._petSession
      throw error
    }
    if (this._petSession && this._petSource === ownerSessionId
      && (sourceBusy || this._petSourceCursor === cursor)) {
      return this._petSession
    }
    // 不传边界：让 fork 自己选最近一个完整轮次的末尾，避免切在仍在进行的轮次里。
    const request = { sessionId: ownerSessionId, origin: 'side' }
    try {
      this.petInteractionDebug = {
        stage: sourceBusy ? 'forking-while-busy' : 'forking-completed',
        sessionId: null,
        updatedAt: new Date(this.now()).toISOString(),
      }
      const created = await abortable(controller.fork(request), signal)
      if (typeof created?.sessionId !== 'string' || created.sessionId === '') {
        throw new Error('DSH 没有返回新的点击闲聊会话 ID')
      }
      this._petSession = created.sessionId
      this._petSource = ownerSessionId
      this._petSourceCursor = cursor
      return created.sessionId
    } catch (error) {
      if (signal?.aborted) throw error
      // 主轮次正在写入时，旧的独立分支比固定的本地台词更贴近刚才的上下文。
      if (this._petSession && this._petSource === ownerSessionId) return this._petSession
      throw error
    }
  }

  async chatPetInteraction(kind = 'pat', count = 1, signal) {
    const promptText = buildPetInteractionPrompt(kind, count)
    const previous = this._petTail
    let release
    this._petTail = new Promise(resolve => { release = resolve })
    this.petInteractionDebug = { stage: 'waiting-queue', sessionId: null, updatedAt: new Date(this.now()).toISOString() }
    await previous
    try {
      signal?.throwIfAborted()
      const sessionId = await this.ensurePetSession(signal)
      const sideState = await this.controller.state({ sessionId }, signal)
      this.petInteractionDebug = {
        stage: 'waiting-cursor', sessionId, updatedAt: new Date(this.now()).toISOString(),
        running: sideState.running, queue: sideState.queue,
        cursor: sideState.cursor, pending: sideState.pendingInput,
      }
      const beforeSeq = await this.freshCursor(sessionId, signal)
      signal?.throwIfAborted()
      this.petInteractionDebug = { stage: 'submitting', sessionId, updatedAt: new Date(this.now()).toISOString() }
      await this.controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: promptText }],
        clientTimeZone: 'Asia/Shanghai',
      }, signal)
      this.petInteractionDebug = { stage: 'waiting-reply', sessionId, updatedAt: new Date(this.now()).toISOString() }
      const result = await this.collectReply(sessionId, beforeSeq, signal, {
        inputNotice: '',
        emptyReplyNotice: '',
      })
      signal?.throwIfAborted()
      const text = typeof result === 'string' ? result.trim() : ''
      if (text === '') throw new Error('点击闲聊没有收到文字回复')
      this.petInteractionDebug = { stage: 'done', sessionId, updatedAt: new Date(this.now()).toISOString() }
      return { text, sessionId }
    } catch (error) {
      // 不把被取消或结果不明的分支再次提交；下一次点击重新取一个分支。
      this._petSession = null
      this._petSource = null
      this._petSourceCursor = null
      this.petInteractionDebug = {
        ...this.petInteractionDebug,
        stage: 'error',
        error: errorMessage(error),
        updatedAt: new Date(this.now()).toISOString(),
      }
      throw error
    } finally {
      release()
    }
  }

  async freshCursor(sessionId, signal) {
    // 调用方被取消，不一定代表它启动的那一轮 DSH 已经停下。
    const deadline = this.now() + this.replyTimeoutMs
    for (;;) {
      signal?.throwIfAborted()
      const state = await this.controller.state({ sessionId }, signal)
      if (state.pendingInput?.length) throw new Error('上一轮需要在 DSH 中确认')
      if (!sessionBusy(state)) return state.cursor
      const remaining = deadline - this.now()
      if (remaining <= 0) throw new Error('等待上一轮 DSH 结束超时')
      await this.controller.wait({ sessionId, afterSeq: state.cursor, maxMessages: 1,
        timeoutMs: Math.min(remaining, this.waitSliceMs) }, signal)
    }
  }

  async drainTurn(sessionId) {
    const deadline = this.now() + this.replyTimeoutMs
    for (;;) {
      const state = await this.controller.state({ sessionId })
      if (!sessionBusy(state)) return state.cursor
      const remaining = deadline - this.now()
      if (remaining <= 0) throw new Error('等待上一轮 DSH 结束超时')
      const page = await this.controller.wait({ sessionId, afterSeq: state.cursor, maxMessages: 1,
        timeoutMs: Math.min(remaining, this.waitSliceMs) })
      if (page?.state && !sessionBusy(page.state)) {
        return Number.isSafeInteger(page.state.cursor) ? page.state.cursor : state.cursor
      }
    }
  }

  async collectReply(sessionId, beforeSeq, signal, notices = {}) {
    const deadline = this.now() + this.replyTimeoutMs
    let emptyIdleCount = 0
    while (this.now() < deadline) {
      const remaining = Math.max(1, deadline - this.now())
      const wait = await this.controller.wait({
        sessionId,
        timeoutMs: Math.min(this.waitSliceMs, remaining),
        afterSeq: beforeSeq,
        maxMessages: MAX_WAIT_MESSAGES,
      }, signal)
      const text = pickAssistantReply(wait.output?.records)
      if (text !== '') return text
      if (wait.reason === 'input-required' || (wait.state?.pendingInput?.length ?? 0) > 0) {
        return notices.inputNotice ?? '这边停在 DSH 的确认问题上了。去 DSH 会话里点一下，再回来接着聊？'
      }
      if (wait.reason === 'idle') {
        const cursor = Number.isSafeInteger(wait.state?.cursor) ? wait.state.cursor : beforeSeq
        if (cursor <= beforeSeq) {
          await this.sleep(150, signal)
          continue
        }
        emptyIdleCount += 1
        if (emptyIdleCount >= 3) {
          return notices.emptyReplyNotice ?? '这轮 DSH 没有给出文字回复，可能卡在工具里了。去 DSH 会话看一眼？'
        }
        await this.sleep(300, signal)
        continue
      }
    }
    throw new Error(`等待 DSH 回复超时（${Math.round(this.replyTimeoutMs / 1000)} 秒）`)
  }
}
