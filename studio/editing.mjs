// Shared editor math. A pose is an array of [x,y,z,qx,qy,qz,qw] local
// transforms. Only the root translates. All frame numbers refer to 30 Hz.
import {Q} from '../web/src/motionbricks.js'

const fps=30, maxFrames=601
const origin=[0,0,0], identity=[0,0,0,1]
const copy=p=>p.map(t=>t.slice())
const rot=t=>t.slice(3)
const xyz=t=>t.slice(0,3)
const scale=(v,k)=>v.map(x=>x*k)
const add=(v,u)=>v.map((x,i)=>x+u[i])
const diff=(v,u)=>v.map((x,i)=>x-u[i])
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2]+a[3]*b[3]
function check(ok,message){if(!ok)throw new Error(message)}
function range(n,lo,hi,label){
 check(Number.isFinite(n)&&n>=lo&&n<=hi,label+' must be between '+lo+' and '+hi)
 return n
}
function index(n,last,label){
 check(Number.isInteger(n)&&n>=0&&n<=last,label+' must be a whole frame from 0 to '+last)
 return n
}
function sourceLength(clip){
 check(Array.isArray(clip?.frames)&&clip.frames.length>=1&&clip.frames.length<=maxFrames,'A clip needs 1–601 frames')
 check(clip.loop===undefined||typeof clip.loop==='boolean','Clip loop must be a boolean')
 return clip.frames.length
}
function validate(skel,frames,from,to){
 for(let f=from;f<=to;f++){
  const pose=frames[f]
  check(Array.isArray(pose)&&pose.length===skel.names.length,'Wrong joint count at frame '+f)
  for(let i=0;i<pose.length;i++){
   const t=pose[i]
   if(!Array.isArray(t)||t.length!==7||!t.every(Number.isFinite)||
      !(Math.abs(Math.hypot(t[3],t[4],t[5],t[6])-1)<.001))
    throw new Error('Invalid transform or non-unit rotation for '+skel.names[i]+' at frame '+f)
   const rest=skel.reference[i]
   if(i===0)validateRoot(t,f)
   else if(!(Math.abs(t[0]-rest[0])<.0001&&Math.abs(t[1]-rest[1])<.0001&&Math.abs(t[2]-rest[2])<.0001))
    throw new Error('Unexpected translation of '+skel.names[i]+' at frame '+f)
  }
 }
}

function validateRoot(t,f){
 check(Math.max(Math.abs(t[0]),Math.abs(t[1]),Math.abs(t[2]))<=100,'Root exceeds 100 metres at frame '+f)
}

// An explicit duration wins over speed. An N-frame clip spans N-1 intervals.
export function framesCount(clip,{speed=1,duration,loop=clip?.loop??false}={}){
 const last=sourceLength(clip)-1
 range(speed,.25,3,'Speed')
 check(typeof loop==='boolean','Loop must be a boolean')
 const minSteps=last===0?0:loop?2:1
 const n=duration===undefined?Math.max(minSteps,Math.round(last/speed)):Math.round(range(duration,.1,20,'Duration')*fps)
 check(n<maxFrames,'This speed makes the clip longer than 20 seconds')
 return n+1
}

// Match opposite joints in the bind pose, then reflect their motion about
// the runtime XZ plane. Swapping raw rotations flips the local bone axes.
const reflect=([x,y,z,w])=>[-x,y,-z,w]
function mirrorMap({names,parents,reference}){
 const bind=[]
 for(const [i,t] of reference.entries()){
  const parent=i?bind[parents[i]]:[.5,.5,.5,.5] // Y-up facing +Z to Z-up facing +X
  bind.push(Q.norm(Q.mul(parent,rot(t))))
 }
 const opposite=names.map(n=>names.indexOf(n.replace(/^(Left|Right)/,s=>s==='Left'?'Right':'Left')))
 const basis=opposite.map((j,i)=>{
  check(j>=0&&parents[j]===(i?opposite[parents[i]]:-1),'Missing matching joint for '+names[i])
  return Q.mul(Q.inv(reflect(bind[j])),bind[i])
 })
 return opposite.map((source,i)=>({source,basis:basis[i],parent:i?Q.inv(basis[parents[i]]):identity}))
}

