import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createMobileClient, readIncomingShare, validateDraft, mountMobilePage } from '../mobile/public/app.js'

function session() {
  const values = new Map()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
}
function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

test('share target fills title, text and URL without sending and removes pairing fragment', () => {
  let cleaned
  const result = readIncomingShare({ href: 'https://tisi.test/share?title=%E6%A0%87%E9%A2%98&text=%E4%BD%A0%E5%A5%BD&url=https%3A%2F%2Fb23.tv%2Fx#code=123456' }, { replaceState: (...args) => { cleaned = args[2] } })
  assert.deepEqual(result, { text: '标题\n你好\nhttps://b23.tv/x', code: '123456' })
  assert.equal(cleaned, '/share?title=%E6%A0%87%E9%A2%98&text=%E4%BD%A0%E5%A5%BD&url=https%3A%2F%2Fb23.tv%2Fx')
})

test('draft validation enforces text and allowed file boundaries', () => {
  assert.match(validateDraft('', null), /写点/)
  assert.match(validateDraft('x'.repeat(2001), null), /2000/)
  assert.match(validateDraft('', { type: 'text/html', size: 2 }), /格式/)
  assert.match(validateDraft('', { type: 'image/png', size: 32 * 1024 * 1024 + 1 }), /32/)
  for (const type of ['image/png', 'image/jpeg', 'image/webp', 'video/mp4']) assert.equal(validateDraft('', { type, size: 32 * 1024 * 1024 }), '')
})

test('pairing stores bearer token only in session storage and submits text explicitly', async () => {
  const storage = session()
  const calls = []
  const client = createMobileClient({ storage, fetchImpl: async (...args) => { calls.push(args); return response(calls.length === 1 ? { token: 'secret' } : { id: 'job-1' }) } })
  assert.equal(calls.length, 0)
  await client.pair('123456')
  assert.equal(client.isPaired(), true)
  assert.equal(await client.send('你好', null), 'job-1')
  assert.equal(calls[0][0], '/pair')
  assert.deepEqual(JSON.parse(calls[0][1].body), { code: '123456' })
  assert.equal(calls[1][0], '/chat')
  assert.equal(calls[1][1].headers.Authorization, 'Bearer secret')
  assert.deepEqual(JSON.parse(calls[1][1].body), { text: '你好' })
  client.disconnect()
  assert.equal(client.isPaired(), false)
})

test('upload sends raw file with encoded text header and no text query', async () => {
  const calls = []
  const client = createMobileClient({ storage: session(), fetchImpl: async (...args) => { calls.push(args); return response(calls.length === 1 ? { token: 'secret' } : { id: 'up-1' }) } })
  await client.pair('123456')
  const file = { type: 'image/jpeg', size: 7 }
  assert.equal(await client.send('看这个 & 好吗', file), 'up-1')
  assert.equal(calls[1][0], '/upload')
  assert.equal(calls[1][1].body, file)
  assert.equal(calls[1][1].headers['Content-Type'], 'image/jpeg')
  assert.equal(calls[1][1].headers['X-Tisi-Text'], encodeURIComponent('看这个 & 好吗'))
})

test('poll follows queued and processing states through completion', async () => {
  const states = []
  const jobs = [{ status: 'queued' }, { status: 'processing' }, { status: 'done', text: '<b>回复</b>' }]
  const calls = []
  const storage = session()
  const client = createMobileClient({ storage, wait: async () => {}, fetchImpl: async (url, options) => { calls.push([url, options]); return response(url === '/pair' ? { token: 'secret' } : jobs.shift()) } })
  await client.pair('123456')
  assert.equal(await client.poll('job/1', job => states.push(job.status)), '<b>回复</b>')
  assert.deepEqual(states, ['queued', 'processing', 'done'])
  assert.equal(calls[1][0], '/jobs/job%2F1')
  assert.equal(calls[1][1].headers.Authorization, 'Bearer secret')
})

test('errors remain actionable, unauthorized requests clear pairing and invalid input stays local', async () => {
  let calls = 0
  const client = createMobileClient({ storage: session(), fetchImpl: async url => { calls++; return response(url === '/pair' ? { token: 'secret' } : { error: '配对已过期' }, url === '/pair' ? 200 : 401) } })
  await assert.rejects(client.send('你好'), /配对/)
  assert.equal(calls, 0)
  await client.pair('123456')
  await assert.rejects(client.send('x'.repeat(2001)), /2000/)
  assert.equal(calls, 1)
  await assert.rejects(client.send('你好'), /配对已过期/)
  assert.equal(client.isPaired(), false)
})

