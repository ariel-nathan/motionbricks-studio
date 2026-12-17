// The website uses browser-local WebMCP. No remote command, model, API key,
// or local desktop filesystem is exposed to another visitor.
import {tools,schemaFor} from '../mcp/tools.mjs'
import {signal} from '../mcp/signal.mjs'
import {poseClip,editClip,composeClips} from '../editing.mjs'
import {buildPack} from '../pack.mjs'
import {download} from '../panels.mjs'
import {check} from '../validation.mjs'
import {gaitPresets,gaitControls} from '../author.mjs'
import {fkWorld} from '../../playground/src/kin.js'
import {Q} from '../../web/src/motionbricks.js'

const allowed=['create_pose','create_motion','compose_motion']
const example=[
 {tool:'create_motion',args:signal},
 {tool:'create_motion',args:{base:'take-1',name:'Signal left',mirror:true}}
]
const descriptions={
 studio_status:'Get current playback, local generator and saved motion count.',
 export_pack:'Download a ZIP, GLB, BVH or JSON of selected motion IDs using this browser. Only export files explicitly requested.',
 generate_transition:'Create and save a transition between two poses. Uses local SOMA when selected, otherwise a procedural blend.',
 generate_gait:'Save a procedural cycle or a SOMA gait. First read describe_rig for available presets in this tab.'
}
function parse(name,args){
 const result=tools[name].inputSchema.safeParse(args)
 if(!result.success){
  const e=result.error.issues[0]
  throw Error((e.path.join('.')||name)+' · '+e.message)
 }
 return result.data
}
async function create(skel,get,name,args){
 const {name:label,base,...options}=args
 let clip
 if(name==='create_pose')clip=poseClip(skel,await get(base??'idle'),options)
 else if(name==='create_motion')clip=editClip(skel,await get(base),options)
 else{
  const segments=await Promise.all(args.segments.map(async({id,...s})=>({...s,clip:await get(id)})))
  clip=composeClips(skel,segments,{loop:args.loop})
 }
 return {...clip,label}
}
function prompt(ctx){
 const motions=ctx.motions.filter(m=>!m.created).map(m=>m.id+' ('+m.frames+' frames)').join(', ')
 return [
  'Create a MotionBricks Studio motion plan from my next request. Reply only with a JSON array of 1 to 8 actions. No scripts or commentary.',
  'Each action is {"tool":"create_motion","args":{"name":"Nod","base":"idle","duration":2,"loop":true,"keyframes":[{"frame":0},{"frame":18,"rotations":[{"joint":"Head","x":14}]},{"frame":40},{"frame":60}]}}.',
  'Tools: create_pose takes name, base, frame and optional rotations and root. create_motion takes name, base, optional duration (seconds), keyframes, loop, speed, strength, mirror. compose_motion takes name, segments [{id,from,to,transition}] with optional inclusive source frame range and 0–2 second blend time.',
  'Use 30 fps, zero-based frames, 0.1 to 20 seconds. Keyframes are in the output timeline, unique and ascending. XYZ offsets are joint-local degrees between -180 and 180. Root is an [x,y,z] offset in metres (+X forward, +Y left, +Z up), each within 2 metres. No slashes in names. For loops use identical start and end offsets.',
  'Base or segment IDs can be prior outputs (take-1, take-2, etc.) or these starter motions: '+motions+'.',
  'Joint names: '+ctx.skel.names.join(', ')+'.'
 ].join('\n')
}
async function applyPlan(ctx,text){
 check(text.length<128000,'Use a motion plan under 128,000 characters.')
 let steps
 try{steps=JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''))}
 catch{throw Error('Paste a JSON array or choose the example.')}
 check(Array.isArray(steps)&&steps.length>0&&steps.length<=8,'Use a JSON array of 1–8 actions.')
 const staged=new Map()
 for(const [i,step] of steps.entries()){
  try{
   check(allowed.includes(step?.tool),'Use create_pose, create_motion or compose_motion.')
   const args=parse(step.tool,step.args)
   staged.set('take-'+(i+1),await create(ctx.skel,id=>staged.get(id)??ctx.get(id),step.tool,args))
  }catch(e){throw Error('Action '+(i+1)+' · '+e.message)}
 }
 const saved=await ctx.config.saveAll([...staged.values()],'agent')
 await ctx.openSaved(saved[0])
 ctx.notify(saved.length===1?'Created '+saved[0].label:'Created '+saved.length+' motions in Saved')
}
export function agents({ctx,body,button,element,note,issue,checkbox,field,div,submit,modal}){
 modal('Agents')
 const b=ctx.bridge
 if(b.available){
  const enable=checkbox('Allow WebMCP in this tab',b.allow)
  enable.input.id='webmcp'
  enable.input.onchange=async()=>{
   enable.input.disabled=true
   try{await b.setAllow(enable.input.checked);issue()}
   catch(e){issue(e.message);enable.input.checked=false}
   finally{enable.input.disabled=false}
  }
  body.append(enable.el,note('A connected browser agent can inspect saved motions, capture this viewport, create clips and download packs. Access ends on reload.'))
 }else body.append(note('WebMCP is unavailable in this browser. You can still use any AI assistant with a motion plan.'))
 const copy=button('Copy instructions',async()=>{
  const text=prompt(ctx)
  try{await navigator.clipboard.writeText(text);copy.textContent='Copied'}
  catch{
   const pre=element('pre',text)
   copy.replaceWith(pre)
   getSelection().selectAllChildren(pre)
   issue('Copy the selected instructions.')
  }
 },'outlined')
 const input=element('textarea')
 input.id='plan';input.rows=5;input.maxLength=128000;input.spellcheck=false
 input.placeholder='Paste the JSON plan here'
 const sample=button('Load example',()=>{
  input.value=JSON.stringify(example,null,2)
  issue();input.focus();input.scrollTop=0
 },'outlined')
 sample.title='Make a two-beat greeting and mirror it'
 body.append(element('h3','Motion plan'),note('Send the instructions and an idea to your assistant. Paste its reply below, or try the mirrored greeting.'),
  div('planButtons',copy,sample),field('JSON actions',input))
 if(b.activity.length){
  const feed=element('ul',null,'entries');feed.id='feed'
  body.append(element('h3','Recent tools'),feed)
  queueMicrotask(()=>ctx.bridge.refresh())
 }
 submit('Create motions',()=>applyPlan(ctx,input.value))
}
function inspect(skel,clip,{frame=0,joints,jointAxes}){
 const pose=clip.frames[frame]
 check(pose,'Frame is outside this motion.')
 const world=fkWorld(skel,pose)
 return {id:clip.id,frame,joints:(joints??skel.names).map(name=>{
  check(Object.hasOwn(skel.index,name),'Unknown joint '+name)
  const i=skel.index[name],item={name,local:pose[i],world:world[i]}
  if(jointAxes){
   const q=Q.norm(world[i].slice(3))
   item.worldAxes={x:Q.rot(q,[1,0,0]),y:Q.rot(q,[0,1,0]),z:Q.rot(q,[0,0,1])}
  }
  return item
 })}
}
export function connectAgents({command,library,update,readState,skel,get,list,config,saveAll,openSaved}){
 const model=document.modelContext??navigator.modelContext
 let controller,active=false
 const activity=[]
 async function run(name,a,guard){
  if(name==='studio_status'){
   const all=await list()
   return {active:readState(),motions:all.length,saved:all.filter(m=>m.created).length,generator:config.hasModel()?'SOMA':'procedural',fps:30}
  }
  if(name==='list_motions'){
   const q=(a.query??'').toLowerCase()
   return {motions:(await list()).filter(m=>[m.id,m.label,m.category].join(' ').toLowerCase().includes(q)).map(({points,...meta})=>meta)}
  }
  if(name==='describe_rig')return {rig:'SOMA',fps:30,axes:'+X forward, +Y left, +Z up. Local XYZ degrees, root metres.',
   joints:skel.names.map((name,i)=>({name,parent:skel.names[skel.parents[i]]??null})),gaitControls,
   gaitPresets:gaitPresets.filter(p=>config.hasModel()||config.cycleIds().includes(p.id))}
  if(name==='inspect_motion')return inspect(skel,await get(a.id),a)
  check(!document.getElementById('panel').open,'Close the current dialog before controlling Studio.')
  if(allowed.includes(name)){
   const clip=await create(skel,get,name,a)
   guard()
   const [saved]=await saveAll([clip],'agent')
   await openSaved(saved)
   return saved
  }
  if(name==='export_pack'){
   const selected=await Promise.all(a.ids.map(get))
   const {bytes,filename,type}=await buildPack(skel,selected,a.name,a.format)
   guard()
   download(filename,new Blob([bytes],{type}))
   return {filename,bytes:bytes.byteLength,ids:a.ids}
  }
  if(name==='preview_motion'&&a.frame!==undefined)check(a.frame<(await get(a.id)).frames.length,'Frame outside motion')
  guard()
  return command(name,a)
 }
 async function setAllow(value){
  controller?.abort()
  controller=null
  update()
  if(!value)return
  const ctrl=new AbortController()
  try{
   for(const [name,tool] of Object.entries(tools)){
    const inputSchema=schemaFor(tool)
    delete inputSchema.$schema
    await model.registerTool({
     name,description:descriptions[name]??tool.description,inputSchema,
     annotations:{readOnlyHint:!!tool.annotations.readOnlyHint},
     async execute(args,{signal}={}){
      function guard(){
       check(controller===ctrl&&!ctrl.signal.aborted,'WebMCP access is off.')
       signal?.throwIfAborted?.()
      }
      guard()
      check(!active,'Studio is busy. Wait before sending the next command.')
      active=true;update()
      let ok=false
      try{
       const result=await run(name,parse(name,args??{}),guard)
       guard()
       ok=true
       return result
      }finally{
       active=false
       activity.unshift({text:(ok?'':'Failed · ')+name.replaceAll('_',' '),time:new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})})
       activity.splice(8)
       update()
      }
     }
    },{signal:ctrl.signal})
   }
   controller=ctrl
   update()
  }catch(e){ctrl.abort();throw Error('Could not enable WebMCP. '+e.message)}
 }
 window.addEventListener('pagehide',()=>setAllow(false))
 window.addEventListener('focus',library)
 return {get connected(){return !!controller},get allow(){return !!controller},get active(){return active},
  available:typeof model?.registerTool==='function',setAllow,activity,refresh:update,focus:library}
}
