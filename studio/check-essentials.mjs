// CPU-only checks for the built-in library, with no packs or model files.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Q,fkWorld,blendPose} from '../playground/src/kin.js'
import {essentials,gaitCycle} from './essentials.mjs'
import {gaitControls,gaitPresets} from './author.mjs'

const rig=JSON.parse(readFileSync(new URL('../playground/data/soma_skeleton.json',import.meta.url)))
rig.index=Object.fromEntries(rig.names.map((n,i)=>[n,i]))
const before=structuredClone(rig)
const clips=essentials(rig,Q)
assert.deepEqual(rig,before,'A generator changed the rest rig')
assert.deepEqual(essentials(rig,Q),clips,'Non-deterministic library')
const catalog=new Map(clips.map(c=>[c.id,c]))
assert.equal(catalog.size,clips.length)
const idx=rig.index, sides=['Left','Right']
const rot=row=>row.slice(3), xyz=row=>row.slice(0,3)
const sub=(a,b)=>a.map((x,i)=>x-b[i])
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0)
const norm=a=>Math.hypot(...a)
function distanceToSegment(point,start,end) {
 const edge=sub(end,start),d=sub(point,start)
 const t=Math.max(0,Math.min(1,dot(d,edge)/dot(edge,edge)))
 return norm(sub(d,edge.map(v=>t*v)))
}

// Virtual contact patches on the heel and ball. Undo in-place motion to
// measure skating over several successive samples, not just toe height.
const yUpToZUp=[.5,.5,.5,.5]
const bind=fkWorld(rig,rig.reference)
const pads=sides.map(s=>[['Foot',[-.047,0,-.074]],['ToeBase',[0,0,-.024]]].map(([name,offset])=>{
 const j=idx[s+name]
 const local=Q.rot(Q.inv(Q.mul(yUpToZUp,rot(bind[j]))),offset)
 return (world,x)=>{
  const t=world[j], [a,b,c]=Q.rot(rot(t),local)
  return [x+t[0]+a,t[1]+b,t[2]+c]
 }
}))
let total=0,worstFloor=0,worstSlide=0,maxAngle=0
function checkCycle(clip,minFrames=20,minContacts=5) {
 const {id,frames,loop,focus,speed}=clip
 assert.match(id,/^[a-z][a-z0-9-]*$/)
 assert(Number.isInteger(focus)&&focus>=0&&focus+4<=frames.length,id+' needs a usable target')
 assert(loop&&frames.length>=minFrames&&frames.length<=601,id+' is not a full cycle')
 assert.deepEqual(frames[0],frames.at(-1),id+' jumps at the loop')
 assert.notEqual(frames[0][0],frames.at(-1)[0])
 let previous=[],contacts=[0,0],air=0
 for(let f=0;f<frames.length;f++){
  const pose=frames[f],label=id+' frame '+f
  assert.equal(pose.length,rig.names.length)
  for(let j=0;j<pose.length;j++){
   const row=pose[j]
   assert(row.length===7&&row.every(Number.isFinite)&&Math.abs(norm(rot(row))-1)<1e-5,label)
   if(j)assert.deepEqual(xyz(row),xyz(rig.reference[j]),label+' changed bone length')
   if(f){
    const a=rot(frames[f-1][j]), b=rot(row)
    assert(dot(a,b)>0,label+' flipped quaternion sign on '+rig.names[j])
    const angle=Q.angle(a,b)*180/Math.PI
    assert(angle<34,label+' angular discontinuity on '+rig.names[j])
    maxAngle=Math.max(maxAngle,angle)
   }
  }
  const world=fkWorld(rig,pose), at=name=>xyz(world[idx[name]])
  let touching=false
  for(const [i,s] of sides.entries()){
   const patches=pads[i].map(get=>get(world,f*speed/30))
   const atFloor=patches.some(point=>point[2]<.0035)
   if(atFloor)contacts[i]++
   touching||=atFloor
   for(const [j,p] of patches.entries()){
    assert(p[2]>-.0001,label+' below floor')
    const older=previous[i]?.[j]
    if(older&&Math.max(older[2],p[2])<.0035){
     const slide=Math.hypot(p[0]-older[0],p[1]-older[1])
     worstSlide=Math.max(worstSlide,slide)
     assert(slide<.004,label+' slipping '+s+' foot '+slide)
    }
   }
   previous[i]=patches
   const hip=at(s+'Leg'), knee=at(s+'Shin'), ankle=at(s+'Foot')
   const upper=sub(knee,hip),lower=sub(ankle,knee)
   assert(dot(upper,lower)/(norm(upper)*norm(lower))>-.74,label+' excessive knee flexion')
   for(const finger of ['Thumb','Index','Middle','Ring','Pinky']){
    const tip=at(s+'Hand'+finger+'End')
    assert(distanceToSegment(tip,hip,knee)>.096,label+' hand inside thigh')
   }
  }
  if(!touching)air++
  if(f)for(const u of [.25,.5,.75]){
   const tween=fkWorld(rig,blendPose(frames[f-1],pose,u))
   for(const pad of pads.flat()){
    const z=pad(tween,0)[2]
    worstFloor=Math.min(worstFloor,z)
    assert(z>-.0037,label+' subframe floor error '+z)
   }
  }
 }
 total+=frames.length
 assert(Math.min(...contacts)>=minContacts,id+' missing foot contacts')
 if(['jump','jog','run'].includes(id))assert(air>=3,id+' missing flight')
 else assert.equal(air,0,id+' unsupported')
}
for(const clip of clips)checkCycle(clip)
const at=(id,n,f=catalog.get(id).focus)=>xyz(fkWorld(rig,catalog.get(id).frames[f])[idx[n]])
assert(catalog.get('run').speed>catalog.get('jog').speed&&catalog.get('jog').speed>catalog.get('walk').speed)
assert(at('crouch-walk','Hips')[2]<.80)
assert(at('squat','Hips')[2]<.65)
assert(at('balance','RightFoot')[2]>.40)
assert(at('wave','RightHandMiddleEnd')[2]>at('wave','Head')[2])
assert(at('point','LeftHandIndexEnd')[0]>at('point','LeftHandMiddleEnd')[0]+.04)
assert(at('reach','LeftHand')[2]>at('reach','HeadEnd')[2])
for(const s of sides)assert(at('stretch',s+'Hand')[2]>at('stretch','HeadEnd')[2])
const jump=catalog.get('jump').frames
for(let i=24;i<=38;i++){
 const accel=900*(jump[i+1][0][2]-2*jump[i][0][2]+jump[i-1][0][2])
 assert(Math.abs(accel+9.81)<.01,'Jump flight must follow gravity')
}
console.log('Essentials', {motions:clips.length,frames:total,maxStepDegrees:+maxAngle.toFixed(2),
 maxContactDriftMm:+(1000*worstSlide).toFixed(2),maxTweenSinkMm:+(-1000*worstFloor).toFixed(2)})

