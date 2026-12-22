import { createTisiMouseTool } from './lib/mouse-tool.js'
import { createTisiVisionTool } from './lib/vision-tool.js'
import { createTisiHearingTool } from './lib/hearing-tool.js'
import { createTisiTrainingTool } from './lib/training-tool.js'
import { createTisiUiaTool } from './lib/uia-tool.js'
import { createTisiBrowserTool } from './lib/browser-tool.js'
import { createTisiVisionDrillTool } from './lib/vision-drill-tool.js'
import { createTisiVideoTool } from './lib/video-tool.js'

export const name = 'tisi-body'
export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(createTisiMouseTool()), 'register tisi_mouse')
  ctx.effect(() => ctx.tools.register(createTisiVisionTool()), 'register tisi_vision')
  ctx.effect(() => ctx.tools.register(createTisiHearingTool()), 'register tisi_hearing')
  ctx.effect(() => ctx.tools.register(createTisiTrainingTool()), 'register tisi_training')
  ctx.effect(() => ctx.tools.register(createTisiVisionDrillTool()), 'register tisi_vision_drill')
  ctx.effect(() => ctx.tools.register(createTisiUiaTool()), 'register tisi_uia')
  const videoTool = createTisiVideoTool()
  ctx.effect(() => ctx.tools.register(videoTool), 'register tisi_video')
  // Keep the tool name from 0.1–0.4 working for existing prompts and profiles.
  ctx.effect(() => ctx.tools.register({
    ...videoTool,
    name: 'tisi_local_video',
    description: `旧调用名，等价于 tisi_video。${videoTool.description}`,
  }), 'register legacy tisi_local_video')
  const browserTool = createTisiBrowserTool()
  ctx.effect(() => {
    const unregister = ctx.tools.register(browserTool)
    return () => {
      unregister()
      browserTool.dispose()
    }
  }, 'register tisi_browser')
}
