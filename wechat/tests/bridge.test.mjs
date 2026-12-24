import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCipheriv } from 'node:crypto'
import {
  WeChatBridge,
  buildWechatPrompt,
  deterministicRequestId,
  pickAssistantReply,
} from '../lib/bridge.js'
import { createTisiWechatTool } from '../lib/wechat-tool.js'
import { StateStore } from '../lib/state-store.js'

const OWNER = 'owner@im.wechat'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/

function temporaryDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-wechat-test-'))
}

function makeConfig(dir, extra = {}) {
  return {
    enabled: true,
    tokenRef: 'TEST_TOKEN',
    ownerUserId: OWNER,
    baseUrl: 'https://ilinkai.weixin.qq.com/',
    workspaceDir: dir,
    stateFile: path.join(dir, 'state.json'),
    replyTimeoutMs: 2000,
    waitSliceMs: 1000,
    idlePollDelayMs: 5,
    retryBaseMs: 10,
    retryMaxMs: 30,
    ...extra,
  }
}

function assistantRecord(text, seq = 2, extraContent = []) {
  const content = [{ type: 'reasoning', text: 'thinking' }]
  if (text !== null) content.push({ type: 'text', text })
  content.push(...extraContent)
  return {
    type: 'event',
    event: {
      type: 'assistant/message',
      seq,
      time: '2026-12-20T00:00:00.000Z',
      data: { message: { role: 'assistant', content } },
    },
  }
}

function waitPage(reason, cursor, records = [], pendingInput = []) {
  return {
    reason,
    state: { cursor, active: true, running: false, queue: null, pendingInput },
    output: { records, truncated: false },
  }
}

class FakeController {
  constructor({ reply = '收到。' } = {}) {
    this.reply = reply
    this.createCalls = []
    this.promptCalls = []
    this.waitCalls = []
    this.stateCalls = []
    this.waitPlan = []
    this.cursor = 10
  }

  async create(request) {
    this.createCalls.push(request)
    return { sessionId: `session-${this.createCalls.length}` }
  }

  async state(request) {
    this.stateCalls.push(request)
    return { cursor: this.cursor, active: true, running: false, queue: null, pendingInput: [] }
  }

  async prompt(request) {
    this.promptCalls.push(request)
    this.cursor += 1
    return { accepted: true }
  }

  async wait(request) {
    this.waitCalls.push(request)
    if (this.waitPlan.length > 0) {
      const next = this.waitPlan.shift()
      if (next !== undefined) return typeof next === 'function' ? next(request) : next
    }
    const cursor = Math.max(this.cursor, request.afterSeq + 3)
    this.cursor = cursor
    return waitPage('idle', cursor, [assistantRecord(this.reply, cursor)])
  }
}

class FakeClient {
  constructor(updates = []) {
    this.updates = [...updates]
    this.sendCalls = []
    this.notifyStartCalls = 0
    this.notifyStopCalls = 0
    this.getUpdatesCalls = 0
    this.failedSends = 0
  }

  async notifyStart() {
    this.notifyStartCalls += 1
  }

  async getUpdates(buffer) {
    this.getUpdatesCalls += 1
    if (this.updates.length > 0) return this.updates.shift()
    await new Promise(resolve => setTimeout(resolve, 10))
    return { msgs: [], get_updates_buf: buffer }
  }

  async sendText(options) {
    this.sendCalls.push(options)
    if (this.failedSends > 0) {
      this.failedSends -= 1
      throw new Error('simulated send failure')
    }
    return { parts: 1, sentParts: 1 }
  }

  async notifyStop() {
    this.notifyStopCalls += 1
  }
}

function makeContext(controller, workspaceDir, credential = 'secret-token') {
  return {
    credentials: {
      resolve: async (ref) => {
        assert.equal(ref, 'TEST_TOKEN')
        return { value: credential }
      },
    },
    sessionController: controller,
    workspaceRegistry: { list: () => [{ id: 'ws-1', path: workspaceDir }] },
  }
}

function textMessage(messageId, text, extra = {}) {
  return {
    message_id: messageId,
    from_user_id: OWNER,
    message_type: 1,
    context_token: 'ctx-1',
    create_time_ms: 1000,
    item_list: [{ type: 1, text_item: { text } }],
    ...extra,
  }
}

