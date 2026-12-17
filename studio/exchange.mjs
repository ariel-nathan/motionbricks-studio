// Browser and Node share this module. Authored frames have a Z-up root.
// The raw SOMA bind rig, glTF and our BVH interchange all use Y up, Z forward.
import * as T from '../playground/node_modules/three/build/three.module.js'
import {makeMannequin} from './figure-model.mjs'

const FPS=30,MAX_FRAMES=601,MAX_TOTAL=7200
const basis=new T.Quaternion(.5,.5,.5,.5)
const toModel=basis.clone().invert()
const rotation=row=>new T.Quaternion().fromArray(row,3).normalize()
const position=row=>new T.Vector3().fromArray(row)
function check(ok,message){if(!ok)throw new Error(message)}

function validateRow(row,where){
 check(row?.length===7&&row.every(Number.isFinite),where+' needs a finite translation and quaternion')
 check(Math.abs(Math.hypot(row[3],row[4],row[5],row[6])-1)<.001,where+' needs a unit quaternion')
 check(Math.max(Math.abs(row[0]),Math.abs(row[1]),Math.abs(row[2]))<100000,where+' translation is outside the supported range')
}

// Build world rest transforms from the unmodified skeleton, never from
// frame zero of a clip. The latter may already be mid-stride.
function layout(skel){
 const {names,parents,reference}=skel
 check(names.length>0&&names.length<=255&&parents.length===names.length&&reference.length===names.length,'Missing skeleton data')
 const bones=[],byName=new Map()
 for(let i=0;i<names.length;i++){
  const name=names[i],row=reference[i],p=parents[i]
  check(typeof name==='string'&&/^[A-Za-z0-9_-]+$/.test(name)&&!byName.has(name),'Expected unique joint names')
  check(i===0?p===-1:Number.isInteger(p)&&p>=0&&p<i,'Expected one root followed by its descendants')
  validateRow(row,name+' rest pose')
  const parent=bones[p],rest=rotation(row),offset=position(row)
  if(parent){
   offset.applyQuaternion(parent.rest)
   rest.premultiply(parent.rest).normalize()
   parent.children.push(i)
  }
  const origin=offset.clone()
  if(parent)origin.add(parent.origin)
  const bone={i,name,row,parent,children:[],offset,origin,rest,inverse:rest.clone().invert()}
  bones.push(bone)
  byName.set(name,bone)
 }
 return {bones,byName}
}

function validateClip(bones,clip){
 check(Array.isArray(clip?.frames)&&clip.frames.length>0&&clip.frames.length<=MAX_FRAMES,'Provide 1 to 601 frames at 30 fps')
 for(const [n,frame] of clip.frames.entries()){
  check(Array.isArray(frame)&&frame.length===bones.length,'Unexpected joint count at frame '+(n+1))
  for(const {i,name,row} of bones){
   const sample=frame[i]
   validateRow(sample,name+' at frame '+(n+1))
   if(i)for(let k=0;k<3;k++)check(Math.abs(sample[k]-row[k])<.0001,'Joint translation differs from the bind rig at '+name)
  }
 }
}

const TAU=2*Math.PI
const near=(a,b)=>a+TAU*Math.round((b-a)/TAU)
// Intrinsic Z-X-Y, keeping the branch nearest the preceding sample. At
// +/-90 degrees preserve the previous Y angle and solve the remaining Z.
function eulerZXY({x,y,z,w},previous){
 const a=2*(w*z-x*y),b=1-2*(x*x+z*z),cosX=Math.hypot(a,b)
 const sinX=2*(y*z+w*x)
 const rx=Math.atan2(sinX,cosX)
 let angles
 if(cosX<1e-10){
  const ry=previous?.[2]??0
  const rz=Math.atan2(2*(x*y+w*z),1-2*(y*y+z*z))-Math.sign(sinX)*ry
  angles=[rz,rx,ry]
 }else angles=[Math.atan2(a,b),rx,Math.atan2(2*(w*y-x*z),1-2*(x*x+y*y))]
 if(!previous)return angles
 const wrap=v=>v.map((angle,i)=>near(angle,previous[i]))
 const direct=wrap(angles),other=wrap([angles[0]+Math.PI,Math.PI-rx,angles[2]+Math.PI])
 const distance=v=>v.reduce((sum,a,i)=>sum+(a-previous[i])**2,0)
 return distance(direct)<=distance(other)?direct:other
}
const decimal=n=>String(Number(n.toFixed(9)))
const vector=v=>v.toArray().map(decimal).join(' ')