function samePose(a,b){
 return a.every((t,i)=>t.slice(0,3).every((x,k)=>Math.abs(x-b[i][k])<1e-6)&&Q.angle(rot(t),rot(b[i]))<1e-5)
}

// A gesture starts at its neutral pose. A cycle has no privileged first
// frame, so scale it about its mean posture excluding the repeated end.
function center(frames,cyclic){
 if(!cyclic||frames.length===1)return frames[0]
 const count=frames.length-1
 return frames[0].map((t,i)=>{
  const sum=[0,0,0,0,0,0,0],q=rot(t)
  for(let f=0;f<count;f++){
   const p=frames[f][i],sign=dot(q,rot(p))<0?-1:1
   for(let k=0;k<7;k++)sum[k]+=k<3?p[k]:p[k]*sign
  }
  return [...scale(xyz(sum),1/count),...Q.norm(rot(sum))]
 })
}
function sample(skel,frames,time,neutral,strength,fit){
 const at=Math.floor(time),u=time-at,a=frames[at],b=frames[at+1]
 if(!neutral&&!u)return copy(a)
 const pose=skel.names.map((name,j)=>{
  const p=xyz(j?skel.reference[j]:a[j])
  let q=rot(a[j])
  if(u>0){
   q=Q.slerp(q,rot(b[j]),u)
   if(!j)for(let k=0;k<3;k++)p[k]+=(b[j][k]-p[k])*u
  }
  if(neutral){
   const base=rot(neutral[j])
   // Near a half turn the shortest arc can change direction. Ease the
   // scaling out locally there instead of producing a visible wrist pop.
   const t=Math.min(1,Math.abs(dot(base,q))*5)
   // Extrapolate stance in task space below. Extrapolating the local
   // rotations as well can reverse the direction of the knees.
   const gain=fit&&/^(Left|Right)(Leg|Shin|Foot|Toe)/.test(name)?Math.min(1,strength):strength
   q=gain===0?base:Q.slerp(base,q,1+(gain-1)*t*t*(3-2*t))
   if(!j)for(let k=0;k<3;k++)p[k]=neutral[j][k]+(p[k]-neutral[j][k])*strength
  }
  return [...p,...Q.norm(q)]
 })
 fit?.(pose,time)
 return pose
}
function mirrored(skel,pose,swap){
 return swap.map(({source,parent,basis},i)=>{
  const p=xyz(i?skel.reference[i]:pose[source])
  if(!i)p[1]=-p[1]
  const q=Q.mul(parent,Q.mul(reflect(rot(pose[source])),basis))
  return [...p,...Q.norm(q)]
 })
}

// Support estimates use a sole under the heel, ball and toe. Contact
// heights come from the source, so neither a raised floor nor deliberate
// lift is remapped to world zero. Apply offsets only after this pass.
function legSupport(skel){
 const {names,reference}=skel
 const legs=[]
 for(const side of ['Left','Right']){
  const [thigh,shin,foot,ball,toe]=['Leg','Shin','Foot','ToeBase','ToeEnd'].map(p=>names.indexOf(side+p))
  if([thigh,shin,foot,ball,toe].some(i=>i<0))return []
  const rest=[0,thigh,shin,foot].reduce((q,i)=>Q.norm(Q.mul(q,rot(reference[i]))),[.5,.5,.5,.5])
  const heel=Q.rot(Q.inv(rest),[-.047,0,-.074])
  legs.push({thigh,shin,foot,ball,toe,heel})
 }
 return legs
}
function legData(leg,p){
 const {thigh,shin,foot,ball,toe,heel}=leg
 const q=rot(p[0]),hip=add(xyz(p[0]),Q.rot(q,xyz(p[thigh])))
 const a=Q.mul(q,rot(p[thigh])),knee=add(hip,Q.rot(a,xyz(p[shin])))
 const b=Q.mul(a,rot(p[shin])),ankle=add(knee,Q.rot(b,xyz(p[foot])))
 const c=Q.mul(b,rot(p[foot])),joint=add(ankle,Q.rot(c,xyz(p[ball])))
 const d=Q.mul(c,rot(p[ball])),end=add(joint,Q.rot(d,xyz(p[toe])))
 const height=Math.min(ankle[2]+Q.rot(c,heel)[2],joint[2]-.024,end[2]-.005)
 return {hip,knee,ankle,a,b,c,height}
}

