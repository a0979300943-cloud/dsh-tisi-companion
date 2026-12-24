import fs from 'node:fs'
import path from 'node:path'
import { MAX_UNKNOWN_ITEM_TYPES } from './share.js'

export const MAX_SEEN_IDS = 2000

export function emptyState() {
  return {
    version: 1,
    getUpdatesBuf: '',
    seenMessageIds: [],
    users: {},
    queue: [],
    mediaStats: { downloaded: 0, failed: 0 },
    unknownItemTypes: [],
  }
}

function normalizeAttachment(attachment) {
  if (!attachment || typeof attachment !== 'object') return null
  if (attachment.kind !== 'image' && attachment.kind !== 'video') return null
  const result = { kind: attachment.kind }
  const media = {}
  if (attachment.media && typeof attachment.media === 'object') {
    for (const key of ['encrypt_query_param', 'aes_key', 'full_url', 'encrypt_type']) {
      if (attachment.media[key] !== undefined && attachment.media[key] !== null
        && String(attachment.media[key]) !== '') {
        media[key] = String(attachment.media[key])
      }
    }
  }
  result.media = media
  for (const key of ['aeskey', 'path', 'mime', 'downloadedAt', 'downloadError']) {
    if (typeof attachment[key] === 'string' && attachment[key] !== '') result[key] = attachment[key]
  }
  for (const key of ['sizeBytes', 'durationMs', 'bytes']) {
    if (Number.isFinite(attachment[key]) && attachment[key] >= 0) result[key] = attachment[key]
  }
  if (Number.isSafeInteger(attachment.attempts) && attachment.attempts >= 0) result.attempts = attachment.attempts
  return result
}

function normalizeQueueItem(item) {
  if (!item || typeof item !== 'object') return null
  if (typeof item.id !== 'string' || typeof item.fromUserId !== 'string' || typeof item.text !== 'string') return null
  const status = ['queued', 'active', 'answered'].includes(item.status) ? item.status : 'queued'
  const parts = Array.isArray(item.parts) ? item.parts.filter(part => typeof part === 'string') : []
  return {
    id: item.id,
    requestId: typeof item.requestId === 'string' ? item.requestId : '',
    fromUserId: item.fromUserId,
    text: item.text,
    contextToken: typeof item.contextToken === 'string' ? item.contextToken : null,
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
    status,
    sessionId: typeof item.sessionId === 'string' ? item.sessionId : null,
    beforeSeq: Number.isSafeInteger(item.beforeSeq) ? item.beforeSeq : null,
    reply: typeof item.reply === 'string' ? item.reply : '',
    parts,
    sentParts: Number.isSafeInteger(item.sentParts) && item.sentParts >= 0 ? item.sentParts : 0,
    attempts: Number.isSafeInteger(item.attempts) && item.attempts >= 0 ? item.attempts : 0,
    nextAttemptAt: Number.isFinite(item.nextAttemptAt) ? item.nextAttemptAt : 0,
    lastError: typeof item.lastError === 'string' ? item.lastError : null,
    attachments: Array.isArray(item.attachments)
      ? item.attachments.map(normalizeAttachment).filter(Boolean) : [],
  }
}

export function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 1) {
    throw new Error('state.json 的格式或版本不受支持')
  }
  const state = emptyState()
  if (typeof raw.getUpdatesBuf === 'string') state.getUpdatesBuf = raw.getUpdatesBuf
  if (Array.isArray(raw.seenMessageIds)) {
    state.seenMessageIds = [...new Set(raw.seenMessageIds.map(value => String(value)))].slice(-MAX_SEEN_IDS)
  }
  if (raw.users && typeof raw.users === 'object' && !Array.isArray(raw.users)) {
    for (const [userId, record] of Object.entries(raw.users)) {
      if (!record || typeof record !== 'object') continue
      state.users[userId] = {
        sessionId: typeof record.sessionId === 'string' ? record.sessionId : null,
        lastSeq: Number.isSafeInteger(record.lastSeq) ? record.lastSeq : null,
        contextToken: typeof record.contextToken === 'string' ? record.contextToken : null,
      }
    }
  }
  if (Array.isArray(raw.queue)) {
    state.queue = raw.queue.map(normalizeQueueItem).filter(Boolean)
  }
  if (raw.mediaStats && typeof raw.mediaStats === 'object' && !Array.isArray(raw.mediaStats)) {
    for (const key of ['downloaded', 'failed']) {
      const count = raw.mediaStats[key]
      state.mediaStats[key] = Number.isSafeInteger(count) && count >= 0 ? count : 0
    }
  }
  if (Array.isArray(raw.unknownItemTypes)) {
    for (const record of raw.unknownItemTypes) {
      if (!record || (record.type !== 'unknown'
        && !(Number.isSafeInteger(record.type) && record.type >= 0))) continue
      if (!Number.isSafeInteger(record.count) || record.count < 1) continue
      if (typeof record.lastSeenAt !== 'string' || !Number.isFinite(Date.parse(record.lastSeenAt))) continue
      state.unknownItemTypes.push({
        type: record.type,
        count: record.count,
        lastSeenAt: new Date(record.lastSeenAt).toISOString(),
      })
      if (state.unknownItemTypes.length > MAX_UNKNOWN_ITEM_TYPES) state.unknownItemTypes.shift()
    }
  }
  return state
}

export class StateStore {
  constructor(filePath) {
    this.filePath = filePath
    this.warning = null
  }

  load() {
    let text
    try {
      text = fs.readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.warning = null
        return emptyState()
      }
      throw error
    }
    try {
      const state = normalizeState(JSON.parse(text))
      this.warning = null
      return state
    } catch (error) {
      const backup = `${this.filePath}.corrupt-${Date.now()}`
      try {
        fs.renameSync(this.filePath, backup)
        this.warning = `状态文件损坏，已备份到 ${backup}：${error.message}`
      } catch (renameError) {
        this.warning = `状态文件损坏，且备份失败：${renameError.message}`
      }
      return emptyState()
    }
  }

  save(state) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.writeFileSync(temporary, JSON.stringify(state, null, 2), 'utf8')
      fs.renameSync(temporary, this.filePath)
    } finally {
      try {
        fs.rmSync(temporary, { force: true })
      } catch {
        // Best-effort cleanup of a failed temporary write.
      }
    }
  }
}
