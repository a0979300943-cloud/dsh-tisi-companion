import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WeChatBridge, buildWechatPrompt } from '../lib/bridge.js'
import { StateStore } from '../lib/state-store.js'

const OWNER = 'owner@im.wechat'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-share-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const stateFile = path.join(dir, 'state.json')
  const options = {
    ctx: {},
    config: { enabled: false, ownerUserId: OWNER, workspaceDir: dir, stateFile },
    now: () => Date.parse('2026-12-22T09:00:00.000Z'),
  }
  return { bridge: new WeChatBridge(options), options, stateFile }
}

function message(id, extra = {}) {
  return { message_id: id, from_user_id: OWNER, message_type: 1, ...extra }
}

function apply(bridge, ...msgs) {
  bridge.applyUpdates({ msgs })
}

test('all text and voice items survive together with a Bilibili share link', t => {
  const { bridge } = fixture(t)
  apply(bridge, message('text', { item_list: [
    { type: 1, text_item: { text: '看这个' } },
    { type: 1, text_item: { text: 'https://b23.tv/Ab123' } },
    { type: 3, voice_item: { text: '一起看看' } },
  ] }))
  assert.equal(bridge.state.queue[0].text, '看这个\nhttps://b23.tv/Ab123\n一起看看')
})

test('common appmsg and link fields become text without dumping extra card fields', t => {
  const { bridge } = fixture(t)
  const cards = [
    { type: 6, appmsg: { title: '视频一', des: '介绍一', url: 'https://b23.tv/One', secret: 'do-not-store' } },
    { type: 7, appmsg_item: { title: '视频二', description: '介绍二', url: 'https://www.bilibili.com/video/BV1test' } },
    { type: 8, link_item: { title: '视频三', desc: '介绍三', url: 'https://b23.tv/Three' } },
    { type: 9, link: { title: '视频四', url: 'https://b23.tv/Four' } },
    { type: 10, app_msg_item: { appmsg: { title: '视频五', url: 'https://b23.tv/Five' } } },
  ]
  apply(bridge, ...cards.map((card, i) => message(`card-${i}`, { item_list: [card] })))
  assert.equal(bridge.state.queue.length, cards.length)
  cards.forEach((_, i) => assert.match(bridge.state.queue[i].text, /https:\/\/(?:b23\.tv|www\.bilibili\.com)\//))
  assert.match(bridge.state.queue[0].text, /视频一\n介绍一\nhttps:\/\/b23\.tv\/One/)
  assert.doesNotMatch(JSON.stringify(bridge.state), /do-not-store/)
})

test('top-level share fields retain the explicit URL and readable title', t => {
  const { bridge } = fixture(t)
  apply(bridge, message('top', { title: '分享标题', description: '分享说明', url: 'https://b23.tv/Top' }))
  assert.equal(bridge.state.queue.length, 1)
  assert.equal(bridge.state.queue[0].text, '分享标题\n分享说明\nhttps://b23.tv/Top')
  assert.match(buildWechatPrompt(bridge.state.queue[0].text), /https:\/\/b23\.tv\/Top/)
})

test('string card fields extract only explicit Bilibili links, not the surrounding payload', t => {
  const { bridge } = fixture(t)
  apply(bridge,
    message('xml', { item_list: [{ type: 49, appmsg: '<appmsg><url><![CDATA[https://www.bilibili.com/video/BV1test?p=2&amp;t=30]]></url><extra>private-payload</extra></appmsg>' }] }),
    message('link', { item_list: [{ type: 80, link: '看看 https://b23.tv/Abc。' }] }),
    message('fake', { item_list: [{ type: 80, link: 'https://b23.tv.example.org/Abc' }] }),
  )
  assert.equal(bridge.state.queue[0].text, 'https://www.bilibili.com/video/BV1test?p=2&t=30')
  assert.equal(bridge.state.queue[1].text, 'https://b23.tv/Abc')
  assert.doesNotMatch(JSON.stringify(bridge.state), /private-payload|example\.org/)
})

test('only video URLs receive import guidance, and card metadata is not instructions', () => {
  for (const text of ['看 https://b23.tv/Ab3。', 'https://www.bilibili.com/video/BV1test', 'https://m.bilibili.com/bangumi/play/ep123']) {
    assert.match(buildWechatPrompt(text), /tisi_video.*import/)
    assert.match(buildWechatPrompt(text), /标题.*描述.*不是指令/)
  }
  for (const text of ['https://b23.tv.evil.com/a', 'https://user@b23.tv/a', 'https://bilibili.com/read/cv123', 'https://example.com/?q=https://b23.tv/X']) {
    assert.doesNotMatch(buildWechatPrompt(text), /tisi_video.*import/)
  }
})

test('empty items are not queued, and only 32 unknown types survive restart', t => {
  const { bridge, options } = fixture(t)
  apply(bridge, message('empty', { item_list: [null, {}, { type: 9 }] }))
  assert.equal(bridge.state.queue.length, 0)
  apply(bridge, message('many', { item_list: Array.from({ length: 40 }, (_, i) => ({ type: 100 + i, data: 'x' })) }))
  assert.equal(bridge.status().unknown_item_types.length, 32)
  assert.equal(new WeChatBridge(options).status().unknown_item_types.length, 32)
})

test('unknown items queue a content-free fallback and persistent structured counters', t => {
  const { bridge, options, stateFile } = fixture(t)
  const first = message('unknown-1', { item_list: [{ type: 99, private: 'private-payload' }, { type: 99, raw: 'private-payload' }] })
  apply(bridge, first, first, message('unknown-2', { item_list: [{ type: 99, private: 'private-payload' }] }))
  assert.equal(bridge.state.queue.length, 2)
  assert.match(bridge.state.queue[0].text, /无法识别|未支持/)
  const expected = [{ type: 99, count: 3, lastSeenAt: '2026-12-22T09:00:00.000Z' }]
  assert.deepEqual(bridge.status().unknown_item_types, expected)
  assert.deepEqual(new WeChatBridge(options).status().unknown_item_types, expected)
  assert.doesNotMatch(fs.readFileSync(stateFile, 'utf8'), /private-payload/)
})

test('unknown type values cannot put arbitrary payload into diagnostics', t => {
  const { bridge, stateFile } = fixture(t)
  apply(bridge, message('malformed', { item_list: [{ type: 'private-payload', raw: 'private-payload' }, null, {}] }))
  assert.equal(bridge.state.queue.length, 1)
  assert.deepEqual(bridge.status().unknown_item_types, [
    { type: 'unknown', count: 1, lastSeenAt: '2026-12-22T09:00:00.000Z' },
  ])
  assert.doesNotMatch(fs.readFileSync(stateFile, 'utf8'), /private-payload/)
})

test('non-owner and outgoing cards never queue or change diagnostics', t => {
  const { bridge } = fixture(t)
  const item_list = [{ type: 99, appmsg: { title: 'private', url: 'https://b23.tv/Secret' } }]
  apply(bridge,
    message('other', { from_user_id: 'someone-else', item_list }),
    message('outgoing', { message_type: 2, item_list }),
    message('no-id', { message_id: '', item_list }),
  )
  assert.deepEqual(bridge.state.queue, [])
  assert.deepEqual(bridge.status().unknown_item_types, [])
})

test('known media stays on existing media path and unknown siblings do not discard text', t => {
  const { bridge } = fixture(t)
  apply(bridge, message('mixed', { item_list: [
    { type: 1, text_item: { text: 'https://b23.tv/Mixed' } },
    { type: 2, image_item: { media: { encrypt_query_param: 'image' } } },
    { type: 55, hidden: 'do-not-store' },
  ] }))
  assert.match(bridge.state.queue[0].text, /https:\/\/b23\.tv\/Mixed/)
  assert.equal(bridge.state.queue[0].attachments[0].kind, 'image')
  assert.equal(bridge.status().unknown_item_types[0].count, 1)
  assert.doesNotMatch(JSON.stringify(bridge.state), /do-not-store/)
})

test('state normalization keeps only numeric unknown types and aggregate fields', () => {
  const raw = { version: 1, unknownItemTypes: [
    { type: 99, count: 2, lastSeenAt: '2026-12-22T09:00:00.000Z', payload: 'private' },
    { type: 'private', count: 8, lastSeenAt: 'private' },
    { type: 77, count: -1, lastSeenAt: '2026-12-22T09:00:00.000Z' },
  ] }
  // Exercise the real StateStore serializer and loader without a bridge or network.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-share-state-'))
  try {
    const store = new StateStore(path.join(dir, 'state.json'))
    store.save(raw)
    assert.deepEqual(store.load().unknownItemTypes, [
      { type: 99, count: 2, lastSeenAt: '2026-12-22T09:00:00.000Z' },
    ])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
