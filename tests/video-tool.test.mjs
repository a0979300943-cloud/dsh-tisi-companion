import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile, copyFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { before, after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { createTisiVideoTool } from '../lib/video-tool.js'

const execFileAsync = promisify(execFile)
const PACKAGE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const FFMPEG = path.join(PACKAGE_ROOT, 'bin', 'ffmpeg.exe')
const FFPROBE = path.join(PACKAGE_ROOT, 'bin', 'ffprobe.exe')

let workDir
let outputRoot
let video
let voicedPath
let subbedPath
let sidecarPath

function decodePng(buffer) {
  assert.deepEqual([...buffer.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG signature')
  let pos = 8
  let width
  let height
  let bitDepth
  let colorType
  let interlace
  const idats = []
  while (pos + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(pos)
    const type = buffer.toString('ascii', pos + 4, pos + 8)
    const data = buffer.subarray(pos + 8, pos + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idats.push(data)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + length
  }
  assert.equal(bitDepth, 8, 'test decoder expects 8-bit PNG')
  assert.equal(interlace, 0, 'test decoder expects non-interlaced PNG')
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : null
  assert.ok(channels, `unexpected PNG color type ${colorType}`)
  const raw = zlib.inflateSync(Buffer.concat(idats))
  const stride = width * channels
  const pixels = Buffer.alloc(stride * height)
  let previous = Buffer.alloc(stride)
  let read = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[read++]
    const row = Buffer.alloc(stride)
    for (let x = 0; x < stride; x++) {
      const value = raw[read++]
      const left = x >= channels ? row[x - channels] : 0
      const up = previous[x]
      const upperLeft = x >= channels ? previous[x - channels] : 0
      let decoded
      if (filter === 0) decoded = value
      else if (filter === 1) decoded = value + left
      else if (filter === 2) decoded = value + up
      else if (filter === 3) decoded = value + ((left + up) >> 1)
      else if (filter === 4) {
        const p = left + up - upperLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upperLeft)
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upperLeft
        decoded = value + predictor
      } else {
        throw new Error(`unsupported PNG filter ${filter}`)
      }
      row[x] = decoded & 0xff
    }
    row.copy(pixels, y * stride)
    previous = row
  }
  return {
    width,
    height,
    rgb(x, y) {
      assert.ok(x >= 0 && x < width && y >= 0 && y < height, 'pixel out of bounds')
      const index = y * stride + x * channels
      return [pixels[index], pixels[index + 1], pixels[index + 2]]
    },
  }
}

async function ffmpeg(args) {
  return execFileAsync(FFMPEG, args, {
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    windowsHide: true,
  })
}

async function makeSpeechWav(out) {
  const script = path.join(workDir, 'make-tts.ps1')
  const content = [
    'param([string]$Out)',
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Speech',
    '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
    '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    'try {',
    '  $synth.SetOutputToWaveFile($Out, $fmt)',
    "  $synth.SpeakSsml(@'",
    '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN"><break time="700ms"/>今天天气不错。<break time="2500ms"/>我们出去走走吧。</speak>',
    "'@)",
    '} finally { $synth.Dispose() }',
    '',
  ].join('\n')
  // Windows PowerShell 5 reads BOM-less scripts as the ANSI code page. Keep the BOM.
  await writeFile(script, '\uFEFF' + content, 'utf8')
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Out', out],
    { timeout: 30000, windowsHide: true, encoding: 'utf8' },
  )
}

before(async () => {
  workDir = await mkdtemp(path.join(os.tmpdir(), 'tisi-video-test-'))
  outputRoot = path.join(workDir, 'out')
  video = createTisiVideoTool({ outputRoot })

  const ttsPath = path.join(workDir, 'speech.wav')
  await makeSpeechWav(ttsPath)
  voicedPath = path.join(workDir, 'voiced.mp4')

  await ffmpeg([
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0xE53935:s=320x240:r=10:d=4',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x1E88E5:s=320x240:r=10:d=4',
    '-i',
    ttsPath,
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a]apad[a]',
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '10',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-t',
    '8',
    voicedPath,
  ])

  const embeddedSrt = path.join(workDir, 'embedded.srt')
  await writeFile(
    embeddedSrt,
    '1\n00:00:00,500 --> 00:00:02,000\n第一句字幕\n\n2\n00:00:04,500 --> 00:00:07,000\n第二句字幕\n',
    'utf8',
  )
  subbedPath = path.join(workDir, 'subbed.mp4')
  await ffmpeg([
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    voicedPath,
    '-i',
    embeddedSrt,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0',
    '-map',
    '1:0',
    '-c:v',
    'copy',
    '-c:a',
    'copy',
    '-c:s',
    'mov_text',
    '-metadata:s:s:0',
    'language=chi',
    subbedPath,
  ])

  sidecarPath = path.join(workDir, 'sidecar.mp4')
  await copyFile(voicedPath, sidecarPath)
  await writeFile(
    path.join(workDir, 'sidecar.zh.srt'),
    '1\n00:00:00,400 --> 00:00:01,900\n旁白第一句\n\n2\n00:00:04,200 --> 00:00:06,800\n旁白第二句\n',
    'utf8',
  )
}, { timeout: 120000 })

after(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true })
})

