import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { emptyState, StateStore } from '../lib/state-store.js'

function fail(message) {
  console.error(`import-xmanrui-state: ${message}`)
  process.exit(1)
}

function parseArgs(argv) {
  const result = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--force') {
      result.force = true
    } else if (['--old', '--owner', '--target'].includes(arg)) {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) fail(`${arg} 需要一个值`)
      result[arg.slice(2)] = value
      index += 1
    } else {
      fail(`不认识的参数：${arg}`)
    }
  }
  return result
}

function findDefaultOldState() {
  const root = path.join(os.homedir(), '.dsh', 'integrations', 'dsh-weixin', 'accounts')
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(root, entry.name, 'state.json'))
      .filter(file => fs.existsSync(file))
  } catch {
    return null
  }
  if (entries.length === 1) return entries[0]
  if (entries.length > 1) fail('找到多个旧账号状态文件，请用 --old 明确指定')
  return null
}

const args = parseArgs(process.argv.slice(2))
const oldPath = path.resolve(args.old ?? findDefaultOldState() ?? '')
if (!args.old && !fs.existsSync(oldPath)) fail('找不到旧状态文件，请用 --old 指定')
if (!oldPath || !fs.existsSync(oldPath)) fail(`旧状态文件不存在：${oldPath}`)

let oldState
try {
  oldState = JSON.parse(fs.readFileSync(oldPath, 'utf8'))
} catch (error) {
  fail(`读不了旧状态文件：${error.message}`)
}
if (!oldState || typeof oldState !== 'object' || oldState.version !== 1) {
  fail('旧状态文件格式不受支持')
}

const knownUsers = Object.keys(oldState.contextTokens?.users ?? {})
const ownerUserId = args.owner ?? (knownUsers.length === 1 ? knownUsers[0] : '')
if (!ownerUserId) fail('旧状态里没有唯一的用户，请用 --owner 指定')

const targetPath = path.resolve(args.target ?? fileURLToPath(new URL('../data/state.json', import.meta.url)))
if (fs.existsSync(targetPath) && !args.force) {
  fail(`目标状态文件已存在：${targetPath}（确认要覆盖时加 --force）`)
}

const userContext = oldState.contextTokens?.users?.[ownerUserId]
const oldSessionId = oldState.sessions?.[`p2p:${ownerUserId}`] ?? oldState.sessions?.[ownerUserId] ?? null
const state = emptyState()
state.getUpdatesBuf = typeof oldState.getUpdatesBuf === 'string' ? oldState.getUpdatesBuf : ''
state.seenMessageIds = Array.isArray(oldState.seenMessageIds)
  ? oldState.seenMessageIds.filter(value => typeof value === 'string').slice(-2000) : []
state.users[ownerUserId] = {
  sessionId: typeof oldSessionId === 'string' && oldSessionId !== '' ? oldSessionId : null,
  lastSeq: null,
  contextToken: typeof userContext?.token === 'string' && userContext.token !== '' ? userContext.token : null,
}

const store = new StateStore(targetPath)
store.save(state)
console.log(JSON.stringify({
  ok: true,
  old_state: oldPath,
  target_state: targetPath,
  owner_user_id: ownerUserId,
  session_id: state.users[ownerUserId].sessionId,
  cursor_chars: state.getUpdatesBuf.length,
  seen_messages: state.seenMessageIds.length,
  context_token_chars: state.users[ownerUserId].contextToken?.length ?? 0,
}, null, 2))
