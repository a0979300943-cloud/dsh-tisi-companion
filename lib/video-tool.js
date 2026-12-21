import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { abortError, runNativeHelper } from './native-helper.js'

const BUNDLED_FFMPEG = fileURLToPath(new URL('../bin/ffmpeg.exe', import.meta.url))
const BUNDLED_FFPROBE = fileURLToPath(new URL('../bin/ffprobe.exe', import.meta.url))
const BUNDLED_TRANSCRIBE = fileURLToPath(new URL('../bin/TisiTranscribe.exe', import.meta.url))
const TOOL_NAME = 'tisi_local_video'
const ACTIONS = ['info', 'frames', 'transcribe']
const MODES = ['auto', 'subtitle', 'audio']
const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mkv',
  '.mov',
  '.webm',
  '.avi',
  '.m4v',
  '.ts',
  '.mts',
  '.flv',
  '.wmv',
  '.mpg',
  '.mpeg',
  '.3gp',
  '.ogv',
])
const SIDECAR_EXTENSIONS = ['.srt', '.vtt', '.ass', '.ssa']
const MAX_FRAMES = 24
const MIN_CHUNK_SECONDS = 4
const MAX_CHUNK_SECONDS = 30
const DEFAULT_CHUNK_SECONDS = 10
const MAX_AUDIO_MS = 15 * 60 * 1000

function defaultOutputRoot() {
  const override = process.env.TISI_VIDEO_OUTPUT_DIR
  if (typeof override === 'string' && override.trim()) return path.resolve(override)
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(path.resolve(localAppData), 'Tisi', 'video')
  }
  const stateHome = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state')
  return path.join(path.resolve(stateHome), 'tisi', 'video')
}

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'path'],
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description:
        'info 查看视频时长、分辨率与流信息；frames 用 ffmpeg 抽帧保存为 PNG；transcribe 把字幕或音轨转成带时间戳的文字。',
    },
    path: {
      type: 'string',
      description:
        '本地视频文件路径（支持 mp4、mkv、mov、webm、avi 等）；不接受网址。',
    },
    times_ms: {
      type: 'array',
      items: { type: 'integer' },
      description:
        '仅 frames：要抓取的毫秒时间戳数组（至少 1 个、最多 24 个；重复值会合并，按时间排序）。与 count 不能同时提供。',
    },
    count: {
      type: 'integer',
      description: '仅 frames：不指定 times_ms 时均匀抽取的帧数（1–24，默认 6）；取每段中点，避开首尾黑帧。',
    },
    mode: {
      type: 'string',
      enum: MODES,
      description:
        '仅 transcribe：auto（默认）先找字幕，找不到再用音频转写；subtitle 只用字幕；audio 强制转写音轨。',
    },
    chunk_seconds: {
      type: 'integer',
      description:
        '仅 transcribe 的音频模式：分段长度（秒，4–30，默认 10）。每段共享一个时间戳，不逐字对齐。',
    },
  },
}

function fail(message) {
  throw new Error(`${TOOL_NAME}: ${message}`)
}

function present(value) {
  return value !== undefined && value !== null
}

function pad(value, width = 2) {
  return String(value).padStart(width, '0')
}

function normalizePath(raw) {
  if (!present(raw.path)) fail('缺少 path（本地视频文件路径）')
  if (typeof raw.path !== 'string' || raw.path.trim() === '') fail('参数 path 必须是非空字符串')
  const value = raw.path.trim()
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
    fail('当前只支持本地视频文件，不接收 URL 或 file:// 地址')
  }
  const resolved = path.resolve(value)
  const ext = path.extname(resolved).toLowerCase()
  if (!VIDEO_EXTENSIONS.has(ext)) {
    fail(`不支持的视频扩展名 ${ext || '（没有扩展名）'}；支持 ${[...VIDEO_EXTENSIONS].join('、')}`)
  }
  return resolved
}

function normalizeTimes(raw) {
  if (!Array.isArray(raw)) fail('参数 times_ms 必须是整数数组')
  if (raw.length === 0) fail('参数 times_ms 至少要包含一个时间')
  if (raw.length > MAX_FRAMES) fail(`参数 times_ms 最多 ${MAX_FRAMES} 个`)
  const times = []
  for (const value of raw) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2147483647) {
      fail('参数 times_ms 的每一项都必须是非负整数毫秒')
    }
    times.push(value)
  }
  return [...new Set(times)].sort((a, b) => a - b)
}

