import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizePetConfig } from '../pet/lib/config.js'
import { PetChat, buildDesktopPrompt } from '../pet/lib/chat.js'
import { startDesktopServer } from '../pet/lib/server.js'
import { WeChatBridge } from '../wechat/lib/bridge.js'
import { buildPetInteractionPrompt } from '../wechat/lib/interaction.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)

function workspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-desktop-test-'))
}

class FakePetController {
  constructor({ onPrompt, onFork } = {}) {
    this.sessions = new Map()
    this.created = []
    this.prompts = []
    this.forks = []
    this.creates = 0
    this.sides = 0
    this.active = 0
    this.highestActive = 0
    this.onPrompt = onPrompt
    this.onFork = onFork
  }

  register(sessionId, cursor = 0) {
    this.sessions.set(sessionId, { cursor, running: false, queue: [], pendingInput: [] })
  }

  async create(request) {
    this.created.push(request)
    const sessionId = `session-${++this.creates}`
    this.register(sessionId)
    return { sessionId }
  }

  async state({ sessionId }) {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('session not found')
    return session
  }

  async prompt(request) {
    this.prompts.push(request)
    const session = this.sessions.get(request.sessionId)
    if (!session) throw new Error('unexpected prompt target')
    this.active += 1
    this.highestActive = Math.max(this.highestActive, this.active)
    if (this.onPrompt) await this.onPrompt(request, this.prompts.length)
    session.cursor += 2
    return { accepted: true }
  }

  async wait(request) {
    const session = this.sessions.get(request.sessionId)
    if (!session) throw new Error('unexpected wait target')
    this.active -= 1
    session.cursor = Math.max(session.cursor, request.afterSeq + 2)
    return {
      reason: 'idle',
      state: { cursor: session.cursor },
      output: { records: [{ type: 'event', event: { type: 'assistant/message', data: { message: {
        role: 'assistant', content: [{ type: 'text', text: `${request.sessionId} 回${session.cursor}` }],
      } } } }] },
    }
  }

  async fork(request) {
    this.forks.push({ ...request })
    if (this.onFork) {
      const result = await this.onFork(request, this.forks.length)
      if (result) return result
    }
    const source = this.sessions.get(request.sessionId)
    if (!source) throw new Error('source session not found')
    const sessionId = `side-${++this.sides}`
    this.register(sessionId, source.cursor)
    return { sessionId }
  }
}

function rawRequest(endpoint, options = {}) {
  const { method = 'POST', path = '/chat', body } = options
  const token = 'token' in options ? options.token : endpoint.token
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: endpoint.host, port: endpoint.port, method, path,
      headers: {
        ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode, json: raw ? JSON.parse(raw) : null })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

test('pet interaction timeout is bounded without changing existing defaults', () => {
  const dir = workspace()
  const config = normalizePetConfig({ dataDir: path.join(dir, 'pet') })
  assert.equal(config.enabled, true)
  assert.equal(config.endpointFile, path.join(dir, 'pet', 'runtime', 'chat.json'))
  assert.equal(config.maxChars, 2000)
  assert.equal(config.requestTimeoutMs, 190000)
  assert.equal(config.interactionTimeoutMs, 18000)
  assert.equal(normalizePetConfig({ dataDir: dir, maxChars: 0, requestTimeoutMs: 1 }).maxChars, 1)
  assert.equal(normalizePetConfig({ dataDir: dir, maxChars: 999999 }).maxChars, 8000)
  assert.equal(normalizePetConfig({ dataDir: dir, maxChars: 'wat' }).maxChars, 2000)
  assert.equal(normalizePetConfig({ dataDir: dir, interactionTimeoutMs: 1 }).interactionTimeoutMs, 100)
  assert.equal(normalizePetConfig({ dataDir: dir, interactionTimeoutMs: 999999 }).interactionTimeoutMs, 60000)
})

test('desktop prompt clearly distinguishes its channel and keeps the message intact', () => {
  const prompt = buildDesktopPrompt('  你好\n今天怎么样  ')
  assert.match(prompt, /桌面文字聊天，不是微信/)
  assert.match(prompt, /简短、口语、纯文字/)
  assert.ok(prompt.endsWith('\n\n你好\n今天怎么样'))
  assert.throws(() => buildDesktopPrompt('   '), TypeError)
})

