// Procedural locomotion constraints. Inputs are the rig's rest transforms
// and hand-authored gait parameters. No animation files or sampled poses.
const {sin,cos,acos,atan2,min,max,hypot,PI}=Math
const TAU=2*PI
const axis=(x,y,z,t)=>[x*sin(t/2),y*sin(t/2),z*sin(t/2),cos(t/2)]
const roll=a=>axis(1,0,0,a),pitch=a=>axis(0,1,0,a),yaw=a=>axis(0,0,1,a)
const clamp=x=>max(-1,min(1,x))
const smooth=x=>{const u=max(0,min(x,1));return u*u*(3-2*u)}
const speeds={forward:{Walk:2.3,Jog:3,Run:4.5},strafe:3,crouch:2.5}
const slotsByDirection=['Forward','Backward','Left','Right']
const defaults=Object.freeze([100,100,0,0,0,100])
export const gaitControls=Object.freeze([
 ['Pace','%',70,120],['Foot lift','%',65,135],['Stance','cm',-3,6],
 ['Hip drop','cm',0,12],['Body lean','°',-4,14],['Arm swing','%',55,145]
].map(([label,unit,min,max])=>Object.freeze({label,unit,min,max,step:1})))
export const gaitPresets=Object.freeze(Object.keys(speeds).flatMap(mode=>{
 const forward=mode==='forward',slots=forward?Object.keys(speeds.forward):slotsByDirection
 return slots.map(slot=>Object.freeze({
  id:'gait_'+mode+'_'+slot.toLowerCase(),mode,slot,defaults,
  label:forward?slot:(mode==='strafe'?'Strafe ':'Crouch ')+slot.toLowerCase()
 }))
}))
export function validGait(preset,values){
 const id=typeof preset==='string'?preset:preset?.id
 return gaitPresets.some(p=>p.id===id)&&Array.isArray(values)&&values.length===gaitControls.length&&
  gaitControls.every(({min,max},i)=>Number.isInteger(values[i])&&values[i]>=min&&values[i]<=max)
}

