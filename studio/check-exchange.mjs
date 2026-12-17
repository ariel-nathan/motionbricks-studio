// Run with node studio/check-exchange.mjs after installing playground dependencies.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as T from '../playground/node_modules/three/build/three.module.js'
import {GLTFLoader} from '../playground/node_modules/three/examples/jsm/loaders/GLTFLoader.js'
import {BVHLoader} from '../playground/node_modules/three/examples/jsm/loaders/BVHLoader.js'
import {Q,fkPositions} from '../playground/src/kin.js'
import {essentials} from './essentials.mjs'
import {toGLB,fromGLB,toBVH,fromBVH} from './exchange.mjs'

const rig=JSON.parse(readFileSync(new URL('../playground/data/soma_skeleton.json',import.meta.url)))
rig.index=Object.fromEntries(rig.names.map((n,i)=>[n,i]))
const motions=essentials(rig,Q)
const walk=motions.find(c=>c.id==='walk')
const travel=structuredClone({...walk,id:'travel',label:'Travel',loop:false})
for(const [i,pose] of travel.frames.entries()){
 pose[0][0]+=.03*i
 pose[0][1]-=.01*i
}
const still={id:'pose',label:'静止',frames:[walk.frames[0]],loop:false}
const clips=[...motions,travel,still]
let maxPosition=0,maxAngle=0,maxWorld=0
const rotation=r=>new T.Quaternion().fromArray(r,3).normalize()
function compare(a,b){
 assert.equal(a.frames.length,b.frames.length)
 assert.equal(a.loop,b.loop)
 for(const [f,pose] of a.frames.entries()){
  for(const [j,row] of pose.entries()){
   const other=b.frames[f][j]
   const delta=Math.hypot(row[0]-other[0],row[1]-other[1],row[2]-other[2])
   maxPosition=Math.max(maxPosition,delta)
   maxAngle=Math.max(maxAngle,rotation(row).angleTo(rotation(other)))
  }
 }
 assert(maxAngle<.000005&&maxPosition<.000005,'Transform error in '+a.label)
}

// An independent runtime must place every joint (including fingertips)
// where our own forward kinematics put it, including root travel.
function play(root,animation,source){
 const mixer=new T.AnimationMixer(root)
 const action=mixer.clipAction(animation)
 action.setLoop(T.LoopOnce,1)
 action.clampWhenFinished=true
 action.play()
 const nodes=rig.names.map(n=>root.getObjectByName(n))
 assert(Math.abs(animation.duration-(source.frames.length-1)/30)<1e-5)
 const p=new T.Vector3()
 for(const [i,frame] of source.frames.entries()){
  mixer.setTime(i/30)
  root.updateMatrixWorld(true)
  for(const [j,[x,y,z]] of fkPositions(rig,frame).entries()){
   p.setFromMatrixPosition(nodes[j].matrixWorld)
   maxWorld=Math.max(maxWorld,Math.hypot(y-p.x,z-p.y,x-p.z))
  }
 }
 assert(maxWorld<.00001,'External loader changed a world position in '+source.label)
 mixer.stopAllAction()
}

const glb=toGLB(rig,clips)
const decoded=fromGLB(rig,glb)
assert.equal(decoded.length,clips.length)
const loaded=await new GLTFLoader().parseAsync(glb.buffer,'')
assert.equal(loaded.animations.length,clips.length)
let vertices=0
loaded.scene.updateMatrixWorld(true)
loaded.scene.traverse(object=>{
 if(!object.isSkinnedMesh)return
 assert.equal(object.skeleton.bones.length,77)
 const {position,normal}=object.geometry.attributes
 const p=new T.Vector3(),q=new T.Vector3()
 vertices+=position.count
 for(let i=0;i<position.count;i++){
  p.fromBufferAttribute(position,i)
  // The inverse binds must undo the loaded T-pose for every vertex.
  assert(object.applyBoneTransform(i,q.copy(p)).distanceTo(p)<.00001)
  assert(Math.abs(q.fromBufferAttribute(normal,i).length()-1)<.00001)
 }
})
assert(vertices>0)
for(const [i,clip] of clips.entries()){
 assert.equal(decoded[i].id,clip.id)
 assert.equal(decoded[i].label,clip.label)
 compare(clip,decoded[i])
 play(loaded.scene,loaded.animations[i],clip)
 const bvh=toBVH(rig,clip)
 compare(clip,fromBVH(rig,bvh))
 const independent=new BVHLoader().parse(bvh)
 play(independent.skeleton.bones[0],independent.clip,clip)
}

// Equivalent quaternion hemispheres, two singularities and a full spin.
const frames=[]
for(let i=0;i<=360;i+=5){
 const frame=structuredClone(still.frames[0])
 const q=new T.Quaternion().setFromEuler(new T.Euler(i*Math.PI/180,.3,-.6,'ZXY'))
 q.premultiply(new T.Quaternion(.5,.5,.5,.5)).multiply(rotation(rig.reference[0]))
 frame[0].splice(3,4,...q.toArray().map(x=>i%10===0?x:-x))
 frames.push(frame)
}
const spin={id:'spin',label:'360',loop:true,frames}
const text=toBVH(rig,spin)
compare(spin,fromBVH(rig,text))
const angles=text.trim().split('Frame Time: ')[1].split('\n').slice(1).map(s=>s.split(' ').slice(3,6).map(Number))
for(let i=1;i<angles.length;i++)assert(Math.abs(angles[i][1]-angles[i-1][1]-5)<1e-6)
const slower=fromBVH(rig,text.replace('0.033333333333','0.066666666667'))
assert.equal(slower.frames.length,145)
compare(spin,{...slower,frames:slower.frames.filter((_,i)=>i%2===0)})

