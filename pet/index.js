import { fileURLToPath } from 'node:url'
import { normalizePetConfig } from './lib/config.js'
import { PetChat } from './lib/chat.js'
import { launchPet } from './lib/launch.js'
import { startDesktopServer } from './lib/server.js'

const defaultAppDir = fileURLToPath(new URL('.', import.meta.url))

export function apply(ctx, raw = {}, { bridge } = {}) {
  const config = normalizePetConfig(raw)
  if (!config.enabled) return
  ctx.effect(() => {
    let disposed = false
    let instance = null
    const standalone = new PetChat({
      controller: ctx.sessionController,
      registry: ctx.workspaceRegistry,
      workspaceDir: config.workspaceDir,
      preset: config.preset,
      sessionFile: config.sessionFile,
      replyTimeoutMs: config.replyTimeoutMs,
      waitSliceMs: config.waitSliceMs,
    })
    const shared = typeof bridge?.config?.ownerUserId === 'string' && bridge.config.ownerUserId !== ''
      && typeof bridge.chatDesktop === 'function' && typeof bridge.chatPetInteraction === 'function'
    const chat = shared
      ? (text, signal) => bridge.chatDesktop(text, signal)
      : (text, signal) => standalone.chat(text, signal)
    // Before the shared WeChat session exists (or when it cannot be forked),
    // clicks still get a detached side conversation rather than losing the
    // short AI reply. Once a forkable shared session appears, use that branch.
    const interact = (kind, count, signal) => shared && bridge.hasPetInteractionSource?.() !== false
      ? bridge.chatPetInteraction(kind, count, signal)
      : standalone.chatPetInteraction(kind, count, signal)
    startDesktopServer({
      config,
      chat,
      interact,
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
