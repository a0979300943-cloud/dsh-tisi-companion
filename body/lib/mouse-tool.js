import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HELPER_PATH = fileURLToPath(new URL('../bin/TisiMouse.exe', import.meta.url))
const ACTIONS = ['move', 'click', 'drag', 'scroll', 'position', 'screen', 'release']
const BUTTONS = ['left', 'right', 'middle']
const MODIFIER_NAMES = ['ctrl', 'alt', 'shift', 'win']

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description:
        '要做的鼠标动作。move 移动；click 点击；drag 按住并拖动；scroll 滚轮；position 读取光标；screen 读取屏幕范围；release 紧急松开所有鼠标键和修饰键。',
    },
    x: {
      type: 'integer',
      description: '目标 X 坐标（虚拟桌面的物理像素）。click/scroll 可省略；move 必填。',
    },
    y: {
      type: 'integer',
      description: '目标 Y 坐标（虚拟桌面的物理像素）。click/scroll 可省略；move 必填。',
    },
    from_x: {
      type: 'integer',
      description: '拖动起点 X（物理像素）。省略时从当前光标位置开始；from_x 与 from_y 必须一起给出。',
    },
    from_y: {
      type: 'integer',
      description: '拖动起点 Y（物理像素）。省略时从当前光标位置开始；from_x 与 from_y 必须一起给出。',
    },
    to_x: {
      type: 'integer',
      description: '拖动终点 X（物理像素），drag 必填。',
    },
    to_y: {
      type: 'integer',
      description: '拖动终点 Y（物理像素），drag 必填。',
    },
    button: {
      type: 'string',
      enum: BUTTONS,
      description: '鼠标按键：left（左键，默认）、right（右键）或 middle（中键）。',
    },
    count: {
      type: 'integer',
      description: '点击次数，1–5，默认 1；2 即双击。仅 click 使用。',
    },
    interval_ms: {
      type: 'integer',
      description: '多次点击之间的间隔毫秒数，0–2000，默认 80。仅 click 使用。',
    },
    duration_ms: {
      type: 'integer',
      description: '移动或拖动的持续时间毫秒数：move 为 0–10000（默认 0），drag 为 0–10000（默认 500）。',
    },
    hold_ms: {
      type: 'integer',
      description: '拖动到达终点后、松开按键前停顿的毫秒数，0–2000，默认 80。仅 drag 使用。',
    },
    modifiers: {
      type: 'array',
      items: { type: 'string', enum: MODIFIER_NAMES },
      description: '按住配合的修饰键数组，如 ["ctrl"] 或 ["ctrl","shift"]；可选。click 和 drag 支持。',
    },
    delta_x: {
      type: 'integer',
      description: '横向滚轮格数，-50–50，正值向右，负值向左，默认 0。仅 scroll 使用。',
    },
    delta_y: {
      type: 'integer',
      description: '纵向滚轮格数，-50–50，正值向上滚动，负值向下滚动，默认 0。仅 scroll 使用。',
    },
  },
}

const ACTION_FIELDS = {
  move: new Set(['action', 'x', 'y', 'duration_ms']),
  click: new Set(['action', 'x', 'y', 'button', 'count', 'interval_ms', 'modifiers']),
  drag: new Set([
    'action',
    'from_x',
    'from_y',
    'to_x',
    'to_y',
    'button',
    'duration_ms',
    'hold_ms',
    'modifiers',
  ]),
  scroll: new Set(['action', 'x', 'y', 'delta_x', 'delta_y']),
  position: new Set(['action']),
  screen: new Set(['action']),
  release: new Set(['action']),
}

function fail(message) {
  throw new Error(`tisi_mouse: ${message}`)
}

function isPresent(value) {
  return value !== undefined && value !== null
}

function integer(args, name, min, max, fallback) {
  const value = args[name]
  if (!isPresent(value)) {
    if (fallback === undefined) fail(`缺少参数 ${name}`)
    return fallback
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) fail(`参数 ${name} 必须是整数`)
  if (value < min || value > max) fail(`参数 ${name} 必须在 ${min} 到 ${max} 之间`)
  return value
}

