import { randomBytes, randomUUID } from 'node:crypto'

export const WEIXIN_PROTOCOL_VERSION = '2.4.6'
export const ILINK_APP_ID = 'bot'
export const ILINK_APP_CLIENT_VERSION = String((2 << 16) | (4 << 8) | 6)
export const DEFAULT_WEIXIN_MAX_MESSAGE_CHARS = 1800

export class ILinkError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ILinkError'
    this.kind = options.kind ?? 'unknown'
    this.code = options.code
    this.retryable = options.retryable === true
  }
}

function hostAllowed(hostname) {
  const host = hostname.toLowerCase()
  return host === 'weixin.qq.com' || host.endsWith('.weixin.qq.com')
    || host === 'wechat.com' || host.endsWith('.wechat.com')
}

export function normalizeBaseUrl(value) {
  let url
  try {
    url = new URL(String(value))
  } catch {
    throw new Error('tisi_wechat: baseUrl 不是合法网址')
  }
  if (url.protocol !== 'https:') throw new Error('tisi_wechat: baseUrl 必须使用 https')
  if (url.username || url.password) throw new Error('tisi_wechat: baseUrl 不能包含用户名或密码')
  if (url.port && url.port !== '443') throw new Error('tisi_wechat: baseUrl 只能使用默认 https 端口')
  if (!hostAllowed(url.hostname)) throw new Error('tisi_wechat: baseUrl 必须是 weixin.qq.com 或 wechat.com 的子域名')
  if (url.search || url.hash) throw new Error('tisi_wechat: baseUrl 不能包含查询参数或锚点')
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

export function extractWeixinText(message) {
  const items = Array.isArray(message?.item_list) ? message.item_list : []
  for (const item of items) {
    const type = Number(item?.type)
    if (type === 1) {
      const text = item?.text_item?.text
      if (typeof text === 'string' && text.trim() !== '') return text.trim()
    } else if (type === 3) {
      const text = item?.voice_item?.text
      if (typeof text === 'string' && text.trim() !== '') return text.trim()
    }
  }
  return ''
}

export function splitWeixinText(value, maxChars = DEFAULT_WEIXIN_MAX_MESSAGE_CHARS) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  const limit = Math.max(1, Math.min(DEFAULT_WEIXIN_MAX_MESSAGE_CHARS, Math.trunc(maxChars) || 1))
  if (text === '') return []
  if (text.length <= limit) return [text]
  const parts = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + limit)
    if (end < text.length) {
      const previous = text.charCodeAt(end - 1)
      if (previous >= 0xD800 && previous <= 0xDBFF) end -= 1
      const window = text.slice(start, end)
      let breakAt = -1
      for (const ch of ['\n', '。', '！', '？', '；', '，', '!', '?', ';', ',', ' ']) {
        const index = window.lastIndexOf(ch)
        if (index > breakAt) breakAt = index
      }
      if (breakAt + 1 >= Math.floor(limit * 0.5)) end = start + breakAt + 1
    }
    if (end <= start) end = Math.min(text.length, start + limit)
    parts.push(text.slice(start, end))
    start = end
  }
  return parts
}