/** One portable Y-up BVH, in metres. The frame rate is always 30 Hz. */
export function toBVH(skel,clip){
 const {bones}=layout(skel)
 validateClip(bones,clip)
 const lines=['HIERARCHY'],order=[]
 function write(i,pad=''){
  const bone=bones[i]
  order.push(bone)
  const body=pad+'\t'
  // Root motion is absolute in some readers, added to OFFSET in others.
  // A zero root offset works consistently in Blender and Three.js.
  lines.push(pad+(i?'JOINT ':'ROOT ')+bone.name,pad+'{',body+'OFFSET '+(i?vector(bone.offset):'0 0 0'),
   body+'CHANNELS '+(i?'3 ':'6 Xposition Yposition Zposition ')+'Zrotation Xrotation Yrotation')
  for(const child of bone.children)write(child,body)
  if(!bone.children.length){
   const tip=bone.offset.clone().normalize().multiplyScalar(.01)
   lines.push(body+'End Site',body+'{',body+'\tOFFSET '+vector(tip),body+'}')
  }
  lines.push(pad+'}')
 }
 write(0)
 lines.push('MOTION','Frames: '+clip.frames.length,'Frame Time: '+(1/FPS).toFixed(12))
 const previous=[]
 for(const frame of clip.frames){
  const root=position(frame[0]).applyQuaternion(toModel)
  const values=[vector(root)]
  for(const {i,parent,inverse} of order){
   // BVH has no rest rotations. Express child offsets in model space at
   // rest and conjugate every rotation by the two adjacent rest axes.
   const q=rotation(frame[i]).premultiply(parent?.rest??toModel).multiply(inverse).normalize()
   const angles=previous[i]=eulerZXY(q,previous[i])
   for(const a of angles)values.push(decimal(a*180/Math.PI))
  }
  lines.push(values.join(' '))
 }
 return lines.join('\n')+'\n'
}

// Consume one token at a time. Never split an untrusted motion file into
// millions of strings or allocate an array using its declared frame count.
function reader(text){
 check(typeof text==='string'&&text.length<=16*1024*1024,'BVH must be text under 16 MiB')
 const scan=/[{}:]|[^\s{}:]+/g
 let token=scan.exec(text)?.[0]
 function next(){
  const current=token
  check(current!==undefined,'Unexpected end of BVH')
  check(current.length<=128,'BVH token too long')
  token=scan.exec(text)?.[0]
  return current
 }
 function expect(s){check(next()===s,'Expected '+s+' in BVH')}
 function number(){
  const s=next()
  check(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)&&Math.abs(+s)<1e8,'Invalid BVH number')
  return +s
 }
 const xyz=()=>new T.Vector3(number(),number(),number())
 return {next,expect,number,xyz,peek:()=>token}
}

function hierarchy(source,bones,byName){
 const {expect,next,peek,number,xyz}=source,order=[],visited=new Set()
 function read(parent){
  expect(parent?'JOINT':'ROOT')
  const name=next(),bone=byName.get(name)
  check(bone&&bone.parent===parent&&!visited.has(bone),'Incompatible joint or parent in BVH at '+name)
  visited.add(bone)
  expect('{')
  expect('OFFSET')
  const offset=xyz()
  expect('CHANNELS')
  const n=number()
  check(n===6||(parent&&n===3),'Expected XYZ position on the root and three rotation channels per joint')
  const axes=type=>{
   const order=[next(),next(),next()].map(token=>{
    check(/^[XYZ]/.test(token)&&token.slice(1)===type,'Invalid BVH '+type+' channel')
    return token[0]
   }).join('')
   check(new Set(order).size===3,'Repeated BVH channel axis')
   return order
  }
  order.push({bone,offset,position:n===6?axes('position'):null,rotation:axes('rotation')})
  while(peek()==='JOINT')read(bone)
  if(peek()==='End'){
   expect('End');expect('Site');expect('{');expect('OFFSET');xyz();expect('}')
  }
  expect('}')
 }
 expect('HIERARCHY');read(undefined)
 check(order.length===bones.length,'BVH is missing joints from this rig')
 // Match every rest offset in a supported basis before reading motion.
 // A default Blender BVH re-export rotates the bind axes 90 degrees on X.
 const blender=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),-Math.PI/2)
 for(const axes of [new T.Quaternion(),blender,toModel]){
  const scale=[1,.01,.001].find(unit=>order.slice(1).every(({bone,offset})=>
   bone.offset.distanceTo(offset.clone().multiplyScalar(unit).applyQuaternion(axes))<.0002))
  if(!scale)continue
  for(const entry of order){
   entry.pre=(entry.bone.parent?.inverse??basis).clone().multiply(axes)
   entry.post=axes.clone().invert().multiply(entry.bone.rest)
  }
  return {order,scale,axes}
 }
 throw Error('BVH rest offsets do not match this rig in metres, centimetres or millimetres')
}

