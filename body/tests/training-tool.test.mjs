import assert from 'node:assert/strict'
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTisiTrainingTool } from '../lib/training-tool.js'

async function freshTool(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tisi-training-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tool = createTisiTrainingTool({ dataDir: dir })
  const signal = new AbortController().signal
  return { dir, tool, call: (args) => tool.execute(args, { signal }) }
}

async function seed(call) {
  const rows = [
    ['vision', 'read_chart', true],
    ['vision', 'read_chart', false],
    ['vision', 'color', true],
    ['hearing', 'speech', true],
    ['hearing', 'speech', false],
    ['action', 'drag', true],
  ]
  for (const [sense, skill, ok] of rows) {
    await call({ action: 'record', sense, skill, ok, prompt: `${sense} ${skill} ${ok}` })
  }
  return rows
}

test('training tool exposes its contract and renders JSON text', () => {
  const tool = createTisiTrainingTool()
  assert.equal(tool.name, 'tisi_training')
  assert.equal(tool.isConcurrencySafe(), false)
  assert.equal(tool.timeoutMs, 15000)
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.deepEqual(tool.parameters.properties.action.enum, ['record', 'stats', 'history', 'notes'])
  assert.deepEqual(tool.parameters.properties.sense.enum, ['vision', 'hearing', 'action', 'other'])
  const blocks = tool.output.render({}, { ok: true, action: 'stats', total: 0 })
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'text')
  assert.deepEqual(JSON.parse(blocks[0].text), { ok: true, action: 'stats', total: 0 })
})

test('training tool rejects bad arguments before touching the ledger', async (t) => {
  const { call, dir } = await freshTool(t)
  await assert.rejects(call(null), /tisi_training: 参数必须是一个对象/)
  await assert.rejects(call([]), /参数必须是一个对象/)
  await assert.rejects(call({}), /action 必须是/)
  await assert.rejects(call({ action: 'teach' }), /action 必须是/)
  await assert.rejects(call({ action: 'stats', limit: 3 }), /不接受参数 limit/)
  await assert.rejects(call({ action: 'stats', sense: 'smell' }), /sense 必须是/)
  await assert.rejects(call({ action: 'stats', skill: '1bad' }), /skill 必须以英文字母开头/)

  await assert.rejects(call({ action: 'record', sense: 'vision', skill: 'read_chart', prompt: 'x' }), /ok 必须是布尔值/)
  await assert.rejects(
    call({ action: 'record', sense: 'vision', skill: 'read_chart', ok: 'true', prompt: 'x' }),
    /ok 必须是布尔值/,
  )
  await assert.rejects(
    call({ action: 'record', sense: 'vision', skill: 'read_chart', ok: true, prompt: '   ' }),
    /prompt 不能为空/,
  )
  await assert.rejects(
    call({ action: 'record', sense: 'vision', skill: 'read_chart', ok: true, prompt: 42 }),
    /prompt 必须是字符串/,
  )
  await assert.rejects(
    call({ action: 'record', sense: 'vision', skill: 'read_chart', ok: true, prompt: 'x'.repeat(2001) }),
    /prompt 最多 2000 字符/,
  )
  await assert.rejects(
    call({ action: 'record', sense: 'vision', skill: 'read_chart', ok: true, prompt: 'x', lesson: 'y'.repeat(1001) }),
    /lesson 最多 1000 字符/,
  )
  await assert.rejects(
    call({ action: 'record', sense: 'vision', skill: 'read_chart', ok: true, prompt: 'x', confidence: 0.9 }),
    /不接受参数 confidence/,
  )
  await assert.rejects(call({ action: 'history', limit: 0 }), /limit 必须是 1–50 的整数/)
  await assert.rejects(call({ action: 'history', limit: 51 }), /limit 必须是 1–50 的整数/)
  await assert.rejects(call({ action: 'notes', limit: 1.5 }), /limit 必须是 1–50 的整数/)

  const empty = await call({ action: 'stats' })
  assert.equal(empty.total, 0)
  assert.equal(empty.accuracy, null)
  assert.deepEqual(empty.by_sense, [])
  assert.deepEqual(empty.by_skill, [])
  await assert.rejects(readFile(path.join(dir, 'attempts.jsonl'), 'utf8'), { code: 'ENOENT' })
})

