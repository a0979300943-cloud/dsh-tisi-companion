import fs from 'node:fs'
import path from 'node:path'
import { createDecipheriv } from 'node:crypto'

export const WEIXIN_CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c'
export const DEFAULT_MAX_IMAGE_BYTES = 30 * 1024 * 1024
export const DEFAULT_MAX_VIDEO_BYTES = 250 * 1024 * 1024
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 180000

export class InboundMediaError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'InboundMediaError'
    this.code = options.code ?? 'media-error'
    this.retryable = options.retryable === true
  }
}

function positiveNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : undefined
}

function normalizeMediaRef(media) {
  const result = {}
  if (!media || typeof media !== 'object') return result
  for (const key of ['encrypt_query_param', 'aes_key', 'full_url', 'encrypt_type']) {
    if (media[key] !== undefined && media[key] !== null && String(media[key]) !== '') {
      result[key] = String(media[key])
    }
  }
  return result
}

export function extractWeixinAttachments(message) {
  const items = Array.isArray(message?.item_list) ? message.item_list : []
  const attachments = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const type = Number(item.type)
    if (type === 2 || (item.image_item && typeof item.image_item === 'object')) {
      const image = item.image_item && typeof item.image_item === 'object' ? item.image_item : {}
      const attachment = {
        kind: 'image',
        media: normalizeMediaRef(image.media),
      }
      if (typeof image.aeskey === 'string' && image.aeskey.trim() !== '') {
        attachment.aeskey = image.aeskey.trim()
      }
      const size = positiveNumber(image.hd_size) ?? positiveNumber(image.mid_size)
      if (size !== undefined) attachment.sizeBytes = size
      attachments.push(attachment)
    } else if (type === 5 || (item.video_item && typeof item.video_item === 'object')) {
      const video = item.video_item && typeof item.video_item === 'object' ? item.video_item : {}
      const attachment = {
        kind: 'video',
        media: normalizeMediaRef(video.media),
      }
      const duration = positiveNumber(video.play_length)
      if (duration !== undefined) attachment.durationMs = duration
      const size = positiveNumber(video.video_size)
      if (size !== undefined) attachment.sizeBytes = size
      attachments.push(attachment)
    }
  }
  return attachments
}

function decodeKey(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const value = raw.trim()
  if (/^[0-9a-fA-F]{32}$/.test(value)) return Buffer.from(value, 'hex')
  const decoded = Buffer.from(value, 'base64')
  if (decoded.length === 16) return decoded
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString('ascii'))) {
    return Buffer.from(decoded.toString('ascii'), 'hex')
  }
  throw new InboundMediaError('媒体密钥格式不受支持', { code: 'invalid-media-key' })
}

export function parseMediaKey(attachment) {
  if (!attachment || typeof attachment !== 'object') return null
  if (typeof attachment.aeskey === 'string' && attachment.aeskey.trim() !== '') {
    return decodeKey(attachment.aeskey)
  }
  if (typeof attachment.media?.aes_key === 'string' && attachment.media.aes_key.trim() !== '') {
    return decodeKey(attachment.media.aes_key)
  }
  return null
}

export function weixinMediaDownloadUrl(media) {
  if (!media || typeof media !== 'object') {
    throw new InboundMediaError('媒体下载地址缺失', { code: 'media-url-invalid' })
  }
  if (typeof media.encrypt_query_param === 'string' && media.encrypt_query_param !== '') {
    return `${WEIXIN_CDN_BASE_URL}/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}`
  }
  const raw = typeof media.full_url === 'string' ? media.full_url : ''
  if (raw.trim() === '') {
    throw new InboundMediaError('媒体下载地址缺失', { code: 'media-url-invalid' })
  }
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new InboundMediaError('媒体下载地址不合法', { code: 'media-url-invalid' })
  }
  if (url.protocol !== 'https:') {
    throw new InboundMediaError('媒体下载地址必须使用 https', { code: 'media-url-invalid' })
  }
  if (url.username || url.password) {
    throw new InboundMediaError('媒体下载地址不能包含用户名或密码', { code: 'media-url-invalid' })
  }
  if (url.port && url.port !== '443') {
    throw new InboundMediaError('媒体下载地址只能使用默认 https 端口', { code: 'media-url-invalid' })
  }
  if (url.hostname.toLowerCase() !== 'novac2c.cdn.weixin.qq.com') {
    throw new InboundMediaError('媒体下载地址不受信任：主机不在允许范围内', { code: 'media-url-invalid' })
  }
  if (!url.pathname.startsWith('/c2c/')) {
    throw new InboundMediaError('媒体下载地址不受信任：路径不在允许范围内', { code: 'media-url-invalid' })
  }
  url.hash = ''
  return url.href
}

export function decryptWeixinMedia(ciphertext, key) {
  const data = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext ?? [])
  if (!Buffer.isBuffer(key) || key.length !== 16 || data.length === 0 || data.length % 16 !== 0) {
    throw new InboundMediaError('媒体解密失败：密文或密钥长度不正确', { code: 'media-decryption-failed' })
  }
  try {
    const decipher = createDecipheriv('aes-128-ecb', key, null)
    return Buffer.concat([decipher.update(data), decipher.final()])
  } catch (error) {
    throw new InboundMediaError('媒体解密失败：密文无法解密', { code: 'media-decryption-failed', cause: error })
  }
}

