import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { createTisiHearingTool } from '../lib/hearing-tool.js'
import { createTisiVisionTool } from '../lib/vision-tool.js'

const execFileAsync = promisify(execFile)
const PACKAGE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const VISION_PROBE = path.join(PACKAGE_ROOT, 'tests', 'bin', 'TisiVisionTarget.exe')
const vision = createTisiVisionTool()
const hearing = createTisiHearingTool()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate, timeoutMs = 5000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(intervalMs)
  }
  throw lastError || new Error('waitFor timed out')
}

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
    channels,
    rgb(x, y) {
      assert.ok(x >= 0 && x < width && y >= 0 && y < height, 'pixel out of bounds')
      const index = y * stride + x * channels
      return [pixels[index], pixels[index + 1], pixels[index + 2]]
    },
  }
}

test('vision tool contract and input validation', async () => {
  assert.equal(vision.name, 'tisi_vision')
  assert.deepEqual(vision.parameters.properties.action.enum, ['capture', 'windows'])
  assert.equal(vision.isConcurrencySafe(), false)
  const rendered = vision.output.render({}, { ok: true, count: 0 })
  assert.equal(rendered[0].type, 'text')
  assert.deepEqual(JSON.parse(rendered[0].text), { ok: true, count: 0 })

  await assert.rejects(() => vision.execute({ action: 'look' }), /tisi_vision: action/)
  await assert.rejects(() => vision.execute({ action: 'windows', x: 1 }), /不接受参数 x/)
  await assert.rejects(
    () =>
      vision.execute({
        action: 'capture',
        window: 123,
        region: { x: 0, y: 0, width: 10, height: 10 },
      }),
    /不能同时提供/,
  )
  await assert.rejects(
    () => vision.execute({ action: 'capture', region: { x: 0, y: 0, width: 10 } }),
    /缺少字段 height/,
  )
  await assert.rejects(
    () => vision.execute({ action: 'capture', region: { x: 0, y: 0, width: 0, height: 10 } }),
    /必须大于 0/,
  )
  await assert.rejects(
    () => vision.execute({ action: 'capture', window: 1.5 }),
    /必须是正的窗口句柄整数/,
  )
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => vision.execute({ action: 'windows' }, { signal: controller.signal }),
    (error) => error.name === 'AbortError',
  )
})

test('vision lists visible windows with the documented shape', async () => {
  const result = await vision.execute({ action: 'windows' })
  assert.equal(result.ok, true)
  assert.equal(result.action, 'windows')
  assert.equal(result.count, result.windows.length)
  assert.ok(Array.isArray(result.windows))
  for (const item of result.windows) {
    assert.equal(typeof item.hwnd, 'number')
    assert.ok(item.hwnd > 0)
    assert.equal(typeof item.title, 'string')
    assert.ok(item.title.length > 0)
    assert.equal(typeof item.process, 'string')
    assert.ok(Number.isInteger(item.pid))
    assert.ok(item.rect.width > 0 && item.rect.height > 0)
    assert.equal(typeof item.minimized, 'boolean')
  }
})

test('vision captures a region as a valid PNG', async () => {
  const result = await vision.execute({
    action: 'capture',
    region: { x: 0, y: 0, width: 96, height: 64 },
  })
  try {
    assert.equal(result.ok, true)
    assert.equal(result.action, 'capture')
    assert.equal(result.source, 'region')
    assert.deepEqual(result.region, { x: 0, y: 0, width: 96, height: 64 })
    assert.equal(result.width, 96)
    assert.equal(result.height, 64)
    assert.ok(path.isAbsolute(result.path))
    assert.ok(result.path.startsWith(path.join(PACKAGE_ROOT, 'captures')))
    const file = await readFile(result.path)
    assert.equal(file.length, result.bytes)
    const png = decodePng(file)
    assert.equal(png.width, 96)
    assert.equal(png.height, 64)
  } finally {
    await unlink(result.path).catch(() => {})
  }
})

test('vision finds, captures, and reads pixels from a known probe window', { timeout: 30000 }, async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'tisi-vision-test-'))
  const readyFile = path.join(outDir, 'vision-ready.json')
  let child
  let shotPath
  try {
    child = spawn(VISION_PROBE, [outDir, '15000'], { stdio: 'ignore' })
    await waitFor(() => existsSync(readyFile), 8000, 100)
    const ready = JSON.parse(await readFile(readyFile, 'utf8'))

    let listed
    await waitFor(async () => {
      const result = await vision.execute({ action: 'windows' })
      listed = result.windows.find((item) => item.hwnd === ready.hwnd)
      return listed
    }, 5000, 150)
    assert.equal(listed.process, 'TisiVisionTarget')
    assert.equal(listed.title, ready.title)
    assert.equal(listed.minimized, false)
    assert.ok(listed.rect.width >= 520 && listed.rect.height >= 300)

    const result = await vision.execute({ action: 'capture', window: ready.hwnd })
    shotPath = result.path
    assert.equal(result.ok, true)
    assert.equal(result.action, 'capture')
    assert.equal(result.source, 'window')
    assert.equal(result.window, ready.hwnd)
    assert.ok(result.width >= 520 && result.height >= 300)
    assert.ok(result.path.startsWith(path.join(PACKAGE_ROOT, 'captures')))

    const png = decodePng(await readFile(result.path))
    assert.equal(png.width, result.width)
    assert.equal(png.height, result.height)
    const sampleX = Math.round(ready.swatchScreenCenter.x - result.region.x)
    const sampleY = Math.round(ready.swatchScreenCenter.y - result.region.y)
    assert.ok(sampleX >= 0 && sampleX < png.width, 'probe swatch is inside the capture horizontally')
    assert.ok(sampleY >= 0 && sampleY < png.height, 'probe swatch is inside the capture vertically')
    const [r, g, b] = png.rgb(sampleX, sampleY)
    assert.ok(Math.abs(r - ready.swatchColor.r) <= 6, `red channel ${r} should match the probe swatch`)
    assert.ok(Math.abs(g - ready.swatchColor.g) <= 6, `green channel ${g} should match the probe swatch`)
    assert.ok(Math.abs(b - ready.swatchColor.b) <= 6, `blue channel ${b} should match the probe swatch`)
  } finally {
    if (shotPath) await rm(shotPath, { force: true })
    if (child && child.exitCode === null) child.kill()
    await rm(outDir, { recursive: true, force: true })
  }
})

