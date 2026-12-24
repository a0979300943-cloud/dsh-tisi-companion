import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'

const MAX_HTTP_BYTES = 32 * 1024

function reply(res, status, body) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

function authorized(req, token) {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
  const supplied = Buffer.from(header.slice(7))
  const expected = Buffer.from(token)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_HTTP_BYTES) reject(new Error('body-too-large'))
      else chunks.push(chunk)
    })
    req.on('end', () => {
      if (size > MAX_HTTP_BYTES) return
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid')
        resolve(value)
      } catch {
        reject(new Error('invalid-json'))
      }
    })
    req.on('error', reject)
  })
}

export async function startDesktopServer({ chat, interact, config }) {
  if (typeof chat !== 'function') throw new TypeError('桌面聊天需要 chat(text, signal) 处理器')
  if (!config?.endpointFile || !Number.isFinite(config.maxChars) || !Number.isFinite(config.requestTimeoutMs)
    || !Number.isFinite(config.interactionTimeoutMs)) {
    throw new TypeError('桌面聊天配置不完整')
  }
  const token = randomBytes(32).toString('hex')
  const stop = new AbortController()
  const active = new Set()
  let closing = null

  const server = http.createServer(async (req, res) => {
    if (!authorized(req, token)) return reply(res, 401, { ok: false, error: '未授权的本机请求' })
    if (req.method === 'GET' && req.url === '/health') {
      return reply(res, 200, { ok: true, channel: 'tisi-desktop', pid: process.pid })
    }
    const isChat = req.method === 'POST' && req.url === '/chat'
    const isInteraction = req.method === 'POST' && req.url === '/interact'
    if (!isChat && !isInteraction) return reply(res, 404, { ok: false, error: '接口不存在' })
    let body
    try {
      body = await readJson(req)
    } catch (error) {
      const tooLarge = error?.message === 'body-too-large'
      if (tooLarge) res.setHeader('Connection', 'close')
      return reply(res, tooLarge ? 413 : 400, { ok: false, error: tooLarge ? '消息太长' : '请求格式不对' })
    }
    if (isInteraction) {
      const kind = typeof body.kind === 'string' ? body.kind : ''
      const count = body.count === undefined ? 1 : body.count
      if ((kind !== 'pat' && kind !== 'poke') || !Number.isInteger(count) || count < 1 || count > 100) {
        return reply(res, 400, { ok: false, error: '不支持的桌宠互动' })
      }
      if (typeof interact !== 'function') return reply(res, 503, { ok: false, error: '桌宠互动还没有接好' })
      const controller = new AbortController()
      active.add(controller)
      let timer
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort(new Error('pet-interaction-timeout'))
          reject(new Error(`等桌宠互动回复超时（${Math.round(config.interactionTimeoutMs / 1000)} 秒）`))
        }, config.interactionTimeoutMs)
        timer.unref?.()
      })
      try {
        const result = await Promise.race([interact(kind, count, controller.signal), timeout])
        if (!result || typeof result.text !== 'string' || result.text.trim() === '') {
          throw new Error('点击互动没有收到文字回复')
        }
        reply(res, 200, { ok: true, text: result.text, sessionId: result.sessionId ?? null })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        reply(res, closing ? 503 : 502, { ok: false, error: (message || '桌宠互动暂时不可用').slice(0, 800) })
      } finally {
        clearTimeout(timer)
        active.delete(controller)
      }
      return
    }

    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (text === '') return reply(res, 400, { ok: false, error: '消息不能为空' })
    if (text.length > config.maxChars) return reply(res, 413, { ok: false, error: '消息太长' })

    const controller = new AbortController()
    active.add(controller)
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(new Error('desktop-timeout'))
        reject(new Error(`等 DSH 回复超时（${Math.round(config.requestTimeoutMs / 1000)} 秒）`))
      }, config.requestTimeoutMs)
      timer.unref?.()
    })
    try {
      const result = await Promise.race([chat(text, controller.signal), timeout])
      if (!result || typeof result.text !== 'string' || result.text.trim() === '') {
        throw new Error('DSH 返回了空回复')
      }
      reply(res, 200, { ok: true, text: result.text, sessionId: result.sessionId ?? null })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      reply(res, closing ? 503 : 502, { ok: false, error: (message || '桌面聊天暂时不可用').slice(0, 800) })
    } finally {
      clearTimeout(timer)
      active.delete(controller)
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  server.on('error', () => {})
  const port = server.address().port
  const endpoint = {
    version: 1,
    host: '127.0.0.1',
    port,
    token,
    pid: process.pid,
    createdAt: new Date().toISOString(),
    interactionTimeoutMs: config.interactionTimeoutMs,
  }
  try {
    fs.mkdirSync(path.dirname(config.endpointFile), { recursive: true })
    const temporary = `${config.endpointFile}.${process.pid}.${token.slice(0, 8)}.tmp`
    fs.writeFileSync(temporary, JSON.stringify(endpoint), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temporary, config.endpointFile)
  } catch (error) {
    await new Promise(resolve => server.close(resolve))
    throw error
  }

  async function close() {
    if (closing) return closing
    closing = (async () => {
      if (!stop.signal.aborted) stop.abort(new Error('tisi-desktop stopped'))
      for (const controller of active) controller.abort(new Error('tisi-desktop stopped'))
      await new Promise(resolve => {
        server.close(resolve)
        server.closeAllConnections?.()
      })
      try {
        const current = JSON.parse(fs.readFileSync(config.endpointFile, 'utf8'))
        if (current.token === token) fs.rmSync(config.endpointFile, { force: true })
      } catch {
        // A newer instance may already own the discovery file.
      }
    })()
    return closing
  }

  return { endpointFile: config.endpointFile, endpoint, close, signal: stop.signal }
}