test('job errors and network failures are displayed as failures', async () => {
  const client = createMobileClient({ storage: session(), fetchImpl: async url => response(url === '/pair' ? { token: 'secret' } : { status: 'error', error: '视频读取失败' }) })
  await client.pair('123456')
  await assert.rejects(client.poll('1'), /视频读取失败/)
  const offline = createMobileClient({ storage: session(), fetchImpl: async () => { throw new TypeError('Failed to fetch') } })
  await assert.rejects(offline.pair('123456'), /网络/)
})

test('static page uses same-origin assets, accessible controls and GET share target', async () => {
  const base = new URL('../mobile/public/', import.meta.url)
  const html = await readFile(new URL('index.html', base), 'utf8')
  const manifest = JSON.parse(await readFile(new URL('manifest.webmanifest', base), 'utf8'))
  const script = await readFile(new URL('app.js', base), 'utf8')
  assert.match(html, /lang="zh-CN"/)
  assert.match(html, /name="viewport"/)
  assert.match(html, /src="\/app.js"/)
  assert.match(html, /href="\/app.css"/)
  assert.match(html, /aria-live="polite"/)
  assert.doesNotMatch(html, /<script[^>]*>\s*[^<\s]/)
  assert.doesNotMatch(html, /\son\w+=/)
  assert.doesNotMatch(script, /innerHTML|localStorage/)
  assert.deepEqual(manifest.share_target, { action: '/share', method: 'GET', params: { title: 'title', text: 'text', url: 'url' } })
  assert.equal(manifest.start_url, '/')
})

function page(href = 'https://tisi.test/') {
  const elements = new Map()
  const window = { location: { href }, history: { replaceState() {} }, sessionStorage: session(), addEventListener() {} }
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', hidden: false, disabled: false, files: [], classList: { toggle() {} }, listeners: {}, addEventListener(name, listener) { this.listeners[name] = listener }, removeAttribute(name) { delete this[name] }, load() {} })
    return elements.get(id)
  } }
  return { document, window, get: document.getElementById.bind(document), event: { preventDefault() {} } }
}

test('mounted share page only prefills and sends after explicit pairing and submit', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push([url, options])
    return response(url === '/pair' ? { token: 'token' } : url === '/chat' ? { id: 'one' } : { status: 'done', text: '<img src=x onerror=alert(1)>' })
  }
  try {
    const p = page('https://tisi.test/share?text=hello#code=123456')
    mountMobilePage(p.document, p.window)
    assert.equal(p.get('message').value, 'hello')
    assert.equal(p.get('pair-code').value, '123456')
    assert.equal(p.get('send').disabled, true)
    assert.equal(calls.length, 0)
    await p.get('pair-form').listeners.submit(p.event)
    assert.equal(p.get('pair-panel').hidden, true)
    assert.equal(p.get('send').disabled, false)
    assert.equal(calls.length, 1)
    await p.get('compose-form').listeners.submit(p.event)
    assert.equal(p.get('reply-text').textContent, '<img src=x onerror=alert(1)>')
    assert.equal(p.get('message').value, '')
    assert.equal(p.get('status').textContent, '回复到了。')
  } finally { globalThis.fetch = originalFetch }
})

test('mounted page resumes failed polling without duplicating the submitted message', async () => {
  const originalFetch = globalThis.fetch
  let posted = 0
  let polls = 0
  globalThis.fetch = async url => {
    if (url === '/pair') return response({ token: 'token' })
    if (url === '/chat') { posted++; return response({ id: 'one' }) }
    if (++polls === 1) throw new TypeError('Failed to fetch')
    return response({ status: 'done', text: '收到' })
  }
  try {
    const p = page()
    mountMobilePage(p.document, p.window)
    p.get('pair-code').value = '123456'
    await p.get('pair-form').listeners.submit(p.event)
    p.get('message').value = '不要重复发'
    await p.get('compose-form').listeners.submit(p.event)
    assert.equal(p.get('send').textContent, '继续获取回复')
    assert.equal(p.get('message').disabled, true)
    await p.get('compose-form').listeners.submit(p.event)
    assert.equal(posted, 1)
    assert.equal(polls, 2)
    assert.equal(p.get('message').disabled, false)
  } finally { globalThis.fetch = originalFetch }
})
