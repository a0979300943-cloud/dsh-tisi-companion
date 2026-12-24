import { WeChatBridge } from './lib/bridge.js'
import { createTisiWechatTool } from './lib/wechat-tool.js'

export const name = 'tisi-wechat'
export const inject = ['credentials', 'sessionController', 'tools', 'workspaceRegistry']

export function apply(ctx, config) {
  const bridge = new WeChatBridge({ ctx, config })
  ctx.effect(() => {
    bridge.start()
    const unregister = ctx.tools.register(createTisiWechatTool(bridge))
    return () => {
      unregister()
      void bridge.stop()
    }
  }, 'tisi-wechat bridge and tool')
  return bridge
}