function normalize(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('参数必须是一个对象')
  const action = raw.action
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    fail(`action 必须是 ${ACTIONS.join('、')} 之一`)
  }

  if (action === 'info') {
    for (const key of Object.keys(raw)) {
      if (!['action', 'path'].includes(key)) fail(`action="info" 不接受参数 ${key}`)
    }
    return { action, path: normalizePath(raw) }
  }

  if (action === 'frames') {
    for (const key of Object.keys(raw)) {
      if (!['action', 'path', 'times_ms', 'count'].includes(key)) {
        fail(`action="frames" 不接受参数 ${key}`)
      }
    }
    const hasTimes = present(raw.times_ms)
    const hasCount = present(raw.count)
    if (hasTimes && hasCount) fail('times_ms 和 count 不能同时提供')
    if (hasTimes) return { action, path: normalizePath(raw), times_ms: normalizeTimes(raw.times_ms) }
    let count = 6
    if (hasCount) {
      if (
        typeof raw.count !== 'number' ||
        !Number.isInteger(raw.count) ||
        raw.count < 1 ||
        raw.count > MAX_FRAMES
      ) {
        fail(`参数 count 必须是 1 到 ${MAX_FRAMES} 之间的整数`)
      }
      count = raw.count
    }
    return { action, path: normalizePath(raw), count }
  }

  for (const key of Object.keys(raw)) {
    if (!['action', 'path', 'mode', 'chunk_seconds'].includes(key)) {
      fail(`action="transcribe" 不接受参数 ${key}`)
    }
  }
  let mode = 'auto'
  if (present(raw.mode)) {
    if (typeof raw.mode !== 'string' || !MODES.includes(raw.mode)) {
      fail(`参数 mode 必须是 ${MODES.join('、')} 之一`)
    }
    mode = raw.mode
  }
  let chunkSeconds = DEFAULT_CHUNK_SECONDS
  if (present(raw.chunk_seconds)) {
    if (
      typeof raw.chunk_seconds !== 'number' ||
      !Number.isInteger(raw.chunk_seconds) ||
      raw.chunk_seconds < MIN_CHUNK_SECONDS ||
      raw.chunk_seconds > MAX_CHUNK_SECONDS
    ) {
      fail(
        `参数 chunk_seconds 必须是 ${MIN_CHUNK_SECONDS} 到 ${MAX_CHUNK_SECONDS} 之间的整数`,
      )
    }
    chunkSeconds = raw.chunk_seconds
  }
  return { action, path: normalizePath(raw), mode, chunk_seconds: chunkSeconds }
}

function firstLine(text) {
  return String(text || '')
    .trim()
    .split(/\r?\n/)[0]
    .trim()
}

