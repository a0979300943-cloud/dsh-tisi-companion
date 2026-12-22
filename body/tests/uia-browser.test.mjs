import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTisiUiaTool } from '../lib/uia-tool.js'
import { createTisiBrowserTool } from '../lib/browser-tool.js'
import { createTisiMouseTool } from '../lib/mouse-tool.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UIA_TARGET = path.join(HERE, 'bin', 'TisiUiaTarget.exe')

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForJson(file, predicate = () => true, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = JSON.parse(await readFile(file, 'utf8'))
      if (predicate(value)) return value
    } catch (error) {
      lastError = error
    }
    await sleep(80)
  }
  throw new Error(`等待 JSON 超时：${file}${lastError ? ` (${lastError.message})` : ''}`)
}

async function startUiaTarget(t) {
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'tisi-uia-test-'))
  const child = spawn(UIA_TARGET, [outDir, '15000'], { stdio: 'ignore', windowsHide: false })
  t.after(async () => {
    try {
      child.kill()
    } catch {
      // It may already have closed.
    }
    await sleep(120)
    await rm(outDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const ready = await waitForJson(path.join(outDir, 'uia-ready.json'))
  return { outDir, child, ready, statePath: path.join(outDir, 'uia-state.json') }
}

test('tisi_uia 契约与参数校验', async () => {
  const tool = createTisiUiaTool()
  assert.equal(tool.name, 'tisi_uia')
  assert.equal(tool.isConcurrencySafe(), false)
  assert.deepEqual(tool.parameters.properties.action.enum, ['find', 'click', 'set_value'])
  assert.match(tool.output.render({}, { ok: true, action: 'find' })[0].text, /"ok":true/)
  const uiaSource = await readFile(new URL('../native/TisiUia.cs', import.meta.url), 'utf8')
  assert.doesNotMatch(uiaSource, /SetCursorPos|SendInput|mouse_event|Cursor\.Position/)
  await assert.rejects(() => tool.execute({ action: 'find' }), /window 必须是正的窗口句柄整数/)
  await assert.rejects(() => tool.execute({ action: 'find', window: 1, limit: 0 }), /limit 必须在 1–50/)
  await assert.rejects(() => tool.execute({ action: 'find', window: 1, role: 5 }), /role 必须是字符串/)
  await assert.rejects(() => tool.execute({ action: 'click', window: 1, path: '0.a' }), /path 格式无效/)
  await assert.rejects(() => tool.execute({ action: 'set_value', window: 1, path: '0', value: 5 }), /需要字符串参数 value/)
  await assert.rejects(() => tool.execute({ action: 'find', window: 1, path: '0' }), /不接受参数 path/)
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(
    () => tool.execute({ action: 'find', window: 1 }, { signal: aborted.signal }),
    (error) => error.name === 'AbortError',
  )
})

test('tisi_uia 在后台查找、填值、点击和切换复选框', async (t) => {
  const tool = createTisiUiaTool()
  const mouse = createTisiMouseTool()
  const target = await startUiaTarget(t)
  const signal = new AbortController().signal
  const cursorBefore = await mouse.execute({ action: 'position' }, { signal })

  const findInput = await tool.execute(
    { action: 'find', window: target.ready.hwnd, automation_id: 'nameInput' },
    { signal },
  )
  assert.equal(findInput.ok, true)
  assert.equal(findInput.action, 'find')
  assert.equal(findInput.count, 1)
  const input = findInput.matches[0]
  assert.equal(input.control_type, 'edit')
  assert.equal(input.automation_id, 'nameInput')
  assert.ok(input.patterns.includes('value'))
  assert.match(input.path, /^\d+(?:\.\d+)*$/)

  const setValue = await tool.execute(
    { action: 'set_value', window: target.ready.hwnd, path: input.path, value: '测试用户' },
    { signal },
  )
  assert.equal(setValue.ok, true)
  assert.equal(setValue.action, 'set_value')
  assert.equal(setValue.value_length, '测试用户'.length)

  const findButton = await tool.execute(
    { action: 'find', window: target.ready.hwnd, automation_id: 'submitButton' },
    { signal },
  )
  assert.equal(findButton.count, 1)
  const button = findButton.matches[0]
  assert.equal(button.control_type, 'button')
  assert.ok(button.patterns.includes('invoke'))
  const clickButton = await tool.execute(
    { action: 'click', window: target.ready.hwnd, path: button.path },
    { signal },
  )
  assert.equal(clickButton.ok, true)
  assert.equal(clickButton.pattern, 'invoke')
  const submitted = await waitForJson(target.statePath, (state) => state.submitted === 1)
  assert.equal(submitted.input, '测试用户')
  assert.equal(submitted.statusText, '已提交：测试用户')

  const findCheck = await tool.execute(
    { action: 'find', window: target.ready.hwnd, automation_id: 'optionCheck' },
    { signal },
  )
  assert.equal(findCheck.count, 1)
  const check = findCheck.matches[0]
  assert.ok(check.patterns.includes('toggle'))
  const clickedCheck = await tool.execute(
    { action: 'click', window: target.ready.hwnd, path: check.path },
    { signal },
  )
  assert.equal(clickedCheck.pattern, 'toggle')
  const toggled = await waitForJson(target.statePath, (state) => state.checked === true)
  assert.equal(toggled.checkedText, '选项:开')

  const cursorAfter = await mouse.execute({ action: 'position' }, { signal })
  if (cursorAfter.x !== cursorBefore.x || cursorAfter.y !== cursorBefore.y) {
    // 桌面上可能有真人或别的程序同时移动鼠标，这种外部移动不能算 UIA 的失败。
    // UIA 助手源码里没有任何鼠标/键盘输入 API，由契约测试里的静态检查守着。
    t.diagnostic(
      `测试期间外部输入移动了系统光标：(${cursorBefore.x}, ${cursorBefore.y}) → (${cursorAfter.x}, ${cursorAfter.y})`,
    )
  }
})

let server
let baseUrl

const PAGES = {
  '/form': `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Tisi Browser Test</title></head>
<body>
  <h1>Hello 蒂西</h1>
  <label for="name">称呼</label><input id="name" aria-label="称呼输入框">
  <button id="greet" type="button">打招呼</button>
  <p id="out">等待</p>
  <label><input id="check" type="checkbox" aria-label="勾选测试">勾选测试</label>
  <a href="/next">下一页</a>
  <a href="/next" target="_blank">新窗口</a>
<script>
  document.getElementById('greet').addEventListener('click', () => {
    document.getElementById('out').textContent = '你好，' + document.getElementById('name').value;
  });
</script>
</body></html>`,
  '/next': `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>下一页 Tisi</title></head>
<body><h1>第二页</h1><p id="headed">导航成功</p></body></html>`,
  '/enter': `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Enter Test</title></head>
<body><input id="query" aria-label="查询词"><div id="entered">还没按回车</div>
<script>
  document.getElementById('query').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') document.getElementById('entered').textContent = 'ENTER:' + event.target.value;
  });
</script></body></html>`,
}

before(async () => {
  server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname
    if (pathname === '/favicon.ico') {
      response.writeHead(204)
      response.end()
      return
    }
    const page = PAGES[pathname]
    if (!page) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(page)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve))
})