test('pet interaction prompt coalesces clicks, stays separate from WeChat and forbids side effects', () => {
  const prompt = buildPetInteractionPrompt('pat', 4)
  assert.match(prompt, /肢体互动，不是微信/)
  assert.match(prompt, /摸了摸你的头/)
  assert.match(prompt, /一共发生了 4 次/)
  assert.match(prompt, /60 个汉字/)
  assert.match(prompt, /单独的|单独记下/)
  assert.match(prompt, /不要调用工具/)
  assert.match(prompt, /不要发到任何聊天渠道/)
  assert.match(buildPetInteractionPrompt('poke', 1), /轻轻戳了你一下/)
  assert.doesNotMatch(buildPetInteractionPrompt('poke', 1), /一共发生了/)
  assert.throws(() => buildPetInteractionPrompt('delete', 1), TypeError)
  assert.throws(() => buildPetInteractionPrompt('pat', 0), RangeError)
  assert.throws(() => buildPetInteractionPrompt('pat', 101), RangeError)
})

test('pet loopback endpoint authenticates chat and interactions, validates, times out and removes its discovery file', async () => {
  const dir = workspace()
  const endpointFile = path.join(dir, 'pet', 'runtime', 'chat.json')
  const interactions = []
  const started = await startDesktopServer({
    config: { enabled: true, endpointFile, maxChars: 5, requestTimeoutMs: 80, interactionTimeoutMs: 100 },
    chat: async (text, signal) => {
      if (text === '慢一点') return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      if (text === '失败') throw new Error('后台拒绝')
      return { text: `回：${text}`, sessionId: 'session-one' }
    },
    interact: async (kind, count, signal) => {
      interactions.push([kind, count])
      if (kind === 'poke' && count === 99) return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      if (count === 2) throw new Error('互动后台拒绝')
      return { text: `互动：${kind}×${count}`, sessionId: 'side-one' }
    },
  })
  try {
    assert.equal(started.endpoint.host, '127.0.0.1')
    assert.ok(started.endpoint.port > 0)
    assert.deepEqual(JSON.parse(fs.readFileSync(endpointFile, 'utf8')), started.endpoint)
    assert.equal((await rawRequest(started.endpoint, { method: 'GET', path: '/health', body: undefined })).status, 200)
    assert.equal((await rawRequest(started.endpoint, { token: null })).status, 401)
    assert.equal((await rawRequest(started.endpoint, { token: 'wrong' })).status, 401)
    assert.deepEqual((await rawRequest(started.endpoint, { body: JSON.stringify({ text: '你好' }) })).json,
      { ok: true, text: '回：你好', sessionId: 'session-one' })
    assert.equal((await rawRequest(started.endpoint, { body: JSON.stringify({ text: '   ' }) })).status, 400)
    assert.equal((await rawRequest(started.endpoint, { body: JSON.stringify({ text: '六六六六六六' }) })).status, 413)
    assert.equal((await rawRequest(started.endpoint, { body: '{"text":' })).status, 400)
    assert.equal((await rawRequest(started.endpoint, { path: '/other', body: '{}' })).status, 404)
    assert.match((await rawRequest(started.endpoint, { body: JSON.stringify({ text: '慢一点' }) })).json.error, /超时/)
    assert.deepEqual((await rawRequest(started.endpoint, { body: JSON.stringify({ text: '失败' }) })).json,
      { ok: false, error: '后台拒绝' })
    assert.equal(started.endpoint.interactionTimeoutMs, 100)
    assert.deepEqual((await rawRequest(started.endpoint, {
      path: '/interact', body: JSON.stringify({ kind: 'pat', count: 3 }),
    })).json, { ok: true, text: '互动：pat×3', sessionId: 'side-one' })
    assert.deepEqual(interactions[0], ['pat', 3])
    for (const body of [{ kind: 'delete', count: 1 }, { kind: 'pat', count: 0 }, { kind: 'pat', count: 101 }, { kind: 'pat', count: 1.5 }]) {
      assert.equal((await rawRequest(started.endpoint, { path: '/interact', body: JSON.stringify(body) })).status, 400)
    }
    assert.deepEqual((await rawRequest(started.endpoint, {
      path: '/interact', body: JSON.stringify({ kind: 'pat', count: 2 }),
    })).json, { ok: false, error: '互动后台拒绝' })
    assert.match((await rawRequest(started.endpoint, {
      path: '/interact', body: JSON.stringify({ kind: 'poke', count: 99 }),
    })).json.error, /超时/)
    assert.equal(fs.existsSync(endpointFile), true)
  } finally {
    await started.close()
  }
  assert.equal(fs.existsSync(endpointFile), false)

  const replacement = await startDesktopServer({
    config: { enabled: true, endpointFile, maxChars: 100, requestTimeoutMs: 2000, interactionTimeoutMs: 1000 },
    chat: async text => ({ text, sessionId: 'x' }),
  })
  try {
    fs.writeFileSync(endpointFile, JSON.stringify({ ...replacement.endpoint, token: 'newer-owner-token' }))
    await replacement.close()
    assert.equal(fs.existsSync(endpointFile), true)
    assert.equal(JSON.parse(fs.readFileSync(endpointFile, 'utf8')).token, 'newer-owner-token')
  } finally {
    await replacement.close()
    fs.rmSync(endpointFile, { force: true })
  }
})

