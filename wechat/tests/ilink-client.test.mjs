import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ILinkClient,
  ILinkError,
  extractWeixinText,
  normalizeBaseUrl,
  splitWeixinText,
} from '../lib/ilink-client.js'

function reply(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => typeof data === 'string' ? data : JSON.stringify(data),
  }
}

test('base URL accepts only official HTTPS WeChat hosts', () => {
  assert.equal(normalizeBaseUrl('https://ilinkai.weixin.qq.com'), 'https://ilinkai.weixin.qq.com/')
  assert.equal(normalizeBaseUrl('https://ilinkai.weixin.qq.com/'), 'https://ilinkai.weixin.qq.com/')
  assert.throws(() => normalizeBaseUrl('http://ilinkai.weixin.qq.com/'), /https/)
  assert.throws(() => normalizeBaseUrl('https://user:pass@ilinkai.weixin.qq.com/'), /用户名或密码/)
  assert.throws(() => normalizeBaseUrl('https://eweixin.qq.com/'), /weixin\.qq\.com/)
  assert.throws(() => normalizeBaseUrl('https://ilinkai.weixin.qq.com:444/'), /默认 https 端口/)
})

test('long text is split at natural boundaries without losing characters', () => {
  assert.deepEqual(splitWeixinText('', 100), [])
  assert.deepEqual(splitWeixinText('你好', 100), ['你好'])
  assert.deepEqual(splitWeixinText('aaaaaaaaaa\nbbbbbbbbbb', 15), ['aaaaaaaaaa\n', 'bbbbbbbbbb'])
  const text = '第一句话。第二句话，第三句话！'.repeat(80)
  const parts = splitWeixinText(text, 60)
  assert.ok(parts.length > 1)
  assert.ok(parts.every(part => part.length <= 60))
  assert.equal(parts.join(''), text)
  const emoji = '😀'.repeat(40)
  const emojiParts = splitWeixinText(emoji, 15)
  assert.equal(emojiParts.join(''), emoji)
  assert.ok(emojiParts.every(part => part.length <= 15 && !/^[\uDC00-\uDFFF]/.test(part)))
})

test('inbound text extraction accepts text and transcribed voice only', () => {
  assert.equal(extractWeixinText({ item_list: [{ type: 1, text_item: { text: ' 你好 ' } }] }), '你好')
  assert.equal(extractWeixinText({ item_list: [{ type: 3, voice_item: { text: '语音转文字' } }] }), '语音转文字')
  assert.equal(extractWeixinText({ item_list: [{ type: 2, image_item: { url: 'x' } }] }), '')
  assert.equal(extractWeixinText({ item_list: [{ type: 1, text_item: { text: '   ' } }] }), '')
})

test('getUpdates sends the documented iLink request and preserves the cursor', async () => {
  const calls = []
  const client = new ILinkClient({
    token: 'test-token',
    pollTimeoutMs: 1000,
    timeoutMs: 1000,
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return reply({ ret: 0, errcode: 0, msgs: [{ message_id: '1' }], get_updates_buf: 'next-buf' })
    },
  })
  const result = await client.getUpdates('old-buf')
  assert.deepEqual(result, { msgs: [{ message_id: '1' }], get_updates_buf: 'next-buf' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://ilinkai.weixin.qq.com/ilink/bot/getupdates')
  const headers = new Headers(calls[0].init.headers)
  assert.equal(headers.get('authorization'), 'Bearer test-token')
  assert.equal(headers.get('authorizationtype'), 'ilink_bot_token')
  assert.equal(headers.get('ilink-app-id'), 'bot')
  assert.match(headers.get('ilink-app-clientversion'), /^\d+$/)
  assert.match(headers.get('x-wechat-uin'), /^[A-Za-z0-9+/]+=*$/)
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.get_updates_buf, 'old-buf')
  assert.equal(body.base_info.channel_version, '2.4.6')
})