test('video tool contract and input validation', async () => {
  assert.equal(video.name, 'tisi_local_video')
  assert.deepEqual(video.parameters.properties.action.enum, ['info', 'frames', 'transcribe'])
  assert.equal(video.parameters.properties.cookies_path, undefined)
  assert.equal(video.isConcurrencySafe(), false)
  const rendered = video.output.render({}, { ok: true, action: 'info', duration_ms: 1 })
  assert.equal(rendered[0].type, 'text')
  assert.deepEqual(JSON.parse(rendered[0].text), { ok: true, action: 'info', duration_ms: 1 })

  await assert.rejects(() => video.execute({ action: 'look', path: voicedPath }), /tisi_local_video: action/)
  await assert.rejects(() => video.execute({ action: 'info' }), /tisi_local_video:.*路径/)
  await assert.rejects(
    () => video.execute({ action: 'info', path: 'https://example.com/a.mp4' }),
    /只支持本地视频文件/,
  )
  await assert.rejects(
    () => video.execute({ action: 'info', path: path.join(workDir, 'not-a-video.txt') }),
    /不支持的视频扩展名/,
  )
  await assert.rejects(
    () => video.execute({ action: 'info', path: path.join(workDir, 'missing.mp4') }),
    /找不到视频文件/,
  )
  await assert.rejects(
    () => video.execute({ action: 'frames', path: voicedPath, count: 0 }),
    /count/,
  )
  await assert.rejects(
    () => video.execute({ action: 'frames', path: voicedPath, count: 4, times_ms: [1000] }),
    /不能同时/,
  )
  await assert.rejects(
    () => video.execute({ action: 'frames', path: voicedPath, times_ms: [1000, -1] }),
    /times_ms/,
  )
  await assert.rejects(
    () => video.execute({ action: 'transcribe', path: voicedPath, mode: 'voice' }),
    /mode/,
  )
  await assert.rejects(
    () => video.execute({ action: 'transcribe', path: voicedPath, chunk_seconds: 3 }),
    /chunk_seconds/,
  )
  await assert.rejects(
    () => video.execute({ action: 'info', path: voicedPath, surprise: true }),
    /不接受参数 surprise/,
  )
  await assert.rejects(
    () => video.execute({ action: 'import', path: voicedPath }),
    /tisi_local_video: action/,
  )
  await assert.rejects(
    () => video.execute({ action: 'frames', path: voicedPath, cookies_path: 'cookies.txt' }),
    /不接受参数 cookies_path/,
  )

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => video.execute({ action: 'info', path: voicedPath }, { signal: controller.signal }),
    (error) => error.name === 'AbortError' && /tisi_local_video:.*已取消/.test(error.message),
  )
})

