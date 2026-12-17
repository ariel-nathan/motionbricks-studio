// Lossless JSON for Studio, animated glTF and BVH for external tools.
import {validateMotion,cleanLabel} from './validation.mjs'
import {archive,crc32} from './zip.mjs'
const encoder=new TextEncoder()
const decoder=new TextDecoder('utf-8',{fatal:true})
const signature='motionbricks-1'
export const types={zip:'application/zip',glb:'model/gltf-binary',json:'application/json',bvh:'text/plain'}
export const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,64)||'motions'
function check(ok,message){if(!ok)throw Error(message)}
function withinBudget(clips){
 check(Array.isArray(clips)&&clips.length>0&&clips.length<=64,'Choose 1–64 clips')
 check(clips.reduce((sum,c)=>sum+c.frames.length,0)<=7200,'Pack exceeds 7,200 frames')
}
export async function buildPack(skel,clips,name,format='zip'){
 withinBudget(clips)
 check(Object.hasOwn(types,format),'Choose ZIP, glTF binary, BVH or JSON')
 const info={format:signature,name,fps:30,axes:'+X forward, +Y left, +Z up',units:'metres',joints:skel.names,parents:skel.parents}
 const filename=slug(name)+'.'+format
 const buildJSON=()=>encoder.encode(JSON.stringify({...info,clips:clips.map(({label,loop,frames,focus})=>({label,loop,frames,focus}))}))
 let bytes
 if(format==='json')bytes=buildJSON()
 else{
  const {toBVH,toGLB}=await import('./exchange.mjs')
  if(format==='bvh'){
   check(clips.length===1,'BVH holds one clip at a time')
   bytes=encoder.encode(toBVH(skel,clips[0]))
  }else{
   const glb=await toGLB(skel,clips)
   if(format==='glb')bytes=glb
   else{
    const manifest={...info,clips:clips.map(({label,loop,frames})=>({label,loop,frames:frames.length}))}
    const zip=archive({'manifest.json':JSON.stringify(manifest,null,2)+'\n','motions.glb':glb,'motions.json':buildJSON()})
    bytes=new Uint8Array(await zip.arrayBuffer())
   }
  }
 }
 return {bytes,filename,type:types[format]}
}
// Read only the named data entry from a Studio ZIP. No extraction, paths,
// network references or compressed streams are accepted.
function packJSON(bytes){
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
 const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true)
 let i=0
 for(let n=0;n<8&&i+30<=bytes.length&&u32(i)===0x04034b50;n++){
  const size=u32(i+18),length=u16(i+26),start=i+30+length+u16(i+28),end=start+size
  check(u16(i+8)===0&&size===u32(i+22)&&end<=bytes.length,'Use a ZIP exported by MotionBricks Studio')
  if(decoder.decode(bytes.subarray(i+30,i+30+length))==='motions.json'){
   const data=bytes.subarray(start,end)
   check(u32(i+14)===crc32(data),'Damaged Studio pack')
   return data
  }
  i=end
 }
 throw Error('No motions.json in this Studio pack')
}
export async function readPack(skel,bytes,format,name='Imported motion'){
 check(bytes.byteLength<=100*1024*1024,'Import size limit is 100 MiB')
 let clips
 if(format==='zip'||format==='json'){
  const data=JSON.parse(decoder.decode(format==='zip'?packJSON(bytes):bytes))
  check(data?.format===signature&&data.fps===30&&JSON.stringify(data.joints)===JSON.stringify(skel.names)&&
   JSON.stringify(data.parents)===JSON.stringify(skel.parents),'Choose a Studio motion pack with a matching SOMA rig')
  clips=data.clips
 }else{
  const {fromBVH,fromGLB}=await import('./exchange.mjs')
  if(format==='bvh')clips=[{...fromBVH(skel,decoder.decode(bytes)),label:name}]
  else if(format==='glb')clips=await fromGLB(skel,bytes)
  else throw Error('Choose a Studio JSON, ZIP, GLB or BVH file')
 }
 withinBudget(clips)
 for(const c of clips){cleanLabel(c.label);validateMotion(skel,c)}
 return clips
}
