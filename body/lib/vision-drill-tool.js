import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { abortError, runNativeHelper } from './native-helper.js'
import { createTisiTrainingTool } from './training-tool.js'

const DEFAULT_DATA_DIR = fileURLToPath(new URL('../training/', import.meta.url))
const HELPER_PATH = fileURLToPath(new URL('../bin/TisiVisionDrill.exe', import.meta.url))
const TOOL_NAME = 'tisi_vision_drill'
const ACTIONS = ['new', 'answer', 'abandon', 'stats']
const KINDS = ['number', 'color', 'button']
const COLOR_NAMES = ['红', '橙', '黄', '绿', '蓝', '紫', '粉', '灰']
const ENGLISH_COLORS = {
  orange: '橙',
  yellow: '黄',
  green: '绿',
  purple: '紫',
  pink: '粉',
  gray: '灰',
  grey: '灰',
  red: '红',
  blue: '蓝',
}

const KIND_INFO = {
  number: {
    label: '数字题',
    skill: 'read_number',
    question: '卡片上的 4 位编号是什么？只填数字。',
    answerFormat: '4 位数字，例如 4827',
  },
  color: {
    label: '颜色题',
    skill: 'identify_color',
    question: '卡片上的目标色块是什么颜色？只填颜色名：红、橙、黄、绿、蓝、紫、粉或灰。',
    answerFormat: '红、橙、黄、绿、蓝、紫、粉、灰 中的一个字',
  },
  button: {
    label: '按钮题',
    skill: 'locate_button',
    question: '找到写着“提交”的按钮。它的中心坐标在哪里？用 (x, y) 回答，以图片左上角为原点；点落在按钮内算对。',
    answerFormat: '(x, y)，760×480 图片上的像素坐标',
  },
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
        'new 出新题并返回一张练习卡；answer 提交答案、自动核对并写入训练账本；abandon 放弃未作答的题；stats 看这个练习场的正确率和分项。',
    },
    kind: {
      type: 'string',
      enum: KINDS,
      description:
        '仅 new 使用：指定题型，不填则随机。number 读 4 位编号；color 认目标色块；button 找“提交”按钮的中心坐标。',
    },
    drill_id: {
      type: 'string',
      description: '仅 answer / abandon 使用：new 返回的 drill_id，例如 vd-abc123-ab12cd34。',
    },
    answer: {
      type: 'string',
      description:
        '仅 answer 使用（必填）：你的答案，最多 500 字符。数字题填 4 位数字；颜色题填一个颜色名；按钮题填 (x, y)。',
    },
  },
}

const DESCRIPTION = [
  '蒂西的自动视觉练习场：随机生成一张 760×480 的视觉练习卡（不弹真实窗口、不截你的桌面、不移动鼠标），读图作答后立刻核对，并把这次结果自动记进 tisi_training（sense=vision）。',
  '流程：action="new"（可带 kind=number/color/button，省略则随机）拿到 drill_id、question、answer_format 和 image_path → 用内置 read_image 打开 image_path 真正看图；答题前不要读取 meta.json → 用 action="answer" 提交 drill_id 和 answer。',
  'answer 会返回 correct、truth、feedback，并自动追加训练账本；答错时会附一条自动生成的纠正 lesson，方便以后用 notes 复习。',
  'action="abandon" 可以放弃未作答的题；action="stats" 返回这个练习场的作答数、正确率和按题型统计。题卡和答案标签永久保存在 training/vision-drills/，以后可作为监督学习的数据。',
  '题型：number 读 4 位编号；color 认目标色块（红/橙/黄/绿/蓝/紫/粉/灰）；button 给出“提交”按钮的像素中心坐标 (x,y)，点落在按钮矩形内算对。',
].join('')

function fail(message) {
  throw new Error(`${TOOL_NAME}: ${message}`)
}

function present(value) {
  return value !== undefined && value !== null
}

function isRecordObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function checkKeys(raw, allowed) {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) fail(`不接受参数 ${key}`)
  }
}

function normalizeKind(value) {
  if (!present(value)) return undefined
  if (typeof value !== 'string' || !KINDS.includes(value)) {
    fail(`参数 kind 必须是 ${KINDS.join('、')} 之一`)
  }
  return value
}

function normalizeDrillId(value) {
  if (!present(value)) fail('缺少参数 drill_id')
  if (typeof value !== 'string' || !/^vd-[a-z0-9]+-[a-f0-9]{8}$/.test(value)) {
    fail('参数 drill_id 格式不对，要用 action="new" 返回的编号')
  }
  return value
}