test('tisi_browser 契约与参数校验', async () => {
  const tool = createTisiBrowserTool()
  assert.equal(tool.name, 'tisi_browser')
  assert.equal(tool.isConcurrencySafe(), false)
  assert.equal(typeof tool.dispose, 'function')
  assert.deepEqual(tool.parameters.properties.action.enum, [
    'open', 'snapshot', 'click', 'fill', 'press', 'screenshot', 'close',
  ])
  assert.match(tool.output.render({}, { ok: true, action: 'snapshot' })[0].text, /"ok":true/)
  await assert.rejects(() => tool.execute({ action: 'fly' }), /action 必须是/)
  await assert.rejects(() => tool.execute({ action: 'open' }), /需要字符串参数 url/)
  await assert.rejects(() => tool.execute({ action: 'open', url: 'javascript:alert(1)' }), /不支持的网址协议/)
  await assert.rejects(() => tool.execute({ action: 'snapshot', max_text: 10 }), /max_text 必须在 500–20000/)
  await assert.rejects(() => tool.execute({ action: 'click', ref: 'x1' }), /参数 ref 必须是/)
  await assert.rejects(() => tool.execute({ action: 'fill', ref: 'e1' }), /需要字符串参数 text/)
  await assert.rejects(() => tool.execute({ action: 'press', key: 'F13' }), /不支持的 key/)
  await assert.rejects(() => tool.execute({ action: 'screenshot', ref: 'e1' }), /不接受参数 ref/)
  await assert.rejects(() => tool.execute({ action: 'close', extra: true }), /不接受参数 extra/)
  tool.dispose()
})