function runProcess(command, args, { signal, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(TOOL_NAME, '视频处理'))
      return
    }

    let child
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      reject(new Error(`${TOOL_NAME}: 无法启动 ${path.basename(command)}：${error.message}`))
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    let aborted = false
    let timedOut = false

    const cleanup = () => {
      clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
    }
    const stopChild = () => {
      try {
        child.kill()
      } catch {
        // The process may already be gone.
      }
    }
    const onAbort = () => {
      aborted = true
      stopChild()
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      stopChild()
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 4 * 1024 * 1024) stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 262144) stderr += chunk
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`${TOOL_NAME}: 无法启动 ${path.basename(command)}：${error.message}`))
    })
    child.on('close', (code, exitSignal) => {
      if (settled) return
      settled = true
      cleanup()
      if (aborted) {
        reject(abortError(TOOL_NAME, '视频处理'))
        return
      }
      if (timedOut) {
        reject(new Error(`${TOOL_NAME}: ${path.basename(command)} 处理超时（${timeoutMs}ms）`))
        return
      }
      if (code !== 0) {
        const detail =
          firstLine(stderr) ||
          firstLine(stdout) ||
          (exitSignal ? `被信号 ${exitSignal} 结束` : `退出码 ${code}`)
        reject(new Error(`${TOOL_NAME}: ${path.basename(command)} 失败：${detail}`))
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

function runStamp() {
  const now = new Date()
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`
  )
}

function numOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function tagsOf(stream) {
  const tags = stream && stream.tags && typeof stream.tags === 'object' ? stream.tags : {}
  return {
    language: tags.language || null,
    title: tags.title || null,
  }
}

function parseProbe(filePath, st, data) {
  if (!data || typeof data !== 'object') fail('ffprobe 没有返回可解析的元数据')
  const rawStreams = Array.isArray(data.streams) ? data.streams : []
  const format = data.format && typeof data.format === 'object' ? data.format : {}
  let durationSec = Number(format.duration)
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    const candidates = rawStreams
      .map((s) => Number(s.duration))
      .filter((value) => Number.isFinite(value) && value > 0)
    if (candidates.length > 0) durationSec = Math.max(...candidates)
  }
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    fail('无法确定视频时长（元数据缺失或文件已损坏）')
  }
  const durationMs = Math.max(1, Math.round(durationSec * 1000))

  const videoStreams = rawStreams
    .filter(
      (s) =>
        s.codec_type === 'video' &&
        !(s.disposition && Number(s.disposition.attached_pic) === 1),
    )
    .map((s) => ({
      index: Number(s.index),
      codec_name: s.codec_name || null,
      width: numOrNull(s.width),
      height: numOrNull(s.height),
      avg_frame_rate: s.avg_frame_rate || null,
      r_frame_rate: s.r_frame_rate || null,
      pix_fmt: s.pix_fmt || null,
      bit_rate: numOrNull(s.bit_rate),
      duration_ms: numOrNull(s.duration) === null ? null : Math.round(Number(s.duration) * 1000),
      nb_frames: numOrNull(s.nb_frames),
    }))
  const audioStreams = rawStreams
    .filter((s) => s.codec_type === 'audio')
    .map((s) => ({
      index: Number(s.index),
      codec_name: s.codec_name || null,
      sample_rate: numOrNull(s.sample_rate),
      channels: numOrNull(s.channels),
      channel_layout: s.channel_layout || null,
      ...tagsOf(s),
    }))
  const subtitleStreams = rawStreams
    .filter((s) => s.codec_type === 'subtitle')
    .map((s) => ({
      index: Number(s.index),
      codec_name: s.codec_name || null,
      ...tagsOf(s),
      default: Boolean(s.disposition && Number(s.disposition.default) === 1),
      forced: Boolean(s.disposition && Number(s.disposition.forced) === 1),
    }))

  const primaryVideo = videoStreams[0] || null
  const info = {
    ok: true,
    action: 'info',
    path: filePath,
    size_bytes: st.size,
    container: format.format_name || null,
    format_long_name: format.format_long_name || null,
    duration_ms: durationMs,
    bit_rate: numOrNull(format.bit_rate),
    title: (format.tags && format.tags.title) || null,
    width: primaryVideo ? primaryVideo.width : null,
    height: primaryVideo ? primaryVideo.height : null,
    has_video: videoStreams.length > 0,
    has_audio: audioStreams.length > 0,
    has_subtitle: subtitleStreams.length > 0,
    video_streams: videoStreams,
    audio_streams: audioStreams,
    subtitle_streams: subtitleStreams,
  }
  return { info, rawStreams }
}

async function inspectMedia(filePath, signal, ffprobePath) {
  let st
  try {
    st = await stat(filePath)
  } catch (error) {
    if (error?.code === 'ENOENT') fail(`找不到视频文件：${filePath}`)
    fail(`无法访问视频文件：${error?.message || error}`)
  }
  if (!st.isFile()) fail(`不是普通文件：${filePath}`)
  let result
  try {
    result = await runProcess(
      ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { signal, timeoutMs: 30000 },
    )
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    const message = String(error?.message || error).replace(
      new RegExp(`^${TOOL_NAME}:\\s*(?:${path.basename(ffprobePath)} 失败：)?`),
      '',
    )
    fail(`无法读取视频元数据：${message}`)
  }
  let data
  try {
    data = JSON.parse(result.stdout)
  } catch {
    fail('ffprobe 输出不是有效的 JSON')
  }
  return parseProbe(filePath, st, data)
}

function pngSize(buffer, framePath) {
  if (
    buffer.length < 24 ||
    buffer[0] !== 137 ||
    buffer.subarray(1, 4).toString('ascii') !== 'PNG'
  ) {
    fail(`抽帧结果不是有效的 PNG：${framePath}`)
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

function frameTimes(args, durationMs) {
  if (args.times_ms) {
    for (const ms of args.times_ms) {
      if (ms >= durationMs) fail(`times_ms 中的 ${ms} 超出视频时长（${durationMs}ms）`)
    }
    return args.times_ms
  }
  const times = []
  for (let i = 0; i < args.count; i++) {
    const ms = Math.floor(((i + 0.5) * durationMs) / args.count)
    times.push(Math.min(Math.max(0, ms), Math.max(0, durationMs - 1)))
  }
  return [...new Set(times)].sort((a, b) => a - b)
}

async function extractFrames(args, info, signal, options) {
  if (!info.has_video) fail('这个文件没有视频流，不能抽帧')
  const times = frameTimes(args, info.duration_ms)
  const outDir = path.join(options.outputRoot, `video-${runStamp()}-${randomBytes(3).toString('hex')}`)
  await mkdir(outDir, { recursive: true })
  const frames = []
  for (let i = 0; i < times.length; i++) {
    const ms = times[i]
    const framePath = path.join(outDir, `frame-${pad(i + 1, 3)}.png`)
    await runProcess(
      options.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-y',
        '-ss',
        (ms / 1000).toFixed(3),
        '-i',
        args.path,
        '-frames:v',
        '1',
        '-an',
        '-sn',
        '-c:v',
        'png',
        '-pix_fmt',
        'rgb24',
        framePath,
      ],
      { signal, timeoutMs: 60000 },
    )
    let bytes
    try {
      bytes = await readFile(framePath)
    } catch {
      fail(`ffmpeg 没有写出第 ${i + 1} 帧（${ms}ms），可能这个时间点没有视频帧`)
    }
    const size = pngSize(bytes, framePath)
    frames.push({
      index: i + 1,
      time_ms: ms,
      time_s: Number((ms / 1000).toFixed(3)),
      path: framePath,
      width: size.width,
      height: size.height,
      bytes: bytes.length,
    })
  }
  const manifestPath = path.join(outDir, 'manifest.json')
  const result = {
    ok: true,
    action: 'frames',
    path: args.path,
    duration_ms: info.duration_ms,
    width: info.width,
    height: info.height,
    requested_times_ms: times,
    frames,
    output_dir: outDir,
    manifest_path: manifestPath,
  }
  await writeFile(
    manifestPath,
    JSON.stringify(
      {
        tool: TOOL_NAME,
        action: 'frames',
        created_at: new Date().toISOString(),
        video_path: args.path,
        duration_ms: info.duration_ms,
        requested_times_ms: times,
        frames,
      },
      null,
      2,
    ),
    'utf8',
  )
  return result
}

function formatTimestamp(ms, separator = '.') {
  const total = Math.max(0, Math.round(ms))
  const hours = Math.floor(total / 3600000)
  const minutes = Math.floor((total % 3600000) / 60000)
  const seconds = Math.floor((total % 60000) / 1000)
  const millis = total % 1000
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${separator}${pad(millis, 3)}`
}

const TIME_LINE =
  /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{3})/

function parseCueTime(hours, minutes, seconds, millis) {
  return (
    Number(hours || 0) * 3600000 + Number(minutes) * 60000 + Number(seconds) * 1000 + Number(millis)
  )
}

function cleanCueText(text) {
  return text
    .replace(/\{[^}]*\}/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function parseSubtitleText(text) {
  const normalized = String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
  const blocks = normalized.split(/\n{2,}/)
  const segments = []
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.replace(/^\uFEFF/, '').trimEnd())
    const arrowIndex = lines.findIndex((line) => line.includes('-->'))
    if (arrowIndex < 0) continue
    const match = TIME_LINE.exec(lines[arrowIndex].trim())
    if (!match) continue
    const startMs = parseCueTime(match[1], match[2], match[3], match[4])
    const endMs = parseCueTime(match[5], match[6], match[7], match[8])
    const textValue = cleanCueText(lines.slice(arrowIndex + 1).join(' '))
    if (!textValue || endMs <= startMs) continue
    segments.push({ start_ms: startMs, end_ms: endMs, text: textValue })
  }
  return segments.sort((a, b) => a.start_ms - b.start_ms)
}

async function listSidecarPaths(videoPath) {
  let entries
  try {
    entries = await readdir(path.dirname(videoPath), { withFileTypes: true })
  } catch {
    return []
  }
  const base = path.basename(videoPath, path.extname(videoPath)).toLowerCase()
  const order = new Map(SIDECAR_EXTENSIONS.map((ext, index) => [ext, index]))
  const ranked = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const lower = entry.name.toLowerCase()
    if (!lower.startsWith(base + '.')) continue
    const ext = path.extname(lower)
    if (!order.has(ext)) continue
    const exact = lower === base + ext ? 0 : 1
    ranked.push({
      path: path.join(path.dirname(videoPath), entry.name),
      ext,
      rank: [exact, order.get(ext), lower],
    })
  }
  ranked.sort((a, b) => {
    for (let i = 0; i < 3; i++) {
      if (a.rank[i] < b.rank[i]) return -1
      if (a.rank[i] > b.rank[i]) return 1
    }
    return 0
  })
  return ranked
}