function normalize(raw) {
  if (!isRecordObject(raw)) fail('参数必须是一个对象')
  const action = raw.action
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    fail(`action 必须是 ${ACTIONS.join('、')} 之一`)
  }

  if (action === 'new') {
    checkKeys(raw, ['action', 'kind'])
    return { action, kind: normalizeKind(raw.kind) }
  }
  if (action === 'answer') {
    checkKeys(raw, ['action', 'drill_id', 'answer'])
    if (typeof raw.answer !== 'string') fail('缺少参数 answer，且必须是字符串')
    const answer = raw.answer.trim()
    if (answer.length === 0) fail('参数 answer 不能为空')
    if (answer.length > 500) fail('参数 answer 最多 500 字符')
    return { action, drillId: normalizeDrillId(raw.drill_id), answer }
  }
  if (action === 'abandon') {
    checkKeys(raw, ['action', 'drill_id'])
    return { action, drillId: normalizeDrillId(raw.drill_id) }
  }
  checkKeys(raw, ['action'])
  return { action }
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

function accuracy(correct, total) {
  return total === 0 ? null : round4(correct / total)
}

function makeId(now) {
  return `vd-${now.getTime().toString(36)}-${randomBytes(4).toString('hex')}`
}

function metaPath(drillsDir, drillId) {
  return path.join(drillsDir, drillId, 'meta.json')
}

