import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { normalizePetConfig } from './config.js'

function text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function pathCandidates(env) {
  if (process.platform !== 'win32') return []
  const directories = (text(env.PATH) ?? text(env.Path) ?? '').split(path.delimiter).filter(Boolean)
  const result = []
  for (const name of ['pythonw.exe', 'python.exe']) {
    for (const directory of directories) {
      const candidate = path.join(directory, name)
      if (!result.includes(candidate)) result.push(candidate)
    }
  }
  return result
}

function probePySide(python) {
  const result = spawnSync(python, ['-c', 'import PySide6'], {
    timeout: 6000,
    windowsHide: true,
    stdio: 'ignore',
  })
  return !result.error && result.status === 0
}

export function describeLaunch(raw = {}, { defaultAppDir, env = process.env } = {}) {
  const settings = normalizePetConfig(raw, { env })
  const entry = path.join(defaultAppDir, 'app', 'main.py')
  return {
    ...settings,
    appDir: defaultAppDir,
    entry,
    args: ['-B', entry],
    childEnv: {
      ...env,
      TISI_PET_DATA_DIR: settings.dataDir,
      TISI_CHAT_ENDPOINT: settings.endpointFile,
      TISI_PET_IPC: 'TisiBody_v1',
    },
  }
}

export function findPython(raw = {}, {
  env = process.env,
  exists = fs.existsSync,
  probe = probePySide,
} = {}) {
  const configured = normalizePetConfig(raw, { env }).python
  const candidates = configured
    ? [path.resolve(configured)]
    : pathCandidates(env)
  const seen = new Set()
  for (const candidate of candidates) {
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (exists(candidate) && probe(candidate)) return candidate
  }
  return null
}

export function launchPet(raw = {}, {
  defaultAppDir,
  env = process.env,
  spawn: spawnImpl = spawn,
  exists = fs.existsSync,
  findPython: findPythonImpl = findPython,
  log = console,
} = {}) {
  const target = describeLaunch(raw, { defaultAppDir, env })
  if (!exists(target.entry)) {
    log.error(`[tisi-pet] 找不到桌宠入口：${target.entry}`)
    return null
  }
  const python = findPythonImpl(raw, { env, exists })
  if (!python) {
    const configured = target.python ? `指定的 ${target.python} ` : ''
    log.error(`[tisi-pet] 没有找到可导入 PySide6 的 Python（${configured}PATH 中没有可用解释器）。请安装依赖或用 python 配置指定解释器。`)
    return null
  }

  let child
  try {
    child = spawnImpl(python, target.args, {
      cwd: target.appDir,
      env: target.childEnv,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
  } catch (error) {
    log.error(`[tisi-pet] 桌宠没有启动：${error.message}`)
    return null
  }

  child.on('error', error => log.error(`[tisi-pet] 桌宠没有启动：${error.message}`))
  child.once('spawn', () => log.info(`[tisi-pet] 已启动桌宠进程（pid ${child.pid}）。`))
  child.unref()
  return child
}

export { normalizePetConfig }
