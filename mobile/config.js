import path from 'node:path'

function integer(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.trunc(number))) : fallback
}

export function normalizeMobileConfig(raw, { workspaceDir } = {}) {
  const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const workspace = path.resolve(workspaceDir ?? config.workspaceDir ?? process.cwd())
  return {
    enabled: config.enabled === true,
    bindHost: typeof config.bindHost === 'string' && config.bindHost.trim() ? config.bindHost.trim() : '127.0.0.1',
    port: integer(config.port, 0, 0, 65535),
    pairTtlMs: integer(config.pairTtlMs, 300000, 50, 3600000),
    runtimeDir: path.resolve(config.runtimeDir || path.join(workspace, 'runtime')),
    maxUploadBytes: integer(config.maxUploadBytes, 32 * 1024 * 1024, 1, 32 * 1024 * 1024),
    requestTimeoutMs: integer(config.requestTimeoutMs, 190000, 1, 600000),
  }
}