assert.throws(()=>fromBVH(rig,text.replace('JOINT Head','JOINT Missing')),/joint/)
assert.throws(()=>fromBVH(rig,text.replace('Zrotation','Xrotation')),/Repeated/)
assert.throws(()=>fromBVH(rig,text.replace('Frames: 73','Frames: 999999')),/frame count/)
assert.throws(()=>fromBVH(rig,text.replace('0.033333333333','1')),/20 seconds/)
assert.throws(()=>fromBVH(rig,text+' 9'),/trailing/)
assert.throws(()=>fromBVH(rig,text.slice(0,-60)),/end of BVH/)
assert.throws(()=>fromBVH(rig,text.replace('OFFSET','OFFSET NaN')),/number/)
assert.throws(()=>toBVH(rig,{frames:[]}),/frames/)
assert.throws(()=>toGLB(rig,Array(65).fill(still)),/64/)
assert.throws(()=>toGLB(rig,[{frames:Array(602).fill(still.frames[0])}]),/601/)
assert.throws(()=>toGLB(rig,Array(12).fill({frames:Array(601).fill(still.frames[0])})),/7,200/)

function alter(fn){
 const b=Buffer.from(glb)
 const end=20+b.readUInt32LE(12)
 const json=JSON.parse(b.subarray(20,end))
 fn(json,b.subarray(end+8))
 const data=Buffer.from(JSON.stringify(json))
 const size=(data.byteLength+3)&~3
 const out=Buffer.concat([b.subarray(0,20),data,Buffer.alloc(size-data.length,32),b.subarray(end)])
 out.writeUInt32LE(out.length,8)
 out.writeUInt32LE(size,12)
 return out
}
assert.throws(()=>fromGLB(rig,glb.slice(0,-1)),/header/)
assert.throws(()=>fromGLB(rig,alter(d=>d.nodes[1].name='Changed')),/skeleton/)
assert.throws(()=>fromGLB(rig,alter(d=>d.nodes[1].translation[0]+=1)),/rest pose/)
assert.throws(()=>fromGLB(rig,alter(d=>d.buffers[0].uri='file:///missing.bin')),/embedded/)
assert.throws(()=>fromGLB(rig,alter(d=>d.accessors[d.animations[0].samplers[0].output].count=1e9)),/range/)
assert.throws(()=>fromGLB(rig,alter((d,b)=>{
 const ref=d.accessors[d.animations[0].samplers[1].output]
 b.writeFloatLE(NaN,d.bufferViews[ref.bufferView].byteOffset)
})),/normalized/)
assert.throws(()=>fromGLB(rig,alter(d=>d.animations[0].channels.push(d.animations[0].channels[0]))),/Duplicate/)
assert.throws(()=>fromGLB(rig,alter(d=>d.animations[0].samplers[0].interpolation='CUBICSPLINE')),/linear/)
assert.throws(()=>fromGLB(rig,alter(d=>d.nodes[0].children.push(0))),/Cycle/)
console.log('Verified GLB and BVH in Studio and independent loaders.',{
 clips:clips.length,frames:clips.reduce((n,c)=>n+c.frames.length,0),vertices,maxPosition,maxAngle,maxWorld
})

// Optional end-to-end test through independent DCC importers and exporters.
// Only temporary files generated here are opened. No project file is saved.
if(process.argv[2]==='--blender'){
 const {execFileSync}=await import('node:child_process')
 const {mkdtempSync,writeFileSync,existsSync,unlinkSync,rmdirSync}=await import('node:fs')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const folder=mkdtempSync(join(tmpdir(),'studio-exchange-'))
 const path=key=>join(folder,key)
 const source=[walk,travel,{...still,label:'Pose'}]
 try{
  writeFileSync(path('in.glb'),toGLB(rig,source))
  writeFileSync(path('in.bvh'),toBVH(rig,travel))
  const script=[
   'import bpy, pathlib, sys',
   'here=pathlib.Path(sys.argv[-1])',
   'bpy.ops.wm.read_factory_settings(use_empty=True)',
   'bpy.context.scene.render.fps=30',
   'bpy.ops.import_scene.gltf(filepath=str(here/"in.glb"))',
   'bpy.ops.export_scene.gltf(filepath=str(here/"out.glb"),export_format="GLB",export_animations=True,export_yup=True)',
   'bpy.ops.wm.read_factory_settings(use_empty=True)',
   'bpy.context.scene.render.fps=30',
   'bpy.ops.import_anim.bvh(filepath=str(here/"in.bvh"))',
   'bpy.ops.export_anim.bvh(filepath=str(here/"out.bvh"),frame_start=1,frame_end='+travel.frames.length+',root_transform_only=True)'
  ].join('\n')
  execFileSync(process.argv[3]||'blender',['--background','--factory-startup','--disable-autoexec',
   '--python-exit-code','1','--python-expr',script,'--',folder],{windowsHide:true,timeout:90000})
  const clips=fromGLB(rig,readFileSync(path('out.glb')))
  assert.equal(clips.length,source.length)
  for(const clip of source)compare(clip,clips.find(c=>c.label===clip.label))
  compare(travel,fromBVH(rig,readFileSync(path('out.bvh'),'utf8')))
  console.log('Blender round trips passed.',{maxPosition,maxAngle})
 }finally{
  for(const file of ['in.glb','in.bvh','out.glb','out.bvh'])if(existsSync(path(file)))unlinkSync(path(file))
  rmdirSync(folder)
 }
}
