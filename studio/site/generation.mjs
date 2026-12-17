import {makeInference} from '../inference.mjs'
import {composeClips} from '../editing.mjs'
import {gaitPresets,validGait} from '../author.mjs'
import {gaitCycle} from '../essentials.mjs'
import {Q} from '../../web/src/motionbricks.js'
import {check} from '../validation.mjs'
import {soma,hostedSoma,cachedBytes,clearSoma,sizeLabel} from './soma/load.mjs'

const cycles=new Map([
 ['gait_forward_walk','walk'],['gait_forward_jog','jog'],
 ['gait_forward_run','run'],['gait_crouch_forward','crouch-walk']
])

// File handles are scoped to the tab. Read in small chunks directly into
// the GPU mapping, avoiding a second 363 MiB buffer or an HTTP upload.
async function modelFiles(files){
 const json=files.find(f=>f.name==='soma_f16.json'),bin=files.find(f=>f.name==='soma_f16.bin')
 check(files.length===2&&json&&bin,'Select both soma_f16.json and soma_f16.bin together.')
 check(json.size<=2*1024*1024&&bin.size===380545536,'Check the sizes of your SOMA F16 files.')
 let graph
 try{graph=JSON.parse(await json.text())}catch{throw Error('The SOMA graph is not readable JSON.')}
 check(graph?.wfmt==='f16'&&graph.weight_bytes===bin.size&&graph.inputs?.length===7&&graph.outputs?.length===2&&Array.isArray(graph.nodes),'Choose a compatible SOMA F16 conversion.')
 return {bytes:bin.size,load(report){
  return {graph,async weights(dst){
   const step=8*1024*1024
   for(let offset=0;offset<bin.size;offset+=step){
    const chunk=new Uint8Array(await bin.slice(offset,offset+step).arrayBuffer())
    dst.set(chunk,offset)
    report(offset+chunk.length,bin.size)
   }
  }}
 }}
}

