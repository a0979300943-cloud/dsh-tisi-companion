import { fileURLToPath } from 'node:url'
import { normalizePetConfig } from './lib/config.js'
import { PetChat } from './lib/chat.js'
import { launchPet } from './lib/launch.js'
import { startDesktopServer } from './lib/server.js'

const defaultAppDir = fileURLToPath(new URL('.', import.meta.url))

export function apply(ctx, raw = {}) {
  const config = normalizePetConfig(raw)
  if (!config.enabled) return
  ctx.effect(() => {
    let disposed = false
    let instance = null
    const chat = new PetChat({
      controller: ctx.sessionController,
      registry: ctx.workspaceRegistry,
      workspaceDir: config.workspaceDir,
      preset: config.preset,
      sessionFile: config.sessionFile,
      replyTimeoutMs: config.replyTimeoutMs,
      waitSliceMs: config.waitSliceMs,
    })
    startDesktopServer({
      config,
      chat: (text, signal) => chat.chat(text, signal),
    }).then(started => {
      if (disposed) return started.close()
      instance = started
      launchPet(raw, { defaultAppDir })
    }).catch(error => {
      if (!disposed) console.error(`[tisi-pet] 本地聊天入口没有启动：${error?.message ?? error}`)
    })
    return () => {
      disposed = true
      if (instance) void instance.close()
    }
  }, 'tisi-pet window and local chat')
}
