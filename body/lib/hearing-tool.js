import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { abortError, runNativeHelper } from './native-helper.js'

const HELPER_PATH = fileURLToPath(new URL('../bin/TisiHearing.exe', import.meta.url))
const AUDIO_DIR = fileURLToPath(new URL('../captures/audio/', import.meta.url))
const TOOL_NAME = 'tisi_hearing'
const ACTIONS = ['devices', 'listen', 'transcribe']

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description:
        'devices 列出麦克风输入设备；listen 录音并默认转写；transcribe 只把已有的 WAV 转成文字。',
    },
    duration_ms: {
      type: 'integer',
      description: '仅 listen：录音时长（毫秒），500–30000，默认 5000。',
    },
    device: {
      type: 'integer',
      description: '仅 listen：输入设备索引（用 devices 查询）；省略时用系统默认输入设备。',
    },
    transcribe: {
      type: 'boolean',
      description: '仅 listen：录完后是否立刻转写，默认 true；设为 false 只保存 WAV。',
    },
    audio_path: {
      type: 'string',
      description: '仅 transcribe：要识别的 WAV 文件路径（16kHz 单声道 16 位 PCM 最稳妥）。',
    },
  },
}

function fail(message) {
  throw new Error(`${TOOL_NAME}: ${message}`)
}

function present(value) {
  return value !== undefined && value !== null
}

function normalize(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('参数必须是一个对象')
  const action = raw.action
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    fail(`action 必须是 ${ACTIONS.join('、')} 之一`)
  }

  if (action === 'devices') {
    for (const key of Object.keys(raw)) {
      if (key !== 'action') fail(`action="devices" 不接受参数 ${key}`)
    }
    return { action }
  }

  if (action === 'listen') {
    const allowed = new Set(['action', 'duration_ms', 'device', 'transcribe'])
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key)) fail(`action="listen" 不接受参数 ${key}`)
    }
    let duration = 5000
    if (present(raw.duration_ms)) {
      if (
        typeof raw.duration_ms !== 'number' ||
        !Number.isInteger(raw.duration_ms) ||
        raw.duration_ms < 500 ||
        raw.duration_ms > 30000
      ) {
        fail('参数 duration_ms 必须是 500 到 30000 之间的整数')
      }
      duration = raw.duration_ms
    }
    let device = null
    if (present(raw.device)) {
      if (
        typeof raw.device !== 'number' ||
        !Number.isInteger(raw.device) ||
        raw.device < 0 ||
        raw.device > 255
      ) {
        fail('参数 device 必须是 0 到 255 之间的整数（设备索引）')
      }
      device = raw.device
    }
    let transcribe = true
    if (present(raw.transcribe)) {
      if (typeof raw.transcribe !== 'boolean') fail('参数 transcribe 必须是布尔值 true 或 false')
      transcribe = raw.transcribe
    }
    return { action, duration_ms: duration, device, transcribe }
  }

  for (const key of Object.keys(raw)) {
    if (!['action', 'audio_path'].includes(key)) fail(`action="transcribe" 不接受参数 ${key}`)
  }
  if (!present(raw.audio_path)) fail('action="transcribe" 需要 audio_path（WAV 文件路径）')
  if (typeof raw.audio_path !== 'string' || raw.audio_path.trim() === '') {
    fail('参数 audio_path 必须是非空字符串')
  }
  if (!/\.wav$/i.test(raw.audio_path.trim())) fail('参数 audio_path 必须指向 .wav 文件')
  return { action, audio_path: path.resolve(raw.audio_path.trim()) }
}

function pad(value, width = 2) {
  return String(value).padStart(width, '0')
}

function listenPath() {
  const now = new Date()
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`
  return path.join(AUDIO_DIR, `listen-${stamp}-${randomBytes(3).toString('hex')}.wav`)
}

async function transcribeFile(audioPath, signal) {
  return runNativeHelper({
    helperPath: HELPER_PATH,
    toolName: TOOL_NAME,
    kind: '听觉',
    args: ['transcribe', audioPath],
    signal,
  })
}

async function perform(args, signal) {
  if (signal?.aborted) throw abortError(TOOL_NAME, '听觉操作')

  if (args.action === 'devices') {
    return runNativeHelper({
      helperPath: HELPER_PATH,
      toolName: TOOL_NAME,
      kind: '听觉',
      args: ['devices'],
      signal,
    })
  }

  if (args.action === 'transcribe') {
    return transcribeFile(args.audio_path, signal)
  }

  await mkdir(AUDIO_DIR, { recursive: true })
  const output = listenPath()
  const recorded = await runNativeHelper({
    helperPath: HELPER_PATH,
    toolName: TOOL_NAME,
    kind: '听觉',
    args: ['record', output, String(args.duration_ms), String(args.device === null ? -1 : args.device)],
    signal,
  })
  recorded.action = 'listen'
  recorded.transcribed = false
  if (!args.transcribe) return recorded

  try {
    const result = await transcribeFile(output, signal)
    recorded.transcribed = true
    recorded.transcript = result.transcript
    recorded.language = result.language
    recorded.recognizer = result.recognizer
    recorded.segments = result.segments
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    recorded.transcribed = false
    recorded.transcript = ''
    recorded.transcript_error = String(error?.message || error).replace(/^tisi_hearing:\s*/, '')
  }
  return recorded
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
  '蒂西的耳朵：从这台 Windows 电脑的麦克风录音，并用系统自带的离线语音识别把 WAV 转成文字（不联网、不上传）。',
  'action="devices" 列出输入设备及索引；action="listen" 用默认或指定设备录 duration_ms 毫秒（默认 5000，范围 500–30000），保存到本地并默认立刻转写；action="transcribe" 用 audio_path 转写已有 WAV，不录音。',
  '只录麦克风输入，不采集系统播放的声音。需要连接并启用的输入设备；远程桌面或禁用麦克风时会失败。Windows 需要有已安装的语音识别器（本机为 zh-CN）；识别是系统听写水平，人名、专有名词可能出错。',
  '结果里的 peak_dbfs / rms_dbfs 可判断是否真的录到声音（接近 -96 表示近乎静音）。录音属于隐私内容，只在当前任务获授权时使用，文件保存在插件 captures/audio/ 下，不需要时删除。',
].join('')

export function createTisiHearingTool() {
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
      return enqueue(() => perform(args, exec?.signal))
    },
  }
}
