import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTisiTrainingTool } from '../lib/training-tool.js'
import { createTisiVisionDrillTool } from '../lib/vision-drill-tool.js'

const COLORS = ['红', '橙', '黄', '绿', '蓝', '紫', '粉', '灰']

async function freshTool(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tisi-vision-drill-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tool = createTisiVisionDrillTool({ dataDir: dir, ...options })
  const signal = new AbortController().signal
  return { dir, tool, call: (args) => tool.execute(args, { signal }) }
}

async function readMeta(dir, drillId) {
  return JSON.parse(await readFile(path.join(dir, 'vision-drills', drillId, 'meta.json'), 'utf8'))
}

test('vision drill exposes its contract and JSON renderer', () => {
  const tool = createTisiVisionDrillTool()
  assert.equal(tool.name, 'tisi_vision_drill')
  assert.equal(tool.timeoutMs, 30000)
  assert.equal(tool.isConcurrencySafe(), false)
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.deepEqual(tool.parameters.properties.action.enum, ['new', 'answer', 'abandon', 'stats'])
  assert.deepEqual(tool.parameters.properties.kind.enum, ['number', 'color', 'button'])
  const blocks = tool.output.render({}, { ok: true, action: 'stats', answered: 0 })
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'text')
  assert.deepEqual(JSON.parse(blocks[0].text), { ok: true, action: 'stats', answered: 0 })
})

test('vision drill rejects malformed arguments and handles an empty practice ground', async (t) => {
  const { dir, tool, call } = await freshTool(t)
  await assert.rejects(call(null), /tisi_vision_drill: 参数必须是一个对象/)
  await assert.rejects(call([]), /参数必须是一个对象/)
  await assert.rejects(call({}), /action 必须是/)
  await assert.rejects(call({ action: 'retry' }), /action 必须是/)
  await assert.rejects(call({ action: 'new', kind: 'math' }), /kind 必须是 number、color、button 之一/)
  await assert.rejects(call({ action: 'new', kind: 42 }), /kind 必须是/)
  await assert.rejects(call({ action: 'new', answer: '1' }), /不接受参数 answer/)
  await assert.rejects(call({ action: 'answer', answer: '1' }), /缺少参数 drill_id/)
  await assert.rejects(
    call({ action: 'answer', drill_id: '../escape', answer: '1' }),
    /drill_id 格式不对/,
  )
  await assert.rejects(call({ action: 'answer', drill_id: 'vd-abc123-ab12cd34' }), /缺少参数 answer/)
  await assert.rejects(
    call({ action: 'answer', drill_id: 'vd-abc123-ab12cd34', answer: '   ' }),
    /answer 不能为空/,
  )
  await assert.rejects(
    call({ action: 'answer', drill_id: 'vd-abc123-ab12cd34', answer: 'x'.repeat(501) }),
    /answer 最多 500 字符/,
  )
  await assert.rejects(
    call({ action: 'abandon', drill_id: 'vd-abc123-ab12cd34', answer: '1' }),
    /不接受参数 answer/,
  )
  await assert.rejects(call({ action: 'stats', kind: 'number' }), /不接受参数 kind/)

  const empty = await call({ action: 'stats' })
  assert.equal(empty.ok, true)
  assert.equal(empty.action, 'stats')
  assert.equal(empty.answered, 0)
  assert.equal(empty.correct, 0)
  assert.equal(empty.accuracy, null)
  assert.equal(empty.open, 0)
  assert.equal(empty.abandoned, 0)
  assert.equal(empty.invalid_records, 0)
  assert.deepEqual(
    empty.by_kind.map((row) => row.kind),
    ['number', 'color', 'button'],
  )

  const aborted = tool.execute(
    { action: 'new', kind: 'number' },
    { signal: AbortSignal.abort() },
  ).then(
    () => 'resolved',
    (error) => error,
  )
  assert.equal((await aborted).name, 'AbortError')
  await assert.rejects(readdir(path.join(dir, 'vision-drills')), { code: 'ENOENT' })
  await assert.rejects(readdir(path.join(dir, 'attempts.jsonl')), { code: 'ENOENT' })
})

test('a missing renderer fails cleanly without leaving a partial drill', async (t) => {
  const { dir, call } = await freshTool(t, { helperPath: path.join(os.tmpdir(), 'tisi-no-such-drill-helper.exe') })
  await assert.rejects(call({ action: 'new', kind: 'number' }), /无法启动视觉练习助手/)
  const entries = await readdir(path.join(dir, 'vision-drills'))
  assert.deepEqual(entries, [])
  const stats = await call({ action: 'stats' })
  assert.equal(stats.answered, 0)
})

