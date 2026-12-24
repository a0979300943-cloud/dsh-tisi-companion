import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { apply, normalizeDiaryConfig, startDiaryProcess } from '../index.js'

test('diary is off by default and keeps runtime data outside the repository', () => {
  const localAppData = path.join(os.tmpdir(), 'tisi-diary-test-local')
  const config = normalizeDiaryConfig({}, { env: { LOCALAPPDATA: localAppData } })
  assert.equal(config.enabled, false)
  assert.equal(config.python, 'python')
  assert.equal(config.dataDir, path.join(localAppData, 'Tisi', 'diary'))
})

test('diary accepts its own data directory and python path from config or environment', () => {
  const fromConfig = normalizeDiaryConfig({
    enabled: true,
    dataDir: 'D:\\tisi-data\\diary',
    python: 'D:\\Tools\\python.exe',
  }, { env: {} })
  assert.equal(fromConfig.enabled, true)
  assert.equal(fromConfig.dataDir, path.resolve('D:\\tisi-data\\diary'))
  assert.equal(fromConfig.python, 'D:\\Tools\\python.exe')

  const fromEnv = normalizeDiaryConfig({}, {
    env: {
      TISI_DIARY_DATA_DIR: path.join(os.tmpdir(), 'tisi-diary-env'),
      TISI_DIARY_PYTHON: 'C:\\Python313\\pythonw.exe',
    },
  })
  assert.equal(fromEnv.enabled, false)
  assert.equal(fromEnv.dataDir, path.resolve(os.tmpdir(), 'tisi-diary-env'))
  assert.equal(fromEnv.python, 'C:\\Python313\\pythonw.exe')
  assert.equal(normalizeDiaryConfig({ enabled: 'true' }, { env: {} }).enabled, false)
})

test('disabled diary registers no effect', () => {
  let called = false
  apply({
    effect() {
      called = true
    },
  }, { enabled: false })
  assert.equal(called, false)
})

test('diary supervisor starts the bundled script with a private data directory and stops it on dispose', outside => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-diary-test-'))
  outside.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const calls = []
  const children = []
  const spawnImpl = (command, args, options) => {
    const child = new EventEmitter()
    child.stderr = new PassThrough()
    child.exitCode = null
    child.killed = false
    child.kill = () => {
      child.killed = true
      child.exitCode = 0
      child.emit('close', 0, null)
    }
    calls.push({ command, args, options })
    children.push(child)
    return child
  }
  const runtime = startDiaryProcess({
    python: 'D:\\Tools\\python.exe',
    dataDir,
  }, {
    spawnImpl,
    env: { PATH: 'test-path' },
    restartDelayMs: 1,
    log: () => {},
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'D:\\Tools\\python.exe')
  assert.equal(calls[0].args[0], '-u')
  assert.equal(path.basename(calls[0].args[1]), 'wechat_diary.py')
  assert.equal(calls[0].options.env.TISI_DIARY_DATA_DIR, dataDir)
  assert.equal(calls[0].options.env.PYTHONUTF8, '1')
  assert.equal(calls[0].options.windowsHide, true)
  assert.equal(fs.statSync(dataDir).isDirectory(), true)
  runtime.stop()
  assert.equal(children[0].killed, true)
  assert.equal(calls.length, 1)
})
