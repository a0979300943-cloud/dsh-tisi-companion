import { spawn } from 'node:child_process'

export function abortError(toolName, what) {
  const error = new Error(`${toolName}: ${what}已取消`)
  error.name = 'AbortError'
  return error
}

export function runNativeHelper({ helperPath, toolName, kind, args, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(toolName, kind))
      return
    }

    let child
    try {
      child = spawn(helperPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      reject(new Error(`${toolName}: 无法启动${kind}助手：${error.message}`))
      return
    }

    let stdout = ''
    let stderr = ''
    let finished = false
    let aborted = false
    let onAbort

    const cleanup = () => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
    }

    if (signal) {
      onAbort = () => {
        aborted = true
        try {
          child.kill()
        } catch {
          // The process may already have exited.
        }
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 524288) stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 131072) stderr += chunk
    })
    child.on('error', (error) => {
      if (finished) return
      finished = true
      cleanup()
      reject(new Error(`${toolName}: 无法启动${kind}助手：${error.message}`))
    })
    child.on('close', (code, exitSignal) => {
      if (finished) return
      finished = true
      cleanup()

      if (aborted) {
        reject(abortError(toolName, kind))
        return
      }

      let data = null
      const lines = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      if (lines.length > 0) {
        try {
          data = JSON.parse(lines[lines.length - 1])
        } catch {
          data = null
        }
      }

      if (code !== 0 || !data || data.ok !== true) {
        const detail =
          (data && typeof data.error === 'string' && data.error) ||
          stderr.trim().split(/\r?\n/)[0] ||
          (exitSignal ? `${kind}助手被信号 ${exitSignal} 结束` : `${kind}助手退出码 ${code}`)
        reject(new Error(`${toolName}: ${detail}`))
        return
      }
      resolve(data)
    })
  })
}