test('desktop and WeChat share one session and one complete-turn lock without sending a WeChat message', async () => {
  const dir = workspace()
  const stateFile = path.join(dir, 'state.json')
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1, getUpdatesBuf: '', seenMessageIds: [],
    users: { 'owner@im.wechat': { sessionId: 'session-shared', lastSeq: 4, contextToken: 'ctx' } },
    queue: [], mediaStats: {},
  }))
  let releaseFirst
  let firstStarted
  let cursor = 4
  const firstStartedPromise = new Promise(resolve => { firstStarted = resolve })
  const prompts = []
  const waits = []
  const sends = []
  const controller = {
    async state() { return { cursor, pendingInput: [] } },
    async prompt(request) {
      prompts.push(request)
      cursor += 1
      if (prompts.length === 1) {
        firstStarted()
        releaseFirst = () => {}
      }
      return { accepted: true }
    },
    async wait(request) {
      waits.push(request)
      if (prompts.length === 1) await new Promise(resolve => { releaseFirst = resolve })
      cursor = Math.max(cursor, request.afterSeq + 2)
      return { reason: 'idle', output: { records: [{
        type: 'event', event: { type: 'assistant/message', data: { message: {
          role: 'assistant', content: [{ type: 'text', text: `回复${request.afterSeq}` }],
        } } },
      }] }, state: { cursor } }
    },
  }
  const bridge = new WeChatBridge({
    ctx: { sessionController: controller }, config: ({
      enabled: true, workspaceDir: dir, stateFile, ownerUserId: 'owner@im.wechat',
      tokenRef: '', replyTimeoutMs: 300, waitSliceMs: 100, inputNotice: 'wechat-input',
      emptyReplyNotice: 'wechat-empty', retryBaseMs: 10, retryMaxMs: 30,
    }),
    clientFactory: () => ({ async sendText(options) { sends.push(options) } }),
  })
  bridge.client = { async sendText(options) { sends.push(options) } }
  const first = bridge.chatDesktop('桌面的第一条', new AbortController().signal)
  await firstStartedPromise
  const second = bridge.chatDesktop('桌面的第二条', new AbortController().signal)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(prompts.length, 1, 'the second complete turn must wait for the first reply')
  releaseFirst()
  const [one, two] = await Promise.all([first, second])
  assert.deepEqual(one, { text: '回复4', sessionId: 'session-shared' })
  assert.deepEqual(two, { text: '回复6', sessionId: 'session-shared' })
  assert.deepEqual(prompts.map(item => item.sessionId), ['session-shared', 'session-shared'])
  assert.equal(prompts[0].requestId === prompts[1].requestId, false)
  assert.match(prompts[0].content[0].text, /不是微信/)
  assert.equal(sends.length, 0)
  assert.equal(bridge.lastReplyAt, null)
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).users['owner@im.wechat'].lastSeq, 8)
})

test('an aborted desktop turn never enters the session after waiting for the lock', async () => {
  const dir = workspace()
  let release
  let prompts = 0
  const bridge = new WeChatBridge({
    ctx: { sessionController: { async prompt() { prompts += 1 } } },
    config: { enabled: true, workspaceDir: dir, stateFile: path.join(dir, 'state.json'),
      ownerUserId: 'owner@im.wechat', tokenRef: '' },
  })
  const held = bridge.withTurn(() => new Promise(resolve => { release = resolve }))
  const abort = new AbortController()
  const queued = bridge.chatDesktop('等等再说', abort.signal)
  await new Promise(resolve => setTimeout(resolve, 10))
  abort.abort(new Error('caller gone'))
  release('first done')
  await held
  await assert.rejects(queued, /caller gone/)
  assert.equal(prompts, 0)
})