test('getUpdates timeout is an empty poll, while ret=-14 is an auth error', async () => {
  const timeoutClient = new ILinkClient({
    token: 't',
    fetchImpl: async () => {
      const error = new Error('timed out')
      error.name = 'TimeoutError'
      throw error
    },
  })
  assert.deepEqual(await timeoutClient.getUpdates('keep-me'), { msgs: [], get_updates_buf: 'keep-me' })
  const authClient = new ILinkClient({
    token: 't',
    fetchImpl: async () => reply({ ret: -14, errmsg: 'expired' }),
  })
  await assert.rejects(authClient.getUpdates(''),
    error => error instanceof ILinkError && error.kind === 'auth' && error.code === -14)
})

test('sendText retries only network failures with the same client_id', async () => {
  const bodies = []
  let calls = 0
  const client = new ILinkClient({
    token: 't',
    retryDelaysMs: [0, 0],
    fetchImpl: async (url, init) => {
      calls += 1
      bodies.push(JSON.parse(init.body))
      if (calls <= 2) throw new Error('socket reset')
      return reply({ ret: 0 })
    },
  })
  const result = await client.sendText({ toUserId: 'owner', text: '你好', contextToken: 'ctx' })
  assert.deepEqual(result, { parts: 1, sentParts: 1 })
  assert.equal(calls, 3)
  assert.equal(new Set(bodies.map(body => body.msg.client_id)).size, 1)
  assert.match(bodies[0].msg.client_id, /^tisi-wechat-/)
  assert.equal(bodies[0].msg.to_user_id, 'owner')
  assert.equal(bodies[0].msg.context_token, 'ctx')
  assert.deepEqual(bodies[0].msg.item_list, [{ type: 1, text_item: { text: '你好' } }])
  assert.equal(bodies[0].msg.message_type, 2)
  assert.equal(bodies[0].msg.message_state, 2)
})

test('sendText splits long output with fresh ids and reports each part', async () => {
  const bodies = []
  const progress = []
  const client = new ILinkClient({
    token: 't',
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body))
      return reply({ ret: 0 })
    },
  })
  const text = `${'长'.repeat(1800)}${'短'.repeat(10)}`
  const result = await client.sendText({
    toUserId: 'owner',
    text,
    onPartSent: async (sent, total) => progress.push([sent, total]),
  })
  assert.equal(result.parts, 2)
  assert.equal(bodies.length, 2)
  assert.notEqual(bodies[0].msg.client_id, bodies[1].msg.client_id)
  assert.equal(bodies.map(body => body.msg.item_list[0].text_item.text).join(''), text)
  assert.deepEqual(progress, [[1, 2], [2, 2]])
})

test('sendText does not retry business rejections or HTTP errors', async () => {
  let calls = 0
  const rejected = new ILinkClient({
    token: 't',
    fetchImpl: async () => {
      calls += 1
      return reply({ ret: -1, errmsg: 'no' })
    },
  })
  await assert.rejects(rejected.sendText({ toUserId: 'o', text: 'x' }),
    error => error instanceof ILinkError && error.kind === 'business')
  assert.equal(calls, 1)
  calls = 0
  const httpFailure = new ILinkClient({
    token: 't',
    fetchImpl: async () => {
      calls += 1
      return reply('bad gateway', 502)
    },
  })
  await assert.rejects(httpFailure.sendText({ toUserId: 'o', text: 'x' }),
    error => error instanceof ILinkError && error.kind === 'http')
  assert.equal(calls, 1)
})

test('notifyStart and notifyStop use the documented endpoints', async () => {
  const urls = []
  const client = new ILinkClient({
    token: 't',
    fetchImpl: async (url, init) => {
      urls.push(url)
      assert.equal(JSON.parse(init.body).base_info.channel_version, '2.4.6')
      return reply({ ret: 0 })
    },
  })
  await client.notifyStart()
  await client.notifyStop()
  assert.deepEqual(urls, [
    'https://ilinkai.weixin.qq.com/ilink/bot/msg/notifystart',
    'https://ilinkai.weixin.qq.com/ilink/bot/msg/notifystop',
  ])
})
