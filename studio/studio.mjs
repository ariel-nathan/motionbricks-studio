import {makeFigure} from './figure.mjs'
import {editClip,framesCount,offsetsAt} from './editing.mjs'
import {makeInference} from './inference.mjs'
import {connect,request,configure} from './bridge.mjs'
import {loadSkeleton} from '../playground/src/posesource.js'
import {blendPose} from '../playground/src/kin.js'
import {decorate,icon} from './icons.mjs'
import {glyph,filmstrip} from './timeline.mjs'
import {panels,slider,download} from './panels.mjs'

const $=id=>document.getElementById(id)
const on=(id,fn)=>$(id).onclick=fn
const put=(id,text)=>$(id).textContent=text
const press=(id,value)=>$(id).setAttribute('aria-pressed',String(value))
const pressed=id=>$(id).getAttribute('aria-pressed')==='true'
const switchTo=(id,value)=>$(id).setAttribute('aria-checked',String(value))
const clamp=(n,min,max)=>Math.min(max,Math.max(min,n))
const secs=n=>(n/30).toFixed(2)+' s'
const maxHistory=48
decorate()
let skel,figure,inference,bridge,rail,dialogs,config
let current,clip,draft,path,frame=0,position=0,lastTick=0,playing=false,loading=0
let motions=[],savedOnly=false,activeJob=false,toastTimer,painted=-1
const drafts=new Map(),cache=new Map(),sliders={},buttons=new Map()
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const fresh=c=>({start:0,end:c.frames.length-1,loop:c.loop,speed:1,strength:1,mirror:false,keys:[],duration:undefined})
const dirty=()=>!same(draft.options,fresh(current))
function notify(message){
 clearTimeout(toastTimer)
 put('status',message)
 $('status').hidden=false
 toastTimer=setTimeout(()=>$('status').hidden=true,3000)
}
function busy(message,value){
 $('busy').hidden=!message
 $('busy').querySelector('span').textContent=message||''
 const p=$('busy').querySelector('progress')
 if(Number.isFinite(value))p.value=value
 else p.removeAttribute('value')
}
async function get(id){
 if(cache.has(id))return cache.get(id)
 const c=await request('/api/clip/'+id)
 if(cache.size>=15)cache.delete(cache.keys().next().value)
 cache.set(id,c)
 return c
}
async function refresh(){
 const {motions:items}=await request('/api/library')
 if(same(motions,items))return
 motions=items
 put('total',motions.length)
 const count=motions.filter(m=>m.created).length
 put('savedCount',count||'')
 renderLibrary()
}
function renderLibrary(){
 const query=$('search').value.trim().toLowerCase()
 const groups=new Map()
 buttons.clear()
 for(const m of motions){
  if(savedOnly&&!m.created||![m.label,m.category].join(' ').toLowerCase().includes(query))continue
  if(!groups.has(m.category))groups.set(m.category,[])
  groups.get(m.category).push(m)
 }
 const nodes=[]
 for(const [category,items] of groups){
  const group=document.createElement('h3')
  group.textContent=category
  nodes.push(group)
  for(const m of items){
   const b=document.createElement('button')
   b.className='clip'
   b.dataset.id=m.id
   b.setAttribute('aria-label',m.label)
   b.setAttribute('aria-current',String(current?.id===m.id))
   b.title=m.label
   const text=document.createElement('span'),duration=document.createElement('span')
   text.className='name';text.textContent=m.label
   duration.className='duration';duration.textContent=m.frames===1?'Pose':m.duration.toFixed(1)+'s'
   b.append(glyph(m),text,duration)
   b.onclick=()=>choose(m.id).catch(e=>notify(e.message))
   buttons.set(m.id,b)
   nodes.push(b)
  }
 }
 if(!nodes.length){
  const empty=document.createElement('p');empty.className='empty'
  empty.textContent=query?'No matching motions.':'Use Save as to keep a motion or pose in this library.'
  nodes.push(empty)
 }
 $('library').replaceChildren(...nodes)
}
function filter(saved){
 savedOnly=saved
 press('saved',saved);press('all',!saved)
 renderLibrary()
}
function drawer(which){
 const main=document.querySelector('main')
 main.classList.toggle('browse',which==='library')
 main.classList.toggle('inspect',which==='inspector')
 $('scrim').hidden=!which
}
function setView(value){
 $('view').value=value
 press('hand',false)
 figure.inspect(false)
 figure.view(value)
}
function setBones(value){press('bones',value);figure.bones(value)}
function poseTab(value,selected){
 if(value)setPlay(false)
 press('poseTab',value);press('motionTab',!value)
 $('pose').hidden=!value;$('motion').hidden=value
 if(selected)$('joint').value=selected
 figure.select(value?$('joint').value:null)
 $('inspector').querySelector('.controls').scrollTop=0
 if(value)poseSettings()
}
function show(wide){
 document.body.classList.toggle('focus',wide)
 press('wide',wide)
 drawer()
}
function travel(frames){
 // Only follow a travelling root. Keep the hips' small shifts visible.
 const a=frames[0][0]
 if(!frames.some(p=>Math.hypot(p[0][0]-a[0],p[0][1]-a[1])>.52||Math.hypot(a[0],a[1])>.55))return
 return frames.map((_,i)=>{
  const v=[0,0]
  for(let t=-6;t<=6;t++){
   const j=frames[clamp(i+t,0,frames.length-1)][0]
   v[0]+=j[0]/13;v[1]+=j[1]/13
  }
  return v
 })
}
function paint(t,force=false){
 const last=clip.frames.length-1
 position=clamp(t,0,last)
 const a=Math.floor(position),b=Math.min(last,a+1),f=position-a
 const n=Math.round(position)
 if(force||painted!==n){
  frame=painted=n
  rail.update(n)
  const key=keyAt()
  if(pressed('key')!==!!key){press('key',!!key);$('key').lastElementChild.textContent=key?'Remove key':'Add key'}
  if(pressed('poseTab'))poseSettings()
 }
 const at=path&&[0,1].map(k=>path[a][k]*(1-f)+path[b][k]*f)
 figure.setPose(f?blendPose(clip.frames[a],clip.frames[b],f):clip.frames[a],at)
}
function setPlay(value){
 playing=!!value&&clip?.frames.length>1
 if(playing&&position>=clip.frames.length-1)position=0
 lastTick=0
 $('play').innerHTML=icon(playing?'pause':'play',18)
 $('play').setAttribute('aria-label',playing?'Pause':'Play')
}
function seek(n){setPlay(false);paint(n,true)}
function tick(now){
 if(playing&&!document.hidden){
  const step=lastTick?Math.min(120,now-lastTick):0
  const last=clip.frames.length-1
  let t=position+step*.03*Number($('rate').value)
  if(t>=last){
   if(pressed('repeat')&&last)t%=last
   else{setPlay(false);t=last}
  }
  paint(t)
 }
 lastTick=now
 requestAnimationFrame(tick)
}
function baseRange(o){
 return {loop:current.loop&&o.start===0&&o.end===current.frames.length-1,frames:current.frames.slice(o.start,o.end+1)}
}
function rebuild({fit=false,positionAt=position}={}){
 const o=draft.options
 const base=baseRange(o)
 const next=editClip(skel,base,{duration:o.duration,speed:o.speed,strength:o.strength,mirror:o.mirror,loop:o.loop,keyframes:o.keys})
 clip={...next,label:current.label,id:current.id}
 const last=clip.frames.length-1
 path=travel(clip.frames)
 if(fit)figure.fitClip?.(clip.frames,path)
 if(!last)setPlay(false)
 for(const name of ['play','previous','next','repeat'])$(name).disabled=!last
 $('timeline').disabled=!last
 put('detail',last?secs(last)+'   ·   '+(last+1)+' frames':'Single pose')
 $('startFrame').value=o.start;$('endFrame').value=o.end
 $('startFrame').max=o.end;$('endFrame').max=current.frames.length-1
 $('endFrame').min=o.start
 $('trimBox').hidden=current.frames.length===1
 put('duration',(o.end-o.start+1)+' source frames · '+secs(last)+' output')
 for(const k of ['speed','strength'])sliders[k].set(o[k])
 sliders.speed.el.hidden=sliders.strength.el.hidden=current.frames.length===1
 $('extend').hidden=current.frames.length!==1
 $('length').value=o.duration??2
 $('extendLabel').textContent=o.duration?'Set duration':'Animate pose'
 for(const k of ['loop','mirror'])switchTo(k,o[k])
 $('loop').disabled=!last
 $('modified').hidden=!dirty()
 $('reset').disabled=!dirty()
 $('undo').disabled=!draft.back.length
 $('redo').disabled=!draft.forward.length
 $('save').parentNode.classList.toggle('changed',dirty())
 rail.set(clip,o.keys)
 paint(positionAt,true)
}
function mutate(fn,group,retime=false){
 const previous=draft.options
 const next=structuredClone(previous)
 try{
  fn(next)
  if(same(previous,next))return
  let nextFrame=position
  if(retime){
   const last=framesCount(baseRange(next),next)-1
   const ratio=last/Math.max(1,clip.frames.length-1)
   nextFrame=Math.round(ratio*frame)
   for(const k of next.keys)k.frame=Math.round(k.frame*ratio)
   if(new Set(next.keys.map(k=>k.frame)).size<next.keys.length)throw Error('This timing overlaps pose keys. Move or remove a key first.')
  }
  if(next.loop&&!previous.loop){
   const end=next.keys.find(k=>k.frame===clip.frames.length-1)
   if(end&&end.frame>0){
    if(next.keys.some(k=>k.frame===0))throw Error('Keep either the first or last key before looping.')
    end.frame=0;next.keys.sort((a,b)=>a.frame-b.frame)
   }
  }
  draft.options=next
  rebuild({positionAt:nextFrame,fit:retime})
 }catch(e){
  draft.options=previous
  notify(e.message)
  rebuild()
  return
 }
 if(!group||group!==draft.group){
  draft.back.push(previous)
  if(draft.back.length>maxHistory)draft.back.shift()
 }
 draft.group=group
 draft.forward=[]
 $('undo').disabled=false;$('redo').disabled=true
}
function history(undo){
 const src=undo?draft.back:draft.forward
 if(!src.length)return
 const dest=undo?draft.forward:draft.back
 dest.push(draft.options);draft.options=src.pop();draft.group=null
 rebuild({fit:true})
}
async function choose(id,{at,play=true,visible=false}={}){
 const token=++loading
 const c=await get(id)
 if(token!==loading)return
 setPlay(false);drawer()
 current=c
 if(!drafts.has(id))drafts.set(id,{options:fresh(c),back:[],forward:[]})
 draft=drafts.get(id)
 put('title',current.label)
 document.title=current.label+' · MotionBricks Studio'
 if(config.playground)$('playground').href='/playground/?scenario=p2p&debug=0&pose='+id
 poseTab(false)
 press('hand',false);figure.inspect(false)
 rebuild({fit:true,positionAt:at??(play?0:c.focus??0)})
 if(!buttons.has(id)){
  $('search').value=''
  filter(!!c.created)
 }
 for(const [k,b] of buttons)b.setAttribute('aria-current',String(k===id))
 if(visible)buttons.get(id)?.scrollIntoView({block:'nearest'})
 setPlay(play)
 if(bridge?.connected&&document.hasFocus())bridge.focus()
}
function keyFrame(){return clip.loop&&frame===clip.frames.length-1?0:frame}
function keyAt(){return draft.options.keys.find(k=>k.frame===keyFrame())}
function keyEdit(fn,group){
 seek(frame)
 mutate(o=>{
  const f=keyFrame()
  let key=o.keys.find(k=>k.frame===f)
  if(!key){key={frame:f};o.keys.push(key);o.keys.sort((a,b)=>a.frame-b.frame)}
  fn(key)
 },group)
}
function toggleKey(){
 const f=keyFrame()
 seek(frame)
 if(keyAt())mutate(o=>o.keys=o.keys.filter(k=>k.frame!==f))
 else keyEdit(()=>{})
}
function poseSettings(){
 const key=offsetsAt(skel,clip,draft.options.keys,keyFrame())
 const r=key.rotations?.find(r=>r.joint===$('joint').value)
 $('resetJoint').disabled=!keyAt()?.rotations?.some(r=>r.joint===$('joint').value)
 for(const [i,d] of ['x','y','z'].entries()){
  sliders[d].set(Math.round(r?.[d]||0))
  sliders['root'+d].set(Math.round((key?.root?.[i]||0)*100))
 }
 const keys=draft.options.keys
 $('keyList').replaceChildren(...keys.map(k=>{
  const b=document.createElement('button')
  b.textContent='F '+k.frame;b.onclick=()=>seek(k.frame)
  b.setAttribute('aria-pressed',String(k.frame===keyFrame()))
  return b
 }))
 if(!keys.length)put('keyList','Adjust a joint to add a key here. A single key affects the entire motion.')
}
function controls(){
 const add=(box,k,label,min,max,step,format,fn)=>{
  const s=slider(label,min,max,step,format,v=>fn(v,k))
  sliders[k]=s
  $(box).append(s.el)
  s.input.onchange=()=>draft.group=null
  s.input.onpointerup=()=>draft.group=null
  s.input.onblur=()=>draft.group=null
 }
 add('sliders','speed','Speed',.25,3,.05,n=>n.toFixed(2)+'×',(v,k)=>mutate(o=>o.speed=v,k,true))
 add('sliders','strength','Intensity',0,1.5,.01,n=>Math.round(n*100)+'%',(v,k)=>mutate(o=>o.strength=v,k))
 $('joint').replaceChildren(...skel.names.map(n=>new Option(n.replace(/([a-z])([A-Z])/g,'$1 $2'),n)))
 $('joint').value='Head'
 $('joint').onchange=()=>{figure.select($('joint').value);poseSettings()}
 for(const [i,d] of ['x','y','z'].entries()){
  const axis=d.toUpperCase()
  add('rotations',d,'Rotate '+axis,-180,180,1,n=>n+'°',(v,group)=>keyEdit(k=>{
   const joint=$('joint').value
   k.rotations??=[]
   let r=k.rotations.find(r=>r.joint===joint)
   if(!r){
    r=offsetsAt(skel,clip,draft.options.keys,k.frame).rotations.find(x=>x.joint===joint)??{joint}
    k.rotations.push(r)
   }
   r[d]=v
  },group))
  add('root','root'+d,['Forward','Left','Up'][i],-200,200,1,n=>n+' cm',(v,group)=>keyEdit(k=>{
   k.root??=offsetsAt(skel,clip,draft.options.keys,k.frame).root;k.root[i]=v/100
  },group))
 }
 on('resetJoint',()=>keyEdit(k=>{
  k.rotations=k.rotations?.filter(r=>r.joint!==$('joint').value)
  if(!k.rotations?.length)delete k.rotations
 }))
 for(const k of ['start','end'])$(k+'Frame').onchange=e=>{
  const v=clamp(Math.round(+e.target.value),0,current.frames.length-1)
  mutate(o=>{o[k]=v;if(o.start>o.end)throw Error('The first frame must precede the last frame.');o.loop=false},null,true)
  e.target.value=draft.options[k]
 }
 for(const k of ['loop','mirror'])on(k,()=>mutate(o=>o[k]=!o[k]))
 on('extendLabel',()=>{mutate(o=>{o.duration=Number($('length').value)},null,true);if(clip.frames.length>1){poseTab(true);notify('Choose a frame and adjust a joint to set a key.')}})
 on('undo',()=>history(true));on('redo',()=>history(false))
 on('reset',()=>mutate(o=>Object.assign(o,fresh(current)),null,true))
 on('poseTab',()=>poseTab(true));on('motionTab',()=>poseTab(false))
 on('key',toggleKey)
 on('previous',()=>seek(frame-1));on('next',()=>seek(frame+1))
 on('play',()=>setPlay(!playing));on('repeat',()=>press('repeat',!pressed('repeat')))
 on('wide',()=>show(!pressed('wide')))
 on('grid',()=>{press('grid',!pressed('grid'));figure.grid(pressed('grid'))})
 on('frameView',()=>{setView('perspective');figure.fitClip?.(clip.frames,path);paint(position,true)})
 on('bones',()=>setBones(!pressed('bones')))
 on('hand',()=>{
  press('hand',!pressed('hand'))
  figure.inspect(pressed('hand'),$('joint').value.startsWith('Left')?'left':'right')
 })
 on('capture',()=>download(current.label+'.png',figure.capture()))
 $('view').onchange=e=>setView(e.target.value)
 figure.onRotate?.({
  start(joint){
   if(!pressed('poseTab')||$('joint').value!==joint)return false
   seek(frame);draft.group=null
   const r=offsetsAt(skel,clip,draft.options.keys,keyFrame()).rotations.find(r=>r.joint===joint)
   return {x:r?.x??0,y:r?.y??0,z:r?.z??0}
  },
  change(joint,{x,y,z}){
   keyEdit(k=>{
    k.rotations=(k.rotations||[]).filter(r=>r.joint!==joint)
    k.rotations.push({joint,x,y,z})
   },'drag')
  },
  end(){draft.group=null}
 })
 figure.onPick(joint=>{
  if(joint)poseTab(true,joint)
  else if(pressed('poseTab'))poseTab(false)
 })
 on('all',()=>filter(false));on('saved',()=>filter(true))
 $('search').oninput=renderLibrary
 on('openLibrary',()=>drawer('library'));on('openInspector',()=>drawer('inspector'))
 for(const id of ['scrim','closeCatalog','closeInspector'])on(id,()=>drawer())
 let layoutWidth=innerWidth
 window.addEventListener('resize',()=>{if(innerWidth!==layoutWidth){layoutWidth=innerWidth;drawer()}})
 document.addEventListener('keydown',e=>{
  if($('panel').open||e.altKey||e.target.matches('input:not([type=range]),select,textarea'))return
  if(e.ctrlKey||e.metaKey){
   if(e.code==='KeyZ')history(!e.shiftKey)
   else if(e.code==='KeyS')$('save').click()
   else return
  }else if(e.code==='Slash'&&!e.shiftKey){
   if(pressed('wide'))show(false)
   if(innerWidth<=920)drawer('library')
   $('search').focus()
  }else if(e.code==='Escape'){drawer();show(false)}
  else if(e.key==='?')$('shortcuts').click()
  else{
   if(e.target.matches('input[type=range]')&&e.code.startsWith('Arrow')&&e.target!==$('timeline'))return
   const id={Space:'play',ArrowLeft:'previous',ArrowRight:'next',KeyL:'repeat',KeyK:'key',KeyB:'bones',KeyG:'grid',KeyH:'hand',KeyF:'wide',KeyR:'frameView'}[e.code]
   if(!id)return
   $(id).click()
  }
  e.preventDefault()
 })
}
function state(){return {id:current.id,frame,view:$('view').value,playing:!!playing,skeleton:pressed('bones')}}
function update(){
 $('indicator').className=bridge?.active?'active':bridge?.connected&&bridge.allow?'online':''
 dialogs?.activity()
}
async function save(name,c,job={}){
 return request('/api/save',{name,frames:c.frames,loop:c.loop,focus:c.focus,...job})
}
async function openSaved(item){
 await refresh()
 $('search').value=''
 filter(true)
 await choose(item.id,{play:item.frames>1,visible:true})
 return item
}
async function generate(name,args,job={}){
 if(activeJob)throw Error('Another motion is being generated.')
 activeJob=true
 try{
  setPlay(false)
  inference??=config.inference?.(skel,busy)??makeInference(skel,busy)
  const c=name==='generate_gait'?await inference.gait(args.preset,args.values):
   await inference.transition(args.fromClip??await get(args.from),args.toClip??await get(args.to),{fromFrame:args.fromFrame,toFrame:args.toFrame})
  const item=await save(args.name,c,job)
  return await openSaved(item)
 }finally{activeJob=false;busy()}
}
async function command(name,args,job){
 if(name==='capture_view'){
  const data=figure.capture()
  return {...state(),png:data.slice(data.indexOf(',')+1)}
 }
 if($('panel').open||activeJob)throw Error('Finish the current edit dialog before controlling the viewport.')
 if(name==='preview_motion'){
  await refresh()
  if(drafts.has(args.id)&&!same(drafts.get(args.id).options,fresh(await get(args.id))))throw Error('This motion has unsaved edits in Studio. Save or reset the edits before previewing this ID.')
  await choose(args.id,{at:args.frame??0,play:args.playing??args.frame===undefined,visible:true})
  if(args.view)setView(args.view)
  if(args.skeleton!==undefined)setBones(args.skeleton)
  notify('Agent preview · '+current.label)
  return state()
 }
 return generate(name,args,job)
}
async function start(){
 skel=await loadSkeleton('/playground/data/soma_skeleton.json')
 config=await configure(skel)
 await refresh()
 if($('playground'))$('playground').hidden=!config.playground
 figure=makeFigure($('stage'),skel)
 rail=filmstrip(skel,seek)
 controls()
 dialogs=panels({skel,config,notify,busy,get,save,generate,openSaved,refresh,
  get motions(){return motions},get bridge(){return bridge},get clip(){return clip},get current(){return current},
  get frame(){return frame},get playing(){return playing},get dirty(){return dirty()},markSaved(){draft.saved=structuredClone(draft.options)},setPlay,seek})
 const params=new URLSearchParams(location.search)
 const id=motions.find(m=>m.id===params.get('motion'))?.id??'walk'
 const at=params.has('frame')?Number(params.get('frame')):undefined
 await choose(id,{at:Number.isInteger(at)?at:undefined,play:at===undefined&&!matchMedia('(prefers-reduced-motion: reduce)').matches,visible:true})
 if(['front','side','back','perspective'].includes(params.get('view')))setView(params.get('view'))
 bridge=connect({command,library:()=>refresh().catch(e=>notify(e.message)),update,readState:state,notify,openSaved})
 document.body.dataset.ready='true'
 requestAnimationFrame(tick)
 window.addEventListener('beforeunload',e=>{
  if([...drafts.entries()].some(([id,d])=>d.back.length&&!same(d.saved,d.options)&&(!cache.has(id)||!same(d.options,fresh(cache.get(id)))))){
   e.preventDefault();e.returnValue=true
  }
 })
}
start().catch(e=>{
 $('failure').hidden=false
 put('failure','Could not open Studio. '+e.message)
 console.error(e)
})
