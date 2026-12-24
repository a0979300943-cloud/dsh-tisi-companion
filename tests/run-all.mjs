import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const files = [
  'tests/package.test.mjs',
  'diary/tests/diary.test.mjs',
  'tests/mobile.test.mjs',
  'tests/mobile-turn.test.mjs',
  'tests/mobile-ui.test.mjs',
  'tests/mobile-integration.test.mjs',
  'wechat/tests/share.test.mjs',
  'tests/pet.test.mjs',
  'tests/pet-interaction.test.mjs',
  'body/tests/mouse-tool.test.mjs',
  'body/tests/vision-hearing.test.mjs',
  'body/tests/video-tool.test.mjs',
  'body/tests/training-tool.test.mjs',
  'body/tests/uia-browser.test.mjs',
  'body/tests/vision-drill.test.mjs',
  'wechat/tests/ilink-client.test.mjs',
  'wechat/tests/state-store.test.mjs',
  'wechat/tests/weixin-media.test.mjs',
  'wechat/tests/bridge.test.mjs',
]

let failed = 0
for (const file of files) {
  console.log(`\n=== ${file}`)
  const result = spawnSync(process.execPath, ['--test', file], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.status !== 0) failed += 1
}

if (failed > 0) {
  console.error(`\n${failed} test file(s) failed.`)
  process.exitCode = 1
} else {
  console.log(`\nAll ${files.length} test files passed.`)
}
