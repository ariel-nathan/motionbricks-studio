import {makeInference} from '../inference.mjs'
import {composeClips} from '../editing.mjs'
import {gaitPresets,validGait} from '../author.mjs'
import {gaitCycle} from '../essentials.mjs'
import {Q} from '../../web/src/motionbricks.js'
import {check} from '../validation.mjs'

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
 let engine,files,seconds=.8
 function inference(_,progress){
  const gpu=()=>engine??=makeInference(skel,progress,files)
  return {
   gait(id,values){
    const preset=gaitPresets.find(p=>p.id===id)
    values??=preset?.defaults
    check(validGait(preset,values),'Check the gait preset and its six controls.')
    if(files)return gpu().gait(id,values)
    check(cycles.has(id),'Load SOMA in Generate gait to use additional directional presets.')
    return gaitCycle(skel,Q,cycles.get(id),values)
   },
   transition(a,b,options){
    if(files)return gpu().transition(a,b,options)
    const first=options.fromFrame??(a.loop?a.focus:a.frames.length-1)
    const last=options.toFrame??(b.loop?b.focus:0)
    return composeClips(skel,[{clip:a,from:first,to:first},{clip:b,from:last,to:last,transition:seconds}])
   }
  }
 }
 function generation({body,button,note,issue,preset,field,element}){
  const description=note(''),choose=element('input')
  choose.type='file';choose.hidden=true;choose.multiple=true;choose.accept='.bin,.json'
  const change=button('',()=>{
   if(files){
    engine?.dispose()
    files=engine=null
    sync()
   }else choose.click()
  },'outlined')
  change.id='chooseModel'
  const duration=element('input')
  duration.type='number';duration.min='.1';duration.max='2';duration.step='.1';duration.required=true
  duration.value=String(seconds)
  duration.oninput=()=>{if(duration.validity.valid)seconds=Number(duration.value)}
  const length=field('Duration in seconds',duration)
  if(!preset)body.append(length)
  function sync(){
   if(preset){
    const selected=preset.value
    const choices=gaitPresets.filter(p=>files||cycles.has(p.id))
    preset.replaceChildren(...choices.map(p=>new Option(!files&&p.mode==='crouch'?'Crouch walk':p.label,p.id)))
    if(choices.some(p=>p.id===selected))preset.value=selected
    else preset.onchange()
   }
   length.hidden=duration.disabled=!!files
   description.textContent=files?'SOMA · WebGPU. Model files stay on this device until the tab closes.':
    (preset?'Procedural loop in place.':'Smooth blend with foot contact correction.')+
    (navigator.gpu?' To use WebGPU, choose soma_f16.json and soma_f16.bin together. Files stay on your device.':'')
   change.hidden=!navigator.gpu
   change.textContent=files?'Switch to procedural motion':'Choose SOMA files'
   issue()
  }
  choose.onchange=async()=>{
   if(!choose.files.length)return
   change.disabled=true
   try{files=await modelFiles([...choose.files]);sync()}catch(e){issue(e.message)}
   finally{change.disabled=false;choose.value=''}
  }
  body.append(description,choose,change)
  sync()
  return true
 }
 return {generation,inference,hasModel:()=>!!files,cycleIds:()=>[...cycles.keys()]}
}