test('number drills return a real PNG without leaking truth, accept spaced digits, and refuse duplicate answers', async (t) => {
  const { dir, call } = await freshTool(t)
  const drill = await call({ action: 'new', kind: 'number' })
  assert.equal(drill.ok, true)
  assert.equal(drill.action, 'new')
  assert.equal(drill.kind, 'number')
  assert.equal(drill.skill, 'read_number')
  assert.match(drill.drill_id, /^vd-[a-z0-9]+-[a-f0-9]{8}$/)
  assert.match(drill.question, /4 位编号/)
  assert.equal(drill.width, 760)
  assert.equal(drill.height, 480)
  assert.equal(drill.truth, undefined)
  assert.equal(drill.accepted, undefined)
  assert.equal(drill.answer, undefined)

  const png = await readFile(drill.image_path)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), 760)
  assert.equal(png.readUInt32BE(20), 480)
  assert.ok((await stat(drill.image_path)).size > 5000)

  const meta = await readMeta(dir, drill.drill_id)
  assert.equal(meta.status, 'open')
  assert.equal(meta.kind, 'number')
  assert.match(meta.accepted.code, /^\d{4}$/)
  assert.equal(meta.truth, meta.accepted.code)

  const spaced = `答案是 ${meta.accepted.code.split('').join(' ')}。`
  const answered = await call({ action: 'answer', drill_id: drill.drill_id, answer: spaced })
  assert.equal(answered.action, 'answer')
  assert.equal(answered.correct, true)
  assert.equal(answered.truth, meta.accepted.code)
  assert.equal(answered.feedback, '答对了。')
  assert.equal(answered.lesson, undefined)
  assert.equal(answered.attempt.sense, 'vision')
  assert.equal(answered.attempt.skill, 'read_number')
  assert.equal(answered.attempt.ok, true)
  assert.equal(answered.attempt.answer, spaced)
  assert.equal(answered.attempt.truth, meta.accepted.code)
  assert.equal(answered.attempt.prompt, drill.question)
  assert.deepEqual(answered.progress.sense, { total: 1, correct: 1, accuracy: 1 })
  assert.equal(answered.drill_stats.answered, 1)
  assert.equal(answered.drill_stats.accuracy, 1)
  assert.equal(answered.drill_stats.by_kind.find((row) => row.kind === 'number').correct, 1)

  const ledger = (await readFile(path.join(dir, 'attempts.jsonl'), 'utf8')).trim().split(/\r?\n/)
  assert.equal(ledger.length, 1)
  assert.equal(JSON.parse(ledger[0]).id, answered.attempt.id)
  const saved = await readMeta(dir, drill.drill_id)
  assert.equal(saved.status, 'answered')
  assert.equal(saved.correct, true)
  assert.equal(saved.attempt_id, answered.attempt.id)
  assert.ok(!Number.isNaN(Date.parse(saved.answered_at)))

  await assert.rejects(
    call({ action: 'answer', drill_id: drill.drill_id, answer: meta.accepted.code }),
    /已经作答过/,
  )
  assert.equal((await readFile(path.join(dir, 'attempts.jsonl'), 'utf8')).trim().split(/\r?\n/).length, 1)
})

test('color drills judge color names, record mistakes and lessons, and count their own stats', async (t) => {
  const { dir, call } = await freshTool(t)
  const rightDrill = await call({ action: 'new', kind: 'color' })
  const rightMeta = await readMeta(dir, rightDrill.drill_id)
  assert.ok(COLORS.includes(rightMeta.accepted.color))
  assert.equal(rightMeta.truth, rightMeta.accepted.color)
  assert.equal(rightMeta.accepted.hex.length, 7)
  assert.equal(rightMeta.accepted.rgb.length, 3)
  const right = await call({
    action: 'answer',
    drill_id: rightDrill.drill_id,
    answer: `我看到的是${rightMeta.accepted.color}色`,
  })
  assert.equal(right.correct, true)
  assert.equal(right.lesson, undefined)

  const wrongDrill = await call({ action: 'new', kind: 'color' })
  const wrongMeta = await readMeta(dir, wrongDrill.drill_id)
  const wrong = await call({
    action: 'answer',
    drill_id: wrongDrill.drill_id,
    answer: '这是黑色',
  })
  assert.equal(wrong.correct, false)
  assert.equal(wrong.truth, wrongMeta.accepted.color)
  assert.match(wrong.feedback, new RegExp(wrongMeta.accepted.color))
  assert.match(wrong.lesson, new RegExp(wrongMeta.accepted.color))
  assert.equal(wrong.attempt.ok, false)
  assert.equal(wrong.attempt.lesson, wrong.lesson)
  assert.equal(wrong.drill_stats.answered, 2)
  assert.equal(wrong.drill_stats.correct, 1)
  assert.equal(wrong.drill_stats.accuracy, 0.5)
  const row = wrong.drill_stats.by_kind.find((item) => item.kind === 'color')
  assert.deepEqual(
    { answered: row.answered, correct: row.correct, accuracy: row.accuracy },
    { answered: 2, correct: 1, accuracy: 0.5 },
  )

  const notes = await createTisiTrainingTool({ dataDir: dir }).execute(
    { action: 'notes', sense: 'vision', skill: 'identify_color' },
    { signal: new AbortController().signal },
  )
  assert.equal(notes.count, 1)
  assert.equal(notes.notes[0].lesson, wrong.lesson)
})

