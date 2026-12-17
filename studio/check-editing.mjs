// Run with node studio/check-editing.mjs. Add --sweep for pairwise joins.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Q} from '../web/src/motionbricks.js'
import {fkWorld} from '../playground/src/kin.js'
import {essentials} from './essentials.mjs'
import {composeClips,editClip,framesCount,offsetsAt,poseClip} from './editing.mjs'

const s=JSON.parse(readFileSync(new URL('../playground/data/soma_skeleton.json',import.meta.url),'utf8'))
const id=s.index=Object.fromEntries(s.names.map((n,i)=>[n,i]))
const library=essentials(s,Q),get=name=>library.find(c=>c.id===name)
const walk=get('walk'),wave=get('wave'),idle=get('idle'),squat=get('squat')
const before=structuredClone(wave)
const q=t=>t.slice(3),deg=Math.PI/180
const near=(a,b,tol=1e-8)=>assert.ok(Math.abs(a-b)<tol,a+' vs '+b)
const angle=(a,b)=>Q.angle(a,b)/deg
const rootAt=(clip,f)=>clip.frames[f][0].slice(0,3)
const worldAt=(clip,f)=>fkWorld(s,clip.frames[f])
const moved=(a,b)=>Math.hypot(...a.slice(0,3).map((x,i)=>x-b[i]))
const testMirror=(clip,frame)=>{
 const mirrored=editClip(s,clip,{mirror:true})
 const restored=editClip(s,mirrored,{mirror:true})
 const src=worldAt(clip,frame),rev=worldAt(mirrored,frame)
 let max=0
 for(const [i,name] of s.names.entries()){
  const target=id[name.replace(/^(Left|Right)/,side=>side==='Left'?'Right':'Left')]
  const [x,y,z]=src[i]
  const gap=moved([x,-y,z],rev[target])
  assert.ok(gap<.0002,name+' mirror gap '+gap)
  near(angle(q(clip.frames[frame][i]),q(restored.frames[frame][i])),0,1e-5)
  max=Math.max(max,gap)
 }
 return max
}

// Frame-zero convention, exact holds, retiming, loop endpoints and copies.
const pose=poseClip(s,wave,{frame:wave.focus})
assert.deepEqual(pose,{loop:false,frames:[wave.frames[wave.focus]]})
assert.notEqual(pose.frames[0][0],wave.frames[wave.focus][0])
assert.equal(framesCount(pose),1)
assert.equal(framesCount(pose,{duration:.1}),4)
assert.equal(framesCount(wave,{speed:2}),Math.round((wave.frames.length-1)/2)+1)
assert.equal(framesCount(wave,{speed:2,duration:3}),91)
const retimed=editClip(s,wave,{speed:.5})
for(let f=0;f<wave.frames.length;f++)assert.deepEqual(retimed.frames[f*2],wave.frames[f])
const p0=pose.frames[0],hinge=id.LeftForeArm
const rotation={joint:'LeftForeArm',x:12,y:-53,z:39}
const axes=[[1,0,0],[0,1,0],[0,0,1]]
const expected=[12,-53,39].reduce((a,n,i)=>Q.mul(a,Q.fromAxisAngle(axes[i],n*deg)),q(p0[hinge]))
const offset=[.21,-.12,.03]
const target=poseClip(s,pose,{root:offset,rotations:[rotation]})
near(angle(q(target.frames[0][hinge]),expected),0,1e-5)
for(let i=0;i<3;i++)near(rootAt(target,0)[i],p0[0][i]+offset[i])
assert.deepEqual(target.frames[0][id.Head],p0[id.Head])
const two={loop:false,frames:[p0,target.frames[0]]}
assert.deepEqual(editClip(s,two,{loop:true}).frames,[p0,target.frames[0],p0])
const held=editClip(s,pose,{duration:1,keyframes:[{frame:25,rotations:[rotation],root:offset}]})
for(const p of held.frames)assert.deepEqual(p,target.frames[0])
assert.notEqual(held.frames[0][0],held.frames[30][0])
assert.deepEqual(wave,before)

