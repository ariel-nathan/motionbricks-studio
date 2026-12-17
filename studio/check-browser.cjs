const assert=require('node:assert/strict')
const {chromium}=require('playwright')
const fs=require('node:fs'),path=require('node:path')
const origin=new URL(process.env.STUDIO_URL||'http://127.0.0.1:3861')
if(origin.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname))throw Error('Expected a local studio')
const base=origin.origin
async function main(){
 const browser=await chromium.launch({...process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:'chromium'},args:['--enable-gpu']})
 try{
  const p=await browser.newPage({viewport:{width:900,height:600}})
  const errors=[],paths=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>paths.push(new URL(r.url()).pathname))
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
  for(const key of ['pose_library.bin','pose_library.json']){
   assert.equal((await fetch(base+'/playground/data/nvidia_samples/'+key,{method:'HEAD'})).status,404)
  }
  const source=base+'/playground/data/studio/'
  const meta=await (await fetch(source+'pose_library.json')).json()
  const floats=new Float32Array(await (await fetch(source+'pose_library.bin')).arrayBuffer())
  const start=meta.library.find(item=>item.category==='Poses').poses.offset
  const poses=Array.from({length:4},(_,i)=>Array.from({length:meta.joints},(_,j)=>{
   const at=start+7*(meta.joints*i+j)
   return Array.from(floats.subarray(at,at+7))
  }))
  const fixture={id:'qa-pose-'+process.pid,label:'<b>Test & learn</b>',poses}
  // This window exists only in the test tab, never in the user's workspace.
  await p.route(base+'/api/poses',async route=>{
   const response=await route.fetch()
   const rows=await response.json()
   await route.fulfill({response,json:[...rows,fixture]})
  })
  await p.goto(base+'/playground/?fixed=1&autotest=1&debug=0&pose='+encodeURIComponent(fixture.id))
  await p.waitForFunction(()=>window.pg?.ready||window.pg?.failed,null,{timeout:90000})
  assert.equal(await p.evaluate(()=>pg.failed),undefined)
  assert.equal(await p.locator('#scenario').inputValue(),'p2p')
  assert.equal(await p.locator('#lib optgroup[label="Workspace"] option:checked').textContent(),fixture.label)
  const report=await p.evaluate(async workspaceId=>{
   const r={source:pg.source.info,ids:pg.libraryIds().length,loops:pg.source.clipNames,tests:[],obstacles:[]}
   const render=pg.view.render.bind(pg.view)
   let count=0
   pg.view.render=()=>{if(++count%12===0)render()}
   async function run(name,steps,opts={}){
    pg.begin(name,steps)
    await pg.advance(opts)
    const t=pg.end()
    const result={name,frames:t.frames,bad:t.nanFrames,generations:t.generations,moved:t.moved,end:t.end.pos,state:t.end.state,labels:Object.keys(t.labels),errors:pg.errors.slice()}
    r.tests.push(result)
    return result
   }
   for(const mode of ['forward','strafe','crouch','skipping','vogue','injured_torso','injured_leg','zombie','combat']){
    pg.reset('roam')
    await run(mode,[[4,{move:mode==='strafe'?[0,1]:[1,0],mode}],[1.8,{mode}]])
   }
   pg.reset('p2p')
   const labels=pg.libraryIds().filter(a=>a[1]==='Poses').map(a=>a[0])
   for(const [i,label] of labels.entries())pg.addWaypoint(label,i===0?.2:1,i%2?40:-35)
   pg.runWaypoints()
   await run('pose sequence',[[19,{}]],{untilState:'Idle',after:1.8,max:19})
   r.sequence=labels
   pg.reset('p2p')
   pg.addWaypoint(workspaceId,.2,0)
   pg.runWaypoints()
   await run('workspace pose',[[5,{}]],{untilState:'Idle',after:.8,max:5})
   pg.reset('course')
   const obstacles=[{x:0,w:.125,z:.85},{x:9,w:.06,z:1.45,duck:true},{x:17,w:.3,z:.5}]
   const clear=obstacles.map(()=>({n:0,worst:10,joint:''}))
   function check({detail}){
    for(const [i,o] of obstacles.entries()){
     const record=clear[i]
     detail.world.forEach(([x,y,z],j)=>{
      if(Math.abs(x-o.x)>o.w||Math.abs(y)>1)return
      record.n++
      const margin=o.duck?o.z-z:z-o.z
      if(margin<record.worst){record.worst=+margin.toFixed(3);record.joint=pg.skel.names[j];record.x=+x.toFixed(3);record.hip=+detail.world[0][0].toFixed(3)}
     })
    }
   }
   window.addEventListener('pg-frame',check)
   for(const name of ['vault wall','duck bar','jump box','chair']){
    const sit=name==='chair'
    await run(name,[[16,{move:[1,0],run:!sit}]],{untilInteraction:name,after:sit?3.6:.6,max:16})
   }
   window.removeEventListener('pg-frame',check)
   r.obstacles=clear;r.seated=pg.ch.sm.interaction.looping
   await run('get up',[[.11,{interact:true}],[4,{}]])
   pg.reset('stress')
   await run('stress',pg.STRESS,{max:80})
   render()
   return r
  },'workspace/'+fixture.id)
  report.forbidden=paths.filter(s=>/nvidia_samples|\.bvh|__A\d{3}|_motion\//i.test(s))
  report.errors=errors
  console.log('Tests',report.tests.map(x=>[x.name,x.moved,x.state,x.generations,x.bad,x.end]),'seated',report.seated,'clearance',report.obstacles,errors)
  if(process.env.REPORT_DIR)fs.writeFileSync(path.join(process.env.REPORT_DIR,'pose-browser-report.json'),JSON.stringify(report,null,2)+'\n')
  assert.deepEqual(errors,[])
  assert.deepEqual(report.forbidden,[])
  assert(report.ids>=42)
  assert.deepEqual(report.loops,['breath','glance','stretch','shift','low','seat'])
  assert(report.tests.find(t=>t.name==='workspace pose').labels.includes('workspace/'+fixture.id))
  for(const t of report.tests){
   assert(!t.bad&&t.generations>0&&!t.errors.length,JSON.stringify(t))
  }
  for(const t of report.tests.slice(0,9))assert(t.moved>.5,t.name)
  const sequence=report.tests.find(x=>x.name==='pose sequence')
  assert(report.sequence.length===8&&report.sequence.every(name=>sequence.labels.includes(name)))
  assert(report.seated)
  assert(report.tests.find(t=>t.name==='get up').state==='Idle')
  for(const obstacle of report.obstacles)assert(obstacle.n>0&&obstacle.worst>=0,JSON.stringify(obstacle))
  console.log('Passed',report.tests.reduce((sum,t)=>sum+t.frames,0),'simulation frames')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
