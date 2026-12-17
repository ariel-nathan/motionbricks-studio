// Run with node studio/check-editor.cjs. The test uses a private workspace,
// a temporary loopback server and a fresh browser profile. No model required.
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {once}=require('node:events')
const {spawn}=require('node:child_process')
const {chromium}=require('playwright')

async function main(){
 const socket=require('node:net').createServer()
 socket.listen(0,'127.0.0.1')
 await once(socket,'listening')
 const port=socket.address().port,base='http://127.0.0.1:'+port
 await new Promise(resolve=>socket.close(resolve))
 const temp=fs.realpathSync(os.tmpdir()),home=fs.mkdtempSync(path.join(temp,'mb-editor-'))
 const child=spawn(process.execPath,[path.join(__dirname,'serve.mjs'),'--port',String(port)],{
  windowsHide:true,stdio:['ignore','pipe','inherit'],env:{...process.env,MOTIONBRICKS_HOME:home}
 })
 let browser
 try{
  const signal=AbortSignal.timeout(20000)
  const [line]=await Promise.race([once(child.stdout,'data',{signal}),once(child,'exit',{signal})])
  assert(String(line).includes(base),'Studio failed to start on '+base)
  browser=await chromium.launch(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:'chromium'})
  await test(await browser.newPage({viewport:{width:1440,height:900}}),base,home)
 }finally{
  await browser?.close()
  if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done}
  if(path.dirname(home)===temp&&path.basename(home).startsWith('mb-editor-')&&fs.realpathSync(home)===home)
   fs.rmSync(home,{recursive:true,force:true,maxRetries:3})
 }
}
async function test(p,base,home){
 const failures=[],urls=[]
 p.on('pageerror',e=>failures.push(e.message))
 p.on('request',req=>{if(req.url().startsWith('http'))urls.push(new URL(req.url()))})
 p.setDefaultTimeout(12000)
 const $=css=>p.locator(css),click=id=>$('#'+id).click(),press=k=>p.keyboard.press(k)
 const val=id=>$('#'+id).inputValue(),attr=(id,k)=>$('#'+id).getAttribute('aria-'+k)
 const number=async(id,n)=>{await $('#'+id).fill(String(n));await $('#'+id).press('Tab')}
 const range=label=>p.getByRole('slider',{name:label,exact:true})
 const submit=()=>$('#actions button[type=submit]').click()
 const modal=()=>$('#panel').waitFor({state:'hidden'})
 const name=$('#contents input[type=text]')
 const title=text=>p.waitForFunction(t=>document.querySelector('#title').textContent===t,text)
 const selected=()=>$('.clip[aria-current=true]').getAttribute('data-id')
 const data=async suffix=>(await p.request.get(base+'/api/'+suffix)).json()
 const saved=async()=> (await data('library')).motions.filter(m=>m.created)
 const shot=async key=>{
  if(!process.env.REPORT_DIR)return
  fs.mkdirSync(process.env.REPORT_DIR,{recursive:true})
  await p.screenshot({animations:'disabled',path:path.join(process.env.REPORT_DIR,'editor-'+key+'.png')})
 }
 async function download(action){
  const [file]=await Promise.all([p.waitForEvent('download'),action()])
  return fs.readFileSync(await file.path())
 }
 async function layout(width,height){
  await p.setViewportSize({width,height})
  const overflow=await p.evaluate(()=>{
   const bad=[]
   for(const el of document.querySelectorAll('header button,header a,.transport button,.bottomtools button,#rate,#rail,#stage')){
    const r=el.getBoundingClientRect()
    if(r.width&&(r.left<-.5||r.right>innerWidth+.5||r.bottom>innerHeight+.5))bad.push(el.id)
   }
   if(document.documentElement.scrollWidth>innerWidth)bad.push('page')
   return bad
  })
  assert.deepEqual(overflow,[],width+'px controls overflow: '+overflow)
 }
 await p.goto(base+'/?motion=walk&frame=4&view=front')
 await p.waitForFunction(()=>document.body.dataset.ready==='true'||!document.querySelector('#failure').hidden)
 assert(await $('#failure').isHidden(),await $('#failure').textContent())
 assert.match(await p.title(),/MotionBricks Studio/)
 assert(await $('#source img').evaluate(img=>img.complete&&img.naturalWidth>0))
 assert.equal(await val('view'),'front')
 assert.equal(await val('timeline'),'4')
 assert.equal(await selected(),'walk')
 assert.equal((await saved()).length,0)
 const original=await data('clip/walk')
 await layout(1440,900);await shot('start')

 // Tap the torso from the front to enter the joint inspector.
 const stage=await $('#stage').boundingBox()
 await p.mouse.click(stage.x+stage.width*.5,stage.y+stage.height*.30)
 assert.equal(await attr('poseTab','pressed'),'true')
 await click('motionTab')

 // Playback, camera, focus mode, keyboard and actual PNG output.
 await click('previous');assert.equal(await val('timeline'),'3')
 await press('ArrowRight');assert.equal(await val('timeline'),'4')
 await $('#rate').selectOption('.5')
 await click('play')
 await p.waitForFunction(()=>Number(document.querySelector('#timeline').value)>5)
 await click('play');assert.equal(await attr('play','label'),'Play')
 await click('repeat');assert.equal(await attr('repeat','pressed'),'false')
 await $('#view').selectOption('side');await click('frameView')
 assert.equal(await val('view'),'perspective')
 for(const id of ['grid','bones','hand']){
  const old=await attr(id,'pressed');await click(id)
  assert.notEqual(await attr(id,'pressed'),old);await click(id)
 }
 await click('wide');assert(await $('#catalog').isHidden());await press('Escape')
 assert(await $('#catalog').isVisible()&&await $('#inspector').isVisible())
 const png=await download(()=>click('capture'))
 assert.equal(png.toString('ascii',1,4),'PNG');assert(png.readUInt32BE(16)>400)

 // Verify the adapter path targets the isolated workspace. No clipboard writes.
 await click('agents')
 assert.match(await $('#contents pre').textContent(),/\[mcp_servers\.motionbricks\]/)
 await p.getByRole('button',{name:'MCP JSON'}).click()
 const config=JSON.parse(await $('#contents pre').textContent()).mcpServers.motionbricks
 assert.equal(config.command,'node')
 assert.equal(path.resolve(config.args[0]),path.join(__dirname,'mcp.mjs'))
 assert.equal(path.resolve(config.env.MOTIONBRICKS_HOME),home)
 const allow=$('#contents input[type=checkbox]')
 await allow.uncheck();await p.waitForSelector('#indicator:not(.online)',{state:'attached'})
 await allow.check();await p.waitForSelector('#indicator.online',{state:'attached'})
 await click('close')

 // Inclusive trims, invalid input, undo/redo and keyed pose edits.
 await number('startFrame',3);await number('endFrame',23)
 assert.equal(await attr('loop','checked'),'false')
 assert.equal(await val('startFrame'),'3');assert.equal(await val('endFrame'),'23')
 assert.equal(await $('#timeline').getAttribute('max'),'20')
 await number('startFrame',25);assert.equal(await val('startFrame'),'3')
 assert(await $('#status').isVisible())
 await click('mirror');await press('Control+z');assert.equal(await attr('mirror','checked'),'false')
 await click('redo');assert.equal(await attr('mirror','checked'),'true')
 await range('Speed').press('ArrowRight')
 assert.equal(await $('#timeline').getAttribute('max'),'19')
 await click('undo');assert.equal(await $('#timeline').getAttribute('max'),'20')
 await $('#timeline').press('Home');await click('key')
 await $('#timeline').press('End');await click('key')
 await $('#timeline').press('ArrowLeft')
 await click('poseTab');await $('#joint').selectOption('Head')
 await range('Rotate X').press('ArrowRight');await range('Up').press('ArrowUp')
 assert.equal(await range('Rotate X').inputValue(),'1')
 assert.equal(await range('Up').inputValue(),'1')
 await $('#markers button:nth-child(3)').waitFor()
 await $('#keyList button').first().click()
 assert.equal(await val('timeline'),'0')
 await $('#markers button').nth(1).click()
 assert.equal(await val('timeline'),'19')
 await click('resetJoint');assert.equal(await range('Rotate X').inputValue(),'0')
 await click('undo');assert.equal(await range('Rotate X').inputValue(),'1')
 await shot('keys')

 // Save copies and confirm the resulting samples, including the exact pose.
 await click('save');await name.fill('Invalid/name');await submit()
 await $('#message').waitFor();assert.equal((await saved()).length,0)
 await name.fill('Adjusted walk');await submit();await modal();await title('Adjusted walk')
 const clip=await data('clip/'+await selected())
 assert.equal(clip.frames.length,21);assert.equal(clip.loop,false)
 assert(Math.abs(clip.frames[0][0][1]+original.frames[3][0][1])<1e-5,'Mirror the lateral root')
 assert.deepEqual((await data('clip/walk')).frames,original.frames)
 assert(Math.abs(clip.frames[19][0][2]-original.frames[22][0][2]-.01)<1e-5)
 await $('#timeline').press('End');await click('previous')
 await click('create');await $('#contents .choice').filter({hasText:'New pose'}).click()
 await name.fill('Still');await submit();await modal();await title('Still')
 const pose=await data('clip/'+await selected())
 assert.deepEqual(pose.frames,[clip.frames[19]])
 assert(await $('#play').isDisabled()&&await $('#trimBox').isHidden())
 await number('length',1);await click('extendLabel')
 assert.equal(await $('#timeline').getAttribute('max'),'30')
 assert.equal(await attr('poseTab','pressed'),'true')
 await click('key');await $('#timeline').press('End')
 await range('Rotate Z').press('ArrowLeft')
 assert.equal(await $('#keyList button').count(),2)
 await click('reset');assert(await $('#play').isDisabled());await click('motionTab')
 await click('sequence');await name.fill('Two actions');await submit();await modal();await title('Two actions')
 assert((await data('clip/'+await selected())).frames.length>1)

 // Download real files and load a multi-item pack back through the picker.
 const exported={}
 for(const format of ['glb','bvh','json','zip']){
  await click('export');await $('#contents select').selectOption(format)
  if(format==='zip')await $('#contents .options input[value="'+pose.id+'"]').check()
  exported[format]=await download(submit);await modal()
 }
 assert.equal(exported.glb.toString('ascii',0,4),'glTF')
 assert.match(exported.bvh.toString(),/^HIERARCHY/)
 const json=JSON.parse(exported.json);assert.equal(json.clips[0].label,'Two actions')
 assert.equal(exported.zip.readUInt32LE(0),0x04034b50)
 const upload=(file,buffer)=>$('#file').setInputFiles({name:file,mimeType:'application/octet-stream',buffer})
 await upload('test.zip',exported.zip)
 await p.waitForFunction(()=>document.querySelector('#savedCount').textContent==='5')
 assert.deepEqual((await saved()).map(c=>c.label).sort(),['Adjusted walk','Still','Still','Two actions','Two actions'])
 // An invalid second clip must not leave the first clip in the workspace.
 json.clips.push({...json.clips[0],frames:[[]]})
 await upload('invalid.json',Buffer.from(JSON.stringify(json)))
 await $('#panel').waitFor();assert.match(await $('#contents').textContent(),/joint/i)
 await click('close');assert.equal((await saved()).length,5)
 await $('#file').setInputFiles(['glb','bvh','json'].map(ext=>({
  name:'clip.'+ext,mimeType:'application/octet-stream',buffer:exported[ext]
 })))
 await p.waitForFunction(()=>document.querySelector('#savedCount').textContent==='8'||document.querySelector('#panel').open)
 assert(await $('#panel').isHidden(),await $('#contents').textContent())
 assert.equal((await saved()).length,8)
 await p.goto(base+'/?motion='+pose.id)
 await p.waitForSelector('body[data-ready=true]')
 assert.equal(await selected(),pose.id)
 assert.equal(await $('#savedCount').textContent(),'8')
 assert.equal(await $('#title').textContent(),'Still')
 assert(await $('#play').isDisabled())


 // Responsive drawer navigation, selection, and search on narrow screens.
 await layout(1024,720);await layout(844,720);await click('openLibrary');await click('closeCatalog')
 await layout(731,740);await layout(390,844);await shot('mobile')
 assert(await $('#inspector').isHidden()&&await $('#catalog').isHidden())
 await click('openLibrary');await click('all');await $('#search').fill('wave')
 await $('.clip[data-id="wave"]').click();await title('Wave')
 assert(await $('#catalog').isHidden())
 await click('openInspector');await click('poseTab')
 assert(await $('#joint').isVisible());await shot('drawer');await click('closeInspector')
 await layout(320,640)
 assert.deepEqual(failures,[])
 assert(urls.every(u=>u.origin===base&&!u.pathname.includes('/web/model/')))
 console.log('Editor passed desktop, mobile, pose keys, trim, history, saves, agent config and four export formats.')
}
main().catch(error=>{console.error(error);process.exitCode=1})
