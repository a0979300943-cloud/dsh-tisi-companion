import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizePetConfig } from '../pet/lib/config.js'
import { PetChat, buildDesktopPrompt, pickAssistantReply } from '../pet/lib/chat.js'
import { describeLaunch, findPython, launchPet } from '../pet/lib/launch.js'
import { startDesktopServer } from '../pet/lib/server.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PET = path.join(ROOT, 'pet')

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-pet-test-'))
}

function fakeChild() {
  const child = new EventEmitter()
  child.pid = 4321
  child.unrefCalled = false
  child.unref = () => { child.unrefCalled = true }
  return child
}

function fakeLog() {
  const entries = []
  return {
    entries,
    info: message => entries.push(['info', message]),
    error: message => entries.push(['error', message]),
  }
}

class FakeController {
  constructor({ reply = '嗯，我在。', failStateOnce = false } = {}) {
    this.reply = reply
    this.failStateOnce = failStateOnce
    this.creates = []
    this.prompts = []
    this.waits = []
    this.cursor = 0
    this.created = 0
    this.active = 0
    this.maxActive = 0
  }

  async create(request) {
    this.creates.push(request)
    this.created += 1
    return { sessionId: `session-${this.created}`, agentPreset: request.agentPreset }
  }

  async state() {
    if (this.failStateOnce) {
      this.failStateOnce = false
      throw new Error('session not found')
    }
    return { cursor: this.cursor }
  }

  async prompt(request) {
    this.active += 1
    this.maxActive = Math.max(this.maxActive, this.active)
    this.prompts.push(request)
    this.cursor += 1
  }

  async wait(request) {
    this.active = Math.max(0, this.active - 1)
    this.waits.push(request)
    return {
      reason: 'idle',
      state: { cursor: this.cursor },
      output: {
        records: [{
          type: 'event',
          event: {
            type: 'assistant/message',
            data: { message: { content: [{ type: 'text', text: this.reply }] } },
          },
        }],
      },
    }
  }
}

test('manifest includes the pet runtime and clean launch files', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.version, '0.6.0')
  assert.ok(pkg.files.includes('pet'))
  for (const relative of [
    'pet/index.js', 'pet/lib/config.js', 'pet/lib/chat.js', 'pet/lib/server.js',
    'pet/lib/launch.js', 'pet/requirements.txt', 'pet/app/main.py', 'pet/app/bridge.py',
    'pet/assets/idle.png', 'pet/assets/blink.png',
    'pet/assets/walk-1.png', 'pet/assets/walk-2.png', 'pet/assets/walk-3.png', 'pet/assets/walk-4.png',
  ]) assert.equal(fs.existsSync(path.join(ROOT, relative)), true, relative)
})

test('pet data and chat endpoint stay in a separate user data folder', () => {
  const settings = normalizePetConfig({}, { env: { LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local' } })
  assert.equal(settings.enabled, true)
  assert.equal(settings.preset, 'tisi-community')
  assert.equal(settings.dataDir, path.resolve('C:\\Users\\someone\\AppData\\Local', 'Tisi', 'pet'))
  assert.equal(settings.endpointFile, path.join(settings.dataDir, 'runtime', 'chat.json'))
  assert.equal(settings.sessionFile, path.join(settings.dataDir, 'chat-session.json'))
  const custom = normalizePetConfig({ enabled: false, dataDir: 'D:\\custom', preset: 'other' }, { env: {} })
  assert.equal(custom.enabled, false)
  assert.equal(custom.dataDir, path.resolve('D:\\custom'))
  assert.equal(custom.preset, 'other')
})

test('launch passes only runtime paths and keeps the Python process detached', () => {
  const dataDir = path.join(os.tmpdir(), 'tisi-launch-test')
  const raw = { dataDir, workspaceDir: 'D:\\work' }
  const target = describeLaunch(raw, { defaultAppDir: PET, env: { PATH: 'x' } })
  assert.equal(target.entry, path.join(PET, 'app', 'main.py'))
  assert.deepEqual(target.args, ['-B', target.entry])
  assert.equal(target.childEnv.TISI_PET_DATA_DIR, dataDir)
  assert.equal(target.childEnv.TISI_CHAT_ENDPOINT, path.join(dataDir, 'runtime', 'chat.json'))
  assert.equal(target.childEnv.TISI_PET_IPC, 'TisiBody_v1')

  const child = fakeChild()
  const calls = []
  const log = fakeLog()
  const result = launchPet(raw, {
    defaultAppDir: PET,
    env: { PATH: 'x' },
    spawn: (...args) => { calls.push(args); return child },
    exists: () => true,
    findPython: () => 'D:\\Example\\pythonw.exe',
    log,
  })
  assert.equal(result, child)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'D:\\Example\\pythonw.exe')
  assert.deepEqual(calls[0][1], ['-B', path.join(PET, 'app', 'main.py')])
  assert.equal(calls[0][2].detached, true)
  assert.equal(calls[0][2].stdio, 'ignore')
  assert.equal(calls[0][2].env.TISI_PET_DATA_DIR, dataDir)
  assert.equal(child.unrefCalled, true)
  child.emit('spawn')
  assert.match(log.entries[0][1], /已启动桌宠进程/)
})

test('Python discovery probes each PATH candidate and skips interpreters without PySide6', () => {
  const env = { PATH: ['D:\\first', 'D:\\working'].join(path.delimiter) }
  const probed = []
  const python = findPython({}, {
    env,
    exists: () => true,
    probe: candidate => { probed.push(candidate); return candidate.includes('working') },
  })
  assert.equal(python, path.join('D:\\working', 'pythonw.exe'))
  assert.deepEqual(probed, [
    path.join('D:\\first', 'pythonw.exe'),
    path.join('D:\\working', 'pythonw.exe'),
  ])
  assert.equal(findPython({ python: 'D:\\only\\pythonw.exe' }, { env: {}, exists: () => true, probe: () => false }), null)
})

test('missing runtime or PySide6 is reported without spawning a process', () => {
  let spawned = 0
  const log = fakeLog()
  assert.equal(launchPet({}, {
    defaultAppDir: PET, env: {}, exists: () => true, findPython: () => null,
    spawn: () => { spawned += 1 }, log,
  }), null)
  assert.equal(spawned, 0)
  assert.match(log.entries.at(-1)[1], /PySide6/)
  const missing = launchPet({}, {
    defaultAppDir: path.join(ROOT, 'missing'), env: {}, exists: () => false,
    spawn: () => { spawned += 1 }, log,
  })
  assert.equal(missing, null)
  assert.match(log.entries.at(-1)[1], /找不到桌宠入口/)
  assert.equal(spawned, 0)
})

test('assistant extraction ignores tool calls and keeps plain text', () => {
  const records = [
    { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call' }, { type: 'text', text: '不算' }] } } },
    { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '  可以。  ' }] } } } },
  ]
  assert.equal(pickAssistantReply(records), '可以。')
  assert.match(buildDesktopPrompt(' 在吗 '), /在吗$/)
})