async function extractSubtitles(videoPath, rawStreams, durationMs, signal, options) {
  const warnings = []
  const candidates = []
  for (const candidate of await listSidecarPaths(videoPath)) {
    candidates.push({
      source: 'sidecar',
      path: candidate.path,
      codec_name: candidate.ext.slice(1),
    })
  }
  for (const stream of rawStreams.filter((item) => item.codec_type === 'subtitle')) {
    candidates.push({
      source: 'embedded',
      stream_index: Number(stream.index),
      codec_name: stream.codec_name || null,
      ...tagsOf(stream),
    })
  }

  for (const candidate of candidates) {
    const label =
      candidate.source === 'sidecar'
        ? path.basename(candidate.path)
        : `内嵌字幕 #${candidate.stream_index}`
    try {
      let raw
      if (candidate.source === 'sidecar') {
        const ext = path.extname(candidate.path).toLowerCase()
        if (ext === '.srt' || ext === '.vtt') {
          raw = await readFile(candidate.path, 'utf8')
        } else {
          raw = (
            await runProcess(
              options.ffmpegPath,
              [
                '-hide_banner',
                '-loglevel',
                'error',
                '-nostdin',
                '-i',
                candidate.path,
                '-f',
                'srt',
                'pipe:1',
              ],
              { signal, timeoutMs: 30000 },
            )
          ).stdout
        }
      } else {
        raw = (
          await runProcess(
            options.ffmpegPath,
            [
              '-hide_banner',
              '-loglevel',
              'error',
              '-nostdin',
              '-i',
              videoPath,
              '-map',
              `0:${candidate.stream_index}`,
              '-f',
              'srt',
              'pipe:1',
            ],
            { signal, timeoutMs: 60000 },
          )
        ).stdout
      }

      let segments = parseSubtitleText(raw)
        .map((segment) => ({
          start_ms: Math.min(Math.max(0, segment.start_ms), durationMs),
          end_ms: Math.min(Math.max(0, segment.end_ms), durationMs),
          text: segment.text,
        }))
        .filter((segment) => segment.text && segment.end_ms > segment.start_ms)
      if (segments.length === 0) {
        warnings.push(`${label} 没有可用文字字幕`)
        continue
      }
      segments = segments.map((segment) => ({
        start_ms: segment.start_ms,
        end_ms: segment.end_ms,
        start: formatTimestamp(segment.start_ms),
        end: formatTimestamp(segment.end_ms),
        text: segment.text,
      }))
      const subtitle =
        candidate.source === 'sidecar'
          ? {
              source: 'sidecar',
              path: candidate.path,
              codec_name: candidate.codec_name,
            }
          : {
              source: 'embedded',
              stream_index: candidate.stream_index,
              codec_name: candidate.codec_name,
              language: candidate.language,
              title: candidate.title,
            }
      return { subtitle, segments, warnings }
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      warnings.push(`${label} 读取失败：${error?.message || error}`)
    }
  }
  return { subtitle: null, segments: [], warnings }
}