// A two-link solve preserves bone lengths and the foot's world rotation.
const dot3=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
const unit3=v=>scale(v,1/Math.max(1e-8,Math.hypot(...v)))
function turn(a,b){
 const [x,y,z]=unit3(a),[u,v,w]=unit3(b)
 return Q.norm([y*w-z*v,z*u-x*w,x*v-y*u,1+x*u+y*v+z*w])
}
function place(leg,p,d,goal){
 const {thigh,shin,foot}=leg,{hip,knee,ankle,a,b,c}=d
 const upper=diff(knee,hip),lower=diff(ankle,knee)
 const l1=Math.hypot(...upper),l2=Math.hypot(...lower)
 const target=diff(goal,hip),dir=unit3(target),r=Math.min(l1+l2-.0001,Math.max(Math.abs(l1-l2)+.0001,Math.hypot(...target)))
 const along=(l1*l1-l2*l2+r*r)/(2*r)
 const ref=unit3(diff(ankle,hip))
 // Transfer the existing bend direction to the new hip-to-ankle axis.
 const bend=diff(upper,scale(ref,dot3(upper,ref)))
 const pole=unit3(diff(bend,scale(dir,dot3(bend,dir))))
 const next=add(scale(dir,along),scale(pole,Math.sqrt(Math.max(0,l1*l1-along*along))))
 const u=Q.mul(turn(upper,next),a)
 const v=Q.mul(turn(lower,diff(scale(dir,r),next)),b)
 p[thigh].splice(3,4,...Q.norm(Q.mul(Q.inv(rot(p[0])),u)))
 p[shin].splice(3,4,...Q.norm(Q.mul(Q.inv(u),v)))
 p[foot].splice(3,4,...Q.norm(Q.mul(Q.inv(v),c)))
}

function fitFeet(legs,p,goals,strength){
 const current=legs.map(l=>legData(l,p))
 const extra=Math.max(0,strength-1)
 const targets=current.map((d,j)=>{
  const goal=goals[j],h=goal[2]
  goal[2]+=d.ankle[2]-d.height
  const [dx,dy,dz]=diff(goal,d.hip)
  const reach=Math.hypot(...diff(d.knee,d.hip))+Math.hypot(...diff(d.ankle,d.knee))
  const maxShift=dz+Math.sqrt(Math.max(0,(reach-.0001)**2-dx*dx-dy*dy))
  return {h,goal,maxShift,shift:h-d.height}
 })
 // Bias the pelvis toward the supporting foot, with a smooth change of
 // support through double stance. Leave a small bend in both knees.
 const [a,b]=targets,w=1/(1+Math.exp(20*(a.h-b.h)))
 const wanted=(w*a.shift+(1-w)*b.shift)/(1+2*extra)
 const k=.007*Math.min(1,Math.abs(1-strength)*4)
 const softMin=(a,b)=>Math.min(a,b)-(k?k*Math.log1p(Math.exp(-Math.abs(a-b)/k)):0)
 const z=softMin(wanted,softMin(a.maxShift,b.maxShift))
 if(Math.abs(z)>.3)return
 p[0][2]+=z
 current.forEach((d,j)=>{
  for(const point of [d.hip,d.knee,d.ankle])point[2]+=z
  place(legs[j],p,d,targets[j].goal)
 })
}

