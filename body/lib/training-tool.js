import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_DATA_DIR = fileURLToPath(new URL('../training/', import.meta.url))
const TOOL_NAME = 'tisi_training'
const ACTIONS = ['record', 'stats', 'history', 'notes']
const SENSES = ['vision', 'hearing', 'action', 'other']
const TEXT_LIMITS = { prompt: 2000, answer: 2000, truth: 2000, lesson: 1000 }
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 50

const FIELD_DESCRIPTION =
  'sense 是感觉通道（vision/hearing/action/other）；skill 是具体的练习项目，如 read_chart、color、speech；ok 表示这次做得对不对。'

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ACTIONS,
      description:
        'record 记录一次练习；stats 查看正确率与分项统计；history 回看最近练习；notes 查看每个技能最新的纠正经验。',
    },
    sense: {
      type: 'string',
      enum: SENSES,
      description: FIELD_DESCRIPTION,
    },
    skill: {
      type: 'string',
      description: '练习项目标识：英文字母开头，只含字母、数字、下划线或连字符，1–64 字符，例如 read_chart。',
    },
    ok: {
      type: 'boolean',
      description: '仅 record 使用（必填）：这次练习是否正确。',
    },
    prompt: {
      type: 'string',
      description: '仅 record 使用（必填）：这次让蒂西做什么，最多 2000 字符。',
    },
    answer: {
      type: 'string',
      description: '仅 record 使用：蒂西实际给出的答案，最多 2000 字符。',
    },
    truth: {
      type: 'string',
      description: '仅 record 使用：核对用的正确答案或期望结果，最多 2000 字符。',
    },
    lesson: {
      type: 'string',
      description: '仅 record 使用：这次得到的一句纠正经验，最多 1000 字符。notes 会为每个 sense+skill 保留最新一条。',
    },
    limit: {
      type: 'integer',
      description: '仅 history/notes 使用：返回最近多少条，1–50，默认 10。',
    },
  },
}

const DESCRIPTION = [
  '蒂西的练习本：把视觉、听觉和动作练习的真实结果记下来，统计正确率，并保存每次纠正后的经验。',
  'action="record" 追加一次尝试（sense、skill、ok 必填；prompt 描述任务；可选 answer、truth、lesson）；',
  'action="stats" 查看总正确率和按 sense、skill 分组的统计；action="history" 回看最近的完整记录；action="notes" 看每个技能最新的 lesson。',
  '这是一本本机训练与复盘账本，不会修改模型权重，也不会自动生成课程。做「尝试 → 核对 → 记录 → 复习教训」的闭环时用它。记录保存在 training/attempts.jsonl。',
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

function normalizeSense(value, { required = false } = {}) {
  if (!present(value)) {
    if (required) fail('缺少参数 sense')
    return undefined
  }
  if (typeof value !== 'string' || !SENSES.includes(value)) {
    fail(`参数 sense 必须是 ${SENSES.join('、')} 之一`)
  }
  return value
}

function normalizeSkill(value, { required = false } = {}) {
  if (!present(value)) {
    if (required) fail('缺少参数 skill')
    return undefined
  }
  if (typeof value !== 'string') fail('参数 skill 必须是字符串')
  const skill = value.trim()
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(skill)) {
    fail('参数 skill 必须以英文字母开头，只含字母、数字、下划线或连字符，长度 1–64')
  }
  return skill
}

function normalizeText(value, name, { required = false } = {}) {
  if (!present(value)) {
    if (required) fail(`缺少参数 ${name}`)
    return undefined
  }
  if (typeof value !== 'string') fail(`参数 ${name} 必须是字符串`)
  const text = value.trim()
  if (required && text.length === 0) fail(`参数 ${name} 不能为空`)
  if (text.length > TEXT_LIMITS[name]) {
    fail(`参数 ${name} 最多 ${TEXT_LIMITS[name]} 字符`)
  }
  return text.length === 0 ? undefined : text
}

function normalizeLimit(value) {
  if (!present(value)) return DEFAULT_LIMIT
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    fail(`参数 limit 必须是 1–${MAX_LIMIT} 的整数`)
  }
  return value
}

function normalize(raw) {
  if (!isRecordObject(raw)) fail('参数必须是一个对象')
  const action = raw.action
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    fail(`action 必须是 ${ACTIONS.join('、')} 之一`)
  }

  if (action === 'record') {
    checkKeys(raw, ['action', 'sense', 'skill', 'ok', 'prompt', 'answer', 'truth', 'lesson'])
    if (typeof raw.ok !== 'boolean') fail('参数 ok 必须是布尔值 true 或 false')
    return {
      action,
      sense: normalizeSense(raw.sense, { required: true }),
      skill: normalizeSkill(raw.skill, { required: true }),
      ok: raw.ok,
      prompt: normalizeText(raw.prompt, 'prompt', { required: true }),
      answer: normalizeText(raw.answer, 'answer'),
      truth: normalizeText(raw.truth, 'truth'),
      lesson: normalizeText(raw.lesson, 'lesson'),
    }
  }

  if (action === 'stats') {
    checkKeys(raw, ['action', 'sense', 'skill'])
    return {
      action,
      sense: normalizeSense(raw.sense),
      skill: normalizeSkill(raw.skill),
    }
  }

  checkKeys(raw, ['action', 'sense', 'skill', 'limit'])
  return {
    action,
    sense: normalizeSense(raw.sense),
    skill: normalizeSkill(raw.skill),
    limit: normalizeLimit(raw.limit),
  }
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