function aligned(q,previous){
 if(previous&&q.dot(previous)<0)q.set(-q.x,-q.y,-q.z,-q.w)
 return q
}
function closed(frames){
 return frames.length>1&&frames[0].every((row,i)=>{
  const end=frames.at(-1)[i]
  return position(row).distanceTo(position(end))<1e-6&&rotation(row).angleTo(rotation(end))<1e-5
 })
}
function readPose(source,{order,scale,axes}){
 const rotations=[],root=order[0].offset.clone(),angles=new T.Euler()
 for(const {bone,offset,position,rotation,pre,post} of order){
  if(position){
   const translation=new T.Vector3()
   for(const axis of position)translation[axis.toLowerCase()]=source.number()
   if(!bone.i)root.add(translation)
   else check(Math.min(translation.length(),translation.distanceTo(offset))*scale<.0002,'BVH includes moving offsets at '+bone.name)
  }
  angles.order=rotation
  for(const axis of rotation)angles[axis.toLowerCase()]=source.number()*Math.PI/180
  rotations[bone.i]=new T.Quaternion().setFromEuler(angles)
   .premultiply(pre).multiply(post).normalize()
 }
 root.multiplyScalar(scale).applyQuaternion(axes).applyQuaternion(basis)
 check(root.length()<100000,'BVH root is outside the supported range')
 return {root,rotations}
}

/** Read one compatible BVH, validating its hierarchy and preserving the
 * first and last samples when converting timing to 30 fps. */
export function fromBVH(skel,text){
 const {bones,byName}=layout(skel),source=reader(text)
 const rig=hierarchy(source,bones,byName)
 const {expect,number}=source
 expect('MOTION');expect('Frames');expect(':')
 const count=number()
 expect('Frame');expect('Time');expect(':')
 const dt=number()
 check(Number.isInteger(count)&&count>=1&&count<=4801,'Invalid BVH frame count')
 check(dt>=1/240-.000001&&dt<=1,'Expected a BVH sample rate between 1 and 240 fps')
 const duration=(count-1)*dt
 check(duration<=20.005,'Trim this BVH to 20 seconds before importing')
 const intervals=count===1?0:Math.max(1,Math.round(duration*FPS))
 const frames=[],last=[]
 let a,b,next=0
 for(let i=0;i<count;i++){
  b=readPose(source,rig)
  a??=b
  // Stream adjacent samples and resample on the Studio clock.
  while(next<=intervals&&next*(count-1)<=i*intervals){
   const t=intervals?next*(count-1)/intervals-i+1:0
   const root=a.root.clone().lerp(b.root,t)
   frames.push(bones.map(({i:j,row})=>{
    const q=a.rotations[j].clone().slerp(b.rotations[j],t).normalize()
    last[j]=aligned(q,last[j])
    return [...(j?row.slice(0,3):root.toArray()),...q.toArray()]
   }))
   next++
  }
  a=b
 }
 check(source.peek()===undefined,'Unexpected trailing data in BVH')
 return {id:'imported',label:'Imported motion',frames,loop:closed(frames)}
}