test('pet interactions reuse an independent side branch, refresh after WeChat changes, and never send WeChat', async () => {
  const dir = workspace()
  const stateFile = path.join(dir, 'state.json')
  const originalState = JSON.stringify({
    version: 1, getUpdatesBuf: '', seenMessageIds: [],
    users: { 'owner@im.wechat': { sessionId: 'session-wechat', lastSeq: 4, contextToken: 'ctx' } },
    queue: [], mediaStats: {},
  })
  fs.writeFileSync(stateFile, originalState)
  let mainCursor = 4
  let nextSide = 0
  const forks = []
  const prompts = []
  const sends = []
  const sides = new Map()
  const controller = {
    async state({ sessionId }) {
      if (sessionId === 'session-wechat') return { cursor: mainCursor, running: false, queue: [], pendingInput: [] }
      const side = sides.get(sessionId)
      if (!side) throw new Error('side session not found')
      return { cursor: side.cursor, running: false, queue: [], pendingInput: [] }
    },
    async fork(request) {
      forks.push({ ...request })
      const id = `side-${++nextSide}`
      sides.set(id, { cursor: request.atSeq ?? mainCursor })
      return { sessionId: id }
    },
    async prompt(request) {
      prompts.push(request)
      const side = sides.get(request.sessionId)
      if (!side) throw new Error('a pet click must never prompt the WeChat session')
      side.cursor += 2
      return { accepted: true }
    },
    async wait(request) {
      const side = sides.get(request.sessionId)
      if (!side) throw new Error('a pet click must only wait on its side session')
      return {
        reason: 'idle',
        state: { cursor: side.cursor },
        output: { records: [{ type: 'event', event: { type: 'assistant/message', data: { message: {
          role: 'assistant', content: [{ type: 'text', text: `${request.sessionId} 回${side.cursor}` }],
        } } } }] },
      }
    },
  }
  const bridge = new WeChatBridge({
    ctx: { sessionController: controller },
    config: {
      enabled: true, workspaceDir: dir, stateFile, ownerUserId: 'owner@im.wechat', tokenRef: '',
      replyTimeoutMs: 500, waitSliceMs: 100, retryBaseMs: 10, retryMaxMs: 30,
    },
    clientFactory: () => ({ async sendText(options) { sends.push(options) } }),
  })
  bridge.client = { async sendText(options) { sends.push(options) } }
  assert.equal(bridge.hasPetInteractionSource(), true)
  const noSharedSession = new WeChatBridge({
    ctx: { sessionController: controller },
    config: {
      enabled: true, workspaceDir: dir, stateFile: path.join(dir, 'empty-state.json'),
      ownerUserId: 'owner@im.wechat', tokenRef: '',
    },
    clientFactory: () => ({ async sendText() {} }),
  })
  assert.equal(noSharedSession.hasPetInteractionSource(), false)

  const first = await bridge.chatPetInteraction('pat', 3, new AbortController().signal)
  assert.deepEqual(first, { text: 'side-1 回6', sessionId: 'side-1' })
  assert.deepEqual(forks, [{ sessionId: 'session-wechat', origin: 'side' }])
  assert.deepEqual(prompts.map(item => item.sessionId), ['side-1'])
  assert.equal(prompts[0].mode, 'queue')
  assert.match(prompts[0].content[0].text, /3 次/)
  assert.match(prompts[0].content[0].text, /不要调用工具/)
  assert.equal(bridge.state.users['owner@im.wechat'].sessionId, 'session-wechat')
  assert.equal(bridge.state.users['owner@im.wechat'].lastSeq, 4)
  assert.equal(fs.readFileSync(stateFile, 'utf8'), originalState)

  const second = await bridge.chatPetInteraction('poke', 1, new AbortController().signal)
  assert.deepEqual(second, { text: 'side-1 回8', sessionId: 'side-1' })
  assert.equal(forks.length, 1, 'unchanged WeChat context keeps using the same side branch')
  assert.deepEqual(prompts.map(item => item.sessionId), ['side-1', 'side-1'])

  mainCursor = 7
  const third = await bridge.chatPetInteraction('pat', 1, new AbortController().signal)
  assert.deepEqual(third, { text: 'side-2 回9', sessionId: 'side-2' })
  assert.deepEqual(forks[1], { sessionId: 'session-wechat', origin: 'side' })
  assert.deepEqual(prompts.map(item => item.sessionId), ['side-1', 'side-1', 'side-2'])
  assert.equal(sends.length, 0)
  assert.equal(bridge.lastReplyAt, null)
})