test('hearing tool contract and input validation', async () => {
  assert.equal(hearing.name, 'tisi_hearing')
  assert.deepEqual(hearing.parameters.properties.action.enum, ['devices', 'listen', 'transcribe'])
  assert.equal(hearing.isConcurrencySafe(), false)
  assert.equal(hearing.timeoutMs, 60000)
  const rendered = hearing.output.render({}, { ok: true })
  assert.deepEqual(JSON.parse(rendered[0].text), { ok: true })

  await assert.rejects(() => hearing.execute({ action: 'shout' }), /tisi_hearing: action/)
  await assert.rejects(() => hearing.execute({ action: 'devices', x: 1 }), /不接受参数 x/)
  await assert.rejects(() => hearing.execute({ action: 'listen', duration_ms: 499 }), /500 到 30000/)
  await assert.rejects(() => hearing.execute({ action: 'listen', duration_ms: 30001 }), /500 到 30000/)
  await assert.rejects(() => hearing.execute({ action: 'listen', transcribe: 'yes' }), /布尔值/)
  await assert.rejects(() => hearing.execute({ action: 'transcribe' }), /需要 audio_path/)
  await assert.rejects(
    () => hearing.execute({ action: 'transcribe', audio_path: 'voice.mp3' }),
    /必须指向 \.wav 文件/,
  )
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => hearing.execute({ action: 'devices' }, { signal: controller.signal }),
    (error) => error.name === 'AbortError',
  )
})

test('hearing lists input devices', async () => {
  const result = await hearing.execute({ action: 'devices' })
  assert.equal(result.ok, true)
  assert.equal(result.action, 'devices')
  assert.equal(result.count, result.devices.length)
  assert.ok(result.count >= 0)
  for (const device of result.devices) {
    assert.ok(Number.isInteger(device.index))
    assert.ok(device.name.length > 0)
    assert.ok(device.channels > 0)
  }
})

test('hearing transcribes a locally synthesized Chinese WAV', { timeout: 30000 }, async (t) => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'tisi-hearing-test-'))
  const wav = path.join(outDir, 'fixture.wav')
  try {
    const escaped = wav.replace(/'/g, "''")
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      "$voice = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'zh-CN*' } | Select-Object -First 1",
      'if (-not $voice) { exit 7 }',
      '$s.SelectVoice($voice.VoiceInfo.Name)',
      '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
      `$s.SetOutputToWaveFile('${escaped}', $fmt)`,
      "$s.Speak('今天天气不错，我们出去走走吧。')",
      '$s.Dispose()',
    ].join('\n')
    let unavailable = false
    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        timeout: 20000,
      })
    } catch (error) {
      if (error.code === 7 || /Voice|语音|Speak|Synthesi/i.test(String(error.stderr || error.message))) {
        unavailable = true
      } else {
        throw error
      }
    }
    if (unavailable) {
      t.skip('no local Chinese TTS voice to synthesize a fixture')
      return
    }
    const result = await hearing.execute({ action: 'transcribe', audio_path: wav })
    assert.equal(result.ok, true)
    assert.equal(result.action, 'transcribe')
    assert.equal(result.language, 'zh-CN')
    assert.match(result.recognizer, /Speech Recognizer/i)
    assert.ok(result.transcript.length >= 4, 'transcript should not be empty')
    assert.match(result.transcript, /天气/)
    assert.ok(result.segments >= 1)
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
})

test('hearing records from the default microphone and transcribes', { timeout: 25000 }, async (t) => {
  const devices = await hearing.execute({ action: 'devices' })
  if (devices.count === 0) {
    t.skip('no audio input device on this machine')
    return
  }
  let result
  try {
    result = await hearing.execute({ action: 'listen', duration_ms: 800, transcribe: true })
  } catch (error) {
    if (/未检测到音频输入|没有可用的音频输入|无法打开录音设备/.test(error.message)) {
      t.skip(`microphone unavailable: ${error.message}`)
      return
    }
    throw error
  }
  try {
    assert.equal(result.ok, true)
    assert.equal(result.action, 'listen')
    assert.equal(result.sample_rate, 16000)
    assert.equal(result.channels, 1)
    assert.equal(result.bits, 16)
    assert.equal(result.transcribed, true, result.transcript_error || 'expected a transcript')
    assert.equal(typeof result.transcript, 'string')
    assert.ok(result.recorded_ms >= 700 && result.recorded_ms <= 1100)
    assert.ok(result.bytes > 44)
    assert.ok(Number.isFinite(result.peak_dbfs) && Number.isFinite(result.rms_dbfs))
    assert.ok(result.path.startsWith(path.join(PACKAGE_ROOT, 'captures', 'audio')))
    const wav = await readFile(result.path)
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
    assert.equal(wav.readUInt16LE(20), 1)
    assert.equal(wav.readUInt16LE(22), 1)
    assert.equal(wav.readUInt32LE(24), 16000)
    assert.equal(wav.readUInt16LE(34), 16)
    assert.equal(wav.toString('ascii', 36, 40), 'data')
  } finally {
    if (result?.path) await rm(result.path, { force: true })
  }
})