// One GLB buffer, tightly packed, with four-byte alignment between views.
const GLB=0x46546c67,JSON_CHUNK=0x4e4f534a,BIN_CHUNK=0x004e4942
const MAX_CLIPS=64
const align=n=>Math.ceil(n/4)*4
const components={SCALAR:1,VEC3:3,VEC4:4,MAT4:16}
function glbWriter(){
 const doc={asset:{version:'2.0',generator:'MotionBricks Studio'},scene:0,scenes:[{nodes:[]}],
  nodes:[],animations:[],buffers:[],bufferViews:[],accessors:[],materials:[]}
 const parts=[]
 let size=0
 function add(type,data,target,info={}){
  const componentType=data instanceof Float32Array?5126:data instanceof Uint32Array?5125:data instanceof Uint16Array?5123:5121
  const bufferView=doc.bufferViews.length
  doc.bufferViews.push({buffer:0,byteOffset:size,byteLength:data.byteLength,target})
  doc.accessors.push({bufferView,type,componentType,count:data.length/components[type],...info})
  parts.push({size,data})
  size+=align(data.byteLength)
  return doc.accessors.length-1
 }
 function finish(){
  doc.buffers.push({byteLength:size})
  const json=new TextEncoder().encode(JSON.stringify(doc))
  const end=20+align(json.length)
  const bytes=new Uint8Array(end+8+size)
  const view=new DataView(bytes.buffer)
  const put=(offset,value)=>view.setUint32(offset,value,true)
  put(0,GLB);put(4,2);put(8,bytes.length)
  put(12,end-20);put(16,JSON_CHUNK)
  bytes.set(json,20)
  bytes.fill(32,20+json.length,end)
  put(end,size);put(end+4,BIN_CHUNK)
  for(const part of parts){
   const a=part.data
   bytes.set(new Uint8Array(a.buffer,a.byteOffset,a.byteLength),end+8+part.size)
  }
  return bytes
 }
 return {doc,add,finish}
}

// Merge all pieces of the viewport mannequin into one removable skinned
// mesh. Each vertex follows the same joint it follows in the editor.
function addMannequin({doc,add},skel,bones){
 const bind=bones.map(b=>new T.Matrix4().makeRotationFromQuaternion(b.rest).setPosition(b.origin))
 const inverses=new Float32Array(16*bones.length)
 for(const [i,m] of bind.entries())m.clone().invert().toArray(inverses,16*i)
 doc.skins=[{name:'SOMA',skeleton:0,joints:bones.map(b=>b.i),inverseBindMatrices:add('MAT4',inverses)}]
 const batches=new Map()
 for(const [joint,g] of makeMannequin(T,skel).entries()){
  g.updateMatrixWorld(true)
  g.traverseVisible(node=>{
   if(!node.isMesh)return
   const {geometry,material}=node
   if(!batches.has(material))batches.set(material,[])
   batches.get(material).push({joint,geometry,matrix:bind[joint].clone().multiply(node.matrixWorld)})
  })
 }
 const primitives=[],v=new T.Vector3()
 for(const [m,parts] of batches){
  const vertices=parts.reduce((n,p)=>n+p.geometry.attributes.position.count,0)
  const positions=new Float32Array(vertices*3),normals=new Float32Array(vertices*3)
  const joints=new Uint8Array(vertices*4),weights=new Uint8Array(vertices*4)
  const indices=new (vertices<65536?Uint16Array:Uint32Array)(parts.reduce((n,p)=>n+p.geometry.index.count,0))
  const box=new T.Box3()
  let start=0,index=0
  for(const {joint,geometry,matrix} of parts){
   const normalMatrix=new T.Matrix3().getNormalMatrix(matrix)
   const {position,normal}=geometry.attributes
   for(let j=0;j<position.count;j++){
    const key=start+j
    v.fromBufferAttribute(position,j).applyMatrix4(matrix).toArray(positions,key*3)
    box.expandByPoint(v.fromArray(positions,key*3))
    v.fromBufferAttribute(normal,j).applyNormalMatrix(normalMatrix).toArray(normals,key*3)
    joints[4*key]=joint
    weights[4*key]=255
   }
   for(const value of geometry.index.array)indices[index++]=start+value
   start+=position.count
  }
  const attributes={
   POSITION:add('VEC3',positions,34962,{min:box.min.toArray(),max:box.max.toArray()}),
   NORMAL:add('VEC3',normals,34962),
   JOINTS_0:add('VEC4',joints,34962),
   WEIGHTS_0:add('VEC4',weights,34962,{normalized:true})
  }
  primitives.push({attributes,indices:add('SCALAR',indices,34963),material:doc.materials.length})
  doc.materials.push({name:m.name,pbrMetallicRoughness:{baseColorFactor:[...m.color.toArray(),1],
   roughnessFactor:m.roughness,metallicFactor:m.metalness},emissiveFactor:m.emissive.toArray()})
 }
 doc.meshes=[{name:'Mannequin',primitives}]
 doc.scenes[0].nodes.push(doc.nodes.length)
 doc.nodes.push({name:'Mannequin',skin:0,mesh:0})
}

