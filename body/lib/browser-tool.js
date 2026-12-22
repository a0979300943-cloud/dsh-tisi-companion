import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { abortError } from './native-helper.js'

const TOOL_NAME = 'tisi_browser'
const ACTIONS = ['open', 'snapshot', 'click', 'fill', 'press', 'screenshot', 'close']
const DEFAULT_PROFILE_DIR = fileURLToPath(new URL('../browser-profile/', import.meta.url))
const DEFAULT_CAPTURE_DIR = fileURLToPath(new URL('../captures/', import.meta.url))
const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

const KEYS = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9 },
  Escape: { code: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', vk: 8 },
  Delete: { code: 'Delete', vk: 46 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
  PageUp: { code: 'PageUp', vk: 33 },
  PageDown: { code: 'PageDown', vk: 34 },
}

const KEY_ALIASES = {
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  esc: 'Escape',
  escape: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  up: 'ArrowUp',
  arrowup: 'ArrowUp',
  down: 'ArrowDown',
  arrowdown: 'ArrowDown',
  left: 'ArrowLeft',
  arrowleft: 'ArrowLeft',
  right: 'ArrowRight',
  arrowright: 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
}

function killProfileProcesses(profileDir) {
  // On Windows, the PID returned by spawn() is often only a launcher stub.
  // The real headless browser (and its crashpad/GPU children) are separate
  // processes, so find just the processes whose command line names this
  // plugin's dedicated profile. Never kill every browser on the machine.
  if (process.platform !== 'win32') return
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$target = $env:TISI_BROWSER_PROFILE_KILL',
    "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" |",
    'Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($target, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } |',
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
  ].join('\n')
  try {
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, TISI_BROWSER_PROFILE_KILL: profileDir },
      stdio: 'ignore',
      windowsHide: true,
      timeout: 8000,
    })
  } catch {
    // The caller still has the child-PID taskkill fallback.
  }
}

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description:
        'open 打开网址；snapshot 读取当前页文字和可交互元素（带 ref）；click 点击 ref；fill 清空并填写输入框；press 按键盘键；screenshot 保存 PNG；close 关闭独立浏览器。',
    },
    url: {
      type: 'string',
      description: '仅 open 使用：网址。没写协议时自动补 https://；支持 http、https、file、about、data。',
    },
    ref: {
      type: 'string',
      description: '仅 click / fill 使用：最近一次 snapshot 返回的元素编号，例如 "e3"。页面变化后要重新 snapshot。',
    },
    text: {
      type: 'string',
      description: '仅 fill 使用：要填入的文本，最多 5000 字符；空字符串表示清空。',
    },
    key: {
      type: 'string',
      description: '仅 press 使用：Enter、Tab、Escape、Backspace、Delete、ArrowUp/Down/Left/Right、Home、End、PageUp、PageDown。',
    },
    max_text: {
      type: 'integer',
      description: '仅 snapshot 使用：页面正文最多返回多少字符，500–20000，默认 8000。',
    },
    max_elements: {
      type: 'integer',
      description: '仅 snapshot 使用：最多返回多少个可交互元素，1–200，默认 80。',
    },
  },
}

function fail(message) {
  throw new Error(`${TOOL_NAME}: ${message}`)
}

function present(value) {
  return value !== undefined && value !== null
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function onlyKeys(raw, allowed, action) {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) fail(`action="${action}" 不接受参数 ${key}`)
  }
}