async function loadMeta(drillsDir, drillId) {
  let text
  try {
    text = await readFile(metaPath(drillsDir, drillId), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') fail(`找不到这次练习（${drillId}）；先用 action="new" 出新题`)
    fail(`读取练习失败：${error.message}`)
  }
  try {
    const meta = JSON.parse(text)
    if (!isRecordObject(meta)) throw new Error('not an object')
    return meta
  } catch (error) {
    fail(`练习记录损坏（${drillId}）：${error.message}`)
  }
}

async function saveMeta(drillsDir, meta) {
  meta.updated_at = new Date().toISOString()
  try {
    await writeFile(metaPath(drillsDir, meta.id), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  } catch (error) {
    fail(`保存练习记录失败：${error.message}`)
  }
}

function colorHex(rgb) {
  return `#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

function describeAccepted(kind, data) {
  if (kind === 'number') {
    if (typeof data.code !== 'string' || !/^\d{4}$/.test(data.code)) fail('出题助手返回的编号无效')
    return { accepted: { code: data.code }, truth: data.code }
  }
  if (kind === 'color') {
    if (!COLOR_NAMES.includes(data.color_name)) fail('出题助手返回的颜色名无效')
    const rgb = [data.r, data.g, data.b]
    if (rgb.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
      fail('出题助手返回的颜色值无效')
    }
    return {
      accepted: { color: data.color_name, rgb, hex: colorHex(rgb) },
      truth: data.color_name,
    }
  }

  const rect = data.target_rect
  if (
    !isRecordObject(rect) ||
    !['x', 'y', 'width', 'height'].every((key) => Number.isInteger(rect[key])) ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    data.target !== '提交'
  ) {
    fail('出题助手返回的按钮位置无效')
  }
  const center = {
    x: Math.round(rect.x + rect.width / 2),
    y: Math.round(rect.y + rect.height / 2),
  }
  return {
    accepted: {
      target: data.target,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      center,
      buttons: data.buttons,
    },
    truth: `(${center.x}, ${center.y})`,
  }
}

function canonicalColor(text) {
  const normalized = text.normalize('NFKC').toLowerCase()
  let bestIndex = -1
  let found
  for (const name of COLOR_NAMES) {
    const index = normalized.lastIndexOf(name)
    if (index > bestIndex) {
      bestIndex = index
      found = name
    }
  }
  for (const [word, name] of Object.entries(ENGLISH_COLORS)) {
    const index = normalized.lastIndexOf(word)
    if (index > bestIndex) {
      bestIndex = index
      found = name
    }
  }
  return found
}

function parseCoordinates(text) {
  const normalized = text.normalize('NFKC')
  const parenthesized = normalized.match(/\(\s*(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)\s*\)/)
  if (parenthesized) return [Number(parenthesized[1]), Number(parenthesized[2])]
  const numbers = normalized.match(/-?\d+(?:\.\d+)?/g) || []
  if (numbers.length < 2) return null
  return [Number(numbers[0]), Number(numbers[1])]
}

function judge(meta, answer) {
  if (meta.kind === 'number') {
    const digits = answer.normalize('NFKC').replace(/[^0-9]/g, '')
    return digits === meta.accepted.code
  }
  if (meta.kind === 'color') return canonicalColor(answer) === meta.accepted.color
  if (meta.kind === 'button') {
    const point = parseCoordinates(answer)
    if (!point) return false
    const [x, y] = point
    const rect = meta.accepted.rect
    return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
  }
  return false
}

function clipAnswer(answer) {
  const compact = answer.replace(/\s+/g, ' ').trim()
  return compact.length > 80 ? `${compact.slice(0, 80)}…` : compact
}

function autoLesson(meta, answer) {
  const got = clipAnswer(answer)
  if (meta.kind === 'number') {
    return `这题编号是 ${meta.truth}，我答成了“${got}”。下次从左到右逐位看清，不要只扫一眼。`
  }
  if (meta.kind === 'color') {
    return `这题目标色块是${meta.truth}，我答成了“${got}”。下次先把色块颜色和颜色名一一对照。`
  }
  return `这题提交按钮的中心在 ${meta.truth}，我答成了“${got}”。下次先找到写着“提交”的按钮，再按图片宽高估中心坐标。`
}

function feedback(meta, correct) {
  if (correct) return '答对了。'
  if (meta.kind === 'button') {
    const rect = meta.accepted.rect
    return `答错了，提交按钮的中心是 ${meta.truth}，矩形范围 x=${rect.x}, y=${rect.y}, 宽 ${rect.width}, 高 ${rect.height}；点落在矩形内算对。`
  }
  return `答错了，正确答案是 ${meta.truth}。`
}

async function summarizeDrills(drillsDir) {
  const perKind = new Map(KINDS.map((kind) => [kind, { kind, label: KIND_INFO[kind].label, answered: 0, correct: 0 }]))
  let entries
  try {
    entries = await readdir(drillsDir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') entries = []
    else fail(`读取练习场统计失败：${error.message}`)
  }

  let open = 0
  let abandoned = 0
  let invalid = 0
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    let meta
    try {
      meta = JSON.parse(await readFile(path.join(drillsDir, entry.name, 'meta.json'), 'utf8'))
      if (!isRecordObject(meta) || !perKind.has(meta.kind)) throw new Error('bad meta')
    } catch {
      invalid += 1
      continue
    }
    if (meta.status === 'open') open += 1
    else if (meta.status === 'abandoned') abandoned += 1
    else if (meta.status === 'answered' && typeof meta.correct === 'boolean') {
      const row = perKind.get(meta.kind)
      row.answered += 1
      if (meta.correct) row.correct += 1
    } else invalid += 1
  }

  const byKind = [...perKind.values()].map((row) => ({
    kind: row.kind,
    label: row.label,
    answered: row.answered,
    correct: row.correct,
    accuracy: accuracy(row.correct, row.answered),
  }))
  const answered = byKind.reduce((sum, row) => sum + row.answered, 0)
  const correct = byKind.reduce((sum, row) => sum + row.correct, 0)
  return {
    answered,
    correct,
    accuracy: accuracy(correct, answered),
    by_kind: byKind,
    open,
    abandoned,
    invalid_records: invalid,
  }
}

async function createDrill(args, { drillsDir, helperPath, signal }) {
  const kind = args.kind ?? KINDS[randomBytes(1)[0] % KINDS.length]
  const info = KIND_INFO[kind]
  const now = new Date()
  const id = makeId(now)
  const dir = path.join(drillsDir, id)
  const imagePath = path.join(dir, 'card.png')
  const seed = randomBytes(4).readUInt32BE(0) & 0x7fffffff

  try {
    await mkdir(dir, { recursive: true })
    const data = await runNativeHelper({
      helperPath,
      toolName: TOOL_NAME,
      kind: '视觉练习',
      args: ['render', imagePath, String(seed), kind],
      signal,
    })
    if (!isRecordObject(data) || data.kind !== kind) fail('出题助手返回的题型不对')
    if (!Number.isInteger(data.width) || !Number.isInteger(data.height) || data.width <= 0 || data.height <= 0) {
      fail('出题助手返回的图片尺寸无效')
    }
    const { accepted, truth } = describeAccepted(kind, data)
    const meta = {
      id,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      status: 'open',
      kind,
      kind_label: info.label,
      skill: info.skill,
      question: info.question,
      answer_format: info.answerFormat,
      image: 'card.png',
      width: data.width,
      height: data.height,
      truth,
      accepted,
      render: { seed: data.seed },
    }
    await saveMeta(drillsDir, meta)
    return {
      ok: true,
      action: 'new',
      drill_id: id,
      kind,
      kind_label: info.label,
      skill: info.skill,
      question: info.question,
      answer_format: info.answerFormat,
      image_path: imagePath,
      width: meta.width,
      height: meta.height,
      next_step:
        '先用 read_image 打开 image_path 真正看图，再用 tisi_vision_drill action="answer" 提交 drill_id 和 answer；答题前不要读取 meta.json。',
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    if (typeof error?.message === 'string' && error.message.startsWith(`${TOOL_NAME}:`)) throw error
    throw new Error(`${TOOL_NAME}: 出题失败：${error.message || error}`)
  }
}

async function answerDrill(args, { drillsDir, training, signal }) {
  const meta = await loadMeta(drillsDir, args.drillId)
  if (meta.status === 'answered') fail('这次练习已经作答过，不能重复记账；用 action="new" 再出一题')
  if (meta.status === 'abandoned') fail('这次练习已经放弃；用 action="new" 再出一题')
  if (meta.status !== 'open') fail('这次练习的状态不对，先重新出题')

  const correct = judge(meta, args.answer)
  const lesson = correct ? undefined : autoLesson(meta, args.answer)
  const recordInput = {
    action: 'record',
    sense: 'vision',
    skill: meta.skill,
    ok: correct,
    prompt: meta.question,
    answer: args.answer,
    truth: meta.truth,
  }
  if (lesson) recordInput.lesson = lesson
  let recorded
  try {
    recorded = await training.execute(recordInput, { signal })
  } catch (error) {
    if (error?.name === 'AbortError') throw abortError(TOOL_NAME, '视觉练习')
    if (typeof error?.message === 'string' && error.message.startsWith('tisi_training:')) {
      fail(error.message.replace(/^tisi_training:\s*/, ''))
    }
    throw error
  }

  meta.status = 'answered'
  meta.answer = args.answer
  meta.correct = correct
  meta.attempt_id = recorded.attempt.id
  meta.answered_at = new Date().toISOString()
  if (lesson) meta.lesson = lesson
  await saveMeta(drillsDir, meta)

  const result = {
    ok: true,
    action: 'answer',
    drill_id: meta.id,
    kind: meta.kind,
    kind_label: meta.kind_label,
    skill: meta.skill,
    correct,
    answer: args.answer,
    truth: meta.truth,
    feedback: feedback(meta, correct),
    attempt: recorded.attempt,
    progress: recorded.progress,
    drill_stats: await summarizeDrills(drillsDir),
  }
  if (lesson) result.lesson = lesson
  return result
}

async function abandonDrill(args, { drillsDir }) {
  const meta = await loadMeta(drillsDir, args.drillId)
  if (meta.status === 'answered') fail('已经作答的练习不能放弃')
  if (meta.status === 'abandoned') {
    return { ok: true, action: 'abandon', drill_id: meta.id, kind: meta.kind, changed: false, status: 'abandoned' }
  }
  meta.status = 'abandoned'
  meta.abandoned_at = new Date().toISOString()
  await saveMeta(drillsDir, meta)
  return { ok: true, action: 'abandon', drill_id: meta.id, kind: meta.kind, changed: true, status: 'abandoned' }
}

async function perform(args, context) {
  if (context.signal?.aborted) throw abortError(TOOL_NAME, '视觉练习')
  if (args.action === 'new') return createDrill(args, context)
  if (args.action === 'answer') return answerDrill(args, context)
  if (args.action === 'abandon') return abandonDrill(args, context)
  return { ok: true, action: 'stats', ...(await summarizeDrills(context.drillsDir)) }
}

export function createTisiVisionDrillTool(options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR
  const helperPath = options.helperPath ?? HELPER_PATH
  const drillsDir = path.join(dataDir, 'vision-drills')
  const training = createTisiTrainingTool({ dataDir })
  let tail = Promise.resolve()

  function enqueue(task) {
    const run = tail.then(task, task)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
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
    timeoutMs: 30000,
    isConcurrencySafe() {
      return false
    },
    async execute(rawArgs, exec) {
      const args = normalize(rawArgs)
      return enqueue(() => perform(args, { drillsDir, helperPath, training, signal: exec?.signal }))
    },
  }
}
