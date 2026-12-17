// First-party authored motion controls for the existing SOMA rig.
// Runtime axes are +X forward, +Y left and +Z up. Distances are metres.
import {originalTargets,gaitPresets,validGait} from './original-targets.js'
export {gaitControls,gaitPresets,validGait} from './original-targets.js'
const {sin,cos,PI,hypot,max,min,sqrt}=Math
const plus=(a,b)=>a.map((x,i)=>x+b[i]), minus=(a,b)=>a.map((x,i)=>x-b[i])
const scale=(a,k)=>a.map(x=>x*k), dot=(a,b)=>a.reduce((n,x,i)=>n+x*b[i],0)
const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a]
const unit=a=>scale(a,1/max(1e-9,hypot(...a)))
const quat=(i,r)=>{const q=[0,0,0,cos(r/2)];q[i]=sin(r/2);return q}
const clone=p=>p.map(j=>j.slice())
const frames=(n,fn)=>Array.from({length:n},(_,i)=>fn(i,i/30))
export const editable=[
 ['attention','Lookout',[0,6,12,0,0,12]],
 ['brim','Touch forehead',[0,5,-12,14,-9,92]],
 ['shade','Shade eyes',[1,5,19,-7,18,100]],
 ['load','Carry a crate',[8,13,0,4,0,60]],
 ['knee','Catch breath',[25,32,4,23,2,8]],
 ['reach','Reach up',[0,-3,14,-23,9,100]],
 ['point','Signal ahead',[0,6,12,0,8,100]],
 ['rest','Hands at waist',[4,4,-13,6,-9,55]]
]
export const limits=[[0,30],[-6,42],[-65,65],[-32,38],[-35,35],[0,100]]
export function author(skel,Q,{correctedGaits=false}={}){
 const base=originalTargets(skel,Q), id=skel.index
 const sides=['Left','Right']
 const turn=(a,b)=>{
  const u=unit(a),v=unit(b),d=dot(u,v)
  if(d<-.99999)return [...unit(cross(u,Math.abs(u[0])<.8?[1,0,0]:[0,1,0])),0]
  return Q.norm([...cross(u,v),1+d])
 }
 // Adjust local rotations through world-space constraints. Segment lengths
 // always come from the rig. Reach limits bend the limb instead of scaling it.
 function edit(from){
  const p=clone(from)
  let cache=[]
  function world(i){
   if(cache[i])return cache[i]
   const t=p[i],parent=skel.parents[i]
   if(parent<0)return cache[i]={at:t.slice(0,3),q:t.slice(3)}
   const b=world(parent)
   return cache[i]={at:plus(b.at,Q.rot(b.q,t.slice(0,3))),q:Q.norm(Q.mul(b.q,t.slice(3)))}
  }
  const at=n=>world(id[n]).at,rot=n=>world(id[n]).q
  const set=(n,q)=>{
   const i=id[n],k=skel.parents[i]
   const local=k<0?q:Q.mul(Q.inv(world(k).q),q)
   p[i].splice(3,4,...Q.norm(local))
   cache=[]
  }
  function angle(n,ax,r){set(n,Q.mul(quat(ax,r),rot(n)))}
  function move(x,y,z){p[0][0]+=x;p[0][1]+=y;p[0][2]+=z;cache=[]}
  function limb(a,b,c,to,pole,lock=false){
   const q=rot(c),start=at(a),dir=unit(minus(to,start))
   const upper=hypot(...minus(at(b),start)),lower=hypot(...minus(at(c),at(b)))
   const d=max(Math.abs(upper-lower)+.0001,min(upper+lower-.0001,hypot(...minus(to,start))))
   const along=(d*d+upper*upper-lower*lower)/(2*d)
   const ortho=minus(pole,scale(dir,dot(pole,dir)))
   const normal=unit(hypot(...ortho)>.00001?ortho:cross(dir,[0,1,0]))
   const joint=plus(scale(dir,along),scale(normal,sqrt(max(0,upper*upper-along*along))))
   set(a,Q.mul(turn(minus(at(b),start),joint),rot(a)))
   set(b,Q.mul(turn(minus(at(c),at(b)),minus(scale(dir,d),joint)),rot(b)))
   if(lock)set(c,q)
  }
  function leg(s,goal,turnout=.072){limb(s+'Leg',s+'Shin',s+'Foot',goal,[1,s==='Left'?turnout:-turnout,0],true)}
  function arm(s,goal){limb(s+'Arm',s+'ForeArm',s+'Hand',goal,[-.24,s==='Left'?.62:-.62,-1])}
  function aim(a,b,d){set(a,Q.mul(turn(minus(at(b),at(a)),d),rot(a)))}
  function hand(s,line,inward,bend,pinch){
   const wrist=s+'Hand',k=s==='Left'?1:-1
   const palm=()=>unit(scale(cross(minus(at(wrist+'Middle2'),at(wrist)),minus(at(wrist+'Index2'),at(wrist+'Pinky2'))),k))
   if(line)aim(wrist,wrist+'Middle2',line)
   if(inward){
    const d=unit(minus(at(wrist+'Middle2'),at(wrist)))
    const goal=unit(minus(inward,scale(d,dot(inward,d))))
    const n=palm(),angle=Math.atan2(dot(cross(n,goal),d),dot(n,goal))
    set(wrist,Q.mul([...scale(d,sin(angle/2)),cos(angle/2)],rot(wrist)))
   }
   const normal=palm()
   for(const [i,n] of ['Index','Middle','Ring','Pinky'].entries()){
    const key=wrist+n
    const d=unit(minus(at(key+'End'),at(key+'2')))
    const curl=pinch&&i===0?.23:bend*(.84+.13*i)
    for(let j=2;j<=4;j++){
     const theta=curl*[0,0,.54,1.38,1.93][j]
     aim(key+j,key+(j===4?'End':j+1),plus(scale(d,cos(theta)),scale(normal,sin(theta))))
    }
   }
   if(pinch){
    const thumb=wrist+'Thumb'
    const tip=plus(at(wrist+'Index4'),scale(normal,.03))
    aim(thumb+'1',thumb+'End',minus(tip,at(thumb+'1')))
    aim(thumb+'3',thumb+'End',minus(tip,at(thumb+'3')))
   }
  }
  function stand(s,x,y,height=0){
   set(s+'Foot',restFeet[s])
   leg(s,[x,y,.074+height])
  }
  return {p,at,rot,set,angle,move,leg,arm,stand,hand}
 }
 // Both soles are flat at the start of the low stance. One foot rolls
 // through the standing idle and cannot serve as the neutral ankle.
 const neutral=edit(base.crouch[0])
 const restFeet=Object.fromEntries(sides.map(s=>[s,neutral.rot(s+'Foot')]))
 const both=fn=>sides.forEach((s,i)=>fn(s,i===0?1:-1))
 function settle(p){
  const f=edit(p)
  both((s,k)=>f.stand(s,.020+.05*k,k*(p[0][2]<.88?.18:.12)))
  return f.p
 }
 const clips={
  sb_breath:base.idle.map(settle),sb_glance:base.residents[0].map(settle),
  sb_stretch:base.residents[1].map(settle),sb_shift:base.residents[2].map(settle),
  sb_low:base.crouch.map(settle)
 }
 const forward=base.modeTargets('forward'), strafe=base.modeTargets('strafe'), crouch=base.modeTargets('crouch')
 for(const mode of [forward,strafe,crouch]){
  mode.Idle=mode===crouch?clips.sb_low.slice(0,4):clips.sb_breath.slice(0,4)
  for(const [key,frames] of Object.entries(mode)){
   if(key==='Idle')continue
   for(const p of frames){
    const f=edit(p)
    both(s=>{
     const low=Math.min(f.at(s+'ToeEnd')[2],f.at(s+'ToeBase')[2])
     if(low<.002)f.leg(s,plus(f.at(s+'Foot'),[0,0,.003-low]))
    })
    p.splice(0,p.length,...f.p)
   }
  }
 }
 // New edits always use the same solver, even when a slider crosses its
 // default. Only the eleven stock moving targets have a compatibility path.
 function gait(name,values){
  const preset=gaitPresets.find(p=>p.id===name)
  if(!preset)throw Error('Unknown gait preset')
  const v=values===undefined?preset.defaults:values
  if(!validGait(preset,v))throw Error('Bad gait controls')
  const low=preset.mode==='crouch'
  const lateral=preset.slot==='Left'||preset.slot==='Right'
  return base.gaitWindow(preset,v).map(({seed,drop,support,grip,plant,free,rock})=>{
   const f=edit(seed),swing=support==='Left'?'Right':'Left'
   f.move(0,0,-drop)
   f.set(support+'Foot',restFeet[support])
   f.set(swing+'Foot',Q.mul(quat(1,rock),restFeet[swing]))
   // Test both toe landmarks after rotating the foot. Lift the free ankle
   // only as much as needed for clearance, leaving the contact shoe flat.
   const minimum=.004+.38*(free[2]-.074)
   const toe=()=>min(f.at(swing+'ToeBase')[2],f.at(swing+'ToeEnd')[2])
   free[2]=max(free[2],f.at(swing+'Foot')[2]+minimum-toe())
   const legs=[[support,plant],[swing,free]]
   let settle=0
   for(const [s,goal] of legs){
    const hip=f.at(s+'Leg'),knee=f.at(s+'Shin')
    const reach=hypot(...minus(hip,knee))+hypot(...minus(knee,f.at(s+'Foot')))-.006
    const [x,y,z]=minus(hip,goal)
    settle=max(settle,z-sqrt(max(0,reach*reach-x*x-y*y)))
   }
   // Keep a little bend in the supporting knee at the longest strides.
   f.move(0,0,-settle)
   const turnout=.082+(low ? .088 : 0)+(lateral ? .04 : 0)
   for(const [s,goal] of legs)f.leg(s,goal,turnout)
   // Roll the free shoe with the shin during recovery. Recheck clearance
   // after each heel rise, since lifting the ankle changes knee flexion.
   for(let i=0;i<3;i++){
    const ankle=f.at(swing+'Foot'),leg=unit(minus(ankle,f.at(swing+'Shin')))
    const instep=unit(minus(f.at(swing+'ToeBase'),ankle))
    const excess=Math.acos(max(-1,min(1,dot(leg,instep))))-1.78
    if(excess<=0)break
    f.angle(swing+'Foot',1,excess)
    const floor=toe()
    if(floor<minimum){
     free[2]+=minimum-floor
     f.leg(swing,free,turnout)
    }
   }
   // The fingers gather with speed. Follow the index with the thumb
   // without closing the palm into a rigid fist.
   for(const s of sides){
    const curl=grip+(s===swing ? .052 : 0)+.04*(v[5]/100)
    f.hand(s,null,null,curl,false)
    const key=s+'HandThumb1',base=f.at(key)
    const toward=turn(minus(f.at(s+'HandThumbEnd'),base),minus(f.at(s+'HandIndex3'),base))
    f.set(key,Q.mul(Q.slerp([0,0,0,1],toward,curl*.34),f.rot(key)))
   }
   return f.p
  })
 }
 if(correctedGaits){
  const modes={forward,strafe,crouch}
  for(const p of gaitPresets)modes[p.mode][p.slot]=gait(p.id)
 }
 function seat(t){
  const f=edit(clips.sb_breath[0]),u=sin(PI*t/2)
  f.move(-.018,0,.567-f.p[0][2]+.002*u)
  f.angle('Spine1',1,.082+.012*u)
  f.angle('Neck1',2,.1*u)
  both((s,k)=>{
   f.stand(s,.433+.049*k,.16*k)
   f.arm(s,[.281,.158*k,.621+.009*u])
   f.angle(s+'Hand',1,.31)
  })
  return f.p
 }
 clips.sb_seat=frames(121,(_,t)=>seat(t))
 // Each preset supplies a short, authored four-frame endpoint. The input
 // controls alter the target itself before the neural model ever sees it.
 function custom(name,values){
  const def=editable.find(d=>d[0]===name)
  if(!def)throw Error('Unknown preset')
  const v=values??def[2]
  if(!Array.isArray(v)||v.length!==limits.length||v.some((n,i)=>!Number.isFinite(n)||n<limits[i][0]||n>limits[i][1]))throw Error('Bad controls')
  return frames(4,(i,t)=>{
   const f=edit(clips.sb_breath[i]),rad=PI/180
   const [drop,bow,look,nod,twist,reach]=v
   f.move(-drop*.002,0,.016-drop*.01)
   const u=sin(PI*t/2)
   f.angle('Spine1',1,bow*rad*.45)
   f.angle('Spine2',1,bow*rad*.55)
   f.angle('Chest',2,twist*rad)
   f.angle('Neck1',2,(look-twist)*rad+.016*u)
   f.angle('Head',1,(nod-bow)*rad+.012*u)
   both((s,k)=>{
    f.stand(s,.024+k*.078,k*(.133+.002*drop))
    const r=reach/100,head=f.at('Head'),root=f.at('Hips')
    const chest=f.at('Chest')
    const z=head[2]
    let goal=[.06+.061*r,k*(.221+.022*r),root[2]-.132+.063*r],line=null,inside=null
    const pinch=name==='brim'&&k<0,shade=name==='shade'&&k<0
    if(pinch||shade){
     const up=unit(minus(f.at('HeadEnd'),head))
     const across=unit(minus(f.at('LeftEye'),f.at('RightEye')))
     const fw=unit(cross(across,up))
     const brim=plus(head,scale(up,.117))
     const side=unit(plus(scale(fw,.832),scale(across,-.555)))
     const contact=plus(brim,scale(side,.179))
     const low=.225*(1-r)+.009*u
     goal=pinch?plus(plus(contact,scale(side,.071)),[.012,-.031,-.082-low]):
       plus(plus(brim,scale(fw,.212)),plus(scale(across,-.132),scale(up,-.034-low)))
     line=pinch?plus(scale(side,-.59),[.12,.32,.76]):plus(across,scale(up,.05))
     inside=pinch?plus(scale(side,-1),scale(up,-.26)):scale(up,-1)
    }
    if(name==='load')goal=[chest[0]+.31,.223*k,root[2]+.01+.28*r]
    if(name==='knee')goal=plus(f.at(s+'Shin'),[.014,.027*k,.099+.12*r])
    if(name==='reach'&&k>0)goal=[head[0]+.195,.21,z-.4+.731*r]
    if(name==='point'&&k>0)goal=[chest[0]+.5,.22,root[2]+.075+.389*r]
    if(name==='rest')goal=[root[0]+.13,k*.147,root[2]+.055+.135*r]
    f.arm(s,goal)
    if(name==='load'){line=[.53,0,.22];inside=[0,-k,-.2]}
    if(name==='knee'){line=[.2,0,-1];inside=[-.6,-k,-.08]}
    f.hand(s,line,inside,pinch?.84:shade?.125:name==='load'?.61:name==='point'&&k>0?.11:.41,pinch)
   })
   return f.p
  })
 }
 const style={Idle:forward.Idle}
 for(const [label,speed] of [['Skipping',1.45],['Vogue',1.3],['Injured Torso',.8],['Injured Leg',.85],['Zombie',1.3],['Combat',2.3]]){
  style[label]=frames(4,(i,t)=>{
   const f=edit(clips.sb_breath[i]),x=t*speed,u=i/3
   const skip=label==='Skipping',torso=label==='Injured Torso',limp=label==='Injured Leg',low=label==='Combat'
   const slack=label==='Zombie',crossStep=label==='Vogue'
   f.move(x,(limp?.048:.018)*cos(u*1.3),skip?.023+.056*sin(PI*u*.64):low?-.136:torso?-.057:limp?-.039-.025*u:-.039)
   f.angle('Spine1',1,torso?.4:slack?.225:low?.18:.054)
   f.angle('Chest',2,crossStep?-.24+.18*u:low?.31:limp?-.2:.074)
   if(limp)f.angle('Chest',0,-.19)
   if(slack)f.angle('Neck1',0,.24)
   both((s,k)=>{
    const lifted=k<0
    const stride=(limp?.12:low?.215:crossStep?.21:.168)*k
    const off=lifted?u*(skip?.21:limp?.056:.11):0
    f.stand(s,stride+off,(crossStep?.022:low?.207:.119)*k,lifted?(limp?.023:skip?.25+.068*u:.091*u+.01):skip?.078*sin(u*PI):0)
    const z=f.at('Hips')[2]
    if(torso)f.arm(s,[x+.26,k*.05,z+.15+.025*k])
    else if(slack)f.arm(s,[x+.46,k*.191,z+.41+.06*k])
    else if(low)f.arm(s,[x+.31,k*.225,z+.391+.04*k])
    else if(crossStep&&k>0)f.arm(s,[x+.068,.17,z+.11])
    else f.arm(s,[x+.08-k*(skip?.29:.149)*(1-.46*u),k*.218,z+(skip?.18:.016)-k*.09])
   })
   return f.p
  })
 }
 function arc(name,pace){
  const airborne=name!=='avoidance',high=name==='jump_0_75m'
  return frames(4,(i,t)=>{
   const f=edit(clips.sb_low[i]),dt=t-.05,x=dt*pace
   f.move(x,0,(airborne?(high?1.515:1.252)-4.905*dt*dt:.659)-f.p[0][2])
   f.angle('Spine1',1,airborne?.07:.33)
   f.angle('Head',1,airborne?.06:.12)
   both((s,k)=>{
    if(airborne){
     // Lift the ankles before the approaching toe reaches the obstacle.
     // The model interpolates into the target over several approach frames.
     f.stand(s,x+.094+.132*k,k*.165,(high?1.165:.908)+.056*k-4.905*dt*dt)
     f.angle(s+'Foot',1,-.115)
     f.arm(s,[x+.16-.205*k,k*.315,f.p[0][2]+.131-.093*k])
    }else{
     f.stand(s,.132+k*.125+(k<0?t*pace*.9:0),k*.165,k<0?.039:0)
     f.arm(s,[x+.28-k*.101,k*.225,.777+.012*k])
    }
   })
   return f.p
  })
 }
 return {modes:{forward,strafe,crouch,style},clips,custom,arc,gait}
}