test('record appends JSONL and returns cumulative progress', async (t) => {
  const { call, dir, tool } = await freshTool(t)
  const first = await call({
    action: 'record',
    sense: 'vision',
    skill: 'read_chart',
    ok: true,
    prompt: '  读取仪器上的白色编号  ',
    answer: ' 7331 ',
    truth: '7331',
    lesson: ' 先找最大号的白字，再逐位核对。 ',
  })
  assert.equal(first.ok, true)
  assert.equal(first.action, 'record')
  assert.match(first.attempt.id, /^tr-[a-z0-9]+-[0-9a-f]{8}$/)
  assert.ok(!Number.isNaN(Date.parse(first.attempt.at)))
  assert.equal(first.attempt.prompt, '读取仪器上的白色编号')
  assert.equal(first.attempt.answer, '7331')
  assert.equal(first.attempt.lesson, '先找最大号的白字，再逐位核对。')
  assert.deepEqual(first.progress.overall, { total: 1, correct: 1, accuracy: 1 })
  assert.deepEqual(first.progress.sense, { total: 1, correct: 1, accuracy: 1 })
  assert.deepEqual(first.progress.skill, { total: 1, correct: 1, accuracy: 1 })

  const second = await call({
    action: 'record',
    sense: 'vision',
    skill: 'read_chart',
    ok: false,
    prompt: '读取另一张图谱',
    answer: '7731',
    truth: '7331',
  })
  assert.equal(second.progress.overall.total, 2)
  assert.equal(second.progress.overall.correct, 1)
  assert.equal(second.progress.overall.accuracy, 0.5)
  assert.deepEqual(second.progress.sense, { total: 2, correct: 1, accuracy: 0.5 })
  assert.deepEqual(second.progress.skill, { total: 2, correct: 1, accuracy: 0.5 })
  assert.notEqual(first.attempt.id, second.attempt.id)

  const lines = (await readFile(path.join(dir, 'attempts.jsonl'), 'utf8')).trim().split(/\r?\n/)
  assert.equal(lines.length, 2)
  assert.equal(JSON.parse(lines[0]).id, first.attempt.id)
  assert.equal(JSON.parse(lines[1]).id, second.attempt.id)

  const aborted = await tool.execute(
    { action: 'record', sense: 'vision', skill: 'read_chart', ok: true, prompt: '不应写入' },
    { signal: AbortSignal.abort() },
  ).then(() => 'resolved', (error) => error)
  assert.equal(aborted.name, 'AbortError')
  assert.match(aborted.message, /训练账本操作已取消/)
  assert.equal((await readFile(path.join(dir, 'attempts.jsonl'), 'utf8')).trim().split(/\r?\n/).length, 2)
})

test('stats groups and filters vision, hearing, and action attempts', async (t) => {
  const { call } = await freshTool(t)
  await seed(call)

  const all = await call({ action: 'stats' })
  assert.equal(all.total, 6)
  assert.equal(all.correct, 4)
  assert.equal(all.accuracy, 0.6667)
  assert.deepEqual(
    all.by_sense.map(({ sense, total, correct, accuracy }) => ({ sense, total, correct, accuracy })),
    [
      { sense: 'vision', total: 3, correct: 2, accuracy: 0.6667 },
      { sense: 'hearing', total: 2, correct: 1, accuracy: 0.5 },
      { sense: 'action', total: 1, correct: 1, accuracy: 1 },
    ],
  )
  const skill = (list, sense, name) => list.find((row) => row.sense === sense && row.skill === name)
  assert.deepEqual(skill(all.by_skill, 'vision', 'color'), {
    sense: 'vision',
    skill: 'color',
    total: 1,
    correct: 1,
    accuracy: 1,
  })
  assert.equal(skill(all.by_skill, 'vision', 'read_chart').total, 2)
  assert.equal(skill(all.by_skill, 'vision', 'read_chart').accuracy, 0.5)
  assert.deepEqual(all.filters, {})

  const vision = await call({ action: 'stats', sense: 'vision' })
  assert.equal(vision.total, 3)
  assert.equal(vision.correct, 2)
  assert.equal(vision.by_sense.length, 1)
  assert.equal(vision.by_skill.length, 2)
  assert.deepEqual(vision.filters, { sense: 'vision' })

  const speech = await call({ action: 'stats', skill: 'speech' })
  assert.equal(speech.total, 2)
  assert.equal(speech.accuracy, 0.5)
  assert.deepEqual(speech.by_sense.map((row) => row.sense), ['hearing'])
  assert.deepEqual(speech.filters, { skill: 'speech' })

  const none = await call({ action: 'stats', sense: 'other' })
  assert.equal(none.total, 0)
  assert.equal(none.correct, 0)
  assert.equal(none.accuracy, null)
  assert.deepEqual(none.by_sense, [])
  assert.deepEqual(none.by_skill, [])
})