// Independent channels, explicit resets, hold before and after, motion
// through interior keys and an angular path crossing the ±180° boundary.
const readAngle=(c,f)=>angle(q(p0[hinge]),q(c.frames[f][hinge]))
const key=(frame,x)=>({frame,rotations:[{joint:'LeftForeArm',x}]})
const offsets=[key(15,45),{frame:6,root:[1,0,0]},key(25,90),{frame:5}]
const track=editClip(s,pose,{duration:1,keyframes:offsets})
for(let f=0;f<=5;f++)near(readAngle(track,f),0,1e-5)
for(let f=25;f<31;f++)near(readAngle(track,f),90)
near(readAngle(track,15),45)
near(readAngle(track,14)+readAngle(track,16),90)
assert.ok(readAngle(track,16)>49)
near(rootAt(track,4)[0],p0[0][0])
near(rootAt(track,6)[0],p0[0][0]+1)
near(rootAt(track,27)[0],p0[0][0]+1)
const crossing=editClip(s,pose,{duration:1,keyframes:[key(0,179),key(30,-179)]})
near(readAngle(crossing,15),180)
const cycle=editClip(s,pose,{duration:1,loop:true,keyframes:[key(5,30),key(25,-30),{frame:15}]})
assert.deepEqual(cycle.frames[0],cycle.frames[30])
near(readAngle(cycle,0),0,1e-5)
near(readAngle(cycle,1),readAngle(cycle,29))
assert.ok(readAngle(cycle,1)>6)
const extended=editClip(s,pose,{duration:20,keyframes:Array.from({length:128},(_,i)=>key(4*i,i))})
assert.equal(extended.frames.length,601)
near(readAngle(extended,600),127)
const mirrored=editClip(s,pose,{mirror:true})
const leftAfterMirror=editClip(s,pose,{mirror:true,keyframes:[{frame:0,rotations:[rotation]}]})
assert.deepEqual(leftAfterMirror.frames,poseClip(s,mirrored,{rotations:[rotation]}).frames)

// The inspector must reproduce a sampled frame, including through a
// gimbal singularity, and retain authored coordinates on exact keys.
assert.deepEqual(offsetsAt(s,pose,[],0),{rotations:[],root:[0,0,0]})
for(const loop of [true,false])for(const y of [-90,90,135]){
 const r={joint:'Head',x:105,y,z:32}
 const keys=[{frame:0,rotations:[r]},key(5,179),key(15,-179),{frame:24,root:offset}]
 const clip=editClip(s,pose,{duration:1,keyframes:keys,loop})
 assert.deepEqual(offsetsAt(s,clip,keys,0).rotations.find(j=>j.joint==='Head'),r)
 for(let f=0;f<clip.frames.length;f++){
  const values=offsetsAt(s,clip,keys,f)
  const sample=poseClip(s,pose,values).frames[0]
  near(moved(sample[0],clip.frames[f][0]),0)
  for(const j of [id.Head,hinge])near(angle(q(sample[j]),q(clip.frames[f][j])),0,.00001)
 }
}
assert.throws(()=>offsetsAt(s,pose,[],1))

// Joining two poses inserts a cubic bridge with the requested duration.
const simple=composeClips(s,[{clip:pose},{clip:target,transition:.4}])
assert.equal(simple.frames.length,13)
assert.deepEqual(simple.frames[0],p0)
assert.deepEqual(simple.frames.at(-1),target.frames[0])
const sequence=composeClips(s,[{clip:pose,transition:.2},{clip:target,transition:.4}],{loop:true})
assert.equal(sequence.frames.length,19)
assert.deepEqual(sequence.frames[0],sequence.frames.at(-1))
assert.notEqual(sequence.frames[0][0],sequence.frames.at(-1)[0])
const cut=composeClips(s,[{clip:walk,from:1,to:3},{clip:wave,from:7,to:8,transition:0}])
assert.deepEqual(cut.frames,[...walk.frames.slice(1,4),...wave.frames.slice(7,9)])
const twice=composeClips(s,[{clip:walk},{clip:walk}],{loop:true})
assert.equal(twice.frames.length,2*walk.frames.length-1)

// Validate before sampling or allocating a larger clip.
for(const opts of [
 {speed:.24},{speed:3.1},{duration:NaN},{duration:.02},{duration:20.1},{strength:-.001},
 {strength:1.6},{mirror:1},{loop:'off'},{keyframes:null},{keyframes:[key(1,181)]},
 {keyframes:[{frame:0,root:[0,0,2.01]}]},{keyframes:[{frame:0,root:[0,1]}]},
 {keyframes:[{frame:0,root:[0,1,Infinity]}]},{keyframes:[{frame:0,rotatons:[]}]},
 {keyframes:[{frame:0,rotations:[{joint:'Head'}]}]},
 {keyframes:[{frame:0,rotations:[{joint:'Head',z:0,w:0}]}]},
 {keyframes:[{frame:0,rotations:[{joint:'__proto__',x:4}]}]},
 {keyframes:[{frame:0,rotations:[rotation,rotation]}]},
 {keyframes:[key(0,0),key(0,0)]},{keyframes:[key(-1,0)]},{keyframes:[key(.3,0)]},
 {keyframes:[key(31,0)]},{keyframes:[key(0,0),key(30,1)],loop:true},
 {keyframes:Array.from({length:129},(_,i)=>key(i,12)),duration:6}
])assert.throws(()=>editClip(s,pose,{duration:1,...opts}))
for(const seg of [[],[{clip:walk,from:2,to:1}],[{clip:pose,to:1}],[{clip:pose,transition:2.1}],
 Array(33).fill({clip:pose}),[{clip:extended},{clip:walk}]])assert.throws(()=>composeClips(s,seg))
