import { fileURLToPath } from 'node:url'
import { abortError, runNativeHelper } from './native-helper.js'

const HELPER_PATH = fileURLToPath(new URL('../bin/TisiUia.exe', import.meta.url))
const TOOL_NAME = 'tisi_uia'
const ACTIONS = ['find', 'click', 'set_value']
const PATTERNS = ['auto', 'invoke', 'toggle', 'select', 'expand', 'collapse']
const PATH_PATTERN = /^\d+(?:\.\d+)*$/
const NONE = '-'

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'window'],
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description:
        'find 找控件（返回 path 与支持的 patterns）；click 点击一个控件（UIA Invoke/Toggle/Select/ExpandCollapse）；set_value 给输入框直接填值（ValuePattern）。',
    },
    window: {
      type: 'integer',
      description: '目标顶层窗口的 hwnd，来自 tisi_vision 的 action="windows"。',
    },
    name: {
      type: 'string',
      description: '仅 find 使用：控件名称包含这段文字（不区分大小写）。',
    },
    automation_id: {
      type: 'string',
      description: '仅 find 使用：AutomationId 包含这段文字（不区分大小写）。',
    },
    role: {
      type: 'string',
      description: '仅 find 使用：控件类型，如 button、edit、checkbox、text、menuitem、tab。',
    },
    limit: {
      type: 'integer',
      description: '仅 find 使用：最多返回多少条匹配，1–50，默认 20。',
    },
    max_nodes: {
      type: 'integer',
      description: '仅 find 使用：最多扫描多少个 UI 节点，1–12000，默认 4000；大页面可调高。',
    },
    path: {
      type: 'string',
      description: '仅 click / set_value 使用：从 find 返回的控件路径，例如 "0.2.1"；界面变化后要重新 find。',
    },
    pattern: {
      type: 'string',
      enum: PATTERNS,
      description: '仅 click 使用：要用的 UIA 动作，默认 auto（自动选 Invoke → Toggle → Select → ExpandCollapse）。',
    },
    value: {
      type: 'string',
      description: '仅 set_value 使用：要填入的文本，最多 4000 字符；空字符串表示清空。',
    },
  },
}

function fail(message) {
  throw new Error(`${TOOL_NAME}: ${message}`)
}

function present(value) {
  return value !== undefined && value !== null
}

function onlyKeys(raw, allowed, action) {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) fail(`action="${action}" 不接受参数 ${key}`)
  }
}

function optionalText(raw, key, maximum) {
  if (!present(raw[key])) return ''
  if (typeof raw[key] !== 'string') fail(`参数 ${key} 必须是字符串`)
  const value = raw[key].trim()
  if (value.length > maximum) fail(`参数 ${key} 最多 ${maximum} 字符`)
  if (value.includes('\0')) fail(`参数 ${key} 不能包含空字符`)
  return value
}

function boundedInteger(raw, key, minimum, maximum, fallback) {
  if (!present(raw[key])) return fallback
  const value = raw[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(`参数 ${key} 必须是整数`)
  if (value < minimum || value > maximum) fail(`参数 ${key} 必须在 ${minimum}–${maximum} 之间`)
  return value
}

function targetPath(raw) {
  if (typeof raw.path !== 'string' || raw.path.length === 0) {
    fail('缺少字符串参数 path；请先用 action="find" 找到控件')
  }
  const value = raw.path.trim()
  if (value.length > 200 || !PATH_PATTERN.test(value)) {
    fail('参数 path 格式无效，应类似 "0.2.1"（来自 action="find"）')
  }
  return value
}

function normalize(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('参数必须是一个对象')
  const action = raw.action
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    fail(`action 必须是 ${ACTIONS.join('、')} 之一`)
  }
  const hwnd = raw.window
  if (typeof hwnd !== 'number' || !Number.isSafeInteger(hwnd) || hwnd <= 0) {
    fail('参数 window 必须是正的窗口句柄整数（来自 tisi_vision 的 windows）')
  }

  if (action === 'find') {
    onlyKeys(raw, ['action', 'window', 'name', 'automation_id', 'role', 'limit', 'max_nodes'], action)
    return {
      action,
      window: hwnd,
      name: optionalText(raw, 'name', 200),
      automationId: optionalText(raw, 'automation_id', 200),
      role: optionalText(raw, 'role', 60).toLowerCase().replace(/^controltype\./, ''),
      limit: boundedInteger(raw, 'limit', 1, 50, 20),
      maxNodes: boundedInteger(raw, 'max_nodes', 1, 12000, 4000),
    }
  }

  if (action === 'click') {
    onlyKeys(raw, ['action', 'window', 'path', 'pattern'], action)
    const pattern = present(raw.pattern) ? raw.pattern : 'auto'
    if (typeof pattern !== 'string' || !PATTERNS.includes(pattern)) {
      fail(`参数 pattern 必须是 ${PATTERNS.join('、')} 之一`)
    }
    return { action, window: hwnd, path: targetPath(raw), pattern }
  }

  onlyKeys(raw, ['action', 'window', 'path', 'value'], action)
  if (typeof raw.value !== 'string') fail('action="set_value" 需要字符串参数 value（清空请传空字符串）')
  if (raw.value.length > 4000) fail('参数 value 最多 4000 字符')
  if (raw.value.includes('\0')) fail('参数 value 不能包含空字符')
  return { action, window: hwnd, path: targetPath(raw), value: raw.value }
}

function helperArgs(args) {
  if (args.action === 'find') {
    return [
      'find',
      String(args.window),
      String(args.limit),
      String(args.maxNodes),
      args.name || NONE,
      args.role || NONE,
      args.automationId || NONE,
    ]
  }
  if (args.action === 'click') {
    return ['click', String(args.window), args.path, args.pattern]
  }
  return ['set_value', String(args.window), args.path, args.value]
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
  '蒂西的手（后台 UIA）：用 Windows UI Automation 操作原生窗口控件，不移动系统光标。',
  '先用 tisi_vision 的 action="windows" 拿 hwnd；再 action="find" 按 name（名称包含）、role（控件类型，如 button/edit/checkbox）、automation_id 查找，返回 path 与 patterns。',
  'action="click" 用 path 执行 UIA 动作（自动依次尝试 Invoke、Toggle、SelectionItem、ExpandCollapse，也可用 pattern 强制指定）；action="set_value" 给支持 ValuePattern 的输入框直接填值。',
  '这是后台控件模式，不是系统鼠标：普通 Win32/WPF 按钮和输入框可行，自绘画布、游戏、没暴露 UIA 的控件不行，也不能拖动；那些改用 tisi_browser 或 tisi_mouse。个别控件被调起后可能自己激活窗口。',
].join('')

export function createTisiUiaTool() {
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
    timeoutMs: 40000,
    isConcurrencySafe() {
      return false
    },
    async execute(rawArgs, exec) {
      const args = normalize(rawArgs)
      const signal = exec?.signal
      return enqueue(async () => {
        if (signal?.aborted) throw abortError(TOOL_NAME, '界面操作')
        return runNativeHelper({
          helperPath: HELPER_PATH,
          toolName: TOOL_NAME,
          kind: '界面自动化',
          args: helperArgs(args),
          signal,
        })
      })
    },
  }
}
