import assert from 'node:assert/strict'
import test from 'node:test'

import { createTisiMouseTool } from '../lib/mouse-tool.js'

const tool = createTisiMouseTool()
const signal = new AbortController().signal
const call = (args) => tool.execute(args, { signal })

test('tool definition exposes the tisi_mouse contract', () => {
  assert.equal(tool.name, 'tisi_mouse')
  assert.equal(tool.isConcurrencySafe(), false)
  assert.equal(tool.timeoutMs, 25000)
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.deepEqual(tool.parameters.properties.action.enum, [
    'move',
    'click',
    'drag',
    'scroll',
    'position',
    'screen',
    'release',
  ])
  const blocks = tool.output.render({}, { ok: true, action: 'position', x: 1, y: 2 })
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'text')
  assert.deepEqual(JSON.parse(blocks[0].text), { ok: true, action: 'position', x: 1, y: 2 })
})

test('rejects malformed and out-of-range arguments before spawning the helper', async () => {
  await assert.rejects(call(null), /tisi_mouse: 参数必须是一个对象/)
  await assert.rejects(call([]), /tisi_mouse: 参数必须是一个对象/)
  await assert.rejects(call({}), /action 必须是/)
  await assert.rejects(call({ action: 'jump' }), /action 必须是/)

  await assert.rejects(call({ action: 'move', x: 1 }), /必须同时提供/)
  await assert.rejects(call({ action: 'move', x: 1.5, y: 2 }), /必须是整数/)
  await assert.rejects(
    call({ action: 'move', x: 1, y: 2, duration_ms: 10001 }),
    /duration_ms 必须在 0 到 10000 之间/,
  )
  await assert.rejects(call({ action: 'move', x: 1, y: 2, button: 'left' }), /不接受参数 button/)

  await assert.rejects(call({ action: 'click', x: 5 }), /必须同时提供/)
  await assert.rejects(call({ action: 'click', count: 0 }), /count 必须在 1 到 5 之间/)
  await assert.rejects(call({ action: 'click', button: 'back' }), /button 必须是/)
  await assert.rejects(call({ action: 'click', modifiers: ['ctrl', 'meta'] }), /modifiers 只能包含/)
  await assert.rejects(call({ action: 'click', modifiers: 'ctrl' }), /modifiers 必须是数组/)

  await assert.rejects(call({ action: 'drag', to_x: 10 }), /to_x 和 to_y/)
  await assert.rejects(
    call({ action: 'drag', from_x: 10, to_x: 10, to_y: 20 }),
    /必须同时提供/,
  )
  await assert.rejects(
    call({ action: 'drag', to_x: 10, to_y: 20, hold_ms: 2001 }),
    /hold_ms 必须在 0 到 2000 之间/,
  )

  await assert.rejects(call({ action: 'scroll' }), /需要非零的 delta_x 或 delta_y/)
  await assert.rejects(call({ action: 'scroll', delta_y: 51 }), /delta_y 必须在 -50 到 50 之间/)
  await assert.rejects(call({ action: 'scroll', delta_y: 1, delta_x: 0.5 }), /delta_x 必须是整数/)

  await assert.rejects(call({ action: 'position', x: 1 }), /不接受参数 x/)
  await assert.rejects(call({ action: 'screen', button: 'left' }), /不接受参数 button/)
  await assert.rejects(call({ action: 'release', delay: 1 }), /不接受参数 delay/)
})

test('position and screen round-trip through the compiled helper', async () => {
  const position = await call({ action: 'position' })
  assert.equal(position.ok, true)
  assert.equal(position.action, 'position')
  assert.equal(Number.isInteger(position.x), true)
  assert.equal(Number.isInteger(position.y), true)

  const screen = await call({ action: 'screen' })
  assert.equal(screen.ok, true)
  assert.equal(screen.action, 'screen')
  assert.equal(screen.coordinate_space, 'physical_pixels')
  const virtual = screen.virtual
  assert.ok(position.x >= virtual.x && position.x < virtual.x + virtual.width)
  assert.ok(position.y >= virtual.y && position.y < virtual.y + virtual.height)
  assert.ok(screen.primary.width > 0 && screen.primary.height > 0)
  assert.equal(Number.isInteger(screen.cursor.x), true)
  assert.equal(Number.isInteger(screen.cursor.y), true)
})

test('queued calls execute in order without corrupting results', async () => {
  const results = await Promise.all([
    call({ action: 'position' }),
    call({ action: 'screen' }),
    call({ action: 'position' }),
  ])
  assert.deepEqual(
    results.map((result) => result.action),
    ['position', 'screen', 'position'],
  )
})

test('moving to the current position succeeds and a null optional field uses its default', async () => {
  const before = await call({ action: 'position' })
  const moved = await call({
    action: 'move',
    x: before.x,
    y: before.y,
    duration_ms: null,
  })
  assert.equal(moved.ok, true)
  assert.equal(moved.action, 'move')
  assert.equal(moved.x, before.x)
  assert.equal(moved.y, before.y)
  assert.equal(moved.duration_ms, 0)
})

test('an already-aborted call does not run', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    tool.execute({ action: 'position' }, { signal: controller.signal }),
    /tisi_mouse: 鼠标操作已取消/,
  )
})

test('an out-of-desktop coordinate is reported by the helper', async () => {
  const screen = await call({ action: 'screen' })
  await assert.rejects(
    call({ action: 'move', x: screen.virtual.x - 1, y: screen.virtual.y, duration_ms: 0 }),
    /虚拟桌面之外/,
  )
})
