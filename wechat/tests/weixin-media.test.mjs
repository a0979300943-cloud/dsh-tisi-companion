import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCipheriv } from 'node:crypto'
import {
  InboundMediaError,
  decryptWeixinMedia,
  downloadInboundAttachment,
  extractWeixinAttachments,
  parseMediaKey,
  weixinMediaDownloadUrl,
} from '../lib/weixin-media.js'

const KEY_HEX = '00112233445566778899aabbccddeeff'
const KEY = Buffer.from(KEY_HEX, 'hex')
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9rkgAAAABJRU5ErkJggg==',
  'base64',
)
const MP4 = Buffer.from([
  0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
  0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x31, 0x69, 0x73, 0x6f, 0x6d,
])

function temporaryDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tisi-wechat-media-'))
}

function encryptBuffer(bytes, key = KEY) {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(bytes), cipher.final()])
}

function base64HexKey(hex = KEY_HEX) {
  return Buffer.from(hex, 'ascii').toString('base64')
}

function imageMessage(extra = {}) {
  return {
    message_id: 'image-1',
    from_user_id: 'owner@im.wechat',
    message_type: 1,
    item_list: [{
      type: 2,
      image_item: {
        media: { encrypt_query_param: 'img-param', aes_key: base64HexKey(), encrypt_type: 1 },
        mid_size: PNG.length + 16,
      },
      ...extra,
    }],
  }
}

test('extractWeixinAttachments keeps image and video descriptors in item order', () => {
  const message = {
    item_list: [
      { type: 1, text_item: { text: '看图' } },
      {
        type: 2,
        image_item: {
          media: { encrypt_query_param: 'img', aes_key: base64HexKey(), encrypt_type: 1 },
          aeskey: KEY_HEX,
          mid_size: 1234,
          hd_size: 2345,
        },
      },
      { type: 3, voice_item: { text: '不是附件' } },
      {
        type: 5,
        video_item: {
          media: { encrypt_query_param: 'vid', aes_key: base64HexKey() },
          video_size: 4096,
          play_length: 5000,
          video_md5: 'abcd',
        },
      },
      { type: 9 },
    ],
  }
  const attachments = extractWeixinAttachments(message)
  assert.deepEqual(attachments.map(item => item.kind), ['image', 'video'])
  assert.equal(attachments[0].media.encrypt_query_param, 'img')
  assert.equal(attachments[0].aeskey, KEY_HEX)
  assert.equal(attachments[0].sizeBytes, 2345)
  assert.equal(attachments[1].media.encrypt_query_param, 'vid')
  assert.equal(attachments[1].sizeBytes, 4096)
  assert.equal(attachments[1].durationMs, 5000)
  assert.equal(extractWeixinAttachments({ item_list: [{ type: 2, image_item: {} }] }).length, 1)
  assert.deepEqual(extractWeixinAttachments(null), [])
})

test('parseMediaKey accepts image aeskey plus both base64 key encodings', () => {
  assert.deepEqual(parseMediaKey({ kind: 'image', aeskey: KEY_HEX }), KEY)
  assert.deepEqual(parseMediaKey({ media: { aes_key: KEY.toString('base64') } }), KEY)
  assert.deepEqual(parseMediaKey({ media: { aes_key: base64HexKey() } }), KEY)
  assert.equal(parseMediaKey({ media: {} }), null)
  assert.throws(() => parseMediaKey({ aeskey: 'not-a-key' }),
    error => error instanceof InboundMediaError && error.code === 'invalid-media-key')
  assert.throws(() => parseMediaKey({ media: { aes_key: 'AAAA' } }),
    error => error instanceof InboundMediaError && error.code === 'invalid-media-key')
})

test('weixinMediaDownloadUrl uses only the trusted CDN path', () => {
  const query = 'AA+/='
  assert.equal(
    weixinMediaDownloadUrl({ encrypt_query_param: query }),
    `https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=${encodeURIComponent(query)}`,
  )
  assert.equal(
    weixinMediaDownloadUrl({ full_url: 'https://novac2c.cdn.weixin.qq.com/c2c/download?x=1#frag' }),
    'https://novac2c.cdn.weixin.qq.com/c2c/download?x=1',
  )
  assert.throws(() => weixinMediaDownloadUrl({ full_url: 'http://novac2c.cdn.weixin.qq.com/c2c/x' }),
    /下载地址/)
  assert.throws(() => weixinMediaDownloadUrl({ full_url: 'https://evil.example/c2c/x' }),
    /不受信任|下载地址/)
  assert.throws(() => weixinMediaDownloadUrl({}), /下载地址/)
})

