import test from 'node:test'
import assert from 'node:assert/strict'
import { WeChatBridge } from '../wechat/lib/bridge.js'

test('mobile requests use shared turn and mobile-only prompt', async () => {
  const bridge = new WeChatBridge({ctx:{},config:{ownerUserId:'test'},store:{load:()=>({users:{}})}})
  const prompts=[]
  bridge.chatLocal = async prompt => prompts.push(prompt)
  await bridge.chatMobile('https://b23.tv/test', null)
  await bridge.chatMobile('', {kind:'image',path:'sample.png'})
  await bridge.chatMobile('', {kind:'video',path:'sample.mp4'})
  assert.match(prompts[0],/手机.*不要发到微信.*tisi_video.*import/s)
  assert.match(prompts[1],/read_image.*sample.png/s)
  assert.match(prompts[2],/tisi_video.*sample.mp4/s)
})
