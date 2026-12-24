import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { WeChatBridge } from '../wechat/lib/bridge.js'
import { startMobile } from '../mobile/index.js'
import { createMobileClient } from '../mobile/public/app.js'

test('mobile page to loopback to shared bridge, without WeChat delivery', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'tisi-integration-'))
  const prompts = []
  const bridge = new WeChatBridge({ctx:{sessionController:{state:async()=>({cursor:1}),prompt:async p=>prompts.push(p)}},config:{ownerUserId:'test',stateFile:path.join(dir,'state.json')}})
  bridge.state.users.test = {sessionId:'shared'}
  bridge.collectReply = async () => ({text:'收到'})
  const app = await startMobile({config:{runtimeDir:dir,port:0},chat:(...args)=>bridge.chatMobile(...args)})
  t.after(async()=>{await app.close(); await fs.rm(dir,{recursive:true,force:true})})
  assert.equal(app.endpoint.host,'127.0.0.1')
  const get = (route,opts)=>fetch(`http://127.0.0.1:${app.endpoint.port}`+route,opts)
  assert.equal((await get('/share?text=hello')).status,200)
  assert.equal((await get('/chat',{method:'POST'})).status,401)
  const code = (await fs.readFile(app.pairFile,'utf8')).trim()
  const client=createMobileClient({storage:{},fetchImpl:get,wait:async()=>{}})
  await client.pair(code)
  await assert.rejects(createMobileClient({storage:{},fetchImpl:get}).pair(code))
  await assert.rejects(client.send('',new File(['bad'],'bad.png',{type:'image/png'})))
  assert.equal(await client.poll(await client.send('https://b23.tv/abc')),'收到')
  const file=new File([Buffer.from('89504e470d0a1a0a','hex')],'test.png',{type:'image/png'})
  assert.equal(await client.poll(await client.send('看看',file)),'收到')
  assert.equal(prompts.length,2)
  assert.ok(prompts.every(p=>p.sessionId==='shared'))
  assert.match(prompts[0].content[0].text,/手机.*tisi_video/s)
  assert.match(prompts[1].content[0].text,/read_image.*\.png.*看看/s)
  assert.equal(bridge.state.queue.length,0)
})