function coordinateByValue(value, name) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(`参数 ${name} 必须是整数`)
  if (value < -2147483648 || value > 2147483647) fail(`参数 ${name} 超出可用的坐标范围`)
  return value
}

function pointPair(args, xName, yName, required) {
  const hasX = isPresent(args[xName])
  const hasY = isPresent(args[yName])
  if (!required && !hasX && !hasY) return null
  if (hasX !== hasY) fail(`参数 ${xName} 和 ${yName} 必须同时提供，或同时省略`)
  if (!required && !hasX) return null
  return [coordinateByValue(args[xName], xName), coordinateByValue(args[yName], yName)]
}

function choice(args, name, choices, fallback) {
  const value = args[name]
  if (!isPresent(value)) return fallback
  if (typeof value !== 'string' || !choices.includes(value)) {
    fail(`参数 ${name} 必须是 ${choices.join('、')} 之一`)
  }
  return value
}

function modifiers(args) {
  const value = args.modifiers
  if (!isPresent(value)) return []
  if (!Array.isArray(value)) fail('参数 modifiers 必须是数组')
  const result = []
  for (const item of value) {
    if (typeof item !== 'string' || !MODIFIER_NAMES.includes(item)) {
      fail(`modifiers 只能包含 ${MODIFIER_NAMES.join('、')}`)
    }
    if (!result.includes(item)) result.push(item)
  }
  return result
}

function normalize(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('参数必须是一个对象')
  const action = raw.action
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    fail(`action 必须是 ${ACTIONS.join('、')} 之一`)
  }

  const allowed = ACTION_FIELDS[action]
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) fail(`action="${action}" 不接受参数 ${key}`)
  }

  switch (action) {
    case 'move': {
      const point = pointPair(raw, 'x', 'y', true)
      return {
        action,
        x: point[0],
        y: point[1],
        duration_ms: integer(raw, 'duration_ms', 0, 10000, 0),
      }
    }
    case 'click': {
      const point = pointPair(raw, 'x', 'y', false)
      return {
        action,
        x: point ? point[0] : null,
        y: point ? point[1] : null,
        button: choice(raw, 'button', BUTTONS, 'left'),
        count: integer(raw, 'count', 1, 5, 1),
        interval_ms: integer(raw, 'interval_ms', 0, 2000, 80),
        modifiers: modifiers(raw),
      }
    }
    case 'drag': {
      const from = pointPair(raw, 'from_x', 'from_y', false)
      if (!isPresent(raw.to_x) || !isPresent(raw.to_y)) fail('drag 必须同时提供 to_x 和 to_y')
      return {
        action,
        from: from,
        to_x: coordinateByValue(raw.to_x, 'to_x'),
        to_y: coordinateByValue(raw.to_y, 'to_y'),
        button: choice(raw, 'button', BUTTONS, 'left'),
        duration_ms: integer(raw, 'duration_ms', 0, 10000, 500),
        hold_ms: integer(raw, 'hold_ms', 0, 2000, 80),
        modifiers: modifiers(raw),
      }
    }
    case 'scroll': {
      const point = pointPair(raw, 'x', 'y', false)
      const deltaX = integer(raw, 'delta_x', -50, 50, 0)
      const deltaY = integer(raw, 'delta_y', -50, 50, 0)
      if (deltaX === 0 && deltaY === 0) fail('scroll 需要非零的 delta_x 或 delta_y')
      return {
        action,
        x: point ? point[0] : null,
        y: point ? point[1] : null,
        delta_x: deltaX,
        delta_y: deltaY,
      }
    }
    default:
      return { action }
  }
}