// Scaling angles alone can make a weight-bearing foot sink or float.
// Fit the feet to their scaled trajectories relative to the moving root.
// Leave acrobatics and non-standing material to the ordinary joint editor.
function supportFit(skel,src,strength,cyclic){
 const legs=legSupport(skel)
 if(legs.length!==2||src.length<2)return
 const data=src.map(p=>legs.map(l=>legData(l,p)))
 if(data.some(pair=>pair.some(d=>d.hip[2]-d.ankle[2]<.08)))return
 const offsets=data.map((pair,i)=>pair.map(d=>diff(d.ankle,xyz(src[i][0]))))
 if(offsets.every(pair=>pair.every((v,j)=>Math.hypot(...diff(v,offsets[0][j]))<1e-6)))return
 const anchor=legs.map((_,j)=>{
  const count=cyclic?src.length-1:1
  let mean=origin
  for(let i=0;i<count;i++)mean=add(mean,offsets[i][j])
  return scale(mean,1/count)
 })
 const floor=legs.map((_,i)=>cyclic?Math.min(...data.map(d=>d[i].height)):data[0][i].height)
 // Ease foot travel into a limit as strength increases beyond the original
 // stride. Unbounded extrapolation can push a knee through full extension.
 const extra=Math.max(0,strength-1),gain=Math.min(1,strength)+extra/(1+12*extra)
 return (p,t)=>{
  const f=Math.floor(t),u=t-f,next=Math.min(f+1,src.length-1)
  if((!cyclic&&(!t||!strength))||(!u&&strength===1))return
  const goals=legs.map((_,j)=>{
   const left=offsets[f][j],right=offsets[next][j]
   const offset=add(left,scale(diff(right,left),u))
   const goal=add(xyz(p[0]),add(anchor[j],scale(diff(offset,anchor[j]),gain)))
   const a=data[f][j].height,b=data[next][j].height
   goal[2]=floor[j]+gain*(a-floor[j]+u*(b-a))
   return goal
  })
  fitFeet(legs,p,goals,strength)
 }
}

// A curve in metres or in the tangent space of a joint. Quaternion
// logarithms follow the short arc. This keeps +179° to -179° a 2° move.
function delta(a,b){
 if(a.length===3)return diff(b,a)
 const q=Q.mul(Q.inv(a),b),r=xyz(q),n=Math.hypot(...r)
 return n?scale(r,(q[3]<0?-1:1)*Math.atan2(n,Math.abs(q[3]))/n):origin
}
function advance(a,v){
 if(a.length===3)return add(a,v)
 const n=Math.hypot(...v)
 return n?Q.mul(a,[...scale(v,Math.sin(n)/n),Math.cos(n)]):a
}
function bezier(a,b,c,d,u){
 if(a.length===3){
  const v=1-u
  return a.map((x,i)=>x*v**3+3*b[i]*v*v*u+3*c[i]*v*u*u+d[i]*u**3)
 }
 const ab=Q.slerp(a,b,u),bc=Q.slerp(b,c,u),cd=Q.slerp(c,d,u)
 return Q.slerp(Q.slerp(ab,bc,u),Q.slerp(bc,cd,u),u)
}
function interpolate(a,b,incoming,outgoing,width){
 // A stationary end and a change of direction both ease to a stop.
 const b1=advance(a,scale(incoming,width/3)),b2=advance(b,scale(outgoing,-width/3))
 return u=>bezier(a,b1,b2,b,u)
}

function rotation({x=0,y=0,z=0}){
 const angle=n=>range(n,-180,180,'Rotation in degrees')*Math.PI/180
 return Q.mul(Q.mul(Q.fromAxisAngle([1,0,0],angle(x)),Q.fromAxisAngle([0,1,0],angle(y))),Q.fromAxisAngle([0,0,1],angle(z)))
}