function boundedInteger(raw, key, minimum, maximum, fallback) {
  if (!present(raw[key])) return fallback
  const value = raw[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(`参数 ${key} 必须是整数`)
  if (value < minimum || value > maximum) fail(`参数 ${key} 必须在 ${minimum}–${maximum} 之间`)
  return value
}

function normalizeRef(raw) {
  if (typeof raw.ref !== 'string' || !/^e[1-9]\d*$/.test(raw.ref)) {
    fail('参数 ref 必须是最近一次 snapshot 返回的元素编号，例如 "e3"')
  }
  return raw.ref
}

function normalizeUrl(raw) {
  if (typeof raw.url !== 'string') fail('action="open" 需要字符串参数 url')
  let value = raw.url.trim()
  if (value.length === 0) fail('参数 url 不能为空')
  if (value.length > 100000) fail('参数 url 太长（最多 100000 字符）')
  if (value.includes('\0')) fail('参数 url 不能包含空字符')
  const explicitScheme = value.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)
  const explicitUrlScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value) || /^(about|data|file):/i.test(value)
  if (!explicitUrlScheme) {
    if (explicitScheme && !/^\d+(?:[/?#]|$)/.test(value.slice(explicitScheme[0].length))) {
      fail(`不支持的网址协议 ${explicitScheme[1].toLowerCase()}:（支持 http、https、file、about、data）`)
    }
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(?=[/?#]|$)/i.test(value)
    value = value.startsWith('//') ? 'https:' + value : (local ? 'http://' : 'https://') + value
  }
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    fail('参数 url 不是有效网址')
  }
  if (!['http:', 'https:', 'file:', 'about:', 'data:'].includes(parsed.protocol)) {
    fail(`不支持的网址协议 ${parsed.protocol}（支持 http、https、file、about、data）`)
  }
  return parsed.href
}

function normalizeKey(raw) {
  if (typeof raw.key !== 'string') fail('action="press" 需要字符串参数 key')
  const key = KEY_ALIASES[raw.key.trim().toLowerCase()]
  if (!key) fail(`不支持的 key "${raw.key}"；可用：${Object.keys(KEYS).join('、')}`)
  return key
}

function normalize(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('参数必须是一个对象')
  const action = raw.action
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    fail(`action 必须是 ${ACTIONS.join('、')} 之一`)
  }

  if (action === 'open') {
    onlyKeys(raw, ['action', 'url'], action)
    return { action, url: normalizeUrl(raw) }
  }
  if (action === 'snapshot') {
    onlyKeys(raw, ['action', 'max_text', 'max_elements'], action)
    return {
      action,
      maxText: boundedInteger(raw, 'max_text', 500, 20000, 8000),
      maxElements: boundedInteger(raw, 'max_elements', 1, 200, 80),
    }
  }
  if (action === 'click') {
    onlyKeys(raw, ['action', 'ref'], action)
    return { action, ref: normalizeRef(raw) }
  }
  if (action === 'fill') {
    onlyKeys(raw, ['action', 'ref', 'text'], action)
    if (typeof raw.text !== 'string') fail('action="fill" 需要字符串参数 text（清空请传空字符串）')
    if (raw.text.length > 5000) fail('参数 text 最多 5000 字符')
    if (raw.text.includes('\0')) fail('参数 text 不能包含空字符')
    return { action, ref: normalizeRef(raw), text: raw.text }
  }
  if (action === 'press') {
    onlyKeys(raw, ['action', 'key'], action)
    return { action, key: normalizeKey(raw) }
  }
  onlyKeys(raw, ['action'], action)
  return { action }
}

function findExecutable(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.TISI_BROWSER_EXE,
    ...BROWSER_CANDIDATES,
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error('找不到 Microsoft Edge 或 Google Chrome，无法启动独立浏览器')
}

function normalizeWsData(data) {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  return String(data)
}

class CdpConnection {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.closed = false
    this.onClose = null
    ws.addEventListener('message', (event) => this.handleMessage(event.data))
    ws.addEventListener('close', () => this.handleClosed())
    ws.addEventListener('error', () => {})
  }

  handleMessage(data) {
    let message
    try {
      message = JSON.parse(normalizeWsData(data))
    } catch {
      return
    }
    if (present(message.id)) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) {
        const error = message.error
        const suffix = error.data ? `（${error.data}）` : ''
        pending.reject(new Error(`${pending.method} 失败：${error.message || 'CDP 错误'}${suffix}`))
      } else {
        pending.resolve(message.result || {})
      }
    }
  }

  handleClosed() {
    if (this.closed) return
    this.closed = true
    const error = new Error('浏览器连接已关闭')
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
    if (this.onClose) this.onClose()
  }

  async close() {
    if (this.closed) return
    try {
      this.ws.close()
    } catch {
      // The socket may already be closed.
    }
    this.handleClosed()
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 25000) {
    if (this.closed) return Promise.reject(new Error('浏览器连接已关闭'))
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const message = { id, method, params }
      if (sessionId) message.sessionId = sessionId
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`浏览器响应超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, method, timer })
      try {
        this.ws.send(JSON.stringify(message))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }
}

function connectWebSocket(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let ws
    try {
      ws = new WebSocket(url)
    } catch (error) {
      reject(new Error(`无法创建浏览器调试连接：${error.message}`))
      return
    }
    let settled = false
    const fail = (message) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws.close()
      } catch {
        // Ignore.
      }
      reject(new Error(message))
    }
    const timer = setTimeout(() => fail('连接浏览器调试端口超时'), timeoutMs)
    ws.addEventListener(
      'open',
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(new CdpConnection(ws))
      },
      { once: true },
    )
    ws.addEventListener('error', () => fail('无法连接到浏览器调试端口'), { once: true })
  })
}

async function readActivePort(profileDir) {
  const text = await readFile(path.join(profileDir, 'DevToolsActivePort'), 'utf8')
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const port = Number.parseInt(lines[0] || '', 10)
  const wsPath = lines[1]
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !wsPath || !wsPath.startsWith('/')) {
    throw new Error('DevToolsActivePort 文件内容无效')
  }
  return `ws://127.0.0.1:${port}${wsPath}`
}