async function transcribeAudio(args, info, signal, options) {
  if (info.duration_ms > MAX_AUDIO_MS) {
    fail(
      `音频转写目前只支持 ${MAX_AUDIO_MS / 60000} 分钟以内的视频（这个视频 ${Math.round(
        info.duration_ms / 1000,
      )} 秒）；更长的请先剪一小段`,
    )
  }
  const chunkMs = args.chunk_seconds * 1000
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'tisi-video-'))
  const segments = []
  const warnings = []
  let language = null
  let recognizer = null
  let chunksTried = 0
  try {
    for (let start = 0, index = 0; start < info.duration_ms; start += chunkMs, index++) {
      if (signal?.aborted) throw abortError(TOOL_NAME, '视频处理')
      const end = Math.min(start + chunkMs, info.duration_ms)
      const chunkPath = path.join(tempDir, `chunk-${pad(index, 4)}.wav`)
      chunksTried++
      await runProcess(
        options.ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-y',
          '-ss',
          (start / 1000).toFixed(3),
          '-t',
          ((end - start) / 1000).toFixed(3),
          '-i',
          args.path,
          '-vn',
          '-sn',
          '-dn',
          '-map',
          '0:a:0',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-c:a',
          'pcm_s16le',
          chunkPath,
        ],
        { signal, timeoutMs: 45000 },
      )
      let heard
      try {
        heard = await runNativeHelper({
          helperPath: options.transcriberPath,
          toolName: TOOL_NAME,
          kind: '听写',
          args: ['transcribe', chunkPath],
          signal,
        })
      } catch (error) {
        if (error?.name === 'AbortError') throw abortError(TOOL_NAME, '视频音频转写')
        const message = String(error?.message || error).replace(
          new RegExp(`^${TOOL_NAME}:\\s*`),
          '',
        )
        fail(`音频转写失败（${start}ms 起的片段）：${message}`)
      }
      if (heard.language) language = heard.language
      if (heard.recognizer) recognizer = heard.recognizer
      const text = String(heard.transcript || '').trim()
      if (text) {
        segments.push({
          start_ms: start,
          end_ms: end,
          start: formatTimestamp(start),
          end: formatTimestamp(end),
          text,
        })
      }
      await rm(chunkPath, { force: true })
    }
    if (segments.length === 0) {
      warnings.push('音频转写没有识别出文字（可能没有人声，或者录音音量太小）。')
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
  return {
    segments,
    language,
    recognizer,
    warnings,
    chunk_seconds: args.chunk_seconds,
    audio: { chunks_tried: chunksTried, wav_removed: true },
  }
}