function encryptMedia(bytes, keyHex) {
  const cipher = createCipheriv('aes-128-ecb', Buffer.from(keyHex, 'hex'), null)
  return Buffer.concat([cipher.update(bytes), cipher.final()])
}

function mediaMessage(messageId, item, extra = {}) {
  return {
    message_id: messageId,
    from_user_id: OWNER,
    message_type: 1,
    context_token: 'ctx-media',
    create_time_ms: 1000,
    item_list: [item],
    ...extra,
  }
}

async function until(condition, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`测试等待超时（${timeoutMs}ms）`)
}

function savedState(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))
}

test('disabled bridge status and tool argument validation', async () => {
  const dir = temporaryDir()
  const bridge = new WeChatBridge({
    ctx: {},
    config: makeConfig(dir, { enabled: false }),
    store: new StateStore(path.join(dir, 'state.json')),
  })
  try {
    bridge.start()
    const tool = createTisiWechatTool(bridge)
    assert.equal(tool.name, 'tisi_wechat')
    assert.equal(tool.timeoutMs, 60000)
    const status = await tool.execute({ action: 'status' })
    assert.equal(status.ok, true)
    assert.equal(status.action, 'status')
    assert.equal(status.bridge.enabled, false)
    assert.equal(status.bridge.running, false)
    assert.equal(status.bridge.phase, 'disabled')
    await assert.rejects(tool.execute({ action: 'send', text: '测试' }), /还没启用/)
    await assert.rejects(tool.execute({ action: 'status', text: 'x' }), /status 不接受 text/)
    await assert.rejects(tool.execute({ action: 'send', text: '   ' }), /非空的 text/)
    await assert.rejects(tool.execute({ action: 'other' }), /action 只能是/)
    await assert.rejects(tool.execute({ action: 'status', extra: 1 }), /不认识的参数/)
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('one persistent DSH session answers an owner text and the reply is sent back', async () => {
  const dir = temporaryDir()
  const controller = new FakeController({ reply: '嗨，用户。' })
  const fake = new FakeClient([{
    get_updates_buf: 'cursor-1',
    msgs: [textMessage('m1', '你好', { seq: 1 })],
  }])
  let factoryOptions = null
  const bridge = new WeChatBridge({
    ctx: makeContext(controller, dir),
    config: makeConfig(dir),
    clientFactory: (options) => {
      factoryOptions = options
      return fake
    },
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length === 1)
    await until(() => savedState(dir).queue.length === 0)
    assert.equal(factoryOptions.token, 'secret-token')
    assert.equal(fake.notifyStartCalls, 1)
    assert.deepEqual(controller.createCalls, [{ workspaceId: 'ws-1' }])
    assert.equal(controller.promptCalls.length, 1)
    const prompt = controller.promptCalls[0]
    assert.equal(prompt.sessionId, 'session-1')
    assert.equal(prompt.mode, 'queue')
    assert.equal(prompt.clientTimeZone, 'Asia/Shanghai')
    assert.match(prompt.requestId, UUID)
    assert.equal(prompt.requestId, deterministicRequestId('m1'))
    assert.match(prompt.content[0].text, /你好/)
    assert.match(prompt.content[0].text, /AGENTS\.md/)
    assert.equal(controller.waitCalls[0].afterSeq, 10)
    assert.deepEqual(fake.sendCalls[0], {
      toUserId: OWNER,
      text: '嗨，用户。',
      contextToken: 'ctx-1',
    })
    const disk = savedState(dir)
    assert.equal(disk.getUpdatesBuf, 'cursor-1')
    assert.deepEqual(disk.seenMessageIds, ['m1'])
    assert.equal(disk.users[OWNER].sessionId, 'session-1')
    assert.equal(disk.users[OWNER].contextToken, 'ctx-1')
    assert.equal(disk.users[OWNER].lastSeq, 13)
    assert.deepEqual(disk.queue, [])
    const status = bridge.status()
    assert.equal(status.running, true)
    assert.equal(status.phase, 'running')
    assert.equal(status.connected, true)
    assert.equal(status.queue, 0)
    assert.equal(status.has_updates_cursor, true)
    assert.equal(JSON.stringify(status).includes('secret-token'), false)
    await bridge.stop()
    assert.equal(fake.notifyStopCalls, 1)
    assert.equal(bridge.status().running, false)
    assert.equal(bridge.status().phase, 'stopped')
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('applyUpdates accepts only owner messages, deduplicates, and persists the cursor', () => {
  const dir = temporaryDir()
  const bridge = new WeChatBridge({
    ctx: {},
    config: makeConfig(dir),
    store: new StateStore(path.join(dir, 'state.json')),
  })
  try {
    const batch = [
      textMessage('m2', '第二条', { seq: 2 }),
      textMessage('m1', '第一条', { seq: 1 }),
      textMessage('m1', '第一条', { seq: 1 }),
      textMessage('other', '别人', { from_user_id: 'someone-else', seq: 5 }),
      textMessage('self', '我自己', { message_type: 2, seq: 6 }),
      { ...textMessage('unknown', '', { seq: 7 }), item_list: [{ type: 9, unsupported_item: { data: 'opaque' } }] },
      { ...textMessage('voice-1', '', { seq: 3, context_token: 'ctx-voice' }),
        item_list: [{ type: 3, voice_item: { text: ' 语音内容 ' } }] },
      { ...textMessage('noid', '没有 id', { seq: 8 }), message_id: undefined, client_id: undefined },
    ]
    bridge.applyUpdates({ get_updates_buf: 'buf-a', msgs: batch })
    assert.equal(bridge.state.getUpdatesBuf, 'buf-a')
    assert.deepEqual(bridge.state.queue.map(item => item.id), ['m1', 'm2', 'voice-1', 'unknown'])
    assert.deepEqual(bridge.state.queue.slice(0, 3).map(item => item.text), ['第一条', '第二条', '语音内容'])
    assert.match(bridge.state.queue[3].text, /暂未支持/)
    assert.deepEqual(bridge.state.seenMessageIds, ['m1', 'm2', 'voice-1', 'unknown'])
    assert.equal(bridge.state.queue[0].contextToken, 'ctx-1')
    assert.equal(bridge.state.users[OWNER].contextToken, 'ctx-1')
    assert.match(bridge.state.queue[0].requestId, UUID)
    bridge.applyUpdates({ get_updates_buf: 'buf-b', msgs: [textMessage('m1', '第一条', { seq: 1 })] })
    assert.equal(bridge.state.queue.length, 4)
    assert.equal(bridge.state.getUpdatesBuf, 'buf-b')
    assert.equal(savedState(dir).getUpdatesBuf, 'buf-b')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('assistant reply selection skips tool-use messages and prompt keeps WeChat style', () => {
  const toolRecord = assistantRecord('做一半', 6, [{ type: 'tool-call', id: 'call-1' }])
  const finalRecord = assistantRecord('最终答复', 5)
  assert.equal(pickAssistantReply([toolRecord, finalRecord]), '最终答复')
  assert.equal(pickAssistantReply([assistantRecord(null, 2)]), '')
  assert.equal(pickAssistantReply([{ type: 'event', event: { type: 'user/message' } }]), '')
  assert.equal(pickAssistantReply(null), '')
  assert.equal(deterministicRequestId('same'), deterministicRequestId('same'))
  assert.notEqual(deterministicRequestId('same'), deterministicRequestId('different'))
  assert.match(deterministicRequestId('same'), UUID)
  const prompt = buildWechatPrompt('吃了吗')
  assert.match(prompt, /微信对话规则/)
  assert.match(prompt, /吃了吗$/)
})

test('a restart resumes an active item without re-creating the session or losing context', async () => {
  const dir = temporaryDir()
  const state = {
    version: 1,
    getUpdatesBuf: 'cursor-x',
    seenMessageIds: ['m1'],
    users: {
      [OWNER]: { sessionId: 's-existing', lastSeq: 7, contextToken: 'ctx-old' },
    },
    queue: [{
      id: 'm1',
      requestId: '11111111-1111-4111-a111-111111111111',
      fromUserId: OWNER,
      text: '继续',
      contextToken: 'ctx-old',
      status: 'active',
      sessionId: 's-existing',
      beforeSeq: 7,
    }],
  }
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state), 'utf8')
  const controller = new FakeController({ reply: '接着来。' })
  const fake = new FakeClient()
  const bridge = new WeChatBridge({
    ctx: makeContext(controller, dir),
    config: makeConfig(dir),
    clientFactory: () => fake,
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length === 1)
    await until(() => savedState(dir).queue.length === 0)
    assert.equal(controller.createCalls.length, 0)
    assert.equal(controller.promptCalls.length, 1)
    assert.equal(controller.promptCalls[0].requestId, '11111111-1111-4111-a111-111111111111')
    assert.equal(controller.promptCalls[0].sessionId, 's-existing')
    assert.equal(controller.waitCalls[0].afterSeq, 7)
    assert.equal(fake.sendCalls[0].contextToken, 'ctx-old')
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('wait timeout keeps polling, and a pending DSH input gets a short notice', async () => {
  const dir = temporaryDir()
  const controller = new FakeController()
  controller.waitPlan = [
    request => waitPage('timeout', request.afterSeq + 1),
    request => waitPage('input-required', request.afterSeq + 2, [], ['approval-1']),
  ]
  const fake = new FakeClient([{
    get_updates_buf: 'cursor-1',
    msgs: [textMessage('m1', '在吗', { seq: 1 })],
  }])
  const bridge = new WeChatBridge({
    ctx: makeContext(controller, dir),
    config: makeConfig(dir),
    clientFactory: () => fake,
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length === 1)
    assert.equal(controller.waitCalls.length, 2)
    assert.match(fake.sendCalls[0].text, /DSH 的确认问题/)
    await until(() => savedState(dir).queue.length === 0)
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an answered item retries failed delivery and preserves part progress', async () => {
  const dir = temporaryDir()
  const state = {
    version: 1,
    getUpdatesBuf: 'cursor-x',
    seenMessageIds: ['m1'],
    users: { [OWNER]: { sessionId: 's-existing', lastSeq: 8, contextToken: 'ctx-old' } },
    queue: [{
      id: 'm1',
      requestId: deterministicRequestId('m1'),
      fromUserId: OWNER,
      text: '你好',
      contextToken: 'ctx-old',
      status: 'answered',
      reply: '第一段第二段',
      parts: ['第一段', '第二段'],
      sentParts: 0,
      attempts: 0,
    }],
  }
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state), 'utf8')
  const fake = new FakeClient()
  fake.failedSends = 1
  const bridge = new WeChatBridge({
    ctx: makeContext(new FakeController(), dir),
    config: makeConfig(dir),
    clientFactory: () => fake,
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length >= 3 && savedState(dir).queue.length === 0)
    assert.deepEqual(fake.sendCalls.map(call => call.text), ['第一段', '第一段', '第二段'])
    assert.deepEqual(savedState(dir).queue, [])
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('restart sends only the remaining parts of a partially delivered reply', async () => {
  const dir = temporaryDir()
  const state = {
    version: 1,
    getUpdatesBuf: 'cursor-x',
    seenMessageIds: ['m1'],
    users: { [OWNER]: { sessionId: 's-existing', lastSeq: 8, contextToken: 'ctx-old' } },
    queue: [{
      id: 'm1',
      requestId: deterministicRequestId('m1'),
      fromUserId: OWNER,
      text: '你好',
      contextToken: 'ctx-old',
      status: 'answered',
      reply: '第一段第二段',
      parts: ['第一段', '第二段'],
      sentParts: 1,
      attempts: 0,
    }],
  }
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state), 'utf8')
  const fake = new FakeClient()
  const bridge = new WeChatBridge({
    ctx: makeContext(new FakeController(), dir),
    config: makeConfig(dir),
    clientFactory: () => fake,
  })
  try {
    bridge.start()
    await until(() => savedState(dir).queue.length === 0)
    assert.deepEqual(fake.sendCalls.map(call => call.text), ['第二段'])
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the enabled tisi_wechat tool can send a maintenance message to the owner', async () => {
  const dir = temporaryDir()
  const controller = new FakeController({ reply: '好。' })
  const fake = new FakeClient([{
    get_updates_buf: 'cursor-1',
    msgs: [textMessage('m1', '测试', { seq: 1 })],
  }])
  const bridge = new WeChatBridge({
    ctx: makeContext(controller, dir),
    config: makeConfig(dir),
    clientFactory: () => fake,
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length === 1)
    const tool = createTisiWechatTool(bridge)
    const result = await tool.execute({ action: 'send', text: '维护测试' })
    assert.deepEqual(result, { ok: true, action: 'send', sent: true, parts: 1 })
    assert.equal(fake.sendCalls[1].toUserId, OWNER)
    assert.equal(fake.sendCalls[1].text, '维护测试')
    assert.equal(fake.sendCalls[1].contextToken, 'ctx-1')
    fake.failedSends = 1
    await assert.rejects(
      () => tool.execute({ action: 'send', text: '再试一次' }),
      /simulated send failure/,
    )
    const status = await tool.execute({ action: 'status' })
    assert.equal(status.bridge.connected, true)
    assert.equal(status.bridge.last_error, 'simulated send failure')
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an image message is decrypted into the inbox and the prompt points at vision tools', async () => {
  const dir = temporaryDir()
  const inbox = path.join(dir, 'inbox')
  const keyHex = '00112233445566778899aabbccddeeff'
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9rkgAAAABJRU5ErkJggg==',
    'base64',
  )
  const ciphertext = encryptMedia(image, keyHex)
  const fetchCalls = []
  const fetchImpl = async (url) => {
    fetchCalls.push(String(url))
    return new Response(ciphertext, {
      status: 200,
      headers: { 'content-length': String(ciphertext.length) },
    })
  }
  const controller = new FakeController({ reply: '看到图了。' })
  const fake = new FakeClient([{
    get_updates_buf: 'cursor-media',
    msgs: [{
      ...mediaMessage('img-1', {
        type: 2,
        image_item: {
          media: { encrypt_query_param: 'img-q', aes_key: Buffer.from(keyHex, 'hex').toString('base64') },
          aeskey: keyHex,
          mid_size: image.length,
        },
      }, { seq: 1 }),
      item_list: [
        { type: 1, text_item: { text: '看看这张图' } },
        {
          type: 2,
          image_item: {
            media: { encrypt_query_param: 'img-q', aes_key: Buffer.from(keyHex, 'hex').toString('base64') },
            aeskey: keyHex,
            mid_size: image.length,
          },
        },
      ],
    }],
  }])
  const bridge = new WeChatBridge({
    ctx: makeContext(controller, dir),
    config: makeConfig(dir, { inboxDir: inbox }),
    clientFactory: () => fake,
    fetchImpl,
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length === 1)
    await until(() => savedState(dir).queue.length === 0)
    const prompt = controller.promptCalls[0].content[0].text
    assert.match(prompt, /看看这张图/)
    assert.match(prompt, /微信入站附件/)
    assert.match(prompt, /图片/)
    assert.match(prompt, /read_image/)
    assert.match(prompt, /tisi_vision/)
    assert.match(prompt, /tisi_vision_drill/)
    assert.equal(fetchCalls.length, 1)
    assert.match(fetchCalls[0], /encrypted_query_param=img-q/)
    assert.deepEqual(fs.readdirSync(inbox), ['weixin-img-1-1.png'])
    const localPath = path.join(inbox, 'weixin-img-1-1.png')
    assert.deepEqual(fs.readFileSync(localPath), image)
    assert.ok(prompt.includes(localPath))
    assert.equal(bridge.status().media_downloaded, 1)
    assert.equal(bridge.status().media_failed, 0)
    assert.equal(bridge.status().inbox_dir, inbox)
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a video-only message is queued, saved as mp4, and routed to tisi_video', async () => {
  const dir = temporaryDir()
  const inbox = path.join(dir, 'inbox')
  const keyHex = 'ffeeddccbbaa99887766554433221100'
  const video = Buffer.from([
    0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
    0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x31, 0x69, 0x73, 0x6f, 0x6d,
  ])
  const ciphertext = encryptMedia(video, keyHex)
  const controller = new FakeController({ reply: '视频收到。' })
  const fake = new FakeClient([{
    get_updates_buf: 'cursor-video',
    msgs: [mediaMessage('vid-1', {
      type: 5,
      video_item: {
        media: { encrypt_query_param: 'vid-q', aes_key: Buffer.from(keyHex, 'ascii').toString('base64') },
        video_size: video.length,
        play_length: 12345,
      },
    }, { seq: 1 })],
  }])
  const bridge = new WeChatBridge({
    ctx: makeContext(controller, dir),
    config: makeConfig(dir, { inboxDir: inbox }),
    clientFactory: () => fake,
    fetchImpl: async () => new Response(ciphertext, { status: 200 }),
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length === 1)
    await until(() => savedState(dir).queue.length === 0)
    assert.equal(controller.promptCalls.length, 1)
    const prompt = controller.promptCalls[0].content[0].text
    assert.match(prompt, /微信入站附件/)
    assert.match(prompt, /视频/)
    assert.match(prompt, /tisi_video/)
    assert.match(prompt, /info/)
    assert.match(prompt, /frames/)
    assert.match(prompt, /transcribe/)
    assert.match(prompt, /12\.3\s*秒/)
    assert.deepEqual(fs.readdirSync(inbox), ['weixin-vid-1-1.mp4'])
    const localPath = path.join(inbox, 'weixin-vid-1-1.mp4')
    assert.deepEqual(fs.readFileSync(localPath), video)
    assert.ok(prompt.includes(localPath))
    assert.equal(bridge.status().media_downloaded, 1)
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a permanent media download failure is reported in the prompt and does not wedge the queue', async () => {
  const dir = temporaryDir()
  const controller = new FakeController({ reply: '附件没收到。' })
  const fake = new FakeClient([{
    get_updates_buf: 'cursor-bad',
    msgs: [{
      ...mediaMessage('bad-1', { type: 2, image_item: {} }, { seq: 1 }),
      item_list: [
        { type: 1, text_item: { text: '看看这个' } },
        { type: 2, image_item: {} },
      ],
    }],
  }])
  const bridge = new WeChatBridge({
    ctx: makeContext(controller, dir),
    config: makeConfig(dir, { inboxDir: path.join(dir, 'inbox') }),
    clientFactory: () => fake,
    fetchImpl: async () => {
      throw new Error('fetch should not run for a missing media descriptor')
    },
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length === 1)
    await until(() => savedState(dir).queue.length === 0)
    const prompt = controller.promptCalls[0].content[0].text
    assert.match(prompt, /看看这个/)
    assert.match(prompt, /图片 1 下载失败/)
    assert.match(prompt, /媒体下载地址缺失/)
    assert.match(prompt, /不要假装看见/)
    assert.equal(bridge.status().media_failed, 1)
    assert.equal(bridge.status().media_downloaded, 0)
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a retryable media download is retried before prompting, without duplicate prompts', async () => {
  const dir = temporaryDir()
  const inbox = path.join(dir, 'inbox')
  const keyHex = '00112233445566778899aabbccddeeff'
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9rkgAAAABJRU5ErkJggg==',
    'base64',
  )
  const ciphertext = encryptMedia(image, keyHex)
  let calls = 0
  const controller = new FakeController({ reply: '收到了。' })
  const fake = new FakeClient([{
    get_updates_buf: 'cursor-retry',
    msgs: [mediaMessage('retry-1', {
      type: 2,
      image_item: {
        media: { encrypt_query_param: 'retry-q', aes_key: keyHex },
        aeskey: keyHex,
      },
    }, { seq: 1 })],
  }])
  const bridge = new WeChatBridge({
    ctx: makeContext(controller, dir),
    config: makeConfig(dir, { inboxDir: inbox }),
    clientFactory: () => fake,
    fetchImpl: async () => {
      calls += 1
      if (calls === 1) throw new TypeError('temporary network failure')
      return new Response(ciphertext, { status: 200 })
    },
  })
  try {
    bridge.start()
    await until(() => fake.sendCalls.length === 1)
    await until(() => savedState(dir).queue.length === 0)
    assert.equal(calls, 2)
    assert.equal(controller.promptCalls.length, 1)
    assert.match(controller.promptCalls[0].content[0].text, /read_image/)
    assert.equal(bridge.status().media_downloaded, 1)
  } finally {
    await bridge.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