// Missing channels interpolate independently. An empty key resets all
// edited channels. Outside a nonlooping track hold its nearest value.
function tracks(skel,keys,last,loop){
 check(Array.isArray(keys)&&keys.length<=128,'Use up to 128 keyframes')
 const channels=new Map(),resets=[],times=new Set()
 function put(i,frame,value){
  if(!channels.has(i))channels.set(i,new Map())
  const values=channels.get(i)
  if(values.has(frame)){
   check(Math.hypot(...delta(values.get(frame),value))<1e-7,
    'Conflicting keys for '+(skel.names[i]||'root')+' at frame '+frame+(loop&&frame===0?' (loop start and end coincide)':''))
  }else values.set(frame,value)
 }
 for(const key of keys){
  check(key&&typeof key==='object'&&!Array.isArray(key),'Expected a keyframe object')
  check(Object.keys(key).every(k=>['frame','rotations','root'].includes(k)),'Use frame, rotations or root in a keyframe')
  const {frame,rotations=[],root}=key
  index(frame,last,'Keyframe')
  check(!times.has(frame),'Combine all edits for frame '+frame+' in one key')
  times.add(frame)
  const f=loop&&frame===last?0:frame
  check(Array.isArray(rotations)&&rotations.length<=skel.names.length,'Use at most one rotation per joint per frame')
  if(!rotations.length&&root===undefined)resets.push(f)
  if(root!==undefined){
   check(Array.isArray(root)&&root.length===3,'Root needs three offsets in metres')
   for(const v of root)range(v,-2,2,'Root offset')
   put(-1,f,root)
  }
  const seen=new Set()
  for(const r of rotations){
   const i=skel.names.indexOf(r?.joint)
   check(i>=0,'Unknown joint '+(r?.joint??''))
   check(Object.keys(r).every(k=>['joint','x','y','z'].includes(k))&&[r.x,r.y,r.z].some(v=>v!==undefined),'Specify x, y or z degrees for '+r.joint)
   check(!seen.has(i),'Duplicate rotation for '+r.joint)
   seen.add(i)
   put(i,f,rotation(r))
  }
 }
 for(const i of channels.keys())for(const frame of resets)put(i,frame,i===-1?origin:identity)
 return channels
}

function sampleTrack(last,keys,loop,visit,start=0,stop=last){
 const knots=[...keys].sort(([a],[b])=>a-b).map(([t,v])=>({t,v}))
 const n=knots.length
 for(let k=0;k<n;k++){
  const {v,t}=knots[k]
  const prev=knots[k-1]??knots[n-1],next=knots[k+1]??knots[0]
  let slope=origin
  if(n>1&&(loop||(k>0&&k<n-1))){
   const inTime=t-prev.t+(k===0?last:0),outTime=next.t-t+(k===n-1?last:0)
   const a=scale(delta(prev.v,v),1/inTime),b=scale(delta(v,next.v),1/outTime)
   // A harmonic mean avoids overshooting when sample spacing is uneven.
   slope=a.map((x,d)=>x*b[d]>0?2*x*b[d]/(x+b[d]):0)
  }
  knots[k].slope=slope
 }
 if(n>1&&loop){
  knots.unshift({...knots.at(-1),t:knots.at(-1).t-last})
  knots.push({...knots[1],t:knots[1].t+last})
 }
 for(let k=0;k<knots.length;k++){
  const a=knots[k],b=knots[k+1]
  const first=k===0?start:Math.max(start,a.t),end=b?Math.min(b.t-1,stop):stop
  if(first>end)continue
  const sample=b&&interpolate(a.v,b.v,a.slope,b.slope,b.t-a.t)
  for(let f=first;f<=end;f++){
   const v=(!b||f<=a.t)?a.v:sample((f-a.t)/(b.t-a.t))
   visit(f,v)
  }
 }
}

