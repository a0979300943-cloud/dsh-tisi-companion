import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { abortError, runNativeHelper } from './native-helper.js'

const HELPER_PATH = fileURLToPath(new URL('../bin/TisiVision.exe', import.meta.url))
const CAPTURE_DIR = fileURLToPath(new URL('../captures/', import.meta.url))
const TOOL_NAME = 'tisi_vision'
const ACTIONS = ['capture', 'windows']

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description:
        'capture 把此刻屏幕保存成 PNG；windows 列出当前可见的顶层窗口（按前后顺序，含 hwnd、标题、进程和位置）。',
    },
    window: {
      type: 'integer',
      description:
        '仅 capture 使用：要截图的窗口句柄 hwnd（从 action="windows" 获得）。与 region 互斥；窗口须可见且未最小化。',
    },
    region: {
      type: 'object',
      additionalProperties: false,
      required: ['x', 'y', 'width', 'height'],
      description: '仅 capture 使用：要截取的桌面区域，物理像素；与 window 互斥。',
      properties: {
        x: { type: 'integer', description: '区域左上角 X（虚拟桌面物理像素）。' },
        y: { type: 'integer', description: '区域左上角 Y（虚拟桌面物理像素）。' },
        width: { type: 'integer', description: '区域宽度（像素），必须大于 0。' },
        height: { type: 'integer', description: '区域高度（像素），必须大于 0。' },
      },
    },
  },
}

function fail(message) {
  throw new Error(`${TOOL_NAME}: ${message}`)
}

function present(value) {
  return value !== undefined && value !== null
}

function desktopInt(value, name) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(`参数 ${name} 必须是整数`)
  if (value < -2147483648 || value > 2147483647) fail(`参数 ${name} 超出可用的坐标范围`)
  return value
}

function normalizeRegion(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('参数 region 必须是对象')
  const allowed = new Set(['x', 'y', 'width', 'height'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) fail(`参数 region 不接受字段 ${key}`)
  }
  for (const key of allowed) {
    if (!present(raw[key])) fail(`region 缺少字段 ${key}`)
  }
  const x = desktopInt(raw.x, 'region.x')
  const y = desktopInt(raw.y, 'region.y')
  const width = desktopInt(raw.width, 'region.width')
  const height = desktopInt(raw.height, 'region.height')
  if (width <= 0 || height <= 0) fail('region.width 和 region.height 必须大于 0')
  return { x, y, width, height }
}

function normalize(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('参数必须是一个对象')
  const action = raw.action
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    fail(`action 必须是 ${ACTIONS.join('、')} 之一`)
  }

  if (action === 'windows') {
    for (const key of Object.keys(raw)) {
      if (key !== 'action') fail(`action="windows" 不接受参数 ${key}`)
    }
    return { action }
  }

  for (const key of Object.keys(raw)) {
    if (!['action', 'window', 'region'].includes(key)) fail(`action="capture" 不接受参数 ${key}`)
  }
  const hasWindow = present(raw.window)
  const hasRegion = present(raw.region)
  if (hasWindow && hasRegion) fail('window 和 region 不能同时提供')

  if (hasWindow) {
    const hwnd = raw.window
    if (typeof hwnd !== 'number' || !Number.isSafeInteger(hwnd) || hwnd <= 0) {
      fail('参数 window 必须是正的窗口句柄整数（来自 action="windows"）')
    }
    return { action, window: hwnd }
  }
  if (hasRegion) return { action, region: normalizeRegion(raw.region) }
  return { action }
}

function pad(value, width = 2) {
  return String(value).padStart(width, '0')
}

function capturePath() {
  const now = new Date()
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`
  return path.join(CAPTURE_DIR, `screen-${stamp}-${randomBytes(3).toString('hex')}.png`)
}

function helperArgs(args) {
  if (args.action === 'windows') return ['windows']
  const output = capturePath()
  if (args.window !== undefined) return ['capture', output, 'window', String(args.window)]
  if (args.region !== undefined) {
    const r = args.region
    return ['capture', output, String(r.x), String(r.y), String(r.width), String(r.height)]
  }
  return ['capture', output]
}

async function perform(args, signal) {
  if (signal?.aborted) throw abortError(TOOL_NAME, '视觉操作')
  if (args.action === 'capture') await mkdir(CAPTURE_DIR, { recursive: true })
  return runNativeHelper({
    helperPath: HELPER_PATH,
    toolName: TOOL_NAME,
    kind: '视觉',
    args: helperArgs(args),
    signal,
  })
}

let tail = Promise.resolve()

function enqueue(task) {
  const run = tail.then(task, task)
  tail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

const DESCRIPTION = [
  '蒂西的眼睛：查看这台 Windows 电脑的桌面。',
  'action="windows" 按 Z 顺序列出当前可见的顶层窗口（hwnd、标题、进程、pid、物理像素位置、是否最小化）；',
  'action="capture" 把此刻屏幕保存成 PNG 并返回 path、宽高和实际截取区域：不传 window/region 截整个虚拟桌面；传 window（来自 windows 的 hwnd）截该窗口；传 region {x,y,width,height} 截指定区域。',
  '截图只返回本地 PNG 路径，不会把像素直接塞进结果；要真正看图或读文字，接着调用 read_image 读取返回的 path（需要当前模型支持图像输入）。',
  'window 截图是从屏幕裁剪的：窗口被别的窗口遮挡时会把上层窗口一起截进去，最小化窗口会报错。坐标是物理像素，先 windows 或 tisi_mouse screen 确认范围。截图只观察，不会点击。',
].join('')

export function createTisiVisionTool() {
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
    timeoutMs: 30000,
    isConcurrencySafe() {
      return false
    },
    async execute(rawArgs, exec) {
      const args = normalize(rawArgs)
      return enqueue(() => perform(args, exec?.signal))
    },
  }
}