test('button drills accept points inside the target button and reject points outside', async (t) => {
  const { dir, call } = await freshTool(t)
  const goodDrill = await call({ action: 'new', kind: 'button' })
  const goodMeta = await readMeta(dir, goodDrill.drill_id)
  const rect = goodMeta.accepted.rect
  assert.equal(goodMeta.accepted.target, '提交')
  assert.equal(goodMeta.accepted.buttons.length, 3)
  assert.equal(goodMeta.truth, `(${goodMeta.accepted.center.x}, ${goodMeta.accepted.center.y})`)
  assert.ok(rect.width > 0 && rect.height > 0)
  const good = await call({
    action: 'answer',
    drill_id: goodDrill.drill_id,
    answer: `x=${goodMeta.accepted.center.x}, y=${goodMeta.accepted.center.y}`,
  })
  assert.equal(good.correct, true)
  assert.equal(good.truth, goodMeta.truth)

  const badDrill = await call({ action: 'new', kind: 'button' })
  const badMeta = await readMeta(dir, badDrill.drill_id)
  const bad = await call({ action: 'answer', drill_id: badDrill.drill_id, answer: '(0, 0)' })
  assert.equal(bad.correct, false)
  assert.match(bad.feedback, /矩形范围/)
  assert.match(bad.lesson, /提交/)
  assert.equal(bad.drill_stats.by_kind.find((row) => row.kind === 'button').accuracy, 0.5)

  const edgeDrill = await call({ action: 'new', kind: 'button' })
  const edgeMeta = await readMeta(dir, edgeDrill.drill_id)
  const edge = edgeMeta.accepted.rect
  const inside = await call({
    action: 'answer',
    drill_id: edgeDrill.drill_id,
    answer: `(${edge.x + 4}, ${edge.y + edge.height - 4})`,
  })
  assert.equal(inside.correct, true)
  assert.ok(badMeta.accepted.rect.width > 0)
})

test('drills persist across tool instances, can be abandoned, and stay in sync with the training ledger', async (t) => {
  const { dir, call: call1, tool } = await freshTool(t)
  const number = await call1({ action: 'new', kind: 'number' })
  const color = await call1({ action: 'new', kind: 'color' })

  const call2 = (args) => createTisiVisionDrillTool({ dataDir: dir }).execute(args, { signal: new AbortController().signal })
  const meta = await readMeta(dir, number.drill_id)
  const wrongNumber = await call2({
    action: 'answer',
    drill_id: number.drill_id,
    answer: meta.accepted.code === '0000' ? '1111' : '0000',
  })
  assert.equal(wrongNumber.correct, false)
  assert.match(wrongNumber.lesson, /这题编号是/)

  const abandoned = await call2({ action: 'abandon', drill_id: color.drill_id })
  assert.equal(abandoned.changed, true)
  assert.equal(abandoned.status, 'abandoned')
  const again = await call2({ action: 'abandon', drill_id: color.drill_id })
  assert.equal(again.changed, false)
  await assert.rejects(
    call2({ action: 'answer', drill_id: color.drill_id, answer: '红' }),
    /已经放弃/,
  )

  const stats = await call2({ action: 'stats' })
  assert.equal(stats.answered, 1)
  assert.equal(stats.correct, 0)
  assert.equal(stats.accuracy, 0)
  assert.equal(stats.abandoned, 1)
  assert.equal(stats.open, 0)
  const row = stats.by_kind.find((item) => item.kind === 'number')
  assert.deepEqual({ answered: row.answered, correct: row.correct, accuracy: row.accuracy }, { answered: 1, correct: 0, accuracy: 0 })

  const ledger = await createTisiTrainingTool({ dataDir: dir }).execute(
    { action: 'history', sense: 'vision', skill: 'read_number' },
    { signal: new AbortController().signal },
  )
  assert.equal(ledger.matched, 1)
  assert.equal(ledger.attempts[0].ok, false)
  assert.equal(ledger.attempts[0].id, wrongNumber.attempt.id)
  assert.equal(typeof tool.dispose, 'undefined')

  await call2({ action: 'new', kind: 'number' })
  const brokenDir = path.join(dir, 'vision-drills', 'vd-broken-ab12cd34')
  await mkdir(brokenDir, { recursive: true })
  const withBroken = await call2({ action: 'stats' })
  assert.equal(withBroken.invalid_records, 1)
  assert.equal(withBroken.open, 1)
})
