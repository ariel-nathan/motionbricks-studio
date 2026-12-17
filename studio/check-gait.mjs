// Run with node studio/check-gait.mjs. Only the rest skeleton is read.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {Q} from '../web/src/motionbricks.js'
import {blendPose,fkPositions} from '../playground/src/kin.js'
import {author,gaitPresets,gaitControls,validGait} from './author.mjs'

const skel=JSON.parse(readFileSync(new URL('../playground/data/soma_skeleton.json',import.meta.url),'utf8'))
const index=skel.index=Object.fromEntries(skel.names.map((name,i)=>[name,i]))
const stock=author(skel,Q),updated=author(skel,Q,{correctedGaits:true})
assert.equal(gaitPresets.length,11)
assert.equal(new Set(gaitPresets.map(p=>p.id)).size,11)
assert.deepEqual(gaitPresets.map(p=>p.mode+'.'+p.slot),['forward','strafe','crouch'].flatMap(mode=>
 Object.keys(stock.modes[mode]).filter(slot=>slot!=='Idle').map(slot=>mode+'.'+slot)))
// These are the bytes of the original 11 moving targets in the binary
// float layout. The editor must never change them as a side effect.
const stockBytes=()=>{
 const frames=gaitPresets.map(p=>stock.modes[p.mode][p.slot])
 return createHash('sha256').update(Buffer.from(Float32Array.from(frames.flat(Infinity)).buffer)).digest('hex')
}
const original='9ba3a22f6f5c99b12bba7e81ed2cafc4730e0e1cea5cb634e47876f7380336ee'
assert.equal(stockBytes(),original)
for(const mode of ['forward','strafe','crouch'])assert.deepEqual(updated.modes[mode].Idle,stock.modes[mode].Idle)
assert.deepEqual(updated.modes.style,stock.modes.style)
assert.deepEqual(updated.clips,stock.clips)
for(const name of ['jump_0_5m','jump_0_75m','avoidance']){
 for(const pace of [2.3,4.5])assert.deepEqual(updated.arc(name,pace),stock.arc(name,pace))
}
assert.equal(validGait('unknown',gaitPresets[0].defaults),false)
assert.throws(()=>stock.gait('unknown'),/Unknown gait/)

