import {author,editable,limits,gaitPresets,validGait} from './author.mjs'
const names={forward:'locomotion_bs1_linear',strafe:'locomotion_bs2_directional',crouch:'locomotion_bs2_directional_crouch',style:'locomotion_style_variations_bs1_linear'}
const tx=(x=0,y=0,z=0,yaw=0)=>[x,y,z,0,0,Math.sin(yaw/2),Math.cos(yaw/2)]
const node=(name,parent=-1,local=tx())=>({name,parent,local})
const safe=/^[A-Za-z0-9][A-Za-z0-9 _-]{0,47}$/
const assert=(test,message)=>{if(!test)throw Error(message)}
export function validateRecipe(edit){
 assert([1,3].includes(edit?.version),'Use a v1 pose or v3 gait recipe')
 assert(typeof edit.label==='string'&&safe.test(edit.label)&&edit.label.trim()===edit.label,'Choose a short name with letters, numbers, spaces or dashes')
 if(edit.version===3){
  assert(typeof edit.preset==='string'&&gaitPresets.some(p=>p.id===edit.preset),'Unknown gait preset')
  assert(validGait(edit.preset,edit.values),'Out-of-range gait control')
  return {version:3,label:edit.label,preset:edit.preset,values:edit.values.slice()}
 }
 assert(editable.some(s=>s[0]===edit.preset),'Unknown pose preset')
 assert(Array.isArray(edit.values)&&edit.values.length===limits.length&&limits.every(([lo,hi],i)=>Number.isFinite(edit.values[i])&&edit.values[i]>=lo&&edit.values[i]<=hi),'Out-of-range control')
 return {version:1,label:edit.label,preset:edit.preset,values:edit.values.slice()}
}
export function makeLibrary(skel,Q,opts={}){
 const base=opts.base,source=opts.author||author(skel,Q,{correctedGaits:!!opts.correctedGaits})
 // Copy the mutable slots. Importing a recording must never mutate a shared
 // preview or change the output of a second build in the same tab.
 const a={...source,clips:Object.fromEntries(Object.entries(source.clips).map(([key,frames])=>[key.replace(/^sb_/,''),frames])),
  modes:Object.fromEntries(Object.entries(source.modes).map(([mode,entries])=>[mode,{...entries}]))}
 if(base){
  assert(!opts.performance&&!opts.replace?.length,'Apply replacements before adding a browser collection')
  assert(base.metadata.version===2&&base.metadata.sample_rate===30&&
   JSON.stringify(base.metadata.joint_names)===JSON.stringify(skel.names)&&
   base.data instanceof Float32Array&&base.data.length===base.metadata.bin.floats,'Incompatible base pack')
 }
 const J=skel.names.length
 const metadata=base?structuredClone(base.metadata):{version:2,derived_from:'MotionBricks Studio · SOMA controls',joints:J,joint_names:skel.names,sample_rate:30,axes:'+X forward / +Y left / +Z up',
  playback:{standing:['breath','glance','stretch','shift'],low:['low'],seat:'seat',yaw:0},
  modes:{},primitives:{},clips:{},library:[]}
 const parts=[], refs=new WeakMap()
 let count=0
 if(base){parts.push(base.data);count=base.data.length}
 function save(poses){
  if(refs.has(poses))return refs.get(poses)
  assert(Array.isArray(poses)&&poses.length>0,'Missing frames')
  const data=new Float32Array(J*7*poses.length)
  let off=0
  for(const p of poses){
   assert(Array.isArray(p)&&p.length===J,'Wrong joint count')
   for(let j=0;j<J;j++){
    const joint=p[j]
    assert(Array.isArray(joint)&&joint.length===7&&Array.from(joint).every(Number.isFinite),'Expected xyz and quaternion')
    assert(Math.abs(Math.hypot(...joint.slice(3))-1)<.0001,'Bad unit quaternion')
    if(!j)assert(joint.slice(0,3).every(v=>Math.abs(v)<10),'Use a local root in metres')
    if(j)assert(joint.slice(0,3).every((v,k)=>Math.abs(v-skel.reference[j][k])<.0001),'Bone lengths or rest axes do not match rig')
    data.set(joint,off)
    off+=7
   }
  }
  const ref={offset:count,shape:[poses.length,J,7]}
  refs.set(poses,ref);parts.push(data);count+=off
  return ref
 }
 function target(poses){
  assert(poses.length===4,'A browser target needs four frames')
  return save(poses)
 }
 function windowOf(id,category,poses,clip=id,time=0){
  assert(!metadata.library.some(item=>item.id.toLowerCase()===id.toLowerCase()),'Duplicate pose ID '+id)
  metadata.library.push({id,clip,time,category,poses:target(poses)})
 }
 const extra=[],focusByClip=new Map()
 // Optional interchange for recordings or keyframes already fitted to the
 // rig. Keep the creator and authorization reference with the local source.
 if(opts.performance){
  const perf=opts.performance
  assert(perf.version===1&&perf.sample_rate===30&&perf.axes===metadata.axes,'Expected 30 Hz, in the documented coordinate basis')
  assert(JSON.stringify(perf.joint_names)===JSON.stringify(skel.names),'Rig names/order mismatch')
  assert(typeof perf.credit==='string'&&perf.credit.trim()&&typeof perf.rights==='string'&&perf.rights.trim(),'Missing creator or rights record')
  assert(Array.isArray(perf.clips)&&perf.clips.length>0,'No clips')
  const occupied=new Set()
  for(const {slot,frames,first=0,focus} of perf.clips){
   assert(typeof slot==='string'&&!occupied.has(slot)&&Array.isArray(frames)&&frames.length>=4&&frames.length<=601&&Number.isInteger(first)&&first>=0&&first+4<=frames.length,'Expected a unique clip with 4 to 601 frames and a valid target window')
   occupied.add(slot)
   const [group,key,...rest]=slot.split('.')
   assert(rest.length===0&&key,'Use section.slot')
   if(group==='loop'){
    assert(frames.length>=5,'A loop needs four samples and its repeated start')
    assert(Array.isArray(frames[0])&&Array.isArray(frames.at(-1))&&frames[0].every((j,k)=>Array.isArray(j)&&j.every((v,l)=>Math.abs(v-frames.at(-1)[k]?.[l])<1e-4)),'Loop must repeat its first pose exactly')
    assert(Object.hasOwn(a.clips,key),'Unknown loop')
    const at=focus??first
    assert(Number.isInteger(at)&&at>=0&&at+4<=frames.length,'Invalid loop focus')
    focusByClip.set(key,at)
    a.clips[key]=frames
   }else if(group==='pose'){
    assert(safe.test(key)&&key.trim()===key,'Invalid pose name')
    extra.push([key,frames.slice(first,first+4)])
   }else{
    assert(Object.hasOwn(a.modes,group)&&Object.hasOwn(a.modes[group],key),'Unknown target')
    a.modes[group][key]=frames.slice(first,first+4)
   }
  }
  metadata.derived_from='MotionBricks Studio · SOMA controls and contributed motion'
  metadata.contributed_slots=[...occupied]
 }
 function doc(key,local=tx()){
  return {file:'studio/'+key,nodes:[node('Origin',-1,local)],targets:[],boxes:[],pivots:[],sequences:[]}
 }
 const replaced=new Set()
 for(const item of opts.replace||[]){
  const r=validateRecipe(item)
  assert(r.version===3,'Replacing a gait requires a v3 gait recipe')
  const {mode,slot}=gaitPresets.find(p=>p.id===r.preset)
  assert(!replaced.has(r.preset)&&!metadata.contributed_slots?.includes(mode+'.'+slot),'Unknown or duplicate replacement '+r.preset)
  replaced.add(r.preset)
  // Reuse the same motion window in the controller and the obstacle exit.
  a.modes[mode][slot]=a.gait(r.preset,r.values)
 }
 if(replaced.size)metadata.replaced=[...replaced]
 if(!base){
  for(const [mode,group] of Object.entries(a.modes)){
   const d=metadata.modes[names[mode]]=doc(mode)
   for(const [name,poses] of Object.entries(group)){
    const label=mode+' '+name
    d.targets.push({name,node:d.nodes.push(node(name,0))-1,poses:target(poses),source:{clip:label,time:0}})
    windowOf(label,mode,poses)
   }
  }
  for(const [clip,frames] of Object.entries(a.clips)){
   const focus=focusByClip.get(clip)??0
   metadata.clips[clip]={file:'studio/'+clip,frames:save(frames),sample_rate:30,loop:true,focus}
   windowOf(clip,clip==='seat'?'sitting':'idle',frames.slice(focus,focus+4),clip,focus/30)
  }
  for(const [key,label] of editable)windowOf(label,'Poses',a.custom(key))
  for(const [label,poses] of extra)windowOf(label,'Recorded',poses)
  // Place self-authored targets in the port's course coordinate system.
  // The obstacles are rotated -90 degrees, the chair +90. A lateral rail
  // lets approaches to either side preserve the character's line of travel.
  for(const key of ['jump_0_75m','avoidance','jump_0_5m','sit']){
   const sit=key==='sit'
   const d=metadata.primitives[key]=doc(key,tx(0,0,0,Math.PI/2))
   d.nodes.push(node('Lane',0))
   d.boxes.push({node:0,half_extents:[sit?.24:.22,sit?.31:.74,1]})
   d.pivots.push({node:1,translation_axis:'y',translation_constraint:'line_projection',line_min_offset:sit?0:-.66,line_max_offset:sit?0:.66,rotation_axis:'none',operation_order:'rotation_then_translation'})
   function step(name,poses,x,early,tokens){
    const index=d.nodes.push(node(name,1,tx(x)))-1
    d.targets.push({name,node:index,poses:target(poses),source:{clip:name,time:0},params:{num_poses_to_use:4,transition_early_by_frames:early,allowed_token_counts:tokens}})
    return index
   }
   function sequence(name,start_speed,nodes){d.sequences.push({name,start_speed,nodes,pivot_node:1})}
   if(sit){
    sequence('Sit',1.3,[step('Seat',a.clips.seat.slice(0,4),0,0,[8,9,10,11,12,13,14,15,16])])
    sequence('Stand',0,[step('Rise',a.clips.breath.slice(0,4),.615,0,[7,8,9,10,11,12])])
   }else{
    for(const run of [false,true]){
     const pace=run?4.5:2.3,action=run?'Run':'Walk',duck=key==='avoidance'
     const peak=a.arc(key,pace)
     const mark=step(action+(duck?' low':' in air'),peak,key==='jump_0_5m'?-.272:0,0,run?[8,9,10,11,12]:[6,7,8,9,10,11])
     const exit=step(action+' exit',a.modes.forward[action],run?2.92:1.71,6,[6,7,8,9,10])
     sequence(action,pace,[mark,exit])
     windowOf(key+' '+action,duck?'crouch':'jump',peak)
    }
   }
  }
 }
 for(const item of opts.recipes||[]){
  const recipe=validateRecipe(item)
  const frames=recipe.version===3?a.gait(recipe.preset,recipe.values):a.custom(recipe.preset,recipe.values)
  windowOf(recipe.label,'My poses',frames)
 }
 const data=new Float32Array(count)
 let at=0
 for(const part of parts){data.set(part,at);at+=part.length}
 metadata.bin={floats:data.length,dtype:'float32',order:'little-endian'}
 return {metadata,data}
}
