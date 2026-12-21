import { createTisiVideoTool } from './lib/video-tool.js'
import { apply as applyPet } from './pet/index.js'

export const name = 'tisi-community-media'
export const inject = ['tools', 'sessionController', 'workspaceRegistry']

export function apply(ctx, config = {}) {
  ctx.effect(() => ctx.tools.register(createTisiVideoTool()), 'register tisi_local_video')
  applyPet(ctx, config.pet ?? {})
}
