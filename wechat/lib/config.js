import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeBaseUrl } from './ilink-client.js'
import {
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  DEFAULT_MAX_IMAGE_BYTES,
  DEFAULT_MAX_VIDEO_BYTES,
} from './weixin-media.js'

const DEFAULT_STATE_FILE = fileURLToPath(new URL('../data/state.json', import.meta.url))

function cleanString(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (value === undefined || value === null || value === '' || !Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

export function normalizeConfig(raw) {
  const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const workspaceDir = path.resolve(cleanString(config.workspaceDir) ?? process.cwd())
  return {
    enabled: config.enabled === true,
    botId: cleanString(config.botId) ?? '',
    tokenRef: cleanString(config.tokenRef) ?? '',
    ownerUserId: cleanString(config.ownerUserId) ?? '',
    baseUrl: normalizeBaseUrl(cleanString(config.baseUrl) ?? 'https://ilinkai.weixin.qq.com/'),
    workspaceDir,
    stateFile: path.resolve(cleanString(config.stateFile) ?? DEFAULT_STATE_FILE),
    inboxDir: path.resolve(cleanString(config.inboxDir) ?? path.join(workspaceDir, '微信收件箱')),
    pollTimeoutMs: boundedInt(config.pollTimeoutMs, 35000, 1000, 60000),
    requestTimeoutMs: boundedInt(config.requestTimeoutMs, 15000, 1000, 60000),
    replyTimeoutMs: boundedInt(config.replyTimeoutMs, 180000, 5000, 600000),
    waitSliceMs: boundedInt(config.waitSliceMs, 20000, 1000, 30000),
    idlePollDelayMs: boundedInt(config.idlePollDelayMs, 250, 0, 5000),
    retryBaseMs: boundedInt(config.retryBaseMs, 1000, 10, 60000),
    retryMaxMs: boundedInt(config.retryMaxMs, 30000, 10, 300000),
    maxMessageChars: boundedInt(config.maxMessageChars, 1800, 100, 1800),
    maxImageBytes: boundedInt(config.maxImageBytes, DEFAULT_MAX_IMAGE_BYTES, 1024, 100 * 1024 * 1024),
    maxVideoBytes: boundedInt(config.maxVideoBytes, DEFAULT_MAX_VIDEO_BYTES, 1024, 500 * 1024 * 1024),
    downloadTimeoutMs: boundedInt(config.downloadTimeoutMs, DEFAULT_DOWNLOAD_TIMEOUT_MS, 1000, 600000),
    maxMediaAttempts: boundedInt(config.maxMediaAttempts, 3, 1, 10),
    inputNotice: cleanString(config.inputNotice)
      ?? '这边卡在 DSH 的确认问题上了，我在微信里替你点不了。回桌面看一下？',
    emptyReplyNotice: cleanString(config.emptyReplyNotice)
      ?? '这轮 DSH 没有给出文字回复，可能卡在工具调用或空答复里了。回桌面看一眼？',
  }
}
