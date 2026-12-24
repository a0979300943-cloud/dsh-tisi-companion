import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeConfig } from '../wechat/lib/config.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)

function jsFiles(directory) {
  const result = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'tests' || entry.name === 'node_modules' || entry.name === 'data') continue
      result.push(...jsFiles(full))
    } else if (entry.name.endsWith('.js')) {
      result.push(full)
    }
  }
  return result
}

test('one package manifest owns its feature folders', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-tisi-companion')
  assert.equal(pkg.version, '0.6.0')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(pkg.files.includes('body/lib'))
  assert.ok(pkg.files.includes('wechat/lib'))
  assert.ok(pkg.files.includes('pet'))
  assert.ok(pkg.files.includes('mobile/public'))
  assert.ok(pkg.files.includes('diary/wechat_diary.py'))
  for (const folder of ['body', 'wechat', 'pet', 'mobile', 'diary']) {
    assert.equal(fs.statSync(path.join(ROOT, folder)).isDirectory(), true)
    assert.equal(fs.existsSync(path.join(ROOT, folder, 'package.json')), false)
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'body', 'lib', 'video-tool.js')), true)
  assert.equal(fs.existsSync(path.join(ROOT, 'wechat', 'lib', 'bridge.js')), true)
  assert.equal(pkg.files.some(entry => /desktop|browser-profile|captures|training|tests\/out|data\/state/.test(entry)), false)
  for (const privateFile of ['wechat/data/state.json', 'runtime/mobile.json', 'runtime/pair.txt']) {
    assert.equal(fs.existsSync(path.join(ROOT, privateFile)), false, privateFile)
  }
  const agents = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8')
  for (const heading of ['## 我是谁', '## 关于你（记忆）', '## 三观', '## 记录规则（每次对话都要做）']) {
    assert.ok(agents.includes(heading), heading)
  }
  assert.match(agents, /^- 称呼：\s*$/m)
  assert.equal(/wxid_[0-9a-zA-Z]|@im\.bot|[A-Za-z]:[\\/]/.test(agents), false)
  for (const privateDir of ['desktop', 'body/browser-profile']) {
    assert.equal(fs.existsSync(path.join(ROOT, privateDir)), false, privateDir)
  }
  const excluded = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')
  for (const generated of ['body/captures/', 'body/browser-profile/', 'body/training/', 'wechat/data/', 'diary/data/', 'runtime/']) {
    assert.ok(excluded.includes(generated), generated)
  }
})

test('feature modules never import one another', () => {
  for (const folder of ['body', 'wechat', 'pet', 'mobile', 'diary']) {
    const files = jsFiles(path.join(ROOT, folder))
    assert.ok(files.length > 0)
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8')
      const references = [...source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)]
        .map(match => match[1])
      for (const reference of references) {
        if (!reference.startsWith('.')) continue
        const target = path.relative(ROOT, path.resolve(path.dirname(file), reference))
        assert.equal(target.split(path.sep)[0], folder, `${path.relative(ROOT, file)} crosses into ${target}`)
      }
    }
  }
})

test('the root composes five feature folders and exposes ten tools with legacy video name', async () => {
  const entry = await import('../index.js')
  assert.equal(entry.name, 'tisi-community-media')
  for (const service of ['tools', 'credentials', 'sessionController', 'workspaceRegistry']) {
    assert.ok(entry.inject.includes(service))
  }
  const tools = new Map()
  const disposers = []
  const ctx = {
    tools: {
      register(tool) {
        assert.equal(tools.has(tool.name), false, `duplicate tool ${tool.name}`)
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    effect(fn) {
      disposers.push(fn())
    },
  }
  entry.apply(ctx, { wechat: { enabled: false }, pet: { enabled: false }, mobile: { enabled: false }, diary: { enabled: false } })
  try {
    assert.deepEqual([...tools.keys()].sort(), [
      'tisi_browser', 'tisi_hearing', 'tisi_local_video', 'tisi_mouse', 'tisi_training',
      'tisi_uia', 'tisi_video', 'tisi_vision', 'tisi_vision_drill', 'tisi_wechat',
    ])
    assert.equal(tools.get('tisi_wechat').name, 'tisi_wechat')
    assert.equal(tools.get('tisi_local_video').execute, tools.get('tisi_video').execute)
  } finally {
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose()
    }
  }
  assert.equal(tools.size, 0)
})

test('the wechat module defaults to off and keeps its runtime state outside tracked assets', () => {
  const config = normalizeConfig({ workspaceDir: ROOT })
  assert.equal(config.stateFile, path.join(ROOT, 'wechat', 'data', 'state.json'))
  assert.equal(config.inboxDir, path.join(ROOT, '微信收件箱'))
  assert.equal(config.enabled, false)
})