function toSrt(segments) {
  return segments
    .map(
      (segment, index) =>
        `${index + 1}\n${formatTimestamp(segment.start_ms, ',')} --> ${formatTimestamp(
          segment.end_ms,
          ',',
        )}\n${segment.text}\n`,
    )
    .join('\n')
}

async function writeTranscript(args, info, payload, options) {
  const outDir = path.join(options.outputRoot, `video-${runStamp()}-${randomBytes(3).toString('hex')}`)
  await mkdir(outDir, { recursive: true })
  const srtPath = path.join(outDir, 'transcript.srt')
  const txtPath = path.join(outDir, 'transcript.txt')
  const jsonPath = path.join(outDir, 'transcript.json')
  const transcript = payload.segments.map((segment) => segment.text).join('\n')
  const result = {
    ok: true,
    action: 'transcribe',
    path: args.path,
    duration_ms: info.duration_ms,
    requested_mode: args.mode,
    ...payload,
    transcript,
    output_dir: outDir,
    srt_path: srtPath,
    txt_path: txtPath,
    json_path: jsonPath,
  }
  await writeFile(srtPath, toSrt(payload.segments), 'utf8')
  await writeFile(txtPath, transcript ? transcript + '\n' : '', 'utf8')
  await writeFile(
    jsonPath,
    JSON.stringify(
      {
        tool: TOOL_NAME,
        created_at: new Date().toISOString(),
        video_path: args.path,
        duration_ms: info.duration_ms,
        ...payload,
        transcript,
      },
      null,
      2,
    ),
    'utf8',
  )
  return result
}

