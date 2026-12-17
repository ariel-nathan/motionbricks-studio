// Studio and the stdio agent share immutable, locally saved clips.
// A file appears in the library only when every byte has been written.
import {randomUUID} from 'node:crypto'
import {join,resolve} from 'node:path'
import {mkdirSync,readFileSync,writeFileSync,openSync,readSync,closeSync,renameSync,readdirSync,statSync} from 'node:fs'
import {Q} from '../web/src/motionbricks.js'
import {metadata,summary} from './catalog.mjs'
export {summary}
import {essentials} from './essentials.mjs'

export const home=resolve(process.env.MOTIONBRICKS_HOME||join(import.meta.dirname,'local','workspace'))
const folder=join(home,'motions')
export const skel=JSON.parse(readFileSync(new URL('../playground/data/soma_skeleton.json',import.meta.url),'utf8'))
skel.index=Object.fromEntries(skel.names.map((n,i)=>[n,i]))
const width=skel.names.length*7
const catalog=new Map()
import {check,validId,cleanLabel,validateMotion} from './validation.mjs'
export {check,validId,cleanLabel}
export const validateClip=clip=>validateMotion(skel,clip)
for(const clip of essentials(skel,Q)){
 check(validId(clip.id)&&!catalog.has(clip.id),'Invalid starter ID')
 validateClip(clip)
 catalog.set(clip.id,{clip,meta:metadata(skel,clip)})
}
export function list({points=false}={}){
 mkdirSync(folder,{recursive:true})
 const saves=[]
 for(const filename of readdirSync(folder)){
  if(!/^m-[a-f0-9-]{36}\.mbc$/.test(filename))continue
  const id=filename.slice(0,-4)
  try{
   if(!catalog.has(id))catalog.set(id,{meta:header(id)})
   saves.push(catalog.get(id).meta)
  }catch{} // Leave unreadable user files in place.
 }
 const all=[...catalog.values()].filter(x=>x.clip).map(x=>x.meta)
 all.push(...saves.sort((a,b)=>b.created-a.created||a.id.localeCompare(b.id)))
 return points?all:all.map(({points,...meta})=>meta)
}
function filename(id){
 check(typeof id==='string'&&/^m-[a-f0-9-]{36}$/.test(id),'Unknown motion. Use list_motions to choose an ID.')
 return join(folder,id+'.mbc')
}
const HEADER=2048
function header(id){
 const buf=Buffer.alloc(HEADER)
 const fd=openSync(filename(id),'r')
 try{check(readSync(fd,buf,0,HEADER,0)===HEADER,'Incomplete clip')}finally{closeSync(fd)}
 const meta=JSON.parse(buf.toString('utf8').trim())
 check(meta.id===id&&Number.isInteger(meta.frames)&&meta.frames>=1&&meta.frames<=601,'Invalid clip header')
 return meta
}
export function getClip(id){
 check(validId(id),'Choose an existing motion ID')
 if(catalog.get(id)?.clip)return catalog.get(id).clip
 try{
  const meta=header(id),file=filename(id)
  check(statSync(file).size===HEADER+meta.frames*width*4,'Incomplete motion file')
  const bytes=readFileSync(file)
  let offset=HEADER
  const frames=Array.from({length:meta.frames},()=>skel.names.map(()=>Array.from({length:7},()=>{
   const n=bytes.readFloatLE(offset);offset+=4;return n
  })))
  const {points,...fields}=meta
  return validateClip({...fields,frames})
 }catch(e){
  if(e.code==='ENOENT')throw Error('Motion unavailable. Refresh the library and select another motion.')
  throw e
 }
}
export function saveClip(name,value,source='studio'){
 const id='m-'+randomUUID()
 const {frames,loop}=validateClip(value)
 const focus=Number.isInteger(value.focus)&&value.focus>=0&&value.focus<frames.length?value.focus:Math.floor((frames.length-1)*.4)
 const clip={id,label:cleanLabel(name),category:'Saved',created:Date.now(),source,frames,loop,focus}
 const meta=metadata(skel,clip),buf=Buffer.alloc(HEADER+frames.length*width*4,32)
 const json=JSON.stringify(meta)
 check(Buffer.byteLength(json)<HEADER,'Clip header is too long')
 buf.write(json)
 let offset=HEADER
 for(const pose of frames)for(const row of pose)for(const n of row)offset=buf.writeFloatLE(n,offset)
 mkdirSync(folder,{recursive:true})
 const file=filename(id)
 writeFileSync(file+'.partial',buf,{flag:'wx',mode:0o600})
 renameSync(file+'.partial',file)
 catalog.set(id,{meta})
 return summary(clip)
}
export function readFrame(clip,index){
 check(Number.isInteger(index)&&index>=0&&index<clip.frames.length,'Frame must be between 0 and '+(clip.frames.length-1))
 return clip.frames[index]
}
// Only read a four-frame window for each pose picker target.
export function getPoses(){
 const results=[]
 for(const meta of list()){
  const {id,label,focus}=meta
  const start=Math.max(0,Math.min(focus,meta.frames-4))
  try{
   let frames=catalog.get(id)?.clip?.frames.slice(start,start+4)
   if(!frames){
    const buf=Buffer.alloc(Math.min(meta.frames,4)*width*4)
    const fd=openSync(filename(id),'r')
    try{check(readSync(fd,buf,0,buf.length,HEADER+start*width*4)===buf.length,'Incomplete motion')}
    finally{closeSync(fd)}
    let offset=0
    frames=Array.from({length:Math.min(meta.frames,4)},()=>skel.names.map(()=>Array.from({length:7},()=>{
     const n=buf.readFloatLE(offset);offset+=4;return n
    })))
    validateClip({frames,loop:false})
   }
   results.push({id,label,poses:Array.from({length:4},(_,i)=>frames[Math.min(frames.length-1,i)])})
  }catch{} // A damaged motion must not block the other library entries.
 }
 return results
}
