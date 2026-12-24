import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT_PATH = path.join(HERE, 'wechat_diary.py')
const RESTART_DELAY_MS = 30000

function text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export function normalizeDiaryConfig(raw = {}, { env = process.env } = {}) {
  const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const localAppData = text(env.LOCALAPPDATA) ?? path.join(os.homedir(), 'AppData', 'Local')
  const dataDir = path.resolve(text(config.dataDir) ?? text(env.TISI_DIARY_DATA_DIR)
    ?? path.join(localAppData, 'Tisi', 'diary'))
  return {
    enabled: config.enabled === true,
    python: text(config.python) ?? text(env.TISI_DIARY_PYTHON) ?? 'python',
    dataDir,
  }
}

export function startDiaryProcess(config, {
  spawnImpl = spawn,
  env = process.env,
  restartDelayMs = RESTART_DELAY_MS,
  log = message => console.error(message),
} = {}) {
  let stopped = false
  let child = null
  let restartTimer = null
  let stderrTail = ''

  function scheduleRestart() {
    if (stopped || restartTimer) return
    restartTimer = setTimeout(() => {
      restartTimer = null
      start()
    }, restartDelayMs)
    restartTimer.unref?.()
  }

  function start() {
    if (stopped) return
    stderrTail = ''
    let next
    try {
      fs.mkdirSync(config.dataDir, { recursive: true })
      next = spawnImpl(config.python, ['-u', SCRIPT_PATH], {
        env: { ...env, TISI_DIARY_DATA_DIR: config.dataDir, PYTHONUTF8: '1' },
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      log(`[tisi-diary] 无法启动 Python（${config.python}）：${error?.message ?? error}`)
      scheduleRestart()
      return
    }
    child = next
    if (typeof next.stderr?.setEncoding === 'function') next.stderr.setEncoding('utf8')
    next.stderr?.on('data', chunk => {
      stderrTail = (stderrTail + chunk).slice(-4000)
    })
    next.on('error', error => {
      log(`[tisi-diary] 无法启动 Python（${config.python}）：${error?.message ?? error}`)
    })
    next.on('close', code => {
      if (child === next) child = null
      if (stopped) return
      if (code) {
        const detail = stderrTail.trim().split(/\r?\n/).at(-1)
        log(`[tisi-diary] 记录器退出（${code}）${detail ? `：${detail}` : ''}`)
      }
      scheduleRestart()
    })
  }

  start()
  return {
    stop() {
      stopped = true
      if (restartTimer) {
        clearTimeout(restartTimer)
        restartTimer = null
      }
      if (child && child.exitCode === null && !child.killed) {
        try {
          child.kill()
        } catch {
          // The process may already be gone between the check and kill().
        }
      }
    },
  }
}

export function apply(ctx, raw = {}) {
  const config = normalizeDiaryConfig(raw)
  if (!config.enabled) return
  ctx.effect(() => {
    const runtime = startDiaryProcess(config)
    return () => runtime.stop()
  }, 'tisi-diary local process')
}