function summarize(attempts) {
  const total = attempts.length
  const correct = attempts.reduce((count, attempt) => count + (attempt.ok === true ? 1 : 0), 0)
  return { total, correct, accuracy: total === 0 ? null : round4(correct / total) }
}

function matches(attempt, filters) {
  if (filters.sense !== undefined && attempt.sense !== filters.sense) return false
  if (filters.skill !== undefined && attempt.skill !== filters.skill) return false
  return true
}

function groupBySense(attempts) {
  const groups = new Map()
  for (const attempt of attempts) {
    if (!groups.has(attempt.sense)) groups.set(attempt.sense, [])
    groups.get(attempt.sense).push(attempt)
  }
  return [...groups.entries()]
    .sort((a, b) => {
      const ai = SENSES.indexOf(a[0])
      const bi = SENSES.indexOf(b[0])
      return (ai === -1 ? SENSES.length : ai) - (bi === -1 ? SENSES.length : bi)
    })
    .map(([sense, rows]) => ({ sense, ...summarize(rows) }))
}

function groupBySkill(attempts) {
  const groups = new Map()
  for (const attempt of attempts) {
    const key = `${attempt.sense}\u0000${attempt.skill}`
    if (!groups.has(key)) groups.set(key, { sense: attempt.sense, skill: attempt.skill, rows: [] })
    groups.get(key).rows.push(attempt)
  }
  return [...groups.values()]
    .sort((a, b) => a.sense.localeCompare(b.sense) || a.skill.localeCompare(b.skill))
    .map((group) => ({ sense: group.sense, skill: group.skill, ...summarize(group.rows) }))
}

async function readLedger(dataDir) {
  let text
  try {
    text = await readFile(path.join(dataDir, 'attempts.jsonl'), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { attempts: [], invalidLines: 0 }
    fail(`读取训练记录失败：${error.message}`)
  }
  const attempts = []
  let invalidLines = 0
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const attempt = JSON.parse(line)
      if (!isRecordObject(attempt)) throw new Error('not an object')
      attempts.push(attempt)
    } catch {
      invalidLines += 1
    }
  }
  return { attempts, invalidLines }
}

function newAttemptId(now) {
  return `tr-${now.getTime().toString(36)}-${randomBytes(4).toString('hex')}`
}

async function perform(args, signal, dataDir) {
  if (signal?.aborted) {
    const error = new Error(`${TOOL_NAME}: 训练账本操作已取消`)
    error.name = 'AbortError'
    throw error
  }

  if (args.action === 'record') {
    const now = new Date()
    const attempt = {
      id: newAttemptId(now),
      at: now.toISOString(),
      sense: args.sense,
      skill: args.skill,
      ok: args.ok,
    }
    for (const key of ['prompt', 'answer', 'truth', 'lesson']) {
      if (args[key] !== undefined) attempt[key] = args[key]
    }

    const { attempts, invalidLines } = await readLedger(dataDir)
    try {
      await mkdir(dataDir, { recursive: true })
      await appendFile(path.join(dataDir, 'attempts.jsonl'), `${JSON.stringify(attempt)}\n`, 'utf8')
    } catch (error) {
      fail(`写入训练记录失败：${error.message}`)
    }
    const all = [...attempts, attempt]
    return {
      ok: true,
      action: 'record',
      attempt,
      progress: {
        overall: summarize(all),
        sense: summarize(all.filter((row) => row.sense === attempt.sense)),
        skill: summarize(all.filter((row) => row.sense === attempt.sense && row.skill === attempt.skill)),
      },
      invalid_lines: invalidLines,
    }
  }

  const { attempts, invalidLines } = await readLedger(dataDir)
  const filtered = attempts.filter((attempt) => matches(attempt, args))

  if (args.action === 'stats') {
    const filters = {}
    if (args.sense !== undefined) filters.sense = args.sense
    if (args.skill !== undefined) filters.skill = args.skill
    return {
      ok: true,
      action: 'stats',
      ...summarize(filtered),
      by_sense: groupBySense(filtered),
      by_skill: groupBySkill(filtered),
      invalid_lines: invalidLines,
      filters,
    }
  }

  if (args.action === 'history') {
    return {
      ok: true,
      action: 'history',
      matched: filtered.length,
      count: Math.min(filtered.length, args.limit),
      attempts: filtered.slice(-args.limit).reverse(),
      invalid_lines: invalidLines,
    }
  }

  const seen = new Set()
  const notes = []
  for (let index = filtered.length - 1; index >= 0 && notes.length < args.limit; index -= 1) {
    const attempt = filtered[index]
    if (typeof attempt.lesson !== 'string' || attempt.lesson.length === 0) continue
    const key = `${attempt.sense}\u0000${attempt.skill}`
    if (seen.has(key)) continue
    seen.add(key)
    notes.push({
      sense: attempt.sense,
      skill: attempt.skill,
      lesson: attempt.lesson,
      at: attempt.at,
      attempt_id: attempt.id,
    })
  }
  return {
    ok: true,
    action: 'notes',
    count: notes.length,
    notes,
    invalid_lines: invalidLines,
  }
}

export function createTisiTrainingTool(options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR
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
    timeoutMs: 15000,
    isConcurrencySafe() {
      return false
    },
    async execute(rawArgs, exec) {
      const args = normalize(rawArgs)
      return enqueue(() => perform(args, exec?.signal, dataDir))
    },
  }
}