function toHelperArgs(args) {
  const mods = args.modifiers && args.modifiers.length > 0 ? args.modifiers.join(',') : '-'
  switch (args.action) {
    case 'move':
      return ['move', String(args.x), String(args.y), String(args.duration_ms)]
    case 'click':
      return [
        'click',
        args.x === null ? '-' : String(args.x),
        args.y === null ? '-' : String(args.y),
        args.button,
        String(args.count),
        String(args.interval_ms),
        mods,
      ]
    case 'drag':
      return [
        'drag',
        args.from ? String(args.from[0]) : '-',
        args.from ? String(args.from[1]) : '-',
        String(args.to_x),
        String(args.to_y),
        args.button,
        String(args.duration_ms),
        String(args.hold_ms),
        mods,
      ]
    case 'scroll':
      return [
        'scroll',
        args.x === null ? '-' : String(args.x),
        args.y === null ? '-' : String(args.y),
        String(args.delta_y),
        String(args.delta_x),
      ]
    default:
      return [args.action]
  }
}

function abortError() {
  const error = new Error('tisi_mouse: 鼠标操作已取消')
  error.name = 'AbortError'
  return error
}

function spawnAndRead(args, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }

    let child
    try {
      child = spawn(HELPER_PATH, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      reject(new Error(`tisi_mouse: 无法启动鼠标助手：${error.message}`))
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
      if (stdout.length < 131072) stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 131072) stderr += chunk
    })
    child.on('error', (error) => {
      if (finished) return
      finished = true
      cleanup()
      reject(new Error(`tisi_mouse: 无法启动鼠标助手：${error.message}`))
    })
    child.on('close', (code, exitSignal) => {
      if (finished) return
      finished = true
      cleanup()
      resolve({ code, exitSignal, stdout, stderr, aborted })
    })
  })
}

async function runHelper(args, signal, releaseOnError = true) {
  const outcome = await spawnAndRead(args, signal)

  if (outcome.aborted) {
    if (releaseOnError) {
      try {
        await runHelper(['release'], undefined, false)
      } catch {
        // The original abort is the important outcome.
      }
    }
    throw abortError()
  }

  let data = null
  const lines = outcome.stdout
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

  if (outcome.code !== 0 || !data || data.ok !== true) {
    const detail =
      (data && typeof data.error === 'string' && data.error) ||
      outcome.stderr.trim().split(/\r?\n/)[0] ||
      (outcome.exitSignal
        ? `鼠标助手被信号 ${outcome.exitSignal} 结束`
        : `鼠标助手退出码 ${outcome.code}`)
    if (releaseOnError) {
      try {
        await runHelper(['release'], undefined, false)
      } catch {
        // Keep the original failure; the release is best-effort recovery.
      }
    }
    throw new Error(`tisi_mouse: ${detail}`)
  }
  return data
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

async function perform(args, signal) {
  if (signal?.aborted) throw abortError()
  return runHelper(toHelperArgs(args), signal)
}

const DESCRIPTION = [
  '蒂西的鼠标：直接操作这台 Windows 电脑的真实鼠标，包括移动、左键/右键/中键点击、双击/多击、按住拖动、滚轮和读取光标位置。',
  '坐标为虚拟桌面的物理像素（左上角 0,0，多屏时可为负）；先调用 action="screen" 或 "position" 获取范围，不要把界面缩放后的逻辑坐标直接填进来。',
  '一次调用只做一个动作。click 的 x/y 省略时点击当前光标位置；drag 的 from_x/from_y 省略时从当前光标位置开始。',
  '这是真实的系统输入，只在当前任务已获得电脑操作授权时使用。拖动默认 500ms，避免长按。',
  '如果操作异常中断，调用 action="release" 松开所有鼠标键和修饰键。Windows 的 UIPI 会阻止输入进入以管理员身份运行的应用。',
].join('')

export function createTisiMouseTool() {
  return {
    name: 'tisi_mouse',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    timeoutMs: 25000,
    isConcurrencySafe() {
      return false
    },
    async execute(rawArgs, exec) {
      const args = normalize(rawArgs)
      return enqueue(() => perform(args, exec?.signal))
    },
  }
}