test('info reports duration, streams, and subtitles from ffprobe', async () => {
  const info = await video.execute({ action: 'info', path: subbedPath })
  assert.equal(info.ok, true)
  assert.equal(info.action, 'info')
  assert.equal(info.width, 320)
  assert.equal(info.height, 240)
  assert.ok(info.duration_ms >= 7800 && info.duration_ms <= 8200, `duration ${info.duration_ms}`)
  assert.equal(info.has_video, true)
  assert.equal(info.has_audio, true)
  assert.equal(info.has_subtitle, true)
  assert.equal(info.video_streams.length, 1)
  assert.equal(info.video_streams[0].codec_name, 'h264')
  assert.equal(info.audio_streams.length, 1)
  assert.equal(info.subtitle_streams.length, 1)
  assert.equal(info.subtitle_streams[0].codec_name, 'mov_text')
  assert.equal(info.subtitle_streams[0].language, 'chi')
  assert.equal(info.size_bytes > 0, true)
})

test('frames extracts requested timestamps as valid PNGs with colors and a manifest', async () => {
  const result = await video.execute({
    action: 'frames',
    path: voicedPath,
    times_ms: [5000, 1000, 1000],
  })
  assert.equal(result.ok, true)
  assert.equal(result.action, 'frames')
  assert.deepEqual(result.frames.map((f) => f.time_ms), [1000, 5000])
  assert.equal(result.requested_times_ms.length, 2)

  for (const frame of result.frames) {
    const bytes = await readFile(frame.path)
    const png = decodePng(bytes)
    assert.equal(png.width, 320)
    assert.equal(png.height, 240)
    assert.equal(frame.width, 320)
    assert.equal(frame.height, 240)
    assert.equal(frame.bytes, bytes.length)
    const [r, g, b] = png.rgb(160, 120)
    if (frame.time_ms === 1000) {
      assert.ok(r > g + 50 && r > b + 50, `first half should be red, got ${r},${g},${b}`)
    } else {
      assert.ok(b > r + 50 && b > g + 20, `second half should be blue, got ${r},${g},${b}`)
    }
  }
  const manifest = JSON.parse(await readFile(result.manifest_path, 'utf8'))
  assert.equal(manifest.action, 'frames')
  assert.equal(manifest.frames.length, 2)
  assert.equal(manifest.frames[1].time_ms, 5000)
})

test('frames samples evenly spaced moments when count is supplied', async () => {
  const result = await video.execute({ action: 'frames', path: voicedPath, count: 4 })
  assert.equal(result.frames.length, 4)
  const times = result.frames.map((f) => f.time_ms)
  assert.deepEqual(times, [...times].sort((a, b) => a - b))
  assert.equal(new Set(times).size, 4)
  assert.ok(times[0] > 0 && times[3] < result.duration_ms)
  for (const frame of result.frames) {
    assert.ok(frame.bytes > 100)
    const header = await readFile(frame.path)
    assert.equal(header.toString('ascii', 1, 4), 'PNG')
  }
})

