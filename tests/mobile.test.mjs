import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { normalizeMobileConfig } from '../mobile/config.js'
import { startMobile } from '../mobile/index.js'

function request(endpoint, route, { method = 'GET', token, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: endpoint.port, path: route, method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString()
        let json
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}
const post = (body, token) => ({ method: 'POST', token, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
async function fixture(t, chat = async text => ({ text: `回复 ${text}` }), config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-mobile-'))
  const server = await startMobile({ config: { runtimeDir: path.join(dir, 'runtime'), ...config }, workspaceDir: dir, chat })
  t.after(async () => { await server.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const code = fs.readFileSync(server.pairFile, 'utf8').trim()
  return { ...server, dir, code }
}
async function pair(server) {
  const result = await request(server.endpoint, '/pair', post({ code: server.code }))
  assert.equal(result.status, 200)
  assert.match(result.json.token, /^[a-f0-9]{64}$/)
  return result.json.token
}
async function finish(server, token, id) {
  for (let i = 0; i < 100; i++) {
    const result = await request(server.endpoint, `/jobs/${id}`, { token })
    if (['done', 'error'].includes(result.json?.status)) return result.json
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail('job did not finish')
}

test('mobile config is opt-in, loopback by default, and permits explicit LAN binding', () => {
  const config = normalizeMobileConfig({}, { workspaceDir: 'D:/example' })
  assert.equal(config.enabled, false)
  assert.equal(config.bindHost, '127.0.0.1')
  assert.equal(config.port, 0)
  assert.equal(config.maxUploadBytes, 32 * 1024 * 1024)
  assert.equal(normalizeMobileConfig({ bindHost: '0.0.0.0', port: 1234 }).bindHost, '0.0.0.0')
  assert.equal(normalizeMobileConfig({ maxUploadBytes: Infinity }).maxUploadBytes, 32 * 1024 * 1024)
})

test('serves allowlisted assets, share entry and minimal health without exposing local secrets', async t => {
  const server = await fixture(t)
  assert.equal(server.endpoint.host, '127.0.0.1')
  assert.match(server.code, /^\d{6}$/)
  assert.deepEqual((await request(server.endpoint, '/health')).json, { ok: true, channel: 'tisi-mobile' })
  assert.equal((await request(server.endpoint, '/share?text=hi', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200)
  for (const route of ['/', '/index.html', '/app.js', '/app.css', '/manifest.webmanifest', '/icon.svg', '/share?text=hello']) {
    const result = await request(server.endpoint, route)
    assert.equal(result.status, 200, route)
    assert.equal(result.headers['cache-control'], 'no-store')
    assert.equal(result.headers['x-content-type-options'], 'nosniff')
    assert.equal(result.headers['access-control-allow-origin'], undefined)
    assert.ok(!result.text.includes(server.code))
  }
  for (const route of ['/pair.txt', '/mobile.json', '/unknown', '/../package.json', '/%2e%2e/package.json', '/C:/Windows/win.ini', '//etc/passwd', '/%5c..%5csecret']) {
    assert.equal((await request(server.endpoint, route)).status, 404, route)
  }
  assert.equal((await request(server.endpoint, '/chat', post({ text: 'x' }))).status, 401)
  assert.equal((await request(server.endpoint, '/jobs/a', { token: 'wrong' })).status, 401)
})

test('pairing is single use, failed pairing leaks nothing, and cross-origin requests are rejected', async t => {
  const server = await fixture(t)
  const failed = await request(server.endpoint, '/pair', post({ code: 'bad' }))
  assert.equal(failed.status, 401)
  assert.ok(!failed.text.includes(server.code))
  const cross = await request(server.endpoint, '/pair', { ...post({ code: server.code }), headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' } })
  assert.equal(cross.status, 403)
  const token = await pair(server)
  assert.equal((await request(server.endpoint, '/pair', post({ code: server.code }))).status, 401)
  const nextCode = fs.readFileSync(server.pairFile, 'utf8').trim()
  assert.match(nextCode, /^\d{6}$/)
  assert.notEqual(nextCode, server.code)
  assert.ok(!fs.readFileSync(server.runtimeFile, 'utf8').includes(token))
  const same = await request(server.endpoint, '/chat', { ...post({ text: '你好' }, token), headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${server.endpoint.port}` } })
  assert.equal(same.status, 202)
  assert.equal((await finish(server, token, same.json.id)).text, '回复 你好')
  const replacement = await pair({ ...server, code: nextCode })
  assert.notEqual(replacement, token)
  assert.equal((await request(server.endpoint, '/chat', post({ text: 'x' }, token))).status, 401)
})

test('pairing expires, refreshes locally and limits repeated failures', async t => {
  const server = await fixture(t, undefined, { pairTtlMs: 80 })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal((await request(server.endpoint, '/pair', post({ code: server.code }))).status, 401)
  assert.notEqual(fs.readFileSync(server.pairFile, 'utf8').trim(), server.code)
  for (let i = 0; i < 4; i++) assert.equal((await request(server.endpoint, '/pair', post({ code: 'bad' }))).status, 401)
  assert.equal((await request(server.endpoint, '/pair', post({ code: 'bad' }))).status, 429)
})

test('chat returns asynchronous jobs, validates JSON and text, and accepts string replies', async t => {
  let release
  let signal
  const server = await fixture(t, async (text, media, suppliedSignal) => {
    assert.equal(media, null)
    signal = suppliedSignal
    await new Promise(resolve => { release = resolve })
    return `收到 ${text}`
  })
  const token = await pair(server)
  for (const [body, status] of [[{}, 400], [{ text: ' ' }, 400], [{ text: 2 }, 400], [{ text: 'x'.repeat(2001) }, 413]]) {
    assert.equal((await request(server.endpoint, '/chat', post(body, token))).status, status)
  }
  assert.equal((await request(server.endpoint, '/chat', { ...post({}, token), body: '{' })).status, 400)
  assert.equal((await request(server.endpoint, '/chat', { ...post({}, token), headers: { 'Content-Type': 'text/plain' } })).status, 415)
  const queued = await request(server.endpoint, '/chat', post({ text: '你好' }, token))
  assert.equal(queued.status, 202)
  assert.deepEqual(Object.keys(queued.json), ['id'])
  const active = await request(server.endpoint, `/jobs/${queued.json.id}`, { token })
  assert.ok(['queued', 'processing'].includes(active.json.status))
  assert.ok(signal instanceof AbortSignal)
  release()
  assert.deepEqual(await finish(server, token, queued.json.id), { id: queued.json.id, status: 'done', text: '收到 你好' })
  assert.equal((await request(server.endpoint, '/jobs/missing', { token })).status, 404)
})

test('upload preserves raw bytes and decoded optional text using generated private filenames', async t => {
  const seen = []
  const server = await fixture(t, async (text, media) => {
    seen.push({ text, media, bytes: fs.readFileSync(media.path) })
    return { text: '看到了' }
  })
  const token = await pair(server)
  for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'video/mp4']) {
    const bytes = Buffer.from({ 'image/png': '89504e470d0a1a0a', 'image/jpeg': 'ffd8ffe0', 'image/webp': '524946460400000057454250', 'video/mp4': '000000146674797069736f6d0000000069736f6d' }[mime], 'hex')
    const result = await request(server.endpoint, '/upload', { method: 'POST', token, headers: { 'Content-Type': mime, 'X-Tisi-Text': encodeURIComponent('图里是什么？') }, body: bytes })
    assert.equal(result.status, 202)
    assert.equal((await finish(server, token, result.json.id)).status, 'done')
    const item = seen.at(-1)
    assert.equal(item.text, '图里是什么？')
    assert.equal(item.media.kind, mime.startsWith('video/') ? 'video' : 'image')
    assert.equal(item.media.mime, mime)
    assert.equal(item.media.bytes, bytes.length)
    assert.deepEqual(item.bytes, bytes)
    assert.equal(path.dirname(item.media.path), path.join(server.dir, 'runtime', 'mobile-inbox'))
    assert.ok(!JSON.stringify(result.json).includes(item.media.path))
  }
  const emptyText = await request(server.endpoint, '/upload', { method: 'POST', token, headers: { 'Content-Type': 'image/png' }, body: Buffer.from('89504e470d0a1a0a', 'hex') })
  await finish(server, token, emptyText.json.id)
  assert.equal(seen.at(-1).text, '')
  const longText = await request(server.endpoint, '/upload', { method: 'POST', token, headers: { 'Content-Type': 'image/png', 'X-Tisi-Text': encodeURIComponent('图'.repeat(2000)) }, body: Buffer.from('89504e470d0a1a0a', 'hex') })
  assert.equal(longText.status, 202)
  assert.equal((await finish(server, token, longText.json.id)).status, 'done')
  assert.equal(seen.at(-1).text.length, 2000)
  for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'video/mp4']) {
    assert.equal((await request(server.endpoint, '/upload', { method: 'POST', token, headers: { 'Content-Type': mime }, body: Buffer.from('not a media file') })).status, 415)
  }
  for (const [headers, body, status] of [[{ 'Content-Type': 'text/plain' }, 'x', 415], [{ 'Content-Type': 'image/png', 'X-Tisi-Text': '%' }, 'x', 400], [{ 'Content-Type': 'image/png' }, '', 400], [{ 'Content-Type': 'image/png', 'X-Tisi-Text': 'x'.repeat(2001) }, 'x', 413], [{ 'Content-Type': 'image/png', 'Content-Length': String(32 * 1024 * 1024 + 1) }, '', 413]]) {
    assert.equal((await request(server.endpoint, '/upload', { method: 'POST', token, headers, body })).status, status)
  }
})

test('jobs redact errors, cap retained history at twenty, time out, and abort on shutdown', async t => {
  const server = await fixture(t, async text => {
    if (text === '失败') throw new Error('secret token=123 C:\\private\\key.txt ' + 'x'.repeat(1000))
    if (text === '超时') return new Promise(() => {})
    return { text }
  }, { requestTimeoutMs: 30 })
  const token = await pair(server)
  const failure = await request(server.endpoint, '/chat', post({ text: '失败' }, token))
  const failed = await finish(server, token, failure.json.id)
  assert.equal(failed.status, 'error')
  assert.ok(failed.error.length <= 800)
  assert.doesNotMatch(failed.error, /secret|123|private|key\.txt/)
  const timeout = await request(server.endpoint, '/chat', post({ text: '超时' }, token))
  assert.equal((await finish(server, token, timeout.json.id)).status, 'error')
  for (let i = 0; i < 21; i++) {
    const result = await request(server.endpoint, '/chat', post({ text: String(i) }, token))
    await finish(server, token, result.json.id)
  }
  assert.equal((await request(server.endpoint, `/jobs/${failure.json.id}`, { token })).status, 404)
  await server.close()
  assert.equal(fs.existsSync(server.runtimeFile), false)
})

test('shutdown aborts pending work, clears media and preserves newer runtime files', async t => {
  let signal
  const server = await fixture(t, async (_text, _media, active) => {
    signal = active
    return new Promise(() => {})
  })
  const token = await pair(server)
  const result = await request(server.endpoint, '/upload', { method: 'POST', token, headers: { 'Content-Type': 'image/png' }, body: Buffer.from('89504e470d0a1a0a', 'hex') })
  assert.equal(result.status, 202)
  fs.writeFileSync(server.runtimeFile, JSON.stringify({ instance: 'other' }))
  fs.writeFileSync(server.pairFile, 'replacement')
  await server.close()
  assert.equal(signal.aborted, true)
  assert.deepEqual(fs.readdirSync(path.join(server.dir, 'runtime', 'mobile-inbox')), [])
  assert.equal(fs.readFileSync(server.pairFile, 'utf8'), 'replacement')
})

test('busy queue refuses the twenty-first job and streamed bodies honor byte limits', async t => {
  let count = 0
  const server = await fixture(t, async () => {
    count++
    return new Promise(() => {})
  }, { maxUploadBytes: 8 })
  const token = await pair(server)
  assert.equal((await request(server.endpoint, '/upload', { method: 'POST', token, headers: { 'Content-Type': 'image/png', 'Transfer-Encoding': 'chunked' }, body: Buffer.alloc(9) })).status, 413)
  for (let i = 0; i < 20; i++) {
    assert.equal((await request(server.endpoint, '/chat', post({ text: String(i) }, token))).status, 202)
  }
  assert.equal(count, 1)
  assert.equal((await request(server.endpoint, '/chat', post({ text: 'overflow' }, token))).status, 429)
})
