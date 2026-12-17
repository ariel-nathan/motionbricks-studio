// Exercise the packaged SOMA model, with no model files supplied to the browser.
// Production runs read only public assets and write to an isolated browser profile.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {preview} from './preview.mjs'

const production=process.env.STUDIO_SITE_URL
const {server,url}=production?{url:new URL(production).origin}:await preview(0,true)
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--enable-gpu']})
const errors=[],requests=[]
const cacheName='motionbricks-studio-soma-v1'

async function open(mode){
 const p=await browser.newPage()
 p.setDefaultTimeout(18000)
 p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{
  if(!r.url().startsWith('http'))return
  const u=new URL(r.url())
  if(u.origin!==url||r.method()!=='GET')errors.push(r.method()+' '+u.origin+u.pathname)
  if(u.pathname.startsWith('/soma/'))requests.push(u.pathname)
 })
 p.on('filechooser',()=>errors.push('Unexpected file picker'))
 if(mode==='unsupported')await p.addInitScript(()=>Object.defineProperty(navigator,'gpu',{value:undefined}))
 if(mode==='no-adapter')await p.addInitScript(()=>Object.defineProperty(navigator,'gpu',{value:{requestAdapter:async()=>null}}))
 if(mode==='no-cache')await p.addInitScript(()=>Object.defineProperty(window,'caches',{get(){throw Error('Blocked')}}))
 await p.addInitScript(()=>{
  const tools=window.testTools=new Map()
  Object.defineProperty(document,'modelContext',{value:{registerTool(tool,{signal}){
   tools.set(tool.name,tool)
   signal.addEventListener('abort',()=>tools.delete(tool.name))
  }}})
 })
 const res=await p.goto(url+'/?motion=walk&frame=8')
 assert.equal(res.status(),200)
 await p.waitForSelector('body[data-ready]')
 return p
}
const ready=async p=>{
 await p.waitForSelector('.generator[aria-busy=false]',{timeout:240000})
 assert.equal(await p.locator('#message').innerText(),'')
 assert.equal(await p.locator('#loadSoma').getAttribute('aria-pressed'),'true')
}
const generate=async(p,name)=>{
 await p.locator('#contents input[type=text]').fill(name)
 await p.locator('#actions [type=submit]').click()
 await p.waitForFunction(()=>!document.querySelector('dialog').open||!document.querySelector('#close').disabled)
 assert(!await p.locator('dialog').isVisible(),await p.locator('#message').textContent())
 assert.equal(await p.locator('#title').textContent(),name)
}
const call=(p,name,args={})=>p.evaluate(([tool,data])=>window.testTools.get(tool).execute(data),[name,args])

async function fallback(){
 for(const mode of ['unsupported','no-adapter']){
  const p=await open(mode)
  await p.click('#gait')
  if(mode==='unsupported')assert(await p.locator('#loadSoma').isHidden())
  else{
   await p.click('#loadSoma')
   await p.waitForSelector('#message:not([hidden])')
   assert.match(await p.locator('#message').textContent(),/WebGPU/)
  }
  assert.equal(await p.locator('#contents select option').count(),4)
  await generate(p,'Procedural')
  assert.equal(requests.length,0)
  await p.close()
 }
 console.log('Unsupported WebGPU and missing adapter kept procedural motion without fetching SOMA.')
}

async function interrupted(p){
 // A bad graph must be rejected before fetching a single weight.
 const graph='**/soma/*/graph.json'
 await p.route(graph,r=>r.fulfill({contentType:'application/json',body:'{}'}))
 await p.click('#loadSoma')
 await p.waitForSelector('#message:not([hidden])')
 assert.equal(requests.filter(path=>path.endsWith('graph.json')).length,2)
 assert(!requests.some(path=>path.endsWith('.bin')))
 assert(await p.locator('#actions [type=submit]').isEnabled())
 await p.unroute(graph)
 // Hold parts 3–5 so we can stop after the first three complete.
 const gate=/\/soma\/[a-f0-9]+\/weights-0[3-5]\.bin$/
 let release,blocked=0
 const held=new Promise(r=>{release=r})
 const pause=async r=>{blocked++;await held;await r.continue().catch(()=>{})}
 await p.route(gate,pause)
 try{
  await p.click('#loadSoma')
  const deadline=Date.now()+15000
  while(blocked<3&&Date.now()<deadline)await new Promise(r=>setTimeout(r,40))
  assert.equal(blocked,3)
  assert(await p.locator('#actions [type=submit]').isDisabled())
  await p.getByRole('button',{name:'Stop loading'}).click()
  assert(await p.locator('#actions [type=submit]').isEnabled())
  await p.waitForFunction(()=>document.querySelector('.generator .note').textContent.includes('left to load'))
 }finally{release();await p.unroute(gate,pause)}
 const saved=await p.evaluate(async name=>(await (await caches.open(name)).keys()).map(k=>new URL(k.url).pathname),cacheName)
 assert.equal(saved.length,6)
 console.log('Rejected a bad graph and stopped a partial load. Verified files retained',saved.length)
 return saved
}

