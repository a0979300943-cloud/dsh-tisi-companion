import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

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

  async ensureSession() {
    this.loadSession()
    if (this.sessionId) return this.sessionId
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
    const created = await this.controller.create(request)
    if (typeof created?.sessionId !== 'string' || created.sessionId === '') {
      throw new Error('DSH 没有返回新会话的 sessionId')
    }
    this.saveSession(created.sessionId)
    return created.sessionId
  }

  async chat(text, signal) {
    const body = typeof text === 'string' ? text.trim() : ''
    if (body === '') throw new TypeError('桌面聊天内容不能为空')
    return this.withTurn(async () => {
      if (signal?.aborted) throw signal.reason ?? new Error('桌面聊天已取消')
      let retried = false
      for (;;) {
        try {
          const sessionId = await this.ensureSession()
          const current = await this.controller.state({ sessionId }, signal)
          const beforeSeq = current.cursor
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

  async collectReply(sessionId, beforeSeq, signal) {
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
        return '这边停在 DSH 的确认问题上了。去 DSH 会话里点一下，再回来接着聊？'
      }
      if (wait.reason === 'idle') {
        const cursor = Number.isSafeInteger(wait.state?.cursor) ? wait.state.cursor : beforeSeq
        if (cursor <= beforeSeq) {
          await this.sleep(150, signal)
          continue
        }
        emptyIdleCount += 1
        if (emptyIdleCount >= 3) return '这轮 DSH 没有给出文字回复，可能卡在工具里了。去 DSH 会话看一眼？'
        await this.sleep(300, signal)
        continue
      }
    }
    throw new Error(`等待 DSH 回复超时（${Math.round(this.replyTimeoutMs / 1000)} 秒）`)
  }
}