export function generators(skel){
 let engine,progress,source,seconds=.8
 function inference(_,report){
  progress=report
  return {
   gait(id,values){
    const preset=gaitPresets.find(p=>p.id===id)
    values??=preset?.defaults
    check(validGait(preset,values),'Check the gait preset and its six controls.')
    if(engine)return engine.gait(id,values)
    check(cycles.has(id),'Load SOMA in Generate gait to use additional directional presets.')
    return gaitCycle(skel,Q,cycles.get(id),values)
   },
   transition(a,b,options){
    if(engine)return engine.transition(a,b,options)
    const first=options.fromFrame??(a.loop?a.focus:a.frames.length-1)
    const last=options.toFrame??(b.loop?b.focus:0)
    return composeClips(skel,[{clip:a,from:first,to:first},{clip:b,from:last,to:last,transition:seconds}])
   }
  }
 }
 function generation({body,actions,button,note,issue,preset,field,element}){
  const panel=body.closest('dialog')
  const group=element('div',null,'generator')
  const tabs=element('div',null,'tabs')
  const detail=note(''),links=element('div',null,'modelLinks')
  const meter=element('progress'),choose=element('input')
  meter.setAttribute('aria-label','Loading SOMA')
  choose.type='file';choose.hidden=true;choose.multiple=true;choose.accept='.bin,.json'
  const bundled=soma&&typeof DecompressionStream==='function'
  const procedural=button('Procedural',useProcedural)
  const neural=button('SOMA · WebGPU',()=>bundled?activate():choose.click())
  const local=button('Use local files',()=>choose.click())
  const remove=button('Clear model cache',forget)
  const stop=button('Stop loading',cancel)
  neural.id='loadSoma';local.id='chooseModel';remove.id='clearSoma'
  tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Motion generator')
  tabs.append(procedural,neural)
  if(soma){
   const link=element('a','Model license')
   link.href=soma.base+'LICENSE.txt';link.target='_blank';link.rel='noopener noreferrer'
   links.append(link)
  }
  links.append(local,remove,stop)
  group.append(tabs,detail,meter,links,choose)
  body.prepend(group)
  const duration=element('input')
  duration.type='number';duration.min='.1';duration.max='2';duration.step='.1';duration.required=true
  duration.value=String(seconds)
  duration.oninput=()=>{if(duration.validity.valid)seconds=Number(duration.value)}
  const length=field('Duration in seconds',duration)
  if(!preset)body.append(length)
  let pending,cached=0,closed=false
  const confirm=()=>actions.querySelector('[type=submit]')
  const locked=()=>!!panel.querySelector('#close:disabled')
  function summary(){
   if(!navigator.gpu)return 'WebGPU is unavailable. You can generate procedurally on this device.'
   if(source==='local')return 'SOMA is running on your GPU with your local files.'
   if(engine)return 'SOMA is ready on your GPU. '+(cached===soma.size?'Cached in this browser.':'')
   if(!bundled)return 'To use SOMA, choose soma_f16.json and soma_f16.bin together.'
   const intro=preset?'SOMA generates 11 traveling gaits.':'SOMA generates motion between poses.'
   const hint=cached===soma.size?'Cached in this browser.':
    cached?sizeLabel(soma.size-cached)+' left to load.':sizeLabel(soma.size)+' on first use.'
   return intro+' '+hint
  }
  function sync(){
   if(closed)return
   if(preset){
    const selected=preset.value
    const choices=gaitPresets.filter(p=>engine||cycles.has(p.id))
    preset.replaceChildren(...choices.map(p=>new Option(!engine&&p.mode==='crouch'?'Crouch walk':p.label,p.id)))
    if(choices.some(p=>p.id===selected))preset.value=selected
    else preset.onchange()
   }
   length.hidden=duration.disabled=!!engine
   tabs.hidden=links.hidden=!navigator.gpu
   procedural.setAttribute('aria-pressed',String(!engine&&!pending))
   neural.setAttribute('aria-pressed',String(!!engine||!!pending))
   neural.disabled=!!pending
   local.hidden=!bundled||!!engine||!!pending
   remove.hidden=!cached||!!pending
   stop.hidden=meter.hidden=!pending
   group.setAttribute('aria-busy',String(!!pending))
   if(confirm())confirm().disabled=!!pending
   if(!pending)detail.textContent=summary()
  }
  async function updateCache(){
   cached=await cachedBytes()
   if(!closed&&!pending){
    remove.hidden=!cached
    detail.textContent=summary()
   }
  }
  async function forget(){
   if(locked()||pending)return
   remove.disabled=true
   try{await clearSoma();await updateCache()}
   catch{if(!closed)issue('Could not clear the model cache. Check browser storage settings.')}
   finally{remove.disabled=false}
  }
  function cancel(){
   const previous=pending
   pending=null
   previous?.engine?.dispose()
   sync()
   if(!closed)updateCache()
  }
  function useProcedural(){
   if(locked())return
   engine?.dispose()
   engine=source=null
   cancel();issue()
  }
  async function activate(files){
   if(locked()||pending||engine||closed)return
   const task=pending={}
   issue()
   detail.textContent='Checking WebGPU…'
   meter.value=0
   sync()
   try{
    const input=files?await modelFiles(files):hostedSoma()
    if(pending!==task)return
    task.engine=makeInference(skel,(message,value)=>{
     if(pending===task){
      detail.textContent=message
      meter.value=value
     }else if(engine===task.engine)progress?.(message,value)
    },input)
    await task.engine.prepare()
    if(pending!==task)return
    engine=task.engine
    source=files?'local':'hosted'
   }catch(error){
    task.engine?.dispose()
    if(pending===task)issue(error.message)
   }finally{
    if(pending===task){
     pending=null
     sync()
     updateCache()
    }
   }
  }
  choose.onchange=()=>{
   const files=[...choose.files]
   choose.value=''
   if(files.length)activate(files)
  }
  panel.addEventListener('close',()=>{closed=true;if(pending)cancel()},{once:true})
  sync()
  if(bundled)updateCache()
  return true
 }
 return {generation,inference,hasModel:()=>!!engine,cycleIds:()=>[...cycles.keys()]}
}
