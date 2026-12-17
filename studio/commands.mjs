// One motion vocabulary for local MCP clients, the editor and tests.
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {home,skel,list,check,summary,getClip,readFrame,saveClip,cleanLabel} from './workspace.mjs'
import {editClip,poseClip,composeClips} from './editing.mjs'
import {gaitPresets,gaitControls,validGait} from './author.mjs'
import {fkWorld} from '../playground/src/kin.js'
import {buildPack} from './pack.mjs'
export const liveFile=join(home,'live.json')
export const hasModel=()=>['json','bin'].every(ext=>existsSync(join(import.meta.dirname,'../web/model/soma_f16.'+ext)))
const offline='Open MotionBricks Studio in a browser on this machine and enable live control in Agents.'
async function live(name,args){
 let info
 try{info=JSON.parse(readFileSync(liveFile,'utf8'))}catch{throw Error(offline)}
 check(Number.isInteger(info.port)&&info.port>0&&info.port<=65535&&/^[a-f0-9]{64}$/.test(info.token),offline)
 const response=await fetch('http://127.0.0.1:'+info.port+'/agent',{
  method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+info.token},
  body:JSON.stringify({name,args}),signal:AbortSignal.timeout(name==='studio_status'?1500:150000)
 }).catch(()=>{throw Error(offline)})
 const body=await response.json().catch(()=>({error:offline}))
 check(response.ok&&!body.error,body.error||offline)
 return body
}
export function resolveClips(ids){
 check(Array.isArray(ids)&&ids.length>0&&ids.length<=64&&new Set(ids).size===ids.length,'Choose 1–64 distinct motion IDs')
 let count=0
 return ids.map(id=>{
  const clip=getClip(id)
  count+=clip.frames.length
  check(count<=7200,'Pack exceeds 7,200 frames')
  return clip
 })
}
export function inspect(id,frame=0,joints){
 const clip=getClip(id),pose=readFrame(clip,frame)
 const world=fkWorld(skel,pose)
 const names=joints??skel.names
 check(Array.isArray(names)&&names.length>0&&names.length<=77,'Select 1–77 joints')
 return {...summary(clip),frame,joints:names.map(name=>{
  check(typeof name==='string'&&Object.hasOwn(skel.index,name),'Unknown joint. Use describe_rig for the list.')
  const i=skel.index[name]
  return {name,local:pose[i],world:world[i]}
 })}
}
export function rigInfo(){
 return {rig:'SOMA',fps:30,axes:'+X forward, +Y left, +Z up',transforms:'[x, y, z, qx, qy, qz, qw], metres and unit quaternion. Offsets are XYZ degrees in joint-local space.',
  joints:skel.names.map((name,i)=>({name,parent:skel.names[skel.parents[i]]??null})),gaitPresets,gaitControls}
}
export function create(name,args,source='agent'){
 const {name:label,base,...opts}=args
 cleanLabel(label)
 if(name==='create_pose')return saveClip(label,poseClip(skel,getClip(base??'idle'),opts),source)
 if(name==='create_motion')return saveClip(label,editClip(skel,getClip(base),opts),source)
 if(name==='compose_motion'){
  check(Array.isArray(args.segments)&&args.segments.length<=32,'Use 1–32 segments')
  const segments=args.segments.map(({id,...s})=>({...s,clip:getClip(id)}))
  return saveClip(label,composeClips(skel,segments,{loop:args.loop}),source)
 }
 throw Error('Unknown creation tool')
}
export async function execute(name,args={}){
 switch(name){
  case 'studio_status':{
   const status=await live(name,{}).catch(()=>({connected:false}))
   const motions=list()
   return {connected:!!status.connected,modelFiles:hasModel(),motions:motions.length,saved:motions.filter(m=>m.created).length,fps:30,
    ...(status.connected?{active:status.active}:{hint:offline})}
  }
  case 'list_motions':{
   const query=(args.query??'').trim().toLowerCase()
   return {motions:list().filter(m=>[m.label,m.category,m.id].join(' ').toLowerCase().includes(query))}
  }
  case 'describe_rig':return rigInfo()
  case 'inspect_motion':return inspect(args.id,args.frame,args.joints)
  case 'create_pose':case 'create_motion':case 'compose_motion':return create(name,args)
  case 'export_pack':{
   const label=cleanLabel(args.name),clips=resolveClips(args.ids)
   const {bytes,filename}=await buildPack(skel,clips,label,args.format)
   const dir=join(home,'exports',randomUUID())
   mkdirSync(dir,{recursive:true})
   const path=join(dir,filename)
   writeFileSync(path,bytes,{flag:'wx',mode:0o600})
   return {path,bytes:bytes.length,clips:clips.map(summary)}
  }
  case 'generate_transition':
   cleanLabel(args.name)
   for(const key of ['from','to']){
    const clip=getClip(args[key])
    if(args[key+'Frame']!==undefined)readFrame(clip,args[key+'Frame'])
   }
   return live(name,args)
  case 'generate_gait':{
   cleanLabel(args.name)
   const p=gaitPresets.find(p=>p.id===args.preset)
   check(p&&validGait(p,args.values??p.defaults),'Unknown gait or out of range values. Use describe_rig for presets.')
   return live(name,args)
  }
  case 'preview_motion':
   readFrame(getClip(args.id),args.frame??0)
   return live(name,args)
  case 'capture_view':return live(name,{})
  default:throw Error('Unknown Studio tool')
 }
}