function timeoutDelay(ms, signal) {
  if (signal === undefined || signal === null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
}

export class ILinkClient {
  constructor(options) {
    if (!options || typeof options.token !== 'string' || options.token.trim() === '') {
      throw new Error('tisi_wechat: 缺少微信机器人 token')
    }
    this.token = options.token.trim()
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? 'https://ilinkai.weixin.qq.com/')
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    if (typeof this.fetchImpl !== 'function') throw new Error('tisi_wechat: 当前环境没有可用的 fetch')
    this.randomBytesImpl = options.randomBytesImpl ?? randomBytes
    this.requestTimeoutMs = options.timeoutMs ?? 15000
    this.pollTimeoutMs = options.pollTimeoutMs ?? 35000
    this.maxMessageChars = Math.min(DEFAULT_WEIXIN_MAX_MESSAGE_CHARS,
      Math.max(1, Math.trunc(options.maxMessageChars ?? DEFAULT_WEIXIN_MAX_MESSAGE_CHARS)))
    this.retryDelaysMs = Array.isArray(options.retryDelaysMs) ? [...options.retryDelaysMs] : [400, 1200]
    this.startRetryDelaysMs = Array.isArray(options.startRetryDelaysMs)
      ? [...options.startRetryDelaysMs] : [250, 1000, 3000]
    this.baseInfo = {
      channel_version: WEIXIN_PROTOCOL_VERSION,
      bot_agent: 'DeepSeekHarness/1.1.0',
    }
  }

  #headers() {
    const uin = String(this.randomBytesImpl(4).readUInt32BE(0))
    return {
      'content-type': 'application/json',
      'AuthorizationType': 'ilink_bot_token',
      'iLink-App-Id': ILINK_APP_ID,
      'iLink-App-ClientVersion': ILINK_APP_CLIENT_VERSION,
      'X-WECHAT-UIN': Buffer.from(uin, 'utf8').toString('base64'),
      'Authorization': `Bearer ${this.token}`,
    }
  }

  async #postJson(pathname, body, timeoutMs, signal) {
    const url = new URL(pathname, this.baseUrl).href
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const combinedSignal = signal === undefined || signal === null
      ? timeoutSignal : AbortSignal.any([timeoutSignal, signal])
    let response
    let raw
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: this.#headers(),
        body: JSON.stringify(body),
        signal: combinedSignal,
      })
      raw = await response.text()
    } catch (error) {
      if (signal?.aborted) throw error
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new ILinkError(`微信接口超时（${pathname}）`, { kind: 'timeout', cause: error })
      }
      throw new ILinkError(`无法连接微信接口（${pathname}）：${error?.message ?? String(error)}`,
        { kind: 'network', retryable: true, cause: error })
    }
    if (!response.ok) {
      throw new ILinkError(`微信接口返回 HTTP ${response.status}（${pathname}）`, { kind: 'http' })
    }
    let json
    try {
      json = JSON.parse(raw)
    } catch (error) {
      throw new ILinkError(`微信接口返回的不是合法 JSON（${pathname}）`, { kind: 'protocol', cause: error })
    }
    if (json === null || typeof json !== 'object' || Array.isArray(json)) {
      throw new ILinkError(`微信接口返回了意外的数据（${pathname}）`, { kind: 'protocol' })
    }
    const ret = Number(json.ret ?? 0)
    const errcode = Number(json.errcode ?? 0)
    if (ret !== 0 || errcode !== 0) {
      const code = errcode !== 0 ? errcode : ret
      const detail = json.errmsg ?? json.err_msg ?? json.message ?? ''
      throw new ILinkError(
        `微信接口拒绝请求（${pathname}，code=${code}）${typeof detail === 'string' && detail ? `：${detail}` : ''}`,
        { kind: code === -14 ? 'auth' : 'business', code },
      )
    }
    return json
  }

  async getUpdates(getUpdatesBuf = '', signal) {
    const buf = typeof getUpdatesBuf === 'string' ? getUpdatesBuf : ''
    try {
      const json = await this.#postJson('ilink/bot/getupdates', {
        get_updates_buf: buf,
        base_info: this.baseInfo,
      }, this.pollTimeoutMs, signal)
      return {
        msgs: Array.isArray(json.msgs) ? json.msgs : [],
        get_updates_buf: typeof json.get_updates_buf === 'string' ? json.get_updates_buf : buf,
      }
    } catch (error) {
      if (error instanceof ILinkError && error.kind === 'timeout') {
        return { msgs: [], get_updates_buf: buf }
      }
      throw error
    }
  }

  async #sendOnce(payload, signal) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.#postJson('ilink/bot/sendmessage', payload, this.requestTimeoutMs, signal)
      } catch (error) {
        if (error instanceof ILinkError && error.retryable && attempt < this.retryDelaysMs.length) {
          await timeoutDelay(this.retryDelaysMs[attempt], signal)
          if (signal?.aborted) throw signal.reason ?? error
          continue
        }
        throw error
      }
    }
  }

  async sendText(options, signal) {
    const toUserId = String(options?.toUserId ?? '')
    if (toUserId === '') throw new Error('tisi_wechat: 缺少收件人')
    const parts = splitWeixinText(options?.text, this.maxMessageChars)
    if (parts.length === 0) throw new Error('tisi_wechat: 要发送的文字为空')
    const sentParts = []
    for (const part of parts) {
      const payload = {
        msg: {
          from_user_id: '',
          to_user_id: toUserId,
          client_id: `tisi-wechat-${randomUUID()}`,
          message_type: 2,
          message_state: 2,
          item_list: [{ type: 1, text_item: { text: part } }],
          ...(typeof options?.contextToken === 'string' && options.contextToken !== ''
            ? { context_token: options.contextToken } : {}),
        },
        base_info: this.baseInfo,
      }
      await this.#sendOnce(payload, signal)
      sentParts.push(part)
      if (typeof options?.onPartSent === 'function') await options.onPartSent(sentParts.length, parts.length)
    }
    return { parts: parts.length, sentParts: sentParts.length }
  }

  async notifyStart(signal) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.#postJson('ilink/bot/msg/notifystart', { base_info: this.baseInfo }, 10000, signal)
      } catch (error) {
        if (error instanceof ILinkError && error.retryable && attempt < this.startRetryDelaysMs.length) {
          await timeoutDelay(this.startRetryDelaysMs[attempt], signal)
          if (signal?.aborted) throw signal.reason ?? error
          continue
        }
        throw error
      }
    }
  }

  notifyStop() {
    return this.#postJson('ilink/bot/msg/notifystop', { base_info: this.baseInfo }, 10000)
  }
}