function sniffMediaType(bytes, kind) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { extension: 'png', mime: 'image/png' }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { extension: 'jpg', mime: 'image/jpeg' }
  }
  if (bytes.length >= 6) {
    const gif = bytes.subarray(0, 6).toString('ascii')
    if (gif === 'GIF87a' || gif === 'GIF89a') return { extension: 'gif', mime: 'image/gif' }
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF') {
    const form = bytes.subarray(8, 12).toString('ascii')
    if (form === 'WEBP') return { extension: 'webp', mime: 'image/webp' }
    if (form === 'AVI ') return { extension: 'avi', mime: 'video/x-msvideo' }
  }
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('ascii')
    if (brand === 'qt  ') return { extension: 'mov', mime: 'video/quicktime' }
    return { extension: 'mp4', mime: 'video/mp4' }
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { extension: 'webm', mime: 'video/webm' }
  }
  if (bytes.length >= 3 && bytes.subarray(0, 3).toString('ascii') === 'FLV') {
    return { extension: 'flv', mime: 'video/x-flv' }
  }
  if (bytes.length >= 188 && bytes[0] === 0x47 && bytes[188] === 0x47) {
    return { extension: 'ts', mime: 'video/mp2t' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xd0) {
    return { extension: 'jpg', mime: 'image/jpeg' }
  }
  return kind === 'video'
    ? { extension: 'mp4', mime: 'video/mp4' }
    : { extension: 'bin', mime: 'application/octet-stream' }
}

async function readResponseLimited(response, maxBytes) {
  if (response.status >= 300 && response.status < 400) {
    throw new InboundMediaError('媒体下载被重定向，已拒绝', { code: 'media-redirect-blocked' })
  }
  if (!response.ok) {
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500
    throw new InboundMediaError(`媒体下载失败（HTTP ${response.status}）`, {
      code: 'media-http-error',
      retryable,
    })
  }
  const lengthHeader = response.headers?.get?.('content-length')
  if (lengthHeader !== null && lengthHeader !== undefined && /^\d+$/.test(String(lengthHeader).trim())) {
    if (Number(lengthHeader) > maxBytes) {
      throw new InboundMediaError('媒体文件超过大小上限，未下载', { code: 'media-too-large' })
    }
  }
  const reader = response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null
  if (!reader) {
    const whole = Buffer.from(await response.arrayBuffer())
    if (whole.length > maxBytes) {
      throw new InboundMediaError('媒体文件超过大小上限，未下载', { code: 'media-too-large' })
    }
    return whole
  }
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const chunk = Buffer.from(value)
    total += chunk.length
    if (total > maxBytes) {
      try {
        await reader.cancel()
      } catch {
        // Best-effort cancellation. The size error below is the useful result.
      }
      throw new InboundMediaError('媒体文件超过大小上限，未下载', { code: 'media-too-large' })
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function safeMessageId(value) {
  const cleaned = String(value ?? 'media').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64)
  return cleaned === '' ? 'media' : cleaned
}

export async function downloadInboundAttachment(attachment, options) {
  if (!attachment || (attachment.kind !== 'image' && attachment.kind !== 'video')) {
    throw new InboundMediaError('不支持的媒体类型', { code: 'media-kind-invalid' })
  }
  if (!options || typeof options.inboxDir !== 'string' || options.inboxDir.trim() === '') {
    throw new Error('downloadInboundAttachment 需要 inboxDir')
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('当前环境没有可用的 fetch')
  const kind = attachment.kind
  const maxBytes = kind === 'video'
    ? (options.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES)
    : (options.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES)
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS
  const url = weixinMediaDownloadUrl(attachment.media)
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const externalSignal = options.signal
  const onExternalAbort = () => controller.abort()
  if (externalSignal?.aborted) controller.abort()
  else externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
  try {
    let response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: '*/*' },
        signal: controller.signal,
      })
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new InboundMediaError('媒体下载已取消', { code: 'media-aborted', retryable: true, cause: error })
      }
      if (timedOut) {
        throw new InboundMediaError('媒体下载超时', { code: 'media-timeout', retryable: true, cause: error })
      }
      throw new InboundMediaError(`媒体下载失败：${error?.message ?? error}`, {
        code: 'media-network-error',
        retryable: true,
        cause: error,
      })
    }
    let ciphertext
    try {
      ciphertext = await readResponseLimited(response, maxBytes)
    } catch (error) {
      if (error instanceof InboundMediaError) throw error
      if (externalSignal?.aborted) {
        throw new InboundMediaError('媒体下载已取消', { code: 'media-aborted', retryable: true, cause: error })
      }
      if (timedOut) {
        throw new InboundMediaError('媒体下载超时', { code: 'media-timeout', retryable: true, cause: error })
      }
      throw new InboundMediaError('读取媒体内容失败', { code: 'media-network-error', retryable: true, cause: error })
    }
    const key = parseMediaKey(attachment)
    const bytes = key ? decryptWeixinMedia(ciphertext, key) : ciphertext
    if (bytes.length === 0) {
      throw new InboundMediaError('媒体内容为空', { code: 'media-empty' })
    }
    const type = sniffMediaType(bytes, kind)
    const index = Number.isSafeInteger(options.index) && options.index >= 0 ? options.index : 0
    const filename = `weixin-${safeMessageId(options.messageId)}-${index + 1}.${type.extension}`
    const inboxDir = path.resolve(options.inboxDir)
    fs.mkdirSync(inboxDir, { recursive: true })
    const filePath = path.join(inboxDir, filename)
    const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.writeFileSync(temporary, bytes)
      fs.renameSync(temporary, filePath)
    } finally {
      try {
        fs.rmSync(temporary, { force: true })
      } catch {
        // Best-effort cleanup of a failed temporary write.
      }
    }
    const saved = {
      kind,
      path: filePath,
      mime: type.mime,
      bytes: bytes.length,
    }
    if (Number.isFinite(attachment.durationMs)) saved.durationMs = attachment.durationMs
    return saved
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener?.('abort', onExternalAbort)
  }
}
