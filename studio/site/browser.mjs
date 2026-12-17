// Replaces the local HTTP bridge at build time. All user data stays in this origin.
import {essentials} from '../essentials.mjs'
import {metadata} from '../catalog.mjs'
import {Q} from '../../web/src/motionbricks.js'
import {check,cleanLabel,validateMotion} from '../validation.mjs'
import {generators} from './generation.mjs'
import {agents,connectAgents} from './agents.mjs'

const starters=new Map()
const temporary=new Map()
const config={playground:false,agents,saveAll}
let skel,db,channel
const blocked='Storage is unavailable. Changes last for this tab only. Export a copy before closing.'
function open(){
 return new Promise((resolve,reject)=>{
  const r=indexedDB.open('motionbricks-studio',1)
  r.onupgradeneeded=()=>{
   r.result.createObjectStore('library',{keyPath:'id'})
   r.result.createObjectStore('frames')
  }
  r.onsuccess=()=>resolve(r.result)
  r.onerror=()=>reject(r.error)
  r.onblocked=()=>reject(Error(blocked))
 })
}
async function transaction(stores,mode,action){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(stores,mode)
  const req=action(tx)
  tx.oncomplete=()=>resolve(req?.result)
  tx.onabort=()=>reject(Error(tx.error?.name==='QuotaExceededError'?
   'Storage is full. Export a copy to your device or free space and try again.':'Could not access this browser’s motion library.'))
 })
}
export async function configure(rig){
 skel=rig
 for(const clip of essentials(skel,Q))starters.set(clip.id,{clip,meta:metadata(skel,clip)})
 try{
  db=await open()
  db.onversionchange=()=>db.close()
 }catch{db=null}
 try{if(db)channel=new BroadcastChannel('motionbricks-studio')}catch{}
 config.storageNote=db?'Saved in this browser on this device. Export a copy before clearing site data.':blocked
 const storage=document.getElementById('storage')
 storage.textContent=db?'This browser':'Tab only'
 storage.title=config.storageNote
 storage.setAttribute('aria-label',config.storageNote)
 Object.assign(config,generators(skel))
 return config
}
function pack(c,source){
 const {frames,loop}=validateMotion(skel,c)
 const focus=Number.isInteger(c.focus)&&c.focus>=0&&c.focus<frames.length?c.focus:Math.floor((frames.length-1)*.4)
 const meta=metadata(skel,{id:'m-'+crypto.randomUUID(),label:cleanLabel(c.label),created:Date.now(),category:'Saved',focus,frames,loop,source})
 const data=new Float32Array(frames.length*skel.names.length*7)
 let off=0
 for(const pose of frames)for(const j of pose){data.set(j,off);off+=7}
 return {meta,data}
}
export async function saveAll(clips,source='studio'){
 check(Array.isArray(clips)&&clips.length>0&&clips.length<=64&&clips.reduce((n,c)=>n+c.frames.length,0)<=7200,'Choose 1–64 clips totalling up to 7,200 frames.')
 const batch=clips.map(c=>pack(c,source))
 if(db){
  await transaction(['library','frames'],'readwrite',tx=>{
   for(const {meta,data} of batch){
    tx.objectStore('library').add(meta)
    tx.objectStore('frames').add(data,meta.id)
   }
  })
  channel?.postMessage('saved')
 }else for(const item of batch)temporary.set(item.meta.id,item)
 return batch.map(i=>i.meta)
}
async function get(id){
 if(starters.has(id))return starters.get(id).clip
 check(/^m-[a-f0-9-]{36}$/.test(id),'Choose a motion in this browser.')
 const {meta,data}=db?await transaction(['library','frames'],'readonly',tx=>{
  const a=tx.objectStore('library').get(id),b=tx.objectStore('frames').get(id)
  return {get result(){return {meta:a.result,data:b.result}}}
 }):temporary.get(id)??{}
 check(meta&&data?.length===meta.frames*skel.names.length*7,'This motion is unavailable. Try a different saved motion.')
 let offset=0
 const frames=Array.from({length:meta.frames},()=>skel.names.map(()=>Array.from(data.subarray(offset,offset+=7))))
 return validateMotion(skel,{...meta,frames})
}
async function list(){
 const saved=db?await transaction('library','readonly',tx=>tx.objectStore('library').getAll()):Array.from(temporary.values(),item=>item.meta)
 return [...Array.from(starters.values(),item=>item.meta),...saved.sort((a,b)=>b.created-a.created||a.id.localeCompare(b.id))]
}
export async function request(url,data){
 if(url==='/api/library')return {motions:await list()}
 if(url==='/api/save')return (await saveAll([{...data,label:data.name}]))[0]
 if(url.startsWith('/api/clip/'))return get(url.slice(10))
 throw Error('Unknown Studio action')
}
export function connect(hooks){
 if(channel)channel.onmessage=hooks.library
 if(!db)hooks.notify(blocked)
 return connectAgents({...hooks,skel,get,list,saveAll,config})
}