test('decryptWeixinMedia round-trips AES-128-ECB and rejects corrupt ciphertext', () => {
  const plaintext = Buffer.from('蒂西的图片内容 123')
  const ciphertext = encryptBuffer(plaintext)
  assert.deepEqual(decryptWeixinMedia(ciphertext, KEY), plaintext)
  assert.throws(() => decryptWeixinMedia(Buffer.from('short'), KEY),
    error => error instanceof InboundMediaError && error.code === 'media-decryption-failed')
  const tampered = Buffer.from(ciphertext)
  tampered[tampered.length - 1] ^= 1
  assert.throws(() => decryptWeixinMedia(tampered, KEY),
    error => error instanceof InboundMediaError && error.code === 'media-decryption-failed')
})

test('downloadInboundAttachment decrypts an image into a stable inbox file', async () => {
  const dir = temporaryDir()
  const inbox = path.join(dir, '微信收件箱')
  const ciphertext = encryptBuffer(PNG)
  const urls = []
  const fetchImpl = async (url, init) => {
    urls.push(String(url))
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'manual')
    return new Response(ciphertext, {
      status: 200,
      headers: { 'content-length': String(ciphertext.length), 'content-type': 'image/png' },
    })
  }
  try {
    const attachment = {
      kind: 'image',
      media: { encrypt_query_param: 'img-param', aes_key: base64HexKey(), encrypt_type: 1 },
      sizeBytes: ciphertext.length,
    }
    const saved = await downloadInboundAttachment(attachment, {
      inboxDir: inbox,
      messageId: 'msg/1?',
      index: 0,
      fetchImpl,
    })
    assert.equal(saved.kind, 'image')
    assert.equal(saved.mime, 'image/png')
    assert.equal(saved.bytes, PNG.length)
    assert.equal(path.basename(saved.path), 'weixin-msg_1_-1.png')
    assert.equal(saved.path, path.resolve(inbox, 'weixin-msg_1_-1.png'))
    assert.deepEqual(fs.readFileSync(saved.path), PNG)
    assert.equal(urls.length, 1)
    assert.match(urls[0], /^https:\/\/novac2c\.cdn\.weixin\.qq\.com\/c2c\/download\?encrypted_query_param=img-param$/)
    const again = await downloadInboundAttachment(attachment, {
      inboxDir: inbox, messageId: 'msg/1?', index: 0, fetchImpl,
    })
    assert.equal(again.path, saved.path)
    assert.equal(fs.readdirSync(inbox).length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('downloadInboundAttachment detects video, keeps duration, and writes an mp4', async () => {
  const dir = temporaryDir()
  const ciphertext = encryptBuffer(MP4)
  const fetchImpl = async () => new Response(ciphertext, {
    status: 200,
    headers: { 'content-type': 'application/octet-stream' },
  })
  try {
    const saved = await downloadInboundAttachment({
      kind: 'video',
      media: { encrypt_query_param: 'video-param', aes_key: base64HexKey() },
      durationMs: 12345,
    }, {
      inboxDir: path.join(dir, 'inbox'),
      messageId: 'vid-1',
      index: 1,
      fetchImpl,
    })
    assert.equal(saved.kind, 'video')
    assert.equal(saved.mime, 'video/mp4')
    assert.equal(saved.durationMs, 12345)
    assert.match(saved.path, /weixin-vid-1-2\.mp4$/)
    assert.deepEqual(fs.readFileSync(saved.path), MP4)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('downloadInboundAttachment rejects oversized bodies and redirects without writing files', async () => {
  const dir = temporaryDir()
  const inbox = path.join(dir, 'inbox')
  try {
    const tooLarge = async () => new Response(Buffer.alloc(32), {
      status: 200,
      headers: { 'content-length': '32' },
    })
    await assert.rejects(downloadInboundAttachment({
      kind: 'image',
      media: { encrypt_query_param: 'x', aes_key: base64HexKey() },
    }, {
      inboxDir: inbox, messageId: 'big', fetchImpl: tooLarge, maxImageBytes: 16,
    }), error => error instanceof InboundMediaError && error.code === 'media-too-large')
    assert.equal(fs.existsSync(inbox), false)

    const redirect = async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } })
    await assert.rejects(downloadInboundAttachment({
      kind: 'video',
      media: { encrypt_query_param: 'x', aes_key: base64HexKey() },
    }, {
      inboxDir: inbox, messageId: 'redirect', fetchImpl: redirect,
    }), error => error instanceof InboundMediaError && error.code === 'media-redirect-blocked')
    assert.equal(fs.existsSync(inbox), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
