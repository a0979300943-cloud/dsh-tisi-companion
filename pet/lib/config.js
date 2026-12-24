import os from 'node:os'
import path from 'node:path'

function text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (value === undefined || value === null || value === '' || !Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

export function normalizePetConfig(raw = {}, { env = process.env } = {}) {
  const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const localAppData = text(env.LOCALAPPDATA) ?? path.join(os.homedir(), 'AppData', 'Local')
  const dataDir = path.resolve(text(config.dataDir) ?? text(env.TISI_PET_DATA_DIR)
    ?? path.join(localAppData, 'Tisi', 'pet'))
  return {
    enabled: config.enabled !== false,
    python: text(config.python) ?? text(env.TISI_PET_PYTHON),
    dataDir,
    endpointFile: path.join(dataDir, 'runtime', 'chat.json'),
    sessionFile: path.join(dataDir, 'chat-session.json'),
    workspaceDir: text(config.workspaceDir) ?? text(env.TISI_PET_WORKSPACE),
    preset: text(config.preset) ?? 'tisi-community',
    maxChars: boundedInt(config.maxChars, 2000, 1, 8000),
    requestTimeoutMs: boundedInt(config.requestTimeoutMs, 190000, 5000, 600000),
    replyTimeoutMs: boundedInt(config.replyTimeoutMs, 180000, 5000, 600000),
    waitSliceMs: boundedInt(config.waitSliceMs, 10000, 50, 30000),
    interactionTimeoutMs: boundedInt(config.interactionTimeoutMs, 18000, 100, 60000),
  }
}