test('concurrent pet clicks are serialized on one side session', async () => {
  const dir = workspace()
  const stateFile = path.join(dir, 'state.json')
  let active = 0
  let highestActive = 0
  let sideCursor = 4
  let forks = 0
  const prompted = []
  const controller = {
    async state() { return { cursor: 4, running: false, pendingInput: [] } },
    async fork() { forks += 1; return { sessionId: 'pet-side' } },
    async prompt(request) {
      prompted.push(request.sessionId)
      active += 1
      highestActive = Math.max(highestActive, active)
      sideCursor += 2
    },
    async wait(request) {
      active -= 1
      return {
        reason: 'idle', state: { cursor: sideCursor },
        output: { records: [{ type: 'event', event: { type: 'assistant/message', data: { message: {
          role: 'assistant', content: [{ type: 'text', text: `第${prompted.length}句` }],
        } } } }] },
      }
    },
  }
  const bridge = new WeChatBridge({
    ctx: { sessionController: controller },
    config: {
      enabled: true, workspaceDir: dir, stateFile, ownerUserId: 'owner@im.wechat', tokenRef: '',
      replyTimeoutMs: 500, waitSliceMs: 100,
    },
  })
  bridge.state.users['owner@im.wechat'] = { sessionId: 'session-wechat', lastSeq: 4, contextToken: null }
  const [one, two] = await Promise.all([
    bridge.chatPetInteraction('pat', 1, new AbortController().signal),
    bridge.chatPetInteraction('pat', 2, new AbortController().signal),
  ])
  assert.deepEqual([one.text, two.text], ['第1句', '第2句'])
  assert.equal(forks, 1)
  assert.deepEqual(prompted, ['pet-side', 'pet-side'])
  assert.equal(highestActive, 1)
})

test('pet interaction forks a completed prefix while main is busy and an aborted fork releases the queue', async () => {
  const dir = workspace()
  const stateFile = path.join(dir, 'state.json')
  const forks = []
  let sideCursor = 12
  const controller = {
    async state({ sessionId }) {
      if (sessionId === 'session-wechat') return { cursor: 12, running: true, queue: ['pending'], pendingInput: [] }
      if (sessionId === 'side-busy') return { cursor: sideCursor, running: false, queue: [], pendingInput: [] }
      throw new Error('unexpected session')
    },
    async fork(request) {
      forks.push({ ...request })
      if (forks.length === 1) return new Promise(() => {})
      return { sessionId: 'side-busy' }
    },
    async prompt({ sessionId }) {
      assert.equal(sessionId, 'side-busy')
      sideCursor += 2
      return { accepted: true }
    },
    async wait({ sessionId }) {
      assert.equal(sessionId, 'side-busy')
      return {
        reason: 'idle', state: { cursor: sideCursor },
        output: { records: [{ type: 'event', event: { type: 'assistant/message', data: { message: {
          role: 'assistant', content: [{ type: 'text', text: '戳到了' }],
        } } } }] },
      }
    },
  }
  const bridge = new WeChatBridge({
    ctx: { sessionController: controller },
    config: {
      enabled: true, workspaceDir: dir, stateFile, ownerUserId: 'owner@im.wechat', tokenRef: '',
      replyTimeoutMs: 500, waitSliceMs: 100,
    },
  })
  bridge.state.users['owner@im.wechat'] = { sessionId: 'session-wechat', lastSeq: 4, contextToken: null }
  const abort = new AbortController()
  setTimeout(() => abort.abort(new Error('测试取消')), 30)
  await assert.rejects(bridge.chatPetInteraction('pat', 1, abort.signal), /测试取消/)
  assert.deepEqual(forks[0], { sessionId: 'session-wechat', origin: 'side' })

  const result = await bridge.chatPetInteraction('poke', 3, new AbortController().signal)
  assert.deepEqual(result, { text: '戳到了', sessionId: 'side-busy' })
  assert.equal(forks.length, 2)
  assert.equal('atSeq' in forks[1], false)
})

