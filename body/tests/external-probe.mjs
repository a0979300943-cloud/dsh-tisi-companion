// 端到端探针：启动置顶测试窗口，用真实 tisi_mouse 工具依次点击、滚动和拖动，
// 再核对测试窗口实际收到的事件。运行时会动鼠标并短暂显示窗口。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createTisiMouseTool } from '../lib/mouse-tool.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'tests', 'out')
const readyPath = path.join(outDir, 'external-ready.json')
const reportPath = path.join(outDir, 'external-probe.json')
const targetExe = path.join(root, 'tests', 'bin', 'TisiMouseTarget.exe')
const DRAG_TOLERANCE_PX = 12

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const tool = createTisiMouseTool()
const signal = new AbortController().signal
const call = (args) => tool.execute(args, { signal })

await rm(readyPath, { force: true })
await rm(reportPath, { force: true })

const child = spawn(targetExe, [outDir], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
let childOut = ''
let childErr = ''
child.stdout.setEncoding('utf8')
child.stderr.setEncoding('utf8')
child.stdout.on('data', (chunk) => { childOut += chunk })
child.stderr.on('data', (chunk) => { childErr += chunk })
const exited = new Promise((resolve) => {
  child.once('close', (code, exitSignal) => resolve({ code, exitSignal }))
})

let initial = null
let finished = false
let failures = 0

async function waitForReady() {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`测试窗口提前退出，退出码 ${child.exitCode}：${childErr.trim()}`)
    }
    try {
      return JSON.parse(await readFile(readyPath, 'utf8'))
    } catch {
      await sleep(25)
    }
  }
  throw new Error('等不到测试窗口就绪')
}

try {
  const ready = await waitForReady()
  const origin = ready.windowLocation
  const expectedDragClient = {
    x: ready.dragTo.x - origin.x,
    y: ready.dragTo.y - origin.y,
  }
  initial = await call({ action: 'position' })

  await call({ action: 'move', x: ready.moveTarget.x, y: ready.moveTarget.y, duration_ms: 120 })
  await call({ action: 'click', x: ready.moveTarget.x, y: ready.moveTarget.y, button: 'left' })
  await call({ action: 'click', x: ready.rightClick.x, y: ready.rightClick.y, button: 'right' })
  await call({
    action: 'click',
    x: ready.doubleClick.x,
    y: ready.doubleClick.y,
    count: 2,
  })
  await call({
    action: 'scroll',
    x: ready.scrollPoint.x,
    y: ready.scrollPoint.y,
    delta_y: -2,
  })
  const drag = await call({
    action: 'drag',
    from_x: ready.dragFrom.x,
    from_y: ready.dragFrom.y,
    to_x: ready.dragTo.x,
    to_y: ready.dragTo.y,
    duration_ms: 380,
    hold_ms: 90,
  })
  await call({
    action: 'click',
    x: ready.finishClick.x,
    y: ready.finishClick.y,
    button: 'left',
  })
  finished = true

  const exit = await Promise.race([
    exited,
    sleep(8000).then(() => { throw new Error('等不到测试窗口关闭') }),
  ])
  const report = JSON.parse(await readFile(reportPath, 'utf8'))
  const dragDx = report.dragUpClient.x - expectedDragClient.x
  const dragDy = report.dragUpClient.y - expectedDragClient.y

  const checks = [
    ['退出码', exit.code, 0],
    ['leftDown', report.leftDown, 5],
    ['leftUp', report.leftUp, 5],
    ['rightDown', report.rightDown, 1],
    ['rightUp', report.rightUp, 1],
    ['wheelDelta', report.wheelDelta, -240],
    ['dragSeen', report.dragSeen, true],
    ['finishClicked', report.finishClicked, true],
    ['clicksAtFinish', report.clicksAtFinish, 1],
    ['safetyClosed', report.safetyClosed, false],
    ['drag result to_x', drag.to_x, ready.dragTo.x],
    ['drag result to_y', drag.to_y, ready.dragTo.y],
  ]
  for (const [label, actual, expected] of checks) {
    if (actual !== expected) {
      failures += 1
      console.error(`FAIL ${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`)
    }
  }
  if (Math.abs(dragDx) > DRAG_TOLERANCE_PX || Math.abs(dragDy) > DRAG_TOLERANCE_PX) {
    failures += 1
    console.error(`FAIL 拖动终点偏差 ${dragDx},${dragDy}px，超过 ±${DRAG_TOLERANCE_PX}px`)
  }

  console.log(JSON.stringify({ report, drag, dragOffsetPx: { x: dragDx, y: dragDy } }))
  if (failures > 0) {
    process.exitCode = 1
  } else {
    console.log(
      `PASS 外部动作探针：左键、右键、双击、滚轮、拖动和收尾点击均收到；拖动终点偏差 ${dragDx},${dragDy}px。`,
    )
  }
  if (exit.code !== 0 && failures === 0) {
    console.error(`测试窗口退出码为 ${exit.code}，但事件报告已通过；请检查探针判定。`)
    process.exitCode = 1
  }
} catch (error) {
  failures += 1
  console.error(`FAIL ${error.message}`)
  if (childOut.trim()) console.error(childOut.trim())
  if (childErr.trim()) console.error(childErr.trim())
  process.exitCode = 1
} finally {
  if (!finished && child.exitCode === null) {
    // 让测试窗口自己关掉，避免留下置顶窗口；关不掉时再结束它。
    try {
      const ready = JSON.parse(await readFile(readyPath, 'utf8'))
      await call({
        action: 'click',
        x: ready.finishClick.x,
        y: ready.finishClick.y,
        button: 'left',
      })
    } catch {
      // 下面会处理还活着的进程。
    }
    await Promise.race([exited, sleep(2000)])
    if (child.exitCode === null) child.kill()
  }
  if (initial) {
    try {
      await call({
        action: 'move',
        x: initial.x,
        y: initial.y,
        duration_ms: 200,
      })
    } catch (error) {
      console.error(`恢复光标到 ${initial.x},${initial.y} 失败：${error.message}`)
    }
  }
}