test('pet chat creates one Tisi session, reuses it, and stores only its id', async () => {
  const directory = tempDir()
  try {
    const controller = new FakeController()
    const chat = new PetChat({
      controller,
      workspaceDir: 'D:\\work',
      sessionFile: path.join(directory, 'chat-session.json'),
    })
    assert.deepEqual(await chat.chat('在吗'), { text: '嗯，我在。', sessionId: 'session-1' })
    assert.equal(controller.creates.length, 1)
    assert.deepEqual(controller.creates[0], { agentPreset: 'tisi-community', cwd: path.resolve('D:\\work') })
    assert.equal(controller.prompts[0].mode, 'queue')
    assert.equal(controller.prompts[0].sessionId, 'session-1')
    assert.match(controller.prompts[0].content[0].text, /在吗$/)
    const stored = JSON.parse(fs.readFileSync(chat.sessionFile, 'utf8'))
    assert.deepEqual(Object.keys(stored).sort(), ['sessionId', 'version'])
    assert.equal(stored.sessionId, 'session-1')

    await chat.chat('再来一句')
    assert.equal(controller.creates.length, 1)
    assert.equal(controller.prompts.length, 2)
    assert.equal(controller.prompts[1].sessionId, 'session-1')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('missing DSH session is recreated once; concurrent chat is serialized', async () => {
  const directory = tempDir()
  try {
    const controller = new FakeController({ failStateOnce: true })
    const chat = new PetChat({ controller, sessionFile: path.join(directory, 'session.json') })
    const result = await chat.chat('重开一下')
    assert.equal(result.sessionId, 'session-2')
    assert.equal(controller.creates.length, 2)
    assert.equal(controller.prompts[0].sessionId, 'session-2')

    const [first, second] = await Promise.all([chat.chat('一'), chat.chat('二')])
    assert.equal(first.sessionId, second.sessionId)
    assert.equal(controller.maxActive, 1)
    assert.deepEqual(controller.prompts.slice(1).map(entry => entry.content[0].text.endsWith('一') || entry.content[0].text.endsWith('二')), [true, true])
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('local chat server requires its token, replies, and removes its endpoint on close', async () => {
  const directory = tempDir()
  const config = normalizePetConfig({ dataDir: directory }, { env: {} })
  const started = await startDesktopServer({ config, chat: async text => ({ text: `回：${text}`, sessionId: 's1' }) })
  try {
    const endpoint = JSON.parse(fs.readFileSync(config.endpointFile, 'utf8'))
    assert.equal(endpoint.host, '127.0.0.1')
    assert.equal((await fetch(`http://127.0.0.1:${endpoint.port}/health`)).status, 401)
    const health = await fetch(`http://127.0.0.1:${endpoint.port}/health`, {
      headers: { Authorization: `Bearer ${endpoint.token}` },
    })
    assert.equal(health.status, 200)
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${endpoint.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '你好' }),
    })
    assert.deepEqual(await response.json(), { ok: true, text: '回：你好', sessionId: 's1' })
  } finally {
    await started.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
  assert.equal(fs.existsSync(config.endpointFile), false)
})