test('tisi_browser 用独立无头浏览器完成看页、填表、点击、导航、Enter、截图和关闭', async (t) => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'tisi-browser-test-'))
  const profileDir = path.join(tempDir, 'profile')
  const capturesDir = path.join(tempDir, 'captures')
  const tool = createTisiBrowserTool({ profileDir, capturesDir })
  const signal = new AbortController().signal
  t.after(async () => {
    await tool.execute({ action: 'close' }, { signal }).catch(() => {})
    tool.dispose()
    await sleep(250)
    await rm(tempDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 })
  })

  const opened = await tool.execute({ action: 'open', url: `${baseUrl}/form` }, { signal })
  assert.equal(opened.ok, true)
  assert.equal(opened.action, 'open')
  assert.equal(opened.loaded, true)
  assert.equal(opened.title, 'Tisi Browser Test')
  assert.equal(opened.mode, 'headless')

  const snapshot = await tool.execute({ action: 'snapshot' }, { signal })
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.title, 'Tisi Browser Test')
  assert.match(snapshot.text, /Hello 蒂西/)
  const byName = (name) => snapshot.elements.find((element) => element.name.includes(name))
  const input = byName('称呼')
  const greet = byName('打招呼')
  const check = byName('勾选测试')
  const next = snapshot.elements.find((element) => element.tag === 'a' && element.name === '下一页')
  const newTab = snapshot.elements.find((element) => element.tag === 'a' && element.name === '新窗口')
  assert.ok(input && input.ref)
  assert.ok(greet && greet.ref)
  assert.ok(check && check.ref)
  assert.ok(next && next.ref)
  assert.ok(newTab && newTab.ref)
  assert.equal(input.role, 'textbox')
  assert.equal(greet.role, 'button')

  const filled = await tool.execute({ action: 'fill', ref: input.ref, text: '测试用户' }, { signal })
  assert.equal(filled.ok, true)
  assert.equal(filled.text_length, '测试用户'.length)
  const clickGreet = await tool.execute({ action: 'click', ref: greet.ref }, { signal })
  assert.equal(clickGreet.ok, true)
  const afterFill = await tool.execute({ action: 'snapshot' }, { signal })
  assert.match(afterFill.text, /你好，测试用户/)

  const greetAgain = afterFill.elements.find((element) => element.role === 'button' && element.name.includes('打招呼'))
  const inputAgain = afterFill.elements.find((element) => element.role === 'textbox' && element.name.includes('称呼'))
  assert.ok(greetAgain && inputAgain)
  await tool.execute({ action: 'fill', ref: inputAgain.ref, text: '' }, { signal })
  await tool.execute({ action: 'click', ref: greetAgain.ref }, { signal })
  const afterClear = await tool.execute({ action: 'snapshot' }, { signal })
  assert.match(afterClear.text, /你好，/)
  assert.doesNotMatch(afterClear.text, /你好，测试用户/)

  const checkNow = afterClear.elements.find((element) => element.role === 'checkbox' && element.name.includes('勾选测试'))
  assert.ok(checkNow)
  await tool.execute({ action: 'click', ref: checkNow.ref }, { signal })
  const afterCheck = await tool.execute({ action: 'snapshot' }, { signal })
  assert.equal(afterCheck.elements.find((element) => element.role === 'checkbox' && element.name.includes('勾选测试')).checked, true)

  const nextNow = afterCheck.elements.find((element) => element.tag === 'a' && element.name === '下一页')
  const navigate = await tool.execute({ action: 'click', ref: nextNow.ref }, { signal })
  assert.equal(navigate.ok, true)
  assert.equal(navigate.title, '下一页 Tisi')
  const nextSnapshot = await tool.execute({ action: 'snapshot' }, { signal })
  assert.equal(nextSnapshot.url, `${baseUrl}/next`)
  assert.match(nextSnapshot.text, /导航成功/)

  const openedEnter = await tool.execute({ action: 'open', url: `${baseUrl}/enter` }, { signal })
  assert.equal(openedEnter.title, 'Enter Test')
  const enterBefore = await tool.execute({ action: 'snapshot' }, { signal })
  const query = enterBefore.elements.find((element) => element.role === 'textbox' && element.name.includes('查询词'))
  assert.ok(query)
  await tool.execute({ action: 'fill', ref: query.ref, text: '天气' }, { signal })
  const pressed = await tool.execute({ action: 'press', key: 'Enter' }, { signal })
  assert.equal(pressed.ok, true)
  const enterAfter = await tool.execute({ action: 'snapshot' }, { signal })
  assert.match(enterAfter.text, /ENTER:天气/)

  const shot = await tool.execute({ action: 'screenshot' }, { signal })
  assert.equal(shot.ok, true)
  assert.equal(shot.action, 'screenshot')
  assert.ok(existsSync(shot.path))
  assert.equal(path.dirname(shot.path), capturesDir)
  assert.match(path.basename(shot.path), /^browser-\d{8}-\d{6}-\d{3}-[0-9a-f]{6}\.png$/)
  const info = await stat(shot.path)
  assert.equal(info.size, shot.bytes)
  const png = await readFile(shot.path)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), shot.width)
  assert.equal(png.readUInt32BE(20), shot.height)
  assert.ok(shot.width > 0 && shot.height > 0)

  const openedTabs = await tool.execute({ action: 'open', url: `${baseUrl}/form` }, { signal })
  assert.equal(openedTabs.title, 'Tisi Browser Test')
  const tabSnapshot = await tool.execute({ action: 'snapshot' }, { signal })
  const popup = tabSnapshot.elements.find((element) => element.tag === 'a' && element.name === '新窗口')
  assert.ok(popup)
  const newTabClick = await tool.execute({ action: 'click', ref: popup.ref }, { signal })
  assert.equal(newTabClick.ok, true)
  assert.equal(newTabClick.title, '下一页 Tisi')
  const newTabSnapshot = await tool.execute({ action: 'snapshot' }, { signal })
  assert.equal(newTabSnapshot.url, `${baseUrl}/next`)
  assert.match(newTabSnapshot.text, /导航成功/)

  const closed = await tool.execute({ action: 'close' }, { signal })
  assert.equal(closed.closed, true)
  const closedAgain = await tool.execute({ action: 'close' }, { signal })
  assert.equal(closedAgain.closed, false)
  const reopened = await tool.execute({ action: 'open', url: `${baseUrl}/next` }, { signal })
  assert.equal(reopened.ok, true)
  assert.equal(reopened.title, '下一页 Tisi')
})