// Sweep every corner of the six controls and the low step that used to
// drift during toe release. Preserve the exact starter at neutral settings.
let variants=0
total=worstFloor=worstSlide=maxAngle=0
for(const seed of clips.filter(c=>c.category==='Locomotion')){
 const {id}=seed
 assert.deepEqual(gaitCycle(rig,Q,id,gaitPresets[0].defaults).frames,seed.frames)
 const settings=Array.from({length:2**gaitControls.length},(_,mask)=>
  gaitControls.map((c,i)=>(mask&(1<<i))?c.max:c.min))
 if(id==='crouch-walk')settings.push([112,73,6,6,3,100])
 for(const args of settings){
  const clip=gaitCycle(rig,Q,id,args)
  const frames=clip.frames.length-1
  const nominal=Math.round((seed.frames.length-1)*100/args[0])
  assert.equal(frames,nominal)
  const speed=seed.speed*(seed.frames.length-1)/frames
  // At 120% cadence a 17-frame run has four full 30 Hz samples per
  // stance (25% of a cycle). Walk, crouch and jog retain five or more.
  const contacts=id==='run'?Math.min(5,Math.floor(nominal*.25)):5
  checkCycle({...clip,id,speed},nominal+1,contacts)
  variants++
 }
}
console.log('Procedural gaits',{variants,frames:total,maxStepDegrees:+maxAngle.toFixed(2),
 maxContactDriftMm:+(1000*worstSlide).toFixed(2),maxTweenSinkMm:+(-1000*worstFloor).toFixed(2)})