export function originalTargets(skel,Q){
 const rest=skel.reference,parents=skel.parents,id=skel.index
 const basis=[.5,.5,.5,.5] // model +Z forward, +Y up to runtime +X forward, +Z up
 const mul=(a,b)=>Q.mul(a,b),combine=(...args)=>args.reduce(mul)
 const base=[]
 for(let i=0;i<rest.length;i++)
   base.push(Q.norm(mul(i?base[parents[i]]:basis,rest[i].slice(3))))
 const length=name=>hypot(...rest[id[name]].slice(0,3))
 const upper=length('LeftShin'),lower=length('LeftFoot')
 const up=rest[0][1],hip=-rest[id.LeftLeg][0]
 function pose(time,vx=0,vy=0,low=0,variant=0,tune=null){
   const speed=hypot(vx,vy),travel=speed>0
   const fast=smooth((speed-2.05)/2.35)*(1-low)
   const cycle=travel?(.855-.20*fast-.095*low):4
   const phase=time/cycle+.064+(tune&&vy<0 ? .5 : 0)
   const breath=sin(TAU*time/4)
   const shift=travel?.024*sin(TAU*(phase+.09)):.009*breath
   const height=up-.018-.215*low-(travel?.047+.044*fast+.028*cos(2*TAU*phase):.004*breath)
   const lean=.025+.32*low+(travel?.068+.115*fast:0)+(tune?tune.lean:0)
   const weight=travel?.116*cos(TAU*phase):.012*breath
   const look=variant===1?.46*sin(TAU*time/4)*(.6+.4*cos(TAU*time/4)):
     variant===2?-.19*sin(TAU*time/4):.046*breath
   const tilt=variant===2?.13*(1-cos(TAU*time/4)):.014*breath
   const settle=variant===3?.09*sin(TAU*time/4):0
   const world=[],out=rest.map(t=>t.slice())
   function turn(name,rotation){
     const k=id[name]
     const w=world[k]=Q.norm(mul(rotation,base[k]))
     const local=k?Q.norm(mul(Q.inv(world[parents[k]]),w)):w
     out[k].splice(3,4,...local)
   }
   out[0].splice(0,3,time*vx,time*vy+shift,height)
   turn('Hips',combine(yaw(-weight),pitch(.28*lean),roll(.4*shift)))
   turn('Spine1',combine(yaw(-.44*weight),pitch(.43*lean)))
   turn('Spine2',combine(yaw(.3*weight),pitch(.72*lean)))
   const chest=combine(yaw(.94*weight+.22*look),pitch(lean+.009*breath),roll(settle*.39-shift))
   turn('Chest',chest)
   turn('Neck1',combine(yaw(.73*look),pitch(tilt+.48*lean),roll(settle)))
   turn('Neck2',combine(yaw(look),pitch(tilt+.23*lean),roll(settle)))
   turn('Head',combine(yaw(look),pitch(tilt+.13*lean),roll(.4*settle)))
   for(const s of [1,-1]){
     const side=s===1?'Left':'Right',p=(phase+(s===1?0:.5))%1
     const duty=.53-.206*fast+.04*low
     const swing=max(0,(p-duty)/(1-duty))
     const line=(duty/2-p+smooth(swing))*cycle
     const stride=clamp(line*vx/.41)*.41
     const lift=travel?(.113+.189*fast-.041*low)*sin(PI*swing)**1.5:0
     const across=clamp(line*vy/.108)*.108+s*(.021+.064*low)-shift
     const forward=stride+(travel?0:s*.047)+.102*low
     const down=max(.35,height-hip-.074-lift)
     const reach=min(upper+lower-.001,hypot(down,forward,across))
     const knee=PI-acos(clamp((upper*upper+lower*lower-reach*reach)/(2*upper*lower)))
     const angle=atan2(forward,hypot(down,across))+acos(clamp((upper*upper+reach*reach-lower*lower)/(2*upper*reach)))
     const bank=roll(atan2(across,down))
     turn(side+'Leg',mul(bank,pitch(-angle)))
     turn(side+'Shin',mul(bank,pitch(knee-angle)))
     turn(side+'Foot',mul(yaw(.073*s),pitch((.33+.35*fast)*sin(TAU*swing))))
     const forwardSwing=travel?clamp(vx/2.2+(tune&&vy ? .43 : 0))*s*cos(TAU*phase):0
     const amplitude=tune?tune.arms:1
     const arm=.085+forwardSwing*(.35+.28*fast)*amplitude-.057*low+s*.026*breath
     // Clear the thighs even at full arm drive in a low side step.
     const wide=tune?(.103+.026*low+.07*min(1,Math.abs(vy)/3)):0
     const plane=roll(-s*(PI/2-.145-.087*low-wide))
     const elbow=.254+.689*fast+.476*low+(travel?.17:0)
     turn(side+'Shoulder',chest)
     turn(side+'Arm',combine(yaw(.3*weight),pitch(arm),plane))
     turn(side+'ForeArm',combine(yaw(-s*.15),pitch(arm-elbow),plane))
     turn(side+'Hand',combine(yaw(-s*.12),pitch(arm-elbow+.055),plane))
   }
   return out
 }
 // A gait control is a four-sample window, not a loop. Preserve the old
 // snapshots separately while the editor solves a full plant in world space.
 function gaitWindow({mode,slot},[pace,lift,stance,drop,lean,arms]){
  const low=mode==='crouch'?1:0
  const speed=(mode==='forward'?speeds.forward[slot]:speeds[mode])*pace/100
  const y=slot==='Left'?1:slot==='Right'?-1:0,x=y?0:slot==='Backward'?-1:1
  const support=y<0?'Right':'Left'
  const fast=smooth((speed-2.05)/2.35)*(1-low)
  const cycle=.855-.20*fast-.095*low,duty=.53-.206*fast+.04*low
  const swing=t=>max(0,(.564+t/cycle-duty)/(1-duty))
  const start=smooth(swing(0))
  // Stance is the change in total width, divided between the two shoes.
  // Put a deep crouch farther over the heels. The backward contact begins
  // nearer the hip to keep the shin from folding across the planted boot.
  const width=.123+.057*low+.005*stance
  const lead=y ? .028+.072*speed : min(.344+.024*low,speed*cycle*(duty*.5-.064))
  const place=x<0 ? lead*(.28-.24*low)-.012*drop :
   x>0 ? lead+.03*low+.004*drop+(.036+.0045*drop)*fast : lead
  const trail=y ? .55*lead : min(.32+.03*low,speed*cycle*.18)*(1-.53*low)
  const step=(s,offset,z)=>[.024+.126*low+x*offset,s*width+y*offset,.074+z]
  const side=y<0?-1:1
  const tune={lean:lean*PI/180,arms:arms/100}
  return Array.from({length:4},(_,i)=>{
   const t=i/30,u=swing(t),phase=PI*u
   const advance=speed*cycle*(smooth(u)-start)*(y ? .65 : 1-.19*fast-.08*low)
   const clearance=(.108+.112*fast-.04*low)*sin(phase)**1.5*lift/100
   const rock=(.19+.175*fast-.07*low)*sin(2*phase)*(y ? .46 : x)
   // At running speed the interpolated leg dips between 30 Hz samples.
   // Leave a few millimetres inside the shoe for this curvature.
   return {seed:pose(t,x*speed,y*speed,low,0,tune),drop:drop/100,support,
    grip:.315+.29*fast+.022*low+.024*cos(TAU*(.064+t/cycle)),
    plant:step(side,place,.0045*fast),free:step(-side,advance-trail,clearance),rock}
  })
 }
 const slice=(x,y,low=0)=>Array.from({length:4},(_,j)=>pose(j/30,x,y,low))
 function directions(speed,low=0){
   return {Idle:slice(0,0,low),Forward:slice(speed,0,low),Backward:slice(-speed,0,low),
     Left:slice(0,speed,low),Right:slice(0,-speed,low)}
 }
 const modes={
   forward:{Idle:slice(0,0),Walk:slice(speeds.forward.Walk,0),Jog:slice(speeds.forward.Jog,0),Run:slice(speeds.forward.Run,0)},
   strafe:directions(speeds.strafe),crouch:directions(speeds.crouch,1)
 }
 const loop=(low,variant)=>Array.from({length:121},(_,j)=>pose(j/30,0,0,low,variant))
 return {gaitWindow,modeTargets:mode=>modes[mode],idle:loop(0,0),crouch:loop(1,0),
   residents:[loop(0,1),loop(0,2),loop(0,3)]}
}