function addAnimation({doc,add},bones,clip,name){
 const {frames}=clip,count=frames.length
 const times=Float32Array.from({length:count},(_,i)=>i/FPS)
 const input=add('SCALAR',times,undefined,{min:[0],max:[times.at(-1)]})
 const channels=[],samplers=[]
 function track(node,path,type,data){
  channels.push({sampler:samplers.length,target:{node,path}})
  samplers.push({input,output:add(type,data),interpolation:'LINEAR'})
 }
 const translations=new Float32Array(3*count)
 for(let i=0;i<count;i++)position(frames[i][0]).applyQuaternion(toModel).toArray(translations,i*3)
 track(0,'translation','VEC3',translations)
 for(const {i,row} of bones){
  let previous=rotation(row)
  const values=new Float32Array(4*count)
  for(let j=0;j<count;j++){
   const q=rotation(frames[j][i])
   if(i===0)q.premultiply(toModel)
   previous=aligned(q,previous)
   q.toArray(values,j*4)
  }
  track(i,'rotation','VEC4',values)
 }
 const id=typeof clip.id==='string'?clip.id.slice(0,96):undefined
 doc.animations.push({name,channels,samplers,extras:{id,loop:!!clip.loop,frameRate:FPS}})
}

/** One GLB containing all named animations on the same skinned mannequin. */
export function toGLB(skel,clips){
 const {bones}=layout(skel)
 check(Array.isArray(clips)&&clips.length>=1&&clips.length<=MAX_CLIPS,'Choose between 1 and 64 motions')
 let total=0
 for(const clip of clips){
  validateClip(bones,clip)
  total+=clip.frames.length
  check(total<=MAX_TOTAL,'Choose a smaller pack with at most 7,200 frames')
 }
 const writer=glbWriter(),{doc}=writer
 doc.scenes[0].nodes.push(0)
 doc.nodes=bones.map(({name,row,children})=>({
  name,translation:row.slice(0,3),rotation:rotation(row).toArray(),children:children.length?children:undefined
 }))
 addMannequin(writer,skel,bones)
 const names=new Set()
 for(const clip of clips){
  const label=String(clip.label||clip.id||'Motion').slice(0,96).trim()||'Motion'
  let name=label,suffix=2
  while(names.has(name))name=label+' '+suffix++
  names.add(name)
  addAnimation(writer,bones,clip,name)
 }
 return writer.finish()
}

// This decoder reads animation samples directly from the supplied buffer.
// Meshes, images, scripts and linked resources are never loaded.
function decodeGLB(bytes){
 if(bytes instanceof ArrayBuffer)bytes=new Uint8Array(bytes)
 check(ArrayBuffer.isView(bytes)&&bytes.byteLength>=28&&bytes.byteLength<=64*1024*1024,'Expected GLB bytes under 64 MiB')
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
 const u32=n=>view.getUint32(n,true)
 check(u32(0)===GLB&&u32(4)===2&&u32(8)===view.byteLength,'Invalid GLB 2.0 header')
 const size=u32(12),bin=28+size
 check(u32(16)===JSON_CHUNK&&size%4===0&&size<=4*1024*1024&&bin<=view.byteLength,'Invalid or oversized GLB metadata')
 check(u32(bin-4)===BIN_CHUNK&&u32(bin-8)===view.byteLength-bin,'Expected one embedded GLB binary chunk')
 const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(bytes.buffer,bytes.byteOffset+20,size)))
 check(doc?.asset?.version==='2.0'&&!doc.extensionsRequired?.length,'Expected core glTF 2.0 without required extensions')
 for(const key of ['nodes','animations','buffers','bufferViews','accessors'])check(Array.isArray(doc[key]),'Missing GLB '+key)
 check(doc.nodes.length<=2048&&doc.animations.length>=1&&doc.animations.length<=MAX_CLIPS,'Expected a rig and 1 to 64 animation clips')
 const data=doc.buffers[0]
 check(doc.buffers.length===1&&data?.uri===undefined&&Number.isInteger(data?.byteLength)&&data.byteLength>0&&
  align(data.byteLength)===view.byteLength-bin,'Expected one embedded GLB buffer')
 function samples(index,type){
  const a=doc.accessors[index]
  check(Number.isInteger(index)&&a?.type===type&&a.componentType===5126&&!a.normalized&&!a.sparse&&Number.isInteger(a.bufferView),
   'Expected dense float32 '+type+' keyframes')
  const b=doc.bufferViews[a.bufferView],width=components[type]*4
  check(b?.buffer===0&&!b.extensions,'Expected uncompressed GLB keyframes')
  const {byteOffset:start=0,byteLength:length,byteStride:step=width}=b
  const {byteOffset:offset=0,count}=a
  check([start,length,step,offset,count].every(n=>Number.isSafeInteger(n)&&n>=0)&&
   (start+offset)%4===0&&step%4===0&&step>=width&&step<=252&&count>0&&count<=4801&&
   start+length<=data.byteLength&&offset+(count-1)*step+width<=length,'Invalid GLB keyframe range or count')
  const at=(i,k=0)=>view.getFloat32(bin+start+offset+i*step+k*4,true)
  return {count,at}
 }
 return {doc,samples}
}