test('standalone pet clicks start detached, stay out of the main session file, then reuse side forks', async () => {
  const dir = workspace()
  const sessionFile = path.join(dir, 'pet', 'chat-session.json')
  const controller = new FakePetController()
  const chat = new PetChat({ controller, sessionFile, replyTimeoutMs: 500, waitSliceMs: 100 })

  const first = await chat.chatPetInteraction('pat', 2, new AbortController().signal)
  assert.deepEqual(first, { text: 'session-1 回2', sessionId: 'session-1' })
  assert.match(controller.prompts[0].content[0].text, /摸了摸你的头/)
  assert.match(controller.prompts[0].content[0].text, /2 次/)
  assert.equal(chat.sessionId, null)
  assert.equal(fs.existsSync(sessionFile), false)
  assert.equal(controller.forks.length, 0)

  const second = await chat.chatPetInteraction('poke', 1, new AbortController().signal)
  assert.deepEqual(second, { text: 'session-1 回4', sessionId: 'session-1' })
  assert.equal(controller.creates, 1)
  assert.equal(controller.forks.length, 0)

  const main = await chat.chat('正式文字聊天', new AbortController().signal)
  assert.deepEqual(main, { text: 'session-2 回2', sessionId: 'session-2' })
  assert.equal(JSON.parse(fs.readFileSync(sessionFile, 'utf8')).sessionId, 'session-2')

  const third = await chat.chatPetInteraction('pat', 1, new AbortController().signal)
  assert.deepEqual(third, { text: 'side-1 回4', sessionId: 'side-1' })
  assert.deepEqual(controller.forks, [{ sessionId: 'session-2', origin: 'side' }])
  assert.equal(controller.prompts.at(-1).sessionId, 'side-1')
  assert.equal(chat.sessionId, 'session-2')
})

test('standalone pet clicks share one serialized side branch without touching the text session', async () => {
  const dir = workspace()
  const sessionFile = path.join(dir, 'pet', 'chat-session.json')
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
  fs.writeFileSync(sessionFile, JSON.stringify({ version: 1, sessionId: 'session-1' }))
  let release
  let started
  const startedPromise = new Promise(resolve => { started = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const controller = new FakePetController({
    onPrompt(_request, count) {
      if (count === 1) {
        started()
        return gate
      }
    },
  })
  controller.register('session-1', 2)
  const chat = new PetChat({ controller, sessionFile, replyTimeoutMs: 1000, waitSliceMs: 100 })
  const original = fs.readFileSync(sessionFile, 'utf8')
  const first = chat.chatPetInteraction('pat', 1, new AbortController().signal)
  await startedPromise
  const second = chat.chatPetInteraction('pat', 2, new AbortController().signal)
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(controller.prompts.length, 1)
  release()
  const [one, two] = await Promise.all([first, second])
  assert.deepEqual(one, { text: 'side-1 回4', sessionId: 'side-1' })
  assert.deepEqual(two, { text: 'side-1 回6', sessionId: 'side-1' })
  assert.equal(controller.forks.length, 1)
  assert.equal(controller.highestActive, 1)
  assert.deepEqual(controller.prompts.map(item => item.sessionId), ['side-1', 'side-1'])
  assert.equal(chat.sessionId, 'session-1')
  assert.equal(fs.readFileSync(sessionFile, 'utf8'), original)
  assert.equal(controller.sessions.get('session-1').cursor, 2)
})

test('standalone pet click cancellation releases its queue and the next click gets a fresh side branch', async () => {
  const dir = workspace()
  const sessionFile = path.join(dir, 'pet', 'chat-session.json')
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
  fs.writeFileSync(sessionFile, JSON.stringify({ version: 1, sessionId: 'session-1' }))
  const controller = new FakePetController({
    onFork(_request, count) {
      if (count === 1) return new Promise(() => {})
    },
  })
  controller.register('session-1', 4)
  const chat = new PetChat({ controller, sessionFile, replyTimeoutMs: 500, waitSliceMs: 100 })
  const abort = new AbortController()
  setTimeout(() => abort.abort(new Error('测试取消')), 20)
  await assert.rejects(chat.chatPetInteraction('pat', 1, abort.signal), /测试取消/)
  assert.equal(controller.prompts.length, 0)

  const queuedAbort = new AbortController()
  const next = chat.chatPetInteraction('poke', 3, queuedAbort.signal)
  const result = await next
  assert.deepEqual(result, { text: 'side-1 回6', sessionId: 'side-1' })
  assert.equal(controller.forks.length, 2)
  assert.deepEqual(controller.forks[0], { sessionId: 'session-1', origin: 'side' })
  assert.deepEqual(controller.forks[1], { sessionId: 'session-1', origin: 'side' })
  assert.equal(controller.prompts.length, 1)
})
