import { apply as applyBody } from './body/index.js'
import { apply as applyWechat } from './wechat/index.js'
import { apply as applyPet } from './pet/index.js'
import { startMobile } from './mobile/index.js'

export const name = 'tisi-community-media'
export const inject = ['tools', 'credentials', 'sessionController', 'workspaceRegistry']

// The public package keeps the standalone pet from 0.4 and adds the opt-in
// body, WeChat bridge and phone page. Only this root wires them together.
export function apply(ctx, config = {}) {
  applyBody(ctx)
  const bridge = applyWechat(ctx, config.wechat ?? {})
  applyPet(ctx, config.pet ?? {})
  if (config.mobile?.enabled === true) {
    ctx.effect(() => {
      const ready = startMobile({
        config: config.mobile,
        workspaceDir: config.wechat?.workspaceDir,
        chat: (text, attachment, signal) => bridge.chatMobile(text, attachment, signal),
      }).catch(error => console.error('[tisi-mobile] 启动失败', error.message))
      return () => { void ready.then(handle => handle?.close()).catch(() => console.error('[tisi-mobile] 关闭失败')) }
    }, 'tisi-mobile')
  }
}