async function transcribe(args, signal, options) {
  const { info, rawStreams } = await inspectMedia(args.path, signal, options.ffprobePath)
  const warnings = []
  if (args.mode !== 'audio') {
    const subtitleResult = await extractSubtitles(
      args.path,
      rawStreams,
      info.duration_ms,
      signal,
      options,
    )
    warnings.push(...subtitleResult.warnings)
    if (subtitleResult.segments.length > 0) {
      return writeTranscript(
        args,
        info,
        {
          mode: 'subtitle',
          source: 'subtitle',
          timing_precision: 'cue',
          subtitle: subtitleResult.subtitle,
          segments: subtitleResult.segments,
          warnings,
        },
        options,
      )
    }
    if (args.mode === 'subtitle') {
      const detail = warnings.length > 0 ? `：${warnings.join('；')}` : ''
      fail(`没有可用字幕，也没有找到可解析的字幕文件${detail}`)
    }
  }
  if (!info.has_audio) {
    if (args.mode === 'audio') fail('这个文件没有音轨，不能做音频转写')
    fail('没有可用字幕，而且这个文件也没有音轨，无法转写')
  }
  const audioResult = await transcribeAudio(args, info, signal, options)
  warnings.push(...audioResult.warnings)
  return writeTranscript(
    args,
    info,
    {
      mode: 'audio',
      source: 'audio',
      timing_precision: 'chunk',
      subtitle: null,
      segments: audioResult.segments,
      warnings,
      language: audioResult.language,
      recognizer: audioResult.recognizer,
      chunk_seconds: audioResult.chunk_seconds,
      audio: audioResult.audio,
    },
    options,
  )
}

function optionsFrom(overrides = {}) {
  return {
    ffmpegPath: overrides.ffmpegPath || BUNDLED_FFMPEG,
    ffprobePath: overrides.ffprobePath || BUNDLED_FFPROBE,
    transcriberPath: overrides.transcriberPath || BUNDLED_TRANSCRIBE,
    outputRoot: overrides.outputRoot || defaultOutputRoot(),
  }
}

async function perform(args, signal, options) {
  if (signal?.aborted) throw abortError(TOOL_NAME, '视频操作')
  if (args.action === 'info') {
    const { info } = await inspectMedia(args.path, signal, options.ffprobePath)
    return info
  }
  if (args.action === 'frames') {
    const { info } = await inspectMedia(args.path, signal, options.ffprobePath)
    return extractFrames(args, info, signal, options)
  }
  return transcribe(args, signal, options)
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
  '蒂西的本地视频工具箱：只处理本机视频文件，不下载网址，也不上传视频或处理结果。仅在 Windows 上可用。',
  'action="info" 用 ffprobe 查看时长、分辨率、音轨和内嵌字幕；',
  'action="frames" 用 ffmpeg 抽帧为 PNG，可用 times_ms（最多 24 个毫秒时间）或 count（1–24，默认 6，均匀取中点）；返回每帧路径和时间，再看图要用 read_image。',
  'action="transcribe" 把字幕或音轨转成带时间戳的文字：mode="auto"（默认）先找同名字幕（.srt/.vtt/.ass/.ssa）或内嵌字幕，找不到再把音轨逐段用本机离线语音识别转写；mode="subtitle" 只用字幕；mode="audio" 强制转写音轨。',
  '字幕段的时间戳来自字幕本身；音轨转写的时间戳是分段级的（chunk_seconds 4–30，默认 10 秒一段，每段一个时间范围，不是逐字对齐），目前限 15 分钟以内，使用本机 Windows zh-CN 听写，专名可能出错。',
  '抽帧与转写结果写入用户数据目录（默认 %LOCALAPPDATA%\\Tisi\\video，可用 TISI_VIDEO_OUTPUT_DIR 指定），每次操作一个独立文件夹；转写结果附 transcript.srt、transcript.txt 和 transcript.json；临时音频会清掉。',
].join('')

export function createTisiVideoTool(overrides = {}) {
  const options = optionsFrom(overrides)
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
    timeoutMs: 300000,
    isConcurrencySafe() {
      return false
    },
    async execute(rawArgs, exec) {
      const args = normalize(rawArgs)
      return enqueue(() => perform(args, exec?.signal, options))
    },
  }
}