const {acos,abs,hypot,max,min,PI}=Math
const sub=(a,b)=>a.map((x,i)=>x-b[i])
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0)
const distance=(a,b)=>hypot(...sub(a,b))
const angle=(a,b)=>acos(max(-1,min(1,dot(a,b)/hypot(...a)/hypot(...b))))*180/PI
const positions=pose=>fkPositions(skel,pose)
function pointToThigh(point,hip,knee){
 const axis=sub(knee,hip),delta=sub(point,hip)
 const t=max(0,min(1,dot(axis,delta)/dot(axis,axis)))
 return hypot(...delta.map((x,i)=>x-axis[i]*t))
}
function change(a,b){
 let largest=0
 for(let i=0;i<a.length;i++){
  const first=positions(a[i]),second=positions(b[i])
  for(let j=0;j<first.length;j++)largest=max(largest,distance(first[j],second[j]))
 }
 return largest
}
let windows=0,slip=0,between=0,toeFloor=Infinity,peak=0
function checkWindow(preset,values){
 const poses=stock.gait(preset.id,values)
 const label=preset.id+' ['+values.join(',')+']'
 const support=preset.slot==='Right'?'Right':'Left'
 const planted=['Foot','ToeBase','ToeEnd'].map(n=>index[support+n])
 const start=positions(poses[0]),end=positions(poses.at(-1))
 const lateral=['Left','Right'].includes(preset.slot)
 const sign=['Right','Backward'].includes(preset.slot)?-1:1
 assert.ok(sign*sub(end[0],start[0])[lateral?1:0]>.14,label+' wrong direction')
 assert.equal(poses.length,4)
 assert.equal(poses[0].length,skel.names.length)
 windows++
 for(let i=0;i<poses.length;i++){
  const pose=poses[i],prev=poses[i-1]||pose,world=positions(pose)
  const mid=i?positions(blendPose(prev,pose,.5)):world
  for(const j of planted){
   slip=max(slip,distance(start[j],world[j]))
   between=max(between,distance(start[j],mid[j]))
  }
  assert.ok(world[index.LeftFoot][1]-world[index.RightFoot][1]>.11,label+' crossed feet')
  assert.ok(world[index.LeftShin][1]-world[index.RightShin][1]>.18,label+' crossed knees')
  for(let j=0;j<pose.length;j++){
   const a=pose[j]
   assert.ok(a.length===7&&a.every(Number.isFinite)&&abs(hypot(...a.slice(3))-1)<1e-5,label+' transform')
   if(j)assert.ok(a.slice(0,3).every((n,k)=>n===skel.reference[j][k]),label+' changed a bone')
   const q=Q.mul(Q.inv(prev[j].slice(3)),a.slice(3))
   peak=max(peak,2*acos(min(1,abs(q[3])))*180/PI)
  }
  for(const s of ['Left','Right']){
   const at=n=>world[index[s+n]]
   const hip=at('Leg'),knee=at('Shin'),ankle=at('Foot'),shin=sub(ankle,knee)
   const bend=angle(sub(knee,hip),shin),shoe=angle(shin,sub(at('ToeBase'),ankle))
   assert.ok(bend>15&&bend<136&&shoe>40&&shoe<119,label+' knee or ankle angle')
   assert.ok(ankle[2]>.0739&&min(at('ToeBase')[2],at('ToeEnd')[2])>.00399,label+' foot below floor')
   toeFloor=min(toeFloor,mid[index[s+'ToeBase']][2],mid[index[s+'ToeEnd']][2])
   for(const joint of ['2','3','4','End']){
    assert.ok(distance(at('HandThumbEnd'),at('HandIndex'+joint))>.020,label+' thumb crosses index')
   }
   for(const digit of ['Thumb','Index','Middle','Ring','Pinky']){
    assert.ok(pointToThigh(at('Hand'+digit+'End'),hip,knee)>.084,label+' fingers intersect thigh')
   }
  }
 }
}
const corners=Array.from({length:2**gaitControls.length},(_,mask)=>
 gaitControls.map(({min,max},j)=>(mask>>j)&1?max:min))
for(const preset of gaitPresets){
 const {id,mode,slot,defaults}=preset
 assert.ok(validGait(id,defaults)&&validGait(preset,defaults))
 const originalWindow=stock.gait(id)
 assert.deepEqual(originalWindow,updated.modes[mode][slot])
 assert.deepEqual(originalWindow,stock.gait(id,defaults))
 for(const invalid of [[],null,{},defaults.slice(1),[...defaults,0],Array(defaults.length)]){
  assert.equal(validGait(id,invalid),false)
  assert.throws(()=>stock.gait(id,invalid),/Bad gait/)
 }
 for(const [i,control] of gaitControls.entries()){
  const value=n=>defaults.map((x,j)=>j===i?n:x)
  const variant=n=>stock.gait(id,value(n))
  for(const bad of [NaN,Infinity,'1',control.max+1,control.min-1,control.min+.5]){
   assert.equal(validGait(id,value(bad)),false)
   assert.throws(()=>variant(bad),/Bad gait/)
  }
  assert.ok(change(variant(control.min),variant(control.max))>.025,id+' inactive '+control.label)
  for(const n of [defaults[i]-1,defaults[i]+1]){
   if(n>=control.min&&n<=control.max)assert.ok(change(originalWindow,variant(n))<.025,id+' discontinuous '+control.label)
  }
 }
 checkWindow(preset,defaults)
 for(const values of corners)checkWindow(preset,values)
}
assert.equal(stockBytes(),original)
assert.ok(slip<1e-6&&between<.010&&toeFloor>0,'Foot contact failed')
assert.ok(peak<26,'Abrupt joint rotation')
console.log(gaitPresets.length+' gait slots checked over '+windows+' four-frame windows. Original target bytes unchanged.')
console.log('Maximum support drift '+(slip*1000).toFixed(5)+' mm on keys, '+(between*1000).toFixed(2)+' mm at midpoints. Lowest intermediate toe '+(toeFloor*1000).toFixed(2)+' mm. Peak joint step '+peak.toFixed(2)+' degrees.')