function readTransform(node){
 const {translation=[0,0,0],rotation=[0,0,0,1],scale=[1,1,1]}=node
 check(node.matrix===undefined&&Array.isArray(scale)&&scale.length===3&&scale.every(n=>Number.isFinite(n)&&Math.abs(n-1)<1e-5),
  'Expected unscaled TRS transforms in the GLB rig')
 check(Array.isArray(translation)&&translation.length===3&&Array.isArray(rotation)&&rotation.length===4,'Invalid GLB node transform')
 const row=[...translation,...rotation]
 validateRow(row,'GLB node')
 return row
}
function bindGLB(nodes,bones,byName){
 const parents=new Map(),ids=new Map(),refs=[]
 for(const [i,node] of nodes.entries()){
  check(node&&typeof node==='object'&&(!node.children||Array.isArray(node.children)),'Invalid GLB node')
  for(const child of node.children||[]){
   check(Number.isInteger(child)&&child>=0&&child<nodes.length&&!parents.has(child),'Invalid GLB child node')
   parents.set(child,i)
  }
  const bone=byName.get(node.name)
  if(!bone)continue
  check(!refs[bone.i],'Duplicate GLB joint '+node.name)
  ids.set(i,bone)
  refs[bone.i]=readTransform(node)
 }
 check(ids.size===bones.length,'This GLB needs the complete SOMA skeleton')
 for(const [i,bone] of ids){
  if(bone.parent){
   check(ids.get(parents.get(i))===bone.parent,'Unexpected GLB parent for '+bone.name)
   continue
  }
  let p=parents.get(i),depth=0
  while(p!==undefined){
   check(++depth<=nodes.length&&!ids.has(p),'Cycle in GLB hierarchy')
   const row=readTransform(nodes[p])
   check(position(row).length()<.00001&&Math.abs(rotation(row).w)>.99999999,'Expected identity transforms above the GLB root')
   p=parents.get(p)
  }
 }
 // An editor can change a bone's local axes without moving the joints.
 // Match bind landmarks and carry those basis changes through animation.
 const source=layout({names:bones.map(b=>b.name),parents:bones.map(b=>b.parent?.i??-1),reference:refs}).bones
 const transforms=bones.map(b=>{
  const src=source[b.i]
  check(b.offset.distanceTo(src.offset)<.0002,'GLB rest pose differs at '+b.name)
  const pre=b.parent?b.parent.inverse.clone().multiply(src.parent.rest):basis
  const post=src.inverse.clone().multiply(b.rest)
  return {pre,post,row:src.row,target:position(b.row)}
 })
 return {ids,transforms}
}