// Invert Rx Ry Rz. At a singularity fold Z into X. Keep exact authored
// angles on the keys themselves, where the user may prefer another branch.
function euler([x,y,z,w]){
 const sy=Math.max(-1,Math.min(1,2*(x*z+y*w))),rad=180/Math.PI
 const atPole=Math.abs(sy)>1-1e-12
 return {
  x:rad*(atPole?Math.atan2(2*(x*w+y*z),1-2*(x*x+z*z)):Math.atan2(2*(x*w-y*z),1-2*(x*x+y*y))),
  y:rad*Math.asin(sy),
  z:atPole?0:rad*Math.atan2(2*(z*w-x*y),1-2*(y*y+z*z))
 }
}

// Sample offsets on the output timeline without editing the source or
// re-baking the clip. This is also what the keyframe inspector displays.
export function offsetsAt(skel,clip,keys,frame){
 const last=sourceLength(clip)-1
 index(frame,last,'Offset frame')
 const channels=tracks(skel,keys,last,clip.loop)
 const time=clip.loop&&frame===last?0:frame
 const exact=keys.find(k=>k.frame===frame)??keys.find(k=>clip.loop&&time===0&&(k.frame===0||k.frame===last))
 const result={rotations:[],root:origin.slice()}
 for(const [i,values] of channels){
  sampleTrack(last,values,clip.loop,(_,v)=>{
   if(i===-1)result.root=v.slice()
   else{
    const joint=skel.names[i]
    const {x=0,y=0,z=0}=exact?.rotations?.find(r=>r.joint===joint)??euler(v)
    result.rotations.push({joint,x,y,z})
   }
  },time,time)
 }
 return result
}

// Keep each authored trim intact. Add a small cubic bridge with endpoint
// velocities from adjacent frames. Bound the handles for long transitions,
// so a fast incoming joint cannot throw the rest of the body off course.
function bridge(skel,frames,b,after,steps){
 if(steps<=1)return
 const a=frames.at(-1),before=frames.at(-2)
 function curve(u,v,p,q){
  const d=delta(u,v)
  const handle=x=>{
   const n=Math.hypot(...x)
   if(!n)return origin
   const max=Math.min(.4,Math.hypot(...d)*.35+.04)
   return scale(x,Math.min(1,3*max/(n*steps)))
  }
  return interpolate(u,v,p?handle(delta(p,u)):origin,q?handle(delta(v,q)):origin,steps)
 }
 const root=curve(xyz(a[0]),xyz(b[0]),before&&xyz(before[0]),after&&xyz(after[0]))
 const joints=a.map((t,i)=>curve(rot(t),rot(b[i]),before&&rot(before[i]),after&&rot(after[i])))
 const legs=legSupport(skel)
 // When two grounded poses change support, land the incoming foot before
 // the other one leaves. A high foot needs more time to settle than a low
 // one. Retain the source's flight when either endpoint is airborne.
 const supports=[a,b].map(p=>legs.map(leg=>legData(leg,p).height))
 const grounded=legs.length&&supports.every(pair=>Math.abs(Math.min(...pair))<.005)
 const shared=legs.some((_,i)=>supports.every(pair=>pair[i]<.005))
 const [landing,lift]=supports.map(pair=>Math.sqrt(Math.max(.01,...pair)))
 const transfer=Math.max(.33,Math.min(.67,landing/(landing+lift)))
 const targets=legs.map(leg=>{
  const point=p=>{
   const {hip,ankle,height}=legData(leg,p)
   if(hip[2]-ankle[2]<.08)return null
   return [ankle[0],ankle[1],height]
  }
  const x=point(a),y=point(b)
  if(!x||!y)return null
  const next=curve(x,y,before&&point(before),after&&point(after))
  return u=>{
   const v=next(u)
   v[2]=Math.max(v[2],Math.min(x[2],y[2]))
   if(grounded&&(!shared||Math.max(x[2],y[2])<.005)){
    const t=u<transfer?1-u/transfer:(u-transfer)/(1-transfer)
    const height=(u<transfer?x[2]:y[2])*t*t*(3-2*t)
    v[2]=Math.min(v[2],height)
   }
   return v
  }
 })
 for(let f=1;f<steps;f++){
  const u=f/steps
  const p=joints.map((q,i)=>[...(i?xyz(a[i]):root(u)),...Q.norm(q(u))])
  if(targets.length===2&&targets.every(Boolean))fitFeet(legs,p,targets.map(target=>target(u)),1)
  validateRoot(p[0],frames.length)
  frames.push(p)
 }
}

