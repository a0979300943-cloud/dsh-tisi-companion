import { createTisiVideoTool } from './lib/video-tool.js'

export const name = 'tisi-community-media'
export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(createTisiVideoTool()), 'register tisi_local_video')
}