test('history returns newest attempts first and respects filters and limits', async (t) => {
  const { call } = await freshTool(t)
  await seed(call)

  const latest = await call({ action: 'history' })
  assert.equal(latest.action, 'history')
  assert.equal(latest.matched, 6)
  assert.equal(latest.count, 6)
  assert.equal(latest.invalid_lines, 0)
  assert.equal(latest.attempts.length, 6)
  assert.equal(latest.attempts[0].skill, 'drag')
  assert.equal(latest.attempts[0].sense, 'action')
  assert.equal(latest.attempts[5].skill, 'read_chart')

  const two = await call({ action: 'history', limit: 2 })
  assert.equal(two.matched, 6)
  assert.equal(two.count, 2)
  assert.deepEqual(two.attempts.map((row) => row.skill), ['drag', 'speech'])

  const hearing = await call({ action: 'history', sense: 'hearing', limit: 1 })
  assert.equal(hearing.matched, 2)
  assert.equal(hearing.count, 1)
  assert.equal(hearing.attempts[0].ok, false)

  const visionChart = await call({ action: 'history', sense: 'vision', skill: 'read_chart' })
  assert.equal(visionChart.matched, 2)
  assert.deepEqual(visionChart.attempts.map((row) => row.ok), [false, true])
})

test('notes keeps only the latest lesson per skill and applies filters', async (t) => {
  const { call } = await freshTool(t)
  const rows = [
    ['vision', 'read_chart', true, '第一版经验'],
    ['vision', 'read_chart', false, '第二版经验：从左到右逐位读'],
    ['vision', 'color', true, '颜色看右下角的橙色色块'],
    ['hearing', 'speech', true, '听写会漏标点，比对时先忽略标点'],
  ]
  for (const [sense, skill, ok, lesson] of rows) {
    await call({ action: 'record', sense, skill, ok, prompt: `${skill} task`, lesson })
  }
  await call({ action: 'record', sense: 'hearing', skill: 'speech', ok: false, prompt: '没有 lesson 的任务' })

  const all = await call({ action: 'notes' })
  assert.equal(all.action, 'notes')
  assert.equal(all.count, 3)
  assert.deepEqual(all.notes.map((row) => row.skill), ['speech', 'color', 'read_chart'])
  assert.equal(all.notes.find((row) => row.skill === 'read_chart').lesson, '第二版经验：从左到右逐位读')
  assert.ok(all.notes.every((row) => typeof row.attempt_id === 'string' && typeof row.at === 'string'))

  const vision = await call({ action: 'notes', sense: 'vision' })
  assert.equal(vision.count, 2)
  assert.deepEqual(vision.notes.map((row) => row.skill), ['color', 'read_chart'])

  const chart = await call({ action: 'notes', skill: 'read_chart' })
  assert.equal(chart.count, 1)
  assert.equal(chart.notes[0].skill, 'read_chart')

  const one = await call({ action: 'notes', limit: 1 })
  assert.equal(one.count, 1)
  assert.equal(one.notes[0].skill, 'speech')
})

test('missing and damaged ledgers stay understandable and concurrent records queue', async (t) => {
  const { call, dir } = await freshTool(t)
  const emptyHistory = await call({ action: 'history' })
  assert.equal(emptyHistory.count, 0)
  assert.equal(emptyHistory.matched, 0)
  const emptyNotes = await call({ action: 'notes' })
  assert.equal(emptyNotes.count, 0)

  const writes = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      call({ action: 'record', sense: 'vision', skill: 'queue', ok: index % 2 === 0, prompt: `并发 ${index}` }),
    ),
  )
  assert.equal(writes.length, 8)
  assert.equal(writes[7].progress.skill.total, 8)
  assert.equal(writes[7].progress.skill.correct, 4)
  assert.equal(writes[7].progress.skill.accuracy, 0.5)

  await appendFile(path.join(dir, 'attempts.jsonl'), 'not-json\n[]\n', 'utf8')
  const stats = await call({ action: 'stats' })
  assert.equal(stats.total, 8)
  assert.equal(stats.invalid_lines, 2)
  assert.equal(stats.by_sense[0].skill, undefined)
  assert.equal(stats.by_skill[0].skill, 'queue')
  const history = await call({ action: 'history', limit: 1 })
  assert.equal(history.invalid_lines, 2)
  const notes = await call({ action: 'notes' })
  assert.equal(notes.invalid_lines, 2)
})