export function editClip(skel,clip,opts={}){
 const last=framesCount(clip,opts)-1,src=clip.frames
 const {strength=1,mirror=false,loop=clip.loop??false,keyframes=[]}=opts
 range(strength,0,1.5,'Strength')
 check(typeof mirror==='boolean','Mirror must be a boolean')
 const channels=tracks(skel,keyframes,last,loop)
 validate(skel,src,0,src.length-1)
 const closed=samePose(src[0],src.at(-1))
 const swap=mirror?mirrorMap(skel):null
 const neutral=strength===1?null:center(src,closed)
 // When a take is made cyclic, keep its full motion and reserve a short
 // return inside its requested running time. Never erase the final pose.
 const returnSteps=loop&&!closed&&last>1?Math.min(9,Math.ceil(last*.25)):0
 const end=last-returnSteps,frames=[]
 const resampling=end>0&&(src.length-1)%end!==0
 const fit=strength!==1||resampling?supportFit(skel,src,strength,closed):null
 for(let f=0;f<=end;f++){
  const time=end?f*(src.length-1)/end:0
  const pose=sample(skel,src,time,neutral,strength,fit)
  frames.push(swap?mirrored(skel,pose,swap):pose)
 }
 if(returnSteps){
  bridge(skel,frames,frames[0],frames[1],returnSteps)
  frames.push(copy(frames[0]))
 }
 for(const [i,keys] of channels)sampleTrack(last,keys,loop,(f,v)=>{
  const p=frames[f]
  if(i===-1)for(let d=0;d<3;d++)p[0][d]+=v[d]
  else p[i].splice(3,4,...Q.norm(Q.mul(rot(p[i]),v)))
 })
 if(loop&&last)frames[last]=copy(frames[0])
 for(let f=0;f<=last;f++)validateRoot(frames[f][0],f)
 return {frames,loop}
}

export function poseClip(skel,clip,{frame=0,rotations,root}={}){
 index(frame,sourceLength(clip)-1,'Pose frame')
 return editClip(skel,{frames:[clip.frames[frame]]},{keyframes:[{frame:0,rotations,root}]})
}

export function composeClips(skel,segments,{loop=false}={}){
 check(typeof loop==='boolean','Loop must be a boolean')
 check(Array.isArray(segments)&&segments.length>=1&&segments.length<=32,'Choose 1–32 segments')
 const frames=[]
 function join(segment,wrap){
  check(segment&&typeof segment==='object','Expected a motion segment')
  const {clip,transition=.3}=segment,last=sourceLength(clip)-1
  const from=index(segment.from===undefined?0:segment.from,last,'First frame')
  const to=index(segment.to===undefined?last:segment.to,last,'Final frame')
  check(to>=from,'The final frame must follow the first frame')
  const steps=Math.max(1,Math.round(fps*range(transition,0,2,'Transition')))
  const src=clip.frames
  validate(skel,src,from,to)
  let start=from
  if(frames.length){
   if(segment.transition===undefined&&samePose(frames.at(-1),src[from]))start++
   else{
    check(frames.length+steps<=maxFrames,'Composition exceeds 20 seconds')
    bridge(skel,frames,src[from],to>from?src[from+1]:null,steps)
   }
  }
  const stop=wrap?from:to
  check(frames.length+stop-start+1<=maxFrames,'Composition exceeds 20 seconds')
  for(let f=start;f<=stop;f++)frames.push(copy(src[f]))
 }
 for(const segment of segments)join(segment,false)
 if(loop&&frames.length>1){
  join(segments[0],true)
  frames[frames.length-1]=copy(frames[0])
 }
 return {frames,loop}
}