function timestampForFile(now = new Date()) {
  const pad = (value, width = 2) => String(value).padStart(width, '0')
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`
  )
}

function pngDimensions(buffer) {
  const signature = '89504e470d0a1a0a'
  if (buffer.length < 24 || buffer.subarray(0, 8).toString('hex') !== signature) {
    throw new Error('浏览器截图不是有效的 PNG')
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

function pageSnapshot(maxText, maxElements) {
  const oldMarks = document.querySelectorAll('[data-tisi-ref]')
  for (const old of oldMarks) old.removeAttribute('data-tisi-ref')

  const selector = [
    'a[href]',
    'button',
    'input',
    'textarea',
    'select',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="combobox"]',
    '[role="menuitem"]',
    '[role="tab"]',
    '[role="option"]',
    '[contenteditable="true"]',
    '[onclick]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',')

  const cleanup = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  const uniqueText = (parts, maximum) => {
    const output = []
    for (const part of parts) {
      const text = cleanup(part)
      if (text && !output.includes(text)) output.push(text)
    }
    let text = output.join(' / ')
    if (text.length > maximum) text = text.slice(0, maximum) + '…'
    return text
  }

  const labelOf = (el, tag) => {
    const parts = []
    const ariaLabel = el.getAttribute('aria-label')
    if (ariaLabel) parts.push(ariaLabel)
    const labelledBy = el.getAttribute('aria-labelledby')
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const node = document.getElementById(id)
        if (node) parts.push(node.innerText || node.textContent)
      }
    }
    if (el.labels && el.labels.length) {
      for (const label of el.labels) parts.push(label.innerText || label.textContent)
    }
    const placeholder = el.getAttribute('placeholder')
    if (placeholder) parts.push(placeholder)
    const title = el.getAttribute('title')
    if (title) parts.push(title)
    if (tag === 'input' && ['button', 'submit', 'reset'].includes((el.type || '').toLowerCase())) {
      parts.push(el.value)
    }
    if (tag === 'img') parts.push(el.alt)
    if (el.innerText || el.textContent) parts.push(el.innerText || el.textContent)
    return uniqueText(parts, 140)
  }

  const roleOf = (el, tag) => {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit.toLowerCase()
    if (tag === 'a') return 'link'
    if (tag === 'button' || tag === 'summary') return 'button'
    if (tag === 'select') return 'select'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (['button', 'submit', 'reset'].includes(type)) return 'button'
      if (['checkbox', 'radio'].includes(type)) return type
      return 'textbox'
    }
    if (el.isContentEditable) return 'textbox'
    return tag
  }

  const isVisible = (el) => {
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
    if (el.closest('[hidden]')) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  const elements = []
  let total = 0
  for (const el of document.querySelectorAll(selector)) {
    if (!(el instanceof Element)) continue
    const tag = el.tagName.toLowerCase()
    if (tag === 'input' && (el.type || '').toLowerCase() === 'hidden') continue
    if (!isVisible(el)) continue
    total++
    if (elements.length >= maxElements) continue
    const ref = 'e' + (elements.length + 1)
    el.setAttribute('data-tisi-ref', ref)
    const type = tag === 'input' ? (el.type || 'text').toLowerCase() : undefined
    const item = { ref, tag, role: roleOf(el, tag), name: labelOf(el, tag) }
    if (type) item.type = type
    if (tag === 'a' && el.href) {
      item.href = el.href.length > 300 ? el.href.slice(0, 300) + '…' : el.href
    }
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) item.checked = Boolean(el.checked)
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') item.disabled = true
    const expanded = el.getAttribute('aria-expanded')
    if (expanded === 'true' || expanded === 'false') item.expanded = expanded === 'true'
    const selected = el.getAttribute('aria-selected')
    if (selected === 'true' || selected === 'false') item.selected = selected === 'true'
    elements.push(item)
  }

  let rawText = document.body ? document.body.innerText : ''
  rawText = rawText
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const textTruncated = rawText.length > maxText
  const text = textTruncated ? rawText.slice(0, maxText) : rawText
  return {
    url: location.href,
    title: document.title,
    text,
    text_truncated: textTruncated,
    elements,
    total_elements: total,
    elements_truncated: total > elements.length,
  }
}

export class BrowserSession {
  constructor(options = {}) {
    this.profileDir = path.resolve(options.profileDir || DEFAULT_PROFILE_DIR)
    this.capturesDir = path.resolve(options.capturesDir || DEFAULT_CAPTURE_DIR)
    this.executablePath = options.executablePath || null
    this.connection = null
    this.targetId = null
    this.sessionId = null
    this.child = null
    this.browserPath = null
  }

  async tryReconnect() {
    try {
      const url = await readActivePort(this.profileDir)
      const connection = await connectWebSocket(url, 1500)
      try {
        await connection.send('Browser.getVersion', {}, undefined, 3000)
        return connection
      } catch {
        await connection.close()
        return null
      }
    } catch {
      return null
    }
  }

  async launch() {
    const executable = findExecutable(this.executablePath)
    await mkdir(this.profileDir, { recursive: true })
    let lastError = null
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.launchOnce(executable)
      } catch (error) {
        lastError = error
        // Edge 有时在 Browser.close 之后还要过半秒才释放 profile 锁，表现为退出码 21。
        if (!/提前退出（退出码 21）/.test(String(error && error.message)) || attempt === 2) throw error
        await sleep(400 * (attempt + 1))
      }
    }
    throw lastError
  }

  async launchOnce(executable) {
    await rm(path.join(this.profileDir, 'DevToolsActivePort'), { force: true }).catch(() => {})
    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${this.profileDir}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-gpu',
      '--no-crashpad',
      '--disable-crash-reporter',
      '--disable-breakpad',
      '--disable-features=msEdgeSidebarV2,msEdgeCollections,Translate',
      '--window-size=1280,960',
      '--lang=zh-CN',
      'about:blank',
    ]
    let child
    try {
      child = spawn(executable, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch (error) {
      throw new Error(`无法启动独立浏览器：${error.message}`)
    }
    let spawnError = null
    child.once('error', (error) => {
      spawnError = error
    })
    child.unref()

    const deadline = Date.now() + 20000
    let wsUrl = null
    while (Date.now() < deadline) {
      if (spawnError) throw new Error(`无法启动独立浏览器：${spawnError.message}`)
      // Edge on Windows often uses a short-lived launcher process: the
      // launcher exits 0 while the real browser continues running. Only a
      // non-zero exit is an early failure; for exit 0 keep waiting for the
      // real browser to publish its DevToolsActivePort.
      if (child.exitCode !== null && child.exitCode !== 0) {
        throw new Error(`独立浏览器提前退出（退出码 ${child.exitCode}）`)
      }
      try {
        wsUrl = await readActivePort(this.profileDir)
        break
      } catch {
        await sleep(120)
      }
    }
    if (!wsUrl) {
      try {
        child.kill()
      } catch {
        // Ignore.
      }
      throw new Error('独立浏览器启动超时（20 秒）')
    }
    let connection
    try {
      connection = await connectWebSocket(wsUrl, 5000)
      await connection.send('Browser.getVersion', {}, undefined, 5000)
    } catch (error) {
      try {
        child.kill()
      } catch {
        // Ignore.
      }
      throw new Error(`无法连接独立浏览器：${error.message}`)
    }
    this.child = child
    this.browserPath = executable
    return connection
  }

  async ensureBrowser() {
    if (this.connection && !this.connection.closed) return
    this.connection = null
    this.sessionId = null
    this.targetId = null
    let connection = await this.tryReconnect()
    if (!connection) connection = await this.launch()
    this.connection = connection
    connection.onClose = () => {
      if (this.connection === connection) {
        this.connection = null
        this.sessionId = null
        this.targetId = null
      }
    }
  }

  async attachPage(targetId) {
    const result = await this.connection.send('Target.attachToTarget', { targetId, flatten: true })
    this.sessionId = result.sessionId
    this.targetId = targetId
    await this.connection.send('Page.enable', {}, this.sessionId).catch(() => {})
    await this.connection.send('Runtime.enable', {}, this.sessionId).catch(() => {})
  }

  async ensurePage() {
    await this.ensureBrowser()
    const response = await this.connection.send('Target.getTargets')
    const pages = (response.targetInfos || []).filter((target) => target.type === 'page')
    if (this.targetId && pages.some((target) => target.targetId === this.targetId)) {
      if (!this.sessionId) await this.attachPage(this.targetId)
      return
    }
    let page = pages.find((target) => target.url && target.url !== 'about:blank') || pages[0]
    if (!page) {
      const created = await this.connection.send('Target.createTarget', { url: 'about:blank' })
      page = { targetId: created.targetId }
    }
    await this.attachPage(page.targetId)
  }

  async evaluate(expression, timeoutMs = 25000) {
    const response = await this.connection.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true, userGesture: true },
      this.sessionId,
      timeoutMs,
    )
    if (response.exceptionDetails) {
      const details = response.exceptionDetails
      const description =
        (details.exception && details.exception.description) || details.text || '页面脚本执行失败'
      throw new Error(description)
    }
    return response.result ? response.result.value : undefined
  }

  async pageTargetIds() {
    const response = await this.connection.send('Target.getTargets')
    return (response.targetInfos || []).filter((target) => target.type === 'page').map((target) => target.targetId)
  }

  async currentPageInfo() {
    try {
      return await this.evaluate('({ url: location.href, title: document.title })')
    } catch {
      return {}
    }
  }

  async waitForSettled(timeoutMs = 8000) {
    await sleep(120)
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const state = await this.evaluate('document.readyState')
        if (state === 'complete') {
          await sleep(80)
          return true
        }
      } catch {
        // Navigation can temporarily destroy the JavaScript execution context.
      }
      await sleep(100)
    }
    return false
  }

  async open(url) {
    await this.ensurePage()
    const result = await this.connection.send(
      'Page.navigate',
      { url },
      this.sessionId,
      30000,
    )
    if (result.errorText) throw new Error(`打开网页失败：${result.errorText}`)
    const loaded = await this.waitForSettled(20000)
    const info = await this.currentPageInfo()
    return {
      ok: true,
      action: 'open',
      url: info.url || url,
      title: info.title || '',
      loaded,
      mode: 'headless',
    }
  }

  async snapshot(maxText, maxElements) {
    await this.ensurePage()
    const expression = `(${pageSnapshot.toString()})(${Number(maxText)}, ${Number(maxElements)})`
    const value = await this.evaluate(expression)
    if (!value || typeof value !== 'object') throw new Error('页面没有返回有效的快照')
    return { ok: true, action: 'snapshot', ...value }
  }

  async click(ref) {
    await this.ensurePage()
    const before = await this.pageTargetIds()
    const selector = `[data-tisi-ref="${ref}"]`
    const expression = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { error: '找不到元素 ${ref}，页面可能已变化，请重新调用 action="snapshot"' };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      const disabled = Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
        disabled,
        vw: window.innerWidth,
        vh: window.innerHeight
      };
    })()`
    const point = await this.evaluate(expression)
    if (!point || point.error) throw new Error((point && point.error) || '找不到要点击的元素')
    if (point.disabled) throw new Error('该元素处于禁用状态，不能点击')
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) ||
        point.x < 0 || point.y < 0 || point.x > point.vw || point.y > point.vh) {
      throw new Error('元素不在可见视口内，无法点击；请重新 snapshot')
    }

    await this.connection.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: point.x, y: point.y },
      this.sessionId,
    )
    await this.connection.send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 },
      this.sessionId,
    )
    await this.connection.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 },
      this.sessionId,
    )
    await sleep(120)

    const after = await this.pageTargetIds()
    const newTarget = after.find((targetId) => targetId !== this.targetId && !before.includes(targetId))
    if (newTarget) {
      await this.attachPage(newTarget)
      await this.waitForSettled(15000)
    } else if (after.includes(this.targetId)) {
      await this.waitForSettled(8000)
    }
    const info = await this.currentPageInfo()
    return { ok: true, action: 'click', ref, url: info.url || '', title: info.title || '' }
  }

  async fill(ref, text) {
    await this.ensurePage()
    const selector = `[data-tisi-ref="${ref}"]`
    const expression = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { error: '找不到元素 ${ref}，页面可能已变化，请重新调用 action="snapshot"' };
      if (el.disabled) return { error: '该输入框处于禁用状态，不能填写' };
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      const blocked = ['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color', 'hidden'];
      const editable = (tag === 'input' && !blocked.includes(type)) || tag === 'textarea' || el.isContentEditable;
      if (!editable) return { error: '该元素不是可填写的输入框或文本区域' };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.focus();
      let selected = false;
      try {
        if (typeof el.select === 'function') {
          el.select();
          selected = true;
        }
      } catch (_) {}
      if (!selected && el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        selected = true;
      }
      return { focused: document.activeElement === el, selected };
    })()`
    const focus = await this.evaluate(expression)
    if (!focus || focus.error) throw new Error((focus && focus.error) || '无法聚焦该输入框')
    if (!focus.focused) throw new Error('无法把焦点放到该输入框')
    if (!focus.selected) throw new Error('无法选中该输入框中的已有文本')

    if (text.length > 0) {
      await this.connection.send('Input.insertText', { text }, this.sessionId)
    } else {
      await this.connection.send(
        'Input.dispatchKeyEvent',
        {
          type: 'rawKeyDown',
          key: 'Backspace',
          code: 'Backspace',
          windowsVirtualKeyCode: 8,
          nativeVirtualKeyCode: 8,
        },
        this.sessionId,
      )
      await this.connection.send(
        'Input.dispatchKeyEvent',
        {
          type: 'keyUp',
          key: 'Backspace',
          code: 'Backspace',
          windowsVirtualKeyCode: 8,
          nativeVirtualKeyCode: 8,
        },
        this.sessionId,
      )
    }
    await sleep(80)
    return { ok: true, action: 'fill', ref, text_length: text.length }
  }

  async press(key) {
    await this.ensurePage()
    const definition = KEYS[key]
    if (!definition) throw new Error(`不支持的按键 ${key}`)
    const down = {
      type: definition.text ? 'keyDown' : 'rawKeyDown',
      key,
      code: definition.code,
      windowsVirtualKeyCode: definition.vk,
      nativeVirtualKeyCode: definition.vk,
    }
    if (definition.text) {
      down.text = definition.text
      down.unmodifiedText = definition.text
    }
    await this.connection.send('Input.dispatchKeyEvent', down, this.sessionId)
    await this.connection.send(
      'Input.dispatchKeyEvent',
      {
        type: 'keyUp',
        key,
        code: definition.code,
        windowsVirtualKeyCode: definition.vk,
        nativeVirtualKeyCode: definition.vk,
      },
      this.sessionId,
    )
    const after = await this.pageTargetIds()
    if (!after.includes(this.targetId)) {
      await this.ensurePage()
    }
    await this.waitForSettled(8000)
    const info = await this.currentPageInfo()
    return { ok: true, action: 'press', key, url: info.url || '', title: info.title || '' }
  }

  async screenshot() {
    await this.ensurePage()
    const response = await this.connection.send(
      'Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false },
      this.sessionId,
      30000,
    )
    if (!response.data) throw new Error('浏览器没有返回截图数据')
    const buffer = Buffer.from(response.data, 'base64')
    const dimensions = pngDimensions(buffer)
    await mkdir(this.capturesDir, { recursive: true })
    const filename = `browser-${timestampForFile()}-${randomBytes(3).toString('hex')}.png`
    const output = path.join(this.capturesDir, filename)
    await writeFile(output, buffer)
    const info = await this.currentPageInfo()
    return {
      ok: true,
      action: 'screenshot',
      path: output,
      bytes: buffer.length,
      width: dimensions.width,
      height: dimensions.height,
      url: info.url || '',
      title: info.title || '',
    }
  }

  async close() {
    let connection = this.connection && !this.connection.closed ? this.connection : null
    if (!connection) {
      connection = await this.tryReconnect()
      if (!connection) {
        this.disconnect()
        return { ok: true, action: 'close', closed: false, note: '独立浏览器当前没有运行' }
      }
    }
    const child = this.child
    try {
      await connection.send('Browser.close', {}, undefined, 5000)
    } catch {
      // The browser can close the socket before acknowledging the command.
    }
    try {
      await connection.close()
    } catch {
      // Ignore.
    }
    this.disconnect()
    const lockfile = path.join(this.profileDir, 'lockfile')
    // Measured: Edge/Chrome takes ~5–10 s after Browser.close to release its
    // profile lock. Reopening sooner exits with code 21. Wait for the lock to
    // disappear even when this instance reconnected and has no child handle.
    const deadline = Date.now() + 12000
    while (existsSync(lockfile) && Date.now() < deadline) await sleep(150)
    if (existsSync(lockfile)) {
      // Fallback when the graceful shutdown is stuck. taskkill on the
      // launcher PID alone is not enough: the real browser process has a
      // different PID, so also stop only the processes tied to this profile.
      if (child) {
        try {
          spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 5000,
          })
        } catch {
          try {
            child.kill()
          } catch {
            // Ignore.
          }
        }
      }
      killProfileProcesses(this.profileDir)
      const forceDeadline = Date.now() + 5000
      while (existsSync(lockfile) && Date.now() < forceDeadline) await sleep(150)
      if (existsSync(lockfile)) await rm(lockfile, { force: true }).catch(() => {})
    }
    await rm(path.join(this.profileDir, 'DevToolsActivePort'), { force: true }).catch(() => {})
    this.child = null
    return { ok: true, action: 'close', closed: true }
  }

  disconnect() {
    const connection = this.connection
    this.connection = null
    this.sessionId = null
    this.targetId = null
    if (connection) connection.close()
  }
}

const DESCRIPTION = [
  '蒂西的独立浏览器：本插件自己的无头 Edge/Chromium + 独立 profile，用 CDP 在后台看网页、点击、填表，不碰对方的鼠标、标签页或登录态。',
  'action="open" 打开网址（首次会按需启动无头浏览器）；action="snapshot" 返回页面正文和可交互元素（button、link、输入框等，带 ref）；',
  'action="click" 点击 ref（用浏览器内的真实鼠标事件）；action="fill" 清空并填写输入框；action="press" 按键（Enter/Tab/Escape 等）；action="screenshot" 保存 PNG（再用 read_image 看）；action="close" 关闭这个独立浏览器。',
  'snapshot 的 ref 在页面变化或重新 snapshot 后会变，操作前先看最新快照。网页会话存在插件自己的 browser-profile 目录；浏览器是 headless，只对网页生效，不适合文件对话框或系统弹窗。',
].join('')

export function createTisiBrowserTool(options = {}) {
  const session = new BrowserSession(options)
  let tail = Promise.resolve()

  function enqueue(task) {
    const run = tail.then(task, task)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function checkAborted(signal) {
    if (signal && signal.aborted) throw abortError(TOOL_NAME, '浏览器操作')
  }

  return {
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    timeoutMs: 60000,
    isConcurrencySafe() {
      return false
    },
    async execute(rawArgs, exec) {
      const args = normalize(rawArgs)
      const signal = exec && exec.signal
      try {
        return await enqueue(async () => {
          checkAborted(signal)
          let result
          if (args.action === 'open') result = await session.open(args.url)
          else if (args.action === 'snapshot') result = await session.snapshot(args.maxText, args.maxElements)
          else if (args.action === 'click') result = await session.click(args.ref)
          else if (args.action === 'fill') result = await session.fill(args.ref, args.text)
          else if (args.action === 'press') result = await session.press(args.key)
          else if (args.action === 'screenshot') result = await session.screenshot()
          else result = await session.close()
          checkAborted(signal)
          return result
        })
      } catch (error) {
        if (error && error.name === 'AbortError') throw error
        const message = error && error.message ? error.message : String(error)
        if (message.startsWith(`${TOOL_NAME}: `)) throw error
        throw new Error(`${TOOL_NAME}: ${message}`)
      }
    },
    dispose() {
      session.disconnect()
    },
  }
}