async function test(){
 await fallback()
 const p=await open()
 await p.click('#agents');await p.check('#webmcp');await p.waitForSelector('#indicator.online');await p.click('#close')
 await p.click('#gait')
 assert.equal(requests.length,0)
 const saved=production?[]:await interrupted(p)
 const start=Date.now(),before=requests.length
 await p.click('#loadSoma')
 await ready(p)
 await p.waitForFunction(()=>document.querySelector('.generator .note').textContent.includes('Cached'))
 const fetched=requests.slice(before)
 assert(saved.every(file=>!fetched.includes(file)))
 assert.equal(new Set([...saved,...fetched]).size,49)
 assert.equal(await p.locator('#contents select option').count(),11)
 console.log('SOMA ready in',Date.now()-start,'ms with',fetched.length,'model requests')
 await p.locator('#contents select').selectOption('gait_strafe_left')
 await generate(p,'Travel left')
 const state=await call(p,'studio_status')
 assert.equal(state.generator,'SOMA')
 assert.equal((await call(p,'describe_rig')).gaitPresets.length,11)
 const gait=(await call(p,'list_motions',{query:'Travel left'})).motions[0]
 assert(!gait.loop&&gait.frames>30)
 await p.click('#transition')
 assert(await p.locator('#contents input[type=number]').last().isHidden())
 await generate(p,'Travel to wave')
 const agent=await call(p,'generate_gait',{name:'Crouch back',preset:'gait_crouch_backward'})
 assert(!agent.loop&&agent.frames>30)
 assert.equal(requests.length,before+fetched.length)
 console.log('WebGPU gait, transition and WebMCP gait passed with one shared model.')
 // Reload the editor. Enforce a network-free model load even with the HTTP cache disabled.
 await p.reload();await p.waitForSelector('body[data-ready]');await p.click('#gait')
 await p.waitForSelector('#clearSoma')
 const prior=requests.length,again=Date.now()
 await p.route('**/soma/**',r=>r.abort())
 await p.click('#loadSoma')
 await ready(p)
 assert.equal(requests.length,prior)
 await p.unroute('**/soma/**')
 console.log('Cache-only restart',Date.now()-again,'ms, zero model requests')
 await p.getByRole('button',{name:'Procedural'}).click()
 if(!production){
  const damaged=await p.evaluate(async name=>{
   const cache=await caches.open(name),key=(await cache.keys()).find(k=>k.url.endsWith('weights-00.bin'))
   const bytes=new Uint8Array(await (await cache.match(key)).arrayBuffer())
   bytes[123]^=1
   await cache.put(key,new Response(bytes))
   return new URL(key.url).pathname
  },cacheName)
  await p.click('#loadSoma')
  await ready(p)
  assert.deepEqual(requests.slice(prior),[damaged])
  await p.getByRole('button',{name:'Procedural'}).click()
  console.log('Repaired exactly one damaged cache entry.')
 }
 await p.click('#clearSoma')
 await p.waitForSelector('#clearSoma',{state:'hidden'})
 assert.equal(await p.evaluate(name=>caches.has(name),cacheName),false)
 assert.equal(await p.locator('#contents select option').count(),4)
 assert.equal(await p.locator('#total').textContent(),'15')
 await p.close()
 if(!production){
  const limited=await open('no-cache')
  await limited.click('#gait');await limited.click('#loadSoma')
  await ready(limited)
  await generate(limited,'Uncached')
  console.log('Storage-blocked browser generated without a persistent model cache.')
 }
 assert.deepEqual(errors,[])
}
try{await test()}finally{await browser.close();server?.close()}