test('default output stays in user data, not in the plugin or source directories', async () => {
  const savedOverride = process.env.TISI_VIDEO_OUTPUT_DIR
  const savedLocalAppData = process.env.LOCALAPPDATA
  try {
    delete process.env.TISI_VIDEO_OUTPUT_DIR
    process.env.LOCALAPPDATA = path.join(workDir, 'localappdata')
    const defaultTool = createTisiVideoTool()
    const fromLocal = await defaultTool.execute({ action: 'frames', path: voicedPath, count: 1 })
    assert.equal(path.dirname(fromLocal.output_dir), path.join(workDir, 'localappdata', 'Tisi', 'video'))
    assert.equal(fromLocal.output_dir.startsWith(PACKAGE_ROOT), false)

    process.env.TISI_VIDEO_OUTPUT_DIR = path.join(workDir, 'explicit-out')
    const customTool = createTisiVideoTool()
    const fromOverride = await customTool.execute({ action: 'frames', path: voicedPath, count: 1 })
    assert.equal(path.dirname(fromOverride.output_dir), path.join(workDir, 'explicit-out'))
  } finally {
    if (savedOverride === undefined) delete process.env.TISI_VIDEO_OUTPUT_DIR
    else process.env.TISI_VIDEO_OUTPUT_DIR = savedOverride
    if (savedLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = savedLocalAppData
  }
})

test('transcribe auto uses an embedded subtitle first and writes SRT and JSON', async () => {
  const result = await video.execute({ action: 'transcribe', path: subbedPath })
  assert.equal(result.ok, true)
  assert.equal(result.action, 'transcribe')
  assert.equal(result.requested_mode, 'auto')
  assert.equal(result.mode, 'subtitle')
  assert.equal(result.source, 'subtitle')
  assert.equal(result.subtitle.source, 'embedded')
  assert.ok(Number.isInteger(result.subtitle.stream_index))
  assert.equal(result.subtitle.codec_name, 'mov_text')
  assert.equal(result.timing_precision, 'cue')
  assert.deepEqual(result.segments, [
    { start_ms: 500, end_ms: 2000, start: '00:00:00.500', end: '00:00:02.000', text: '第一句字幕' },
    { start_ms: 4500, end_ms: 7000, start: '00:00:04.500', end: '00:00:07.000', text: '第二句字幕' },
  ])
  assert.equal(result.transcript, '第一句字幕\n第二句字幕')
  const srt = await readFile(result.srt_path, 'utf8')
  assert.match(srt, /1\r?\n00:00:00,500 --> 00:00:02,000\r?\n第一句字幕/)
  assert.match(srt, /2\r?\n00:00:04,500 --> 00:00:07,000\r?\n第二句字幕/)
  const manifest = JSON.parse(await readFile(result.json_path, 'utf8'))
  assert.equal(manifest.mode, 'subtitle')
  assert.equal(manifest.segments.length, 2)
  assert.equal((await readFile(result.txt_path, 'utf8')).trim(), '第一句字幕\n第二句字幕')
  assert.equal(result.path, subbedPath)
})

test('transcribe auto uses a matching sidecar subtitle, including language suffixes', async () => {
  const result = await video.execute({ action: 'transcribe', path: sidecarPath })
  assert.equal(result.mode, 'subtitle')
  assert.equal(result.source, 'subtitle')
  assert.equal(result.subtitle.source, 'sidecar')
  assert.equal(path.basename(result.subtitle.path), 'sidecar.zh.srt')
  assert.deepEqual(result.segments.map((s) => s.text), ['旁白第一句', '旁白第二句'])
  assert.equal(result.segments[0].start_ms, 400)
  assert.equal(result.segments[1].end_ms, 6800)
})

test('transcribe explicit subtitle fails clearly when no subtitle exists', async () => {
  await assert.rejects(
    () => video.execute({ action: 'transcribe', path: voicedPath, mode: 'subtitle' }),
    /没有可用字幕/,
  )
})

test('transcribe auto falls back to offline audio recognition with chunk timestamps', async () => {
  const result = await video.execute({
    action: 'transcribe',
    path: voicedPath,
    chunk_seconds: 4,
  })
  assert.equal(result.mode, 'audio')
  assert.equal(result.source, 'audio')
  assert.equal(result.requested_mode, 'auto')
  assert.equal(result.timing_precision, 'chunk')
  assert.equal(result.chunk_seconds, 4)
  assert.match(result.language, /zh-CN/i)
  assert.match(result.recognizer, /Speech Recognizer/i)
  assert.ok(result.segments.length >= 2, `expected two non-empty chunks, got ${JSON.stringify(result.segments)}`)
  assert.equal(result.segments[0].start_ms, 0)
  assert.equal(result.segments[0].end_ms, 4000)
  assert.equal(result.segments[1].start_ms, 4000)
  assert.ok(result.segments.every((s) => s.end_ms > s.start_ms && s.text.length > 0))
  assert.match(result.transcript, /天气/)
  assert.match(result.transcript, /出去|走/)
  assert.equal((await readFile(result.srt_path, 'utf8')).includes('今天天气不错'), true)
  assert.equal(JSON.parse(await readFile(result.json_path, 'utf8')).timing_precision, 'chunk')
  assert.equal(result.audio.wav_removed, true)
})

test('transcribe explicit audio ignores available embedded subtitles', async () => {
  const result = await video.execute({
    action: 'transcribe',
    path: subbedPath,
    mode: 'audio',
    chunk_seconds: 8,
  })
  assert.equal(result.requested_mode, 'audio')
  assert.equal(result.mode, 'audio')
  assert.equal(result.source, 'audio')
  assert.ok(result.segments.length >= 1)
  assert.equal(result.segments[0].start_ms, 0)
  assert.ok(result.segments[0].end_ms <= result.duration_ms + 20)
  assert.equal(result.transcript.includes('字幕'), false)
})
