import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MAX_SEEN_IDS, StateStore, emptyState } from '../lib/state-store.js'

function temporaryDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-wechat-state-'))
}

test('state store round-trips and removes its temporary file', () => {
  const dir = temporaryDir()
  const file = path.join(dir, 'data', 'state.json')
  const store = new StateStore(file)
  assert.deepEqual(store.load(), emptyState())
  const state = emptyState()
  state.getUpdatesBuf = 'cursor'
  state.seenMessageIds = ['1', '2']
  state.users.owner = { sessionId: 's1', lastSeq: 8, contextToken: 'ctx' }
  store.save(state)
  const loaded = new StateStore(file).load()
  assert.deepEqual(loaded, state)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['state.json'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a corrupt state file is preserved as a corruption backup and reset', () => {
  const dir = temporaryDir()
  const file = path.join(dir, 'state.json')
  fs.writeFileSync(file, '{broken', 'utf8')
  const store = new StateStore(file)
  const state = store.load()
  assert.deepEqual(state, emptyState())
  assert.match(store.warning, /损坏/)
  assert.equal(fs.existsSync(file), false)
  const backups = fs.readdirSync(dir).filter(name => name.startsWith('state.json.corrupt-'))
  assert.equal(backups.length, 1)
  assert.equal(fs.readFileSync(path.join(dir, backups[0]), 'utf8'), '{broken')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('normalization trims and deduplicates the seen-message window', () => {
  const dir = temporaryDir()
  const file = path.join(dir, 'state.json')
  const seen = Array.from({ length: MAX_SEEN_IDS + 20 }, (_, index) => String(index))
  seen.push('last', 'last')
  fs.writeFileSync(file, JSON.stringify({ version: 1, seenMessageIds: seen }), 'utf8')
  const loaded = new StateStore(file).load()
  assert.equal(loaded.seenMessageIds.length, MAX_SEEN_IDS)
  assert.equal(new Set(loaded.seenMessageIds).size, MAX_SEEN_IDS)
  assert.equal(loaded.seenMessageIds.at(-1), 'last')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('queue media metadata round-trips and older states get zero media counters', () => {
  const dir = temporaryDir()
  const file = path.join(dir, 'state.json')
  const store = new StateStore(file)
  const state = emptyState()
  state.mediaStats = { downloaded: 2, failed: 1 }
  state.queue = [{
    id: 'media-1',
    requestId: 'request-1',
    fromUserId: 'owner@im.wechat',
    text: '',
    contextToken: null,
    createdAt: '2026-12-21T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
    status: 'queued',
    sessionId: null,
    beforeSeq: null,
    reply: '',
    parts: [],
    sentParts: 0,
    attempts: 0,
    nextAttemptAt: 0,
    lastError: null,
    attachments: [
      {
        kind: 'image',
        media: { encrypt_query_param: 'q', aes_key: 'k' },
        aeskey: 'abc',
        sizeBytes: 12,
        path: 'C:\\inbox\\weixin-media-1-1.png',
        mime: 'image/png',
        bytes: 10,
        downloadedAt: '2026-12-21T00:00:01.000Z',
        attempts: 1,
      },
      { kind: 'video', media: {}, downloadError: 'bad', attempts: 2 },
    ],
  }]
  store.save(state)
  assert.deepEqual(new StateStore(file).load(), state)

  fs.writeFileSync(file, JSON.stringify({ version: 1 }), 'utf8')
  assert.deepEqual(new StateStore(file).load(), emptyState())
  fs.rmSync(dir, { recursive: true, force: true })
})
