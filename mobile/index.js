import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { normalizeMobileConfig } from './config.js'

const ASSETS = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/share', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
])
const MEDIA = new Map([['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/webp', '.webp'], ['video/mp4', '.mp4']])
const PUBLIC = new URL('./public/', import.meta.url)

function matchesMedia(buffer, mime) {
  switch (mime) {
    case 'image/png': return buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    case 'image/jpeg': return buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
    case 'image/webp': return buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP'
    case 'video/mp4': return buffer.length >= 12 && buffer.toString('latin1', 4, 8) === 'ftyp' && /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)$/.test(buffer.toString('latin1', 8, 12))
    default: return false
  }
}

function reply(res, status, value, mime = 'application/json; charset=utf-8') {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'Content-Type': mime,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  res.end(mime.startsWith('application/json') ? JSON.stringify(value) : value)
}
function fail(status, message) { return Object.assign(new Error(message), { status }) }
function equal(a, b) {
  const first = Buffer.from(a)
  const second = Buffer.from(b)
  return first.length === second.length && timingSafeEqual(first, second)
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    if (Number(req.headers['content-length']) > limit) {
      req.resume()
      reject(fail(413, '内容超过大小限制'))
      return
    }
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        chunks.length = 0
        reject(fail(413, '内容超过大小限制'))
      } else chunks.push(chunk)
    })
    req.on('end', () => { if (size <= limit) resolve(Buffer.concat(chunks)) })
    req.on('error', () => reject(fail(400, '请求中断')))
    req.on('aborted', () => reject(fail(400, '请求中断')))
  })
}
async function jsonBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw fail(415, '需要 JSON 格式')
  const buffer = await readBody(req, 16 * 1024)
  try {
    const value = JSON.parse(buffer.toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch { throw fail(400, '请求格式不对') }
}
function textValue(value, optional = false) {
  if (typeof value !== 'string') throw fail(400, '消息格式不对')
  if (value.length > 2000) throw fail(413, '文字最多 2000 字')
  if (!optional && !value.trim()) throw fail(400, '消息不能为空')
  return value
}
function routeFor(raw) {
  if (!raw?.startsWith('/') || raw.startsWith('//')) return null
  let route
  try { route = decodeURIComponent(raw.split('?')[0]) } catch { return null }
  if (route.includes('\\') || route.includes('\0') || route.includes(':') || route.split('/').some(part => part === '..' || part === '.')) return null
  return route
}
function sameOrigin(req) {
  const origin = req.headers.origin
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  if (origin === undefined) return true
  try {
    const url = new URL(origin)
    return ['http:', 'https:'].includes(url.protocol) && url.origin === origin && url.host === req.headers.host
  } catch { return false }
}

export async function startMobile({ config, chat, workspaceDir } = {}) {
  if (typeof chat !== 'function') throw new TypeError('手机聊天需要 chat(text, media, signal) 处理器')
  const settings = normalizeMobileConfig(config, { workspaceDir })
  const pairFile = path.join(settings.runtimeDir, 'pair.txt')
  const runtimeFile = path.join(settings.runtimeDir, 'mobile.json')
  const inbox = path.join(settings.runtimeDir, 'mobile-inbox')
  const instance = randomBytes(16).toString('hex')
  let code, expiresAt, refreshTimer
  let failures = 0
  let retryAt = 0
  function rotateCode() {
    let next
    do { next = String(randomInt(1000000)).padStart(6, '0') } while (next === code)
    fs.writeFileSync(pairFile, `${next}\n`, { mode: 0o600 })
    code = next
    expiresAt = Date.now() + settings.pairTtlMs
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      try {
        if (JSON.parse(fs.readFileSync(runtimeFile, 'utf8')).instance === instance) rotateCode()
      } catch { /* Never accept an expired code if local publication failed. */ }
    }, settings.pairTtlMs)
    refreshTimer.unref?.()
  }
  let token = null
  let closing = null
  const jobs = new Map()
  const controllers = new Set()
  const stop = new AbortController()
  let tail = Promise.resolve()

  function removeMedia(job) {
    if (job.media) {
      try { fs.rmSync(job.media.path, { force: true }) } catch { /* Local cleanup may be retried after shutdown. */ }
    }
  }
  function makeRoom() {
    if (jobs.size < 20) return
    for (const [id, job] of jobs) {
      if (job.status === 'done' || job.status === 'error') {
        removeMedia(job)
        jobs.delete(id)
        return
      }
    }
    throw fail(429, '等待处理的任务太多，请稍后再试')
  }
  function enqueue(text, media) {
    makeRoom()
    const id = randomBytes(16).toString('hex')
    const job = { id, status: 'queued', media }
    jobs.set(id, job)
    tail = tail.then(async () => {
      if (stop.signal.aborted) { job.status = 'error'; job.error = '服务已停止'; return }
      job.status = 'processing'
      const controller = new AbortController()
      controllers.add(controller)
      let timer
      const interrupted = new Promise((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
        timer = setTimeout(() => controller.abort(new Error('timeout')), settings.requestTimeoutMs)
        timer.unref?.()
      })
      try {
        const result = await Promise.race([Promise.resolve().then(() => chat(text, media, controller.signal)), interrupted])
        const response = typeof result === 'string' ? result : result?.text
        if (typeof response !== 'string' || !response.trim()) throw new Error('empty reply')
        job.text = response
        job.status = 'done'
      } catch {
        job.status = 'error'
        job.error = stop.signal.aborted ? '服务已停止' : controller.signal.aborted ? '处理超时，请稍后再试' : '处理失败，请稍后再试'
      } finally {
        clearTimeout(timer)
        controllers.delete(controller)
      }
    })
    return id
  }

  const server = http.createServer({ maxHeaderSize: 32 * 1024 }, async (req, res) => {
    try {
      const route = routeFor(req.url)
      if (!route) return reply(res, 404, { error: '接口不存在' })
      if (req.method === 'GET' && route === '/health') return reply(res, 200, { ok: true, channel: 'tisi-mobile' })
      if (req.method === 'GET' && ASSETS.has(route)) {
        const [name, mime] = ASSETS.get(route)
        return reply(res, 200, fs.readFileSync(new URL(name, PUBLIC)), mime)
      }
      if (!sameOrigin(req)) return reply(res, 403, { error: '不允许跨域请求' })
      if (req.method === 'POST' && route === '/pair') {
        const body = await jsonBody(req)
        if (Date.now() < retryAt) return reply(res, 429, { error: '尝试次数过多，请稍后再试' })
        if (Date.now() >= expiresAt) rotateCode()
        if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code) || !equal(body.code, code)) {
          if (++failures >= 5) { retryAt = Date.now() + 60000; failures = 0 }
          return reply(res, 401, { error: '配对失败' })
        }
        rotateCode()
        failures = 0
        token = randomBytes(32).toString('hex')
        return reply(res, 200, { token })
      }
      const jobId = req.method === 'GET' && /^\/jobs\/[a-f0-9]{32}$/.test(route) ? route.slice(6) : null
      const isJobRoute = req.method === 'GET' && route.startsWith('/jobs/')
      if (!(req.method === 'POST' && ['/chat', '/upload'].includes(route)) && !isJobRoute) return reply(res, 404, { error: '接口不存在' })
      const supplied = req.headers.authorization
      if (!token || typeof supplied !== 'string' || !equal(supplied, `Bearer ${token}`)) return reply(res, 401, { error: '请先配对' })
      if (isJobRoute) {
        const job = jobId && jobs.get(jobId)
        if (!job) return reply(res, 404, { error: '任务不存在' })
        return reply(res, 200, { id: job.id, status: job.status, ...(job.text === undefined ? {} : { text: job.text }), ...(job.error === undefined ? {} : { error: job.error }) })
      }
      if (route === '/chat') {
        const body = await jsonBody(req)
        const text = textValue(body.text)
        return reply(res, 202, { id: enqueue(text, null) })
      }
      const mime = req.headers['content-type']?.trim().toLowerCase()
      if (!MEDIA.has(mime)) throw fail(415, '不支持的媒体格式')
      let text
      try { text = decodeURIComponent(req.headers['x-tisi-text'] ?? '') } catch { throw fail(400, '文字编码不对') }
      textValue(text, true)
      const buffer = await readBody(req, settings.maxUploadBytes)
      if (!buffer.length) throw fail(400, '附件不能为空')
      if (!matchesMedia(buffer, mime)) throw fail(415, '附件格式和内容不一致')
      makeRoom()
      const filename = path.join(inbox, `${randomBytes(16).toString('hex')}${MEDIA.get(mime)}`)
      fs.writeFileSync(filename, buffer, { flag: 'wx', mode: 0o600 })
      const media = { kind: mime.startsWith('video/') ? 'video' : 'image', path: filename, mime, bytes: buffer.length }
      try { return reply(res, 202, { id: enqueue(text, media) }) } catch (error) { removeMedia({ media }); throw error }
    } catch (error) {
      reply(res, error.status ?? 500, { error: error.status ? error.message : '服务暂时不可用' })
    }
  })
  server.requestTimeout = 120000
  server.headersTimeout = 15000
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(settings.port, settings.bindHost, resolve)
  })
  server.on('error', () => {})
  const endpoint = { host: settings.bindHost, port: server.address().port }
  const runtime = { ...endpoint, instance, pid: process.pid, channel: 'tisi-mobile' }
  try {
    fs.mkdirSync(inbox, { recursive: true, mode: 0o700 })
    fs.writeFileSync(runtimeFile, JSON.stringify(runtime), { mode: 0o600 })
    rotateCode()
  } catch (error) {
    await new Promise(resolve => server.close(resolve))
    throw error
  }
  async function close() {
    if (closing) return closing
    closing = (async () => {
      stop.abort(new Error('stopped'))
      clearTimeout(refreshTimer)
      for (const controller of controllers) controller.abort(new Error('stopped'))
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
      await tail
      for (const job of jobs.values()) removeMedia(job)
      try {
        if (JSON.parse(fs.readFileSync(runtimeFile, 'utf8')).instance === instance) {
          fs.rmSync(runtimeFile, { force: true })
          fs.rmSync(pairFile, { force: true })
        }
      } catch { /* A newer instance may own the local runtime files. */ }
    })()
    return closing
  }
  return { endpoint, pairFile, runtimeFile, close, signal: stop.signal }
}