function readTrack(samples,sampler,path,row,budget){
 check(sampler&&['LINEAR','STEP'].includes(sampler.interpolation??'LINEAR'),'Expected linear or stepped GLB interpolation')
 const input=samples(sampler.input,'SCALAR'),rotating=path==='rotation'
 const output=samples(sampler.output,rotating?'VEC4':'VEC3')
 const {count}=input
 check(count===output.count,'GLB input and output sample counts differ')
 budget.keys-=count
 check(budget.keys>=0,'Too many GLB keyframes. Bake at 30 fps before importing.')
 const at=i=>rotating?new T.Quaternion(output.at(i),output.at(i,1),output.at(i,2),output.at(i,3)):
  new T.Vector3(output.at(i),output.at(i,1),output.at(i,2))
 let previous=-1
 for(let i=0;i<count;i++){
  const time=input.at(i),v=at(i)
  check(time>previous&&time>=0&&time<1e6,'Invalid or unordered GLB key times')
  previous=time
  if(rotating)check(Math.abs(v.length()-1)<.001,'GLB rotations must be normalized')
  else if(path==='scale')check(Math.max(Math.abs(v.x-1),Math.abs(v.y-1),Math.abs(v.z-1))<1e-5,'Animated scale is unsupported')
  else if(row)check(v.distanceTo(position(row))<.0002,'Unexpected animated offsets on the GLB rig')
  else check(v.length()<100000,'GLB root is outside the supported range')
 }
 let i=0
 function sample(t){
  // Times are float32. By the end of a 20 s take a timestamp can differ
  // by a microsecond from the exact 30 Hz tick, even for our own files.
  const epsilon=2e-6
  while(i+1<count&&input.at(i+1)<=t+epsilon)i++
  const value=at(i)
  if(rotating)value.normalize()
  if(i===count-1||t<=input.at(i)+epsilon||sampler.interpolation==='STEP')return value
  const u=(t-input.at(i))/(input.at(i+1)-input.at(i))
  return rotating?value.slerp(at(i+1).normalize(),u):value.lerp(at(i+1),u)
 }
 return {sample,start:input.at(0),end:previous}
}

function readAnimation(animation,rig,samples,budget){
 const {ids,transforms}=rig
 check(Array.isArray(animation?.channels)&&animation.channels.length>0&&animation.channels.length<=3*ids.size&&
  Array.isArray(animation.samplers),'Expected GLB animation channels')
 const tracks=transforms.map(()=>({}))
 let start=Infinity,end=0
 for(const channel of animation.channels){
  const {node,path}=channel?.target??{},bone=ids.get(node)
  check(bone&&['translation','rotation','scale'].includes(path)&&Number.isInteger(channel.sampler),'Expected GLB channels on this skeleton')
  check(!tracks[bone.i][path],'Duplicate GLB animation channel')
  const track=readTrack(samples,animation.samplers[channel.sampler],path,bone.i?transforms[bone.i].row:null,budget)
  tracks[bone.i][path]=track
  start=Math.min(start,track.start)
  end=Math.max(end,track.end)
 }
 const span=end-start
 check(span<=20.005,'Trim each GLB animation to 20 seconds before importing')
 const n=span===0?0:Math.max(1,Math.round(span*FPS))
 budget.frames-=n+1
 check(budget.frames>=0,'Choose a smaller pack with at most 7,200 frames')
 const frames=[],last=[]
 for(let j=0;j<=n;j++){
  const t=n?start+span*j/n:start
  const root=(tracks[0].translation?.sample(t)??position(transforms[0].row)).applyQuaternion(basis)
  frames.push(transforms.map(({pre,post,row,target},i)=>{
   const q=tracks[i].rotation?.sample(t)??rotation(row)
   last[i]=aligned(q.premultiply(pre).multiply(post).normalize(),last[i])
   const xyz=i?target:root
   return [xyz.x,xyz.y,xyz.z,q.x,q.y,q.z,q.w]
  }))
 }
 return frames
}

/** Decode local GLB animation tracks. No URI resolution or mesh decoding. */
export function fromGLB(skel,bytes){
 const {doc,samples}=decodeGLB(bytes)
 const {bones,byName}=layout(skel)
 const rig=bindGLB(doc.nodes,bones,byName)
 const budget={frames:MAX_TOTAL,keys:2400000},used=new Set()
 return doc.animations.map((animation,i)=>{
  const frames=readAnimation(animation,rig,samples,budget)
  const raw=animation.extras?.id
  const key=typeof raw==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(raw)?raw:'imported-'+(i+1)
  let id=key,suffix=2
  while(used.has(id))id=key+'-'+suffix++
  used.add(id)
  const label=(typeof animation.name==='string'?animation.name.replace(/[\\/\x00-\x1f\x7f]/g,' ').trim().slice(0,64):'')||'Motion '+(i+1)
  const loop=typeof animation.extras?.loop==='boolean'?animation.extras.loop:closed(frames)
  return {id,label,frames,loop}
 })
}