for(const frames of [[],Array(602).fill(p0),[p0.slice(1)],[[]]])assert.throws(()=>editClip(s,{frames}))
for(const [joint,k,x] of [[1,0,10],[0,2,NaN],[2,3,5],[1,6,Infinity],[0,0,101]]){
 const bad=structuredClone(pose)
 bad.frames[0][joint][k]=x
 assert.throws(()=>editClip(s,bad))
}
assert.throws(()=>poseClip(s,pose,{frame:1}))
assert.throws(()=>framesCount(extended,{speed:.9}))
const far=structuredClone(pose)
far.frames[0][0][0]=99.9
assert.throws(()=>poseClip(s,far,{root:[1,0,0]}),/Root exceeds/)

// Probe both feet independently using the rest-pose heel in foot space.
const sides=['Left','Right']
const soles=sides.map(side=>{
 const joints=[0,...['Leg','Shin','Foot'].map(k=>id[side+k])]
 const bind=joints.reduce((a,i)=>Q.norm(Q.mul(a,q(s.reference[i]))),[.5,.5,.5,.5])
 const heel=Q.rot(Q.inv(bind),[-.047,0,-.074])
 return p=>{
  const ankle=p[id[side+'Foot']]
  return Math.min(ankle[2]+Q.rot(q(ankle),heel)[2],p[id[side+'ToeBase']][2]-.024,p[id[side+'ToeEnd']][2]-.005)
 }
})
const heights=clip=>clip.frames.map((_,i)=>{
 const p=worldAt(clip,i)
 return soles.map(sole=>sole(p))
})
const sweep=process.argv.includes('--sweep')
let poses=0,joins=0,grounded=0,maxMirror=0,maxSupport=0,maxStep=0
function valid(clip){
 if(clip.loop)assert.deepEqual(clip.frames[0],clip.frames.at(-1))
 for(const frame of clip.frames){
  poses++
  for(const [j,t] of frame.entries()){
   if(j)for(let k=0;k<3;k++)assert.equal(t[k],s.reference[j][k])
   near(Math.hypot(...q(t)),1,1e-5)
  }
 }
}
for(const clip of library){
 const floor=heights(clip)
 maxMirror=Math.max(maxMirror,testMirror(clip,clip.focus))
 for(const strength of sweep?[0,.07,.25,.5,.85,.99,1,1.01,1.2,1.4,1.5]:[0,.5,1.5]){
  const edited=editClip(s,clip,{strength})
  valid(edited)
  const support=heights(edited)
  for(let f=0;f<support.length;f++)for(let j=0;j<2;j++){
   if(Math.abs(floor[f][j])<.001){
    maxSupport=Math.max(maxSupport,Math.abs(support[f][j]))
    assert.ok(Math.abs(support[f][j])<.0025,clip.id+' lost contact at '+f+' strength '+strength)
   }
  }
  if(!strength)for(const pose of edited.frames)assert.deepEqual(pose,edited.frames[0])
  if(sweep)for(const speed of [.75,1.3,2.1])valid(editClip(s,clip,{strength,speed,mirror:true}))
 }
}
const focus=squat.focus
const bridge=composeClips(s,[{clip:squat,from:focus-1,to:focus},{clip:idle,from:0,to:1}])
for(const pair of heights(bridge))for(const h of pair)assert.ok(Math.abs(h)<.0025,'Lost support across pose change')
const pairs=sweep?library:[walk,idle,squat]
for(const a of pairs)for(const b of pairs){
 const samples=clip=>sweep?[0,clip.focus,Math.floor(clip.frames.length*.5),clip.frames.length-2]:[clip.focus]
 for(const i of samples(a))for(const j of samples(b)){
  const joined=composeClips(s,[{clip:a,from:Math.max(0,i-1),to:i},{clip:b,from:j,to:j+1}])
  const poses=joined.frames.slice(i?1:0,-1)
  const feet=heights({frames:poses}).map(pair=>Math.min(...pair))
  if(Math.abs(feet[0])<.003&&Math.abs(feet.at(-1))<.003){
   grounded++
   assert.ok(feet.every(h=>Math.abs(h)<.005),'Lost ground in '+a.id+' to '+b.id)
  }
  for(let f=1;f<poses.length;f++)for(let k=0;k<s.names.length;k++){
   const step=angle(q(poses[f][k]),q(poses[f-1][k]))
   maxStep=Math.max(maxStep,step)
   assert.ok(step<48,'Abrupt joint change '+s.names[k]+' in '+a.id+' to '+b.id)
  }
  joins++
 }
}
assert.deepEqual(before,wave)
console.log('Editing verified', {poses,joins,grounded,maxStepDegrees:+maxStep.toFixed(2),
 mirrorErrorMM:+(1000*maxMirror).toFixed(3),contactErrorMM:+(1000*maxSupport).toFixed(3)})
