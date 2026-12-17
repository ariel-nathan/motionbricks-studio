// Exercise the actual deployable bundle in fresh, isolated browser profiles.
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright'
import {join} from 'node:path'
import {mkdirSync,readFileSync} from 'node:fs'
import {preview} from './preview.mjs'
import {readPack} from '../pack.mjs'
import {skel} from '../workspace.mjs'

const external=process.env.STUDIO_SITE_URL
const {server,url}=external?{url:new URL(external).origin}:await preview()
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--enable-gpu',...(process.env.TEST_WEBMCP?['--enable-blink-features=WebMCP']:[])]})
const pages=[],errors=[],requests=[]
const report=process.env.REPORT_DIR
async function page(ctx,mode){
 const p=await ctx.newPage()
 pages.push(p)
 p.setDefaultTimeout(11000)
 p.on('pageerror',e=>errors.push(e.message))
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
 p.on('request',r=>{
  if(!/^https?:/.test(r.url()))return
  const loc=new URL(r.url())
  requests.push([r.method(),loc.pathname])
  if(loc.origin!==url||r.method()!=='GET'||!['/','/studio.js','/studio.css','/logo.svg','/github.svg','/playground/data/soma_skeleton.json'].includes(loc.pathname))errors.push('Unexpected request '+loc.pathname)
 })
 if(mode==='client')await p.addInitScript(()=>{
  // A deterministic host for browsers without a WebMCP-enabled agent.
  const tools=new Map()
  Object.defineProperty(document,'modelContext',{value:{
   registerTool(tool,{signal}){
    if(tools.has(tool.name))throw Error('Duplicate tool')
    if(tool.inputSchema.type!=='object')throw Error('Missing schema')
    tools.set(tool.name,tool)
    signal.addEventListener('abort',()=>tools.delete(tool.name))
   }
  }})
  window.testTools=tools
 })
 if(mode==='private')await p.addInitScript(()=>Object.defineProperty(window,'indexedDB',{get(){throw Error('Restricted')}}))
 const r=await p.goto(url+'/?motion=wave&frame=18&view=front')
 assert.equal(r.status(),200)
 assert.match(r.headers()['content-security-policy'],/frame-ancestors 'none'/)
 await ready(p)
 return p
}
async function ready(p){
 await p.waitForSelector('body[data-ready],#failure:not([hidden])')
 assert.equal(await p.locator('#failure').innerText(),'')
}
async function checkSourceLink(p){
 const link=p.getByRole('link',{name:'GitHub source code'})
 assert(await link.isVisible())
 assert.equal(await link.getAttribute('href'),'https://github.com/ariel-nathan/motionbricks-studio')
 assert.equal(await link.getAttribute('target'),'_blank')
 assert.match(await link.getAttribute('rel'),/\bnoopener\b/)
 assert(await link.locator('img').evaluate(img=>img.complete&&img.naturalWidth>0))
 // Check that the link is clickable without opening a third-party site during tests.
 await link.click({trial:true})
 assert(await p.locator('header').evaluate(el=>el.scrollWidth<=innerWidth))
}
async function shot(p,name){
 if(!report)return
 mkdirSync(report,{recursive:true})
 await p.screenshot({path:join(report,name+'.png')})
}
async function test(){
 const user=await browser.newContext({viewport:{width:1440,height:920}})
 const p=await page(user,'client')
 const click=id=>p.locator('#'+id).click(),title=text=>p.waitForFunction(t=>document.getElementById('title').textContent===t,text)
 const submit=async()=>{await p.locator('#actions [type=submit]').click();await p.waitForSelector('#panel:not([open])',{state:'attached',timeout:90000})}
 const count=n=>p.waitForFunction(n=>+document.getElementById('total').textContent===n,n)
 const call=(name,args={})=>p.evaluate(([name,args])=>window.testTools.get(name).execute(args),[name,args])
 const download=async action=>{
  const [file]=await Promise.all([p.waitForEvent('download'),action()])
  return readFileSync(await file.path())
 }
 await title('Wave')
 await checkSourceLink(p)
 const licenses=await user.request.get(url+'/licenses.txt')
 assert.equal(licenses.status(),200)
 const terms=await licenses.text()
 assert.match(terms,/NVIDIA CORPORATION/)
 assert.match(terms,/Apache License\s+Version 2\.0/)
 assert(await p.locator('.brand img').evaluate(img=>img.complete&&img.naturalWidth>0))
 assert.equal(await p.locator('#total').textContent(),'12')
 assert.equal(await p.locator('#storage').textContent(),'This browser')
 assert.equal(await p.evaluate(()=>window.testTools.size),0)
 await shot(p,'editor')
 await click('agents');await shot(p,'agents')
 await p.locator('#webmcp').check()
 await p.waitForFunction(()=>window.testTools.size===12)
 await p.locator('#plan').fill('[{"tool":"create_pose","args":{"name":"Never saved"}},{"tool":"export_pack","args":{}}]')
 await p.locator('#actions [type=submit]').click()
 await p.waitForSelector('#message:not([hidden])')
 assert.equal((await call('studio_status')).saved,0)
 await p.getByRole('button',{name:'Load example'}).click()
 await submit();await count(14);await title('Signal right')
 const signals=(await call('list_motions',{query:'signal'})).motions
 assert.equal(signals.length,2)
 const getHead=await call('inspect_motion',{id:signals[0].id,frame:25,joints:['Head'],jointAxes:true})
 assert.equal(getHead.joints[0].worldAxes.x.length,3)
 const pose=await call('create_pose',{name:'Glance',base:'idle',frame:18,rotations:[{joint:'Head',z:10}]})
 const gesture=await call('create_motion',{name:'Gesture',base:pose.id,duration:2,keyframes:[{frame:0},{frame:22,rotations:[{joint:'Head',z:15}]}]})
 assert.equal(gesture.frames,61)
 const sequence=await call('compose_motion',{name:'Sequence',segments:[{id:gesture.id},{id:'wave'}]})
 await call('preview_motion',{id:sequence.id,frame:15,playing:false,view:'side'})
 assert.equal((await call('studio_status')).active.frame,15)
 assert.match((await call('capture_view')).png,/^iVBORw/)
 const rig=await call('describe_rig')
 assert.equal(rig.joints.length,77)
 assert.equal(rig.gaitPresets.length,4)
 for(const {id,label} of rig.gaitPresets){
  const gait=await call('generate_gait',{name:label+' cycle',preset:id})
  assert(gait.frames>=17&&gait.loop)
 }
 const blend=await call('generate_transition',{name:'From low to high',from:'squat',to:'reach'})
 assert.equal(blend.frames,25)
 const zip=await download(()=>call('export_pack',{ids:signals.map(m=>m.id),name:'Signals'}))
 assert.equal((await readPack(skel,zip,'zip')).length,2)
 await click('agents');await p.locator('#webmcp').uncheck();await click('close')
 assert.equal(await p.evaluate(()=>window.testTools.size),0)
 await click('gait');await shot(p,'gait')
 assert.equal(await p.locator('#contents select option').count(),4)
 await submit()
 await click('transition');await submit()
 await click('save');await p.locator('#contents input[type=text]').fill('Device only');await submit();await title('Device only')
 await count(25)
 const other=await page(user)
 await other.waitForFunction(()=>document.querySelector('#total').textContent==='25')
 await p.reload();await ready(p)
 await click('saved')
 await p.locator('#library .clip[aria-label="Device only"]').click()
 await title('Device only')
 const active=await p.locator('#library [aria-current=true]').getAttribute('data-id')
 assert.match(active,/^m-/)
 await p.locator('#file').setInputFiles({name:'signal.zip',mimeType:'application/zip',buffer:zip})
 await count(27)
 await other.waitForFunction(()=>document.querySelector('#total').textContent==='27')
 const mobile=await page(await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}))
 assert.equal(await mobile.locator('#total').textContent(),'12')
 await checkSourceLink(mobile)
 await shot(mobile,'mobile')
 await mobile.locator('#openInspector').click()
 await mobile.locator('#save').click()
 await mobile.locator('#actions [type=submit]').click()
 await mobile.waitForFunction(()=>document.querySelector('#total').textContent==='13')
 await mobile.locator('#agents').click()
 await shot(mobile,'mobile-agents')
 const limited=await page(await browser.newContext({viewport:{width:1280,height:800}}),'private')
 assert.equal(await limited.locator('#storage').textContent(),'Tab only')
 await limited.locator('#agents').click()
 await shot(limited,'native-agents')
 console.log('Browser',browser.version(),'WebMCP API',await limited.evaluate(()=>typeof (document.modelContext??navigator.modelContext)?.registerTool))
 if(await limited.locator('#webmcp').count()){
  await limited.locator('#webmcp').check()
  await limited.waitForFunction(()=>document.querySelector('#indicator.online')||document.querySelector('#message:not([hidden])'))
  assert.equal(await limited.locator('#message').textContent(),'')
  await limited.locator('#close').click()
  const native=await limited.evaluate(async()=>{
   const api=document.modelContext??navigator.modelContext
   if(!api.getTools||!api.executeTool)return null
   const tools=await api.getTools()
   async function call(name,args={}){
    const raw=await api.executeTool(tools.find(t=>t.name===name),args)
    return typeof raw==='string'?JSON.parse(raw):raw
   }
   const pose=await call('create_pose',{name:'Native pose',base:'wave',frame:25})
   const take=await call('create_motion',{name:'Native clip',base:pose.id,duration:1,mirror:true})
   const result=await call('preview_motion',{id:take.id,frame:7,view:'side'})
   return {count:tools.length,frames:take.frames,frame:result.frame,view:result.view}
  })
  if(native)assert.deepEqual(native,{count:12,frames:31,frame:7,view:'side'})
  await limited.locator('#agents').click()
  await limited.locator('#webmcp').uncheck()
  if(native)assert.equal(await limited.evaluate(async()=>(await (document.modelContext??navigator.modelContext).getTools()).length),0)
  console.log('Browser-native WebMCP registration and release passed.')
 }
 await limited.locator('#close').click()
 await limited.locator('#save').click()
 await limited.locator('#actions [type=submit]').click()
 await limited.waitForFunction(()=>Number(document.querySelector('#total').textContent)>12)
 if(process.env.STUDIO_MODEL_DIR){
  assert(!external,'Only test private model selection against a local build')
  await click('gait')
  const input=p.locator('#contents input[type=file]')
  await input.setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{}')})
  await p.waitForSelector('#message:not([hidden])')
  await input.setInputFiles(['soma_f16.json','soma_f16.bin'].map(file=>join(process.env.STUDIO_MODEL_DIR,file)))
  await p.waitForFunction(()=>document.querySelectorAll('#contents select option').length===11)
  await p.locator('#contents input[type=text]').fill('Local SOMA')
  await submit();await title('Local SOMA')
  await click('transition')
  await p.locator('#contents input[type=text]').fill('SOMA blend')
  await submit();await title('SOMA blend')
  console.log('User-selected SOMA files generated a gait and transition locally.')
 }
 for(const path of ['/api/library','/agent','/web/model/soma_f16.bin','/studio/local/workspace/live.json','/.git/config','/studio/mcp.mjs']){
  const res=await user.request.get(url+path)
  assert.equal(res.status(),404,path)
 }
 assert.deepEqual([...new Set(errors)],[])
 console.log('Verified desktop, mobile, all 12 WebMCP handlers, JSON plans, no partial saves, independent contexts, tab sync, storage fallback, import/export and static boundaries.',requests.length,'GETs.')
}
try{await test()}catch(e){
 for(const p of pages.slice(-4))console.log((await p.locator('#message,#failure').allTextContents().catch(()=>[])).join(' '))
 console.error([...new Set(errors)].slice(0,7))
 if(pages.length)await shot(pages[0],'failure')
 throw e
}finally{await browser.close();server?.close()}
