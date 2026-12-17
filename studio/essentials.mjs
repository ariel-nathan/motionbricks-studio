// Original, in-place 30 Hz cycles. Positions in metres, X forward, Y left,
// Z up. The only input asset is the rest skeleton. For travelling clips,
// add speed * (sample / 30) to the root X to restore world-space travel.
const {sin,cos,PI,hypot,sqrt,max,min} = Math
const rad = PI/180, tau = PI*2
const add = (a,b) => [a[0]+b[0],a[1]+b[1],a[2]+b[2]]
const sub = (a,b) => [a[0]-b[0],a[1]-b[1],a[2]-b[2]]
const mul = (a,v) => [a[0]*v,a[1]*v,a[2]*v]
const cross = ([a,b,c],[x,y,z]) => [b*z-c*y,c*x-a*z,a*y-b*x]
const unit = v => mul(v,1/hypot(...v))
const forward = [1,0,0]
const clamp = t => max(0,min(1,t))
const mix = (a,b,w) => a+(b-a)*w
const roll = a => [sin(a*rad/2),0,0,cos(a*rad/2)]
const pitch = a => [0,sin(a*rad/2),0,cos(a*rad/2)]
const yaw = a => [0,0,sin(a*rad/2),cos(a*rad/2)]
const ease = t => t*t*t*(10+t*(6*t-15))
const rise = (t,a,b) => ease(clamp((t-a)/(b-a)))
const hold = (t,a,b,c,d) => rise(t,a,b)*(1-rise(t,c,d))
const pulse = (t,a,b,c) => hold(t,a,b,b,c)

// Cubic Hermite interpolation. Use a harmonic tangent between keys with
// like slope and stop at extrema. A third value specifies velocity exactly.
function curve(t,keys) {
 let j=1
 while(j<keys.length-1 && t>keys[j][0])j++
 const tangent=i=>{
  if(keys[i][2]!==undefined)return keys[i][2]
  if(!i||i===keys.length-1)return 0
  const [a,b]=keys[i-1], [c,d]=keys[i], [e,f]=keys[i+1]
  const u=(d-b)/(c-a),v=(f-d)/(e-c)
  return u*v>0?2*u*v/(u+v):0
 }
 const [a,b]=keys[j-1], [c,d]=keys[j], h=c-a, u=clamp((t-a)/h)
 return mix(b,d,u*u*(3-2*u))+h*u*(1-u)*((1-u)*tangent(j-1)-u*tangent(j))
}

function createRig(skel,Q) {
 const {parents,names,reference} = skel
 const id=skel.index||Object.fromEntries(names.map((n,i)=>[n,i]))
 const compose=(...qs)=>qs.reduce(Q.mul)
 const rotation=(z=0,y=0,x=0)=>compose(yaw(z),pitch(y),roll(x))
 // Turn SOMA's Y-up, Z-forward rest into runtime space once. Work in world
 // rotations relative to that rest, then re-express each in its parent.
 const basis=[.5,.5,.5,.5], rest=[],edge=[],inverse=[]
 for(let i=0;i<names.length;i++) {
  const q=i?rest[parents[i]]:basis
  rest.push(Q.norm(Q.mul(q,reference[i].slice(3))))
  edge.push(Q.rot(q,reference[i].slice(0,3)))
  inverse.push(Q.inv(rest[i]))
 }
 const length = n => hypot(...edge[id[n]])
 const thigh=length('LeftShin'),shin=length('LeftFoot')
 const sides=[{s:'Left',k:1},{s:'Right',k:-1}]
 const hip=edge[id.LeftLeg]
 const ankleHeight=.07448
 const shoeBase=edge[id.LeftToeBase]
 const shoeTip=edge[id.LeftToeEnd]
 // Rock on the heel at initial contact, then pivot on the ball at toe-off.
 // The metatarsal joint stays put while the toe stays horizontal.
 function shoe({x,y,lift=0,rock=0,turn=0,toe=min(rock,0)}) {
  const q=Q.mul(yaw(turn),pitch(rock)), tipQ=Q.mul(yaw(turn),pitch(toe))
  const pivot=rock<0?[-.047,0,-ankleHeight]:shoeBase
  const shift=sub(Q.rot(yaw(turn),pivot),Q.rot(q,pivot))
  const ankle=add([x,y,ankleHeight+lift],shift)
  const end=add(add(ankle,Q.rot(q,shoeBase)),Q.rot(tipQ,shoeTip))
  ankle[2]+=max(0,.005-end[2])
  return {ankle,q,tipQ}
 }
 function frame(pose,fit) {
  const {x=0,y=0,z=.996,tilt=0,pelvis=0,sway=0,
   lean=2,twist=0,bank=0,look=0,nod=0,cock=0,eyes=0}=pose
  const out=reference.map(row=>row.slice())
  const pos=[],delta=[]
  // Parents are finalized before children. Unchanged joints retain rest
  // transforms and simply inherit the nearest posed ancestor's rotation.
  function at(i) {
   if(pos[i])return pos[i]
   const parent=parents[i], prev=at(parent)
   delta[i]=delta[parent]
   return pos[i]=add(prev,Q.rot(delta[parent],edge[i]))
  }
  function set(n,q) {
   const i=id[n], p=parents[i]
   at(i)
   delta[i]=q
   const local=p<0?Q.mul(q,rest[i]):compose(inverse[p],Q.inv(delta[p]),q,rest[i])
   out[i].splice(3,4,...Q.norm(local))
  }
  const rootQ=rotation(pelvis,tilt,sway)
  const feet=sides.map(({k})=>shoe(pose.foot(k)))
  // Stay a few millimetres inside full extension. Approach that limit
  // smoothly so the knee never snaps or has to move a supporting foot.
  let height=z
  for(const [i,{k}] of sides.entries()) {
   const {ankle}=feet[i], offset=Q.rot(rootQ,[hip[0],hip[1]*k,hip[2]])
   const dx=ankle[0]-x-offset[0],dy=ankle[1]-y-offset[1]
   const limit=ankle[2]-offset[2]+sqrt(max(0,(thigh+shin-.0017)**2-dx*dx-dy*dy))
   height-=.004*Math.log1p(Math.exp((height-limit)/.004))
  }
  pos[0]=[x,y,height]
  out[0].splice(0,3,...pos[0])
  set('Hips',rootQ)
  set('Spine1',rotation(mix(pelvis,twist,.32),mix(tilt,lean,.46),mix(sway,bank,.43)))
  set('Spine2',rotation(mix(pelvis,twist,.69),mix(tilt,lean,.78),mix(sway,bank,.8)))
  const chest=rotation(twist,lean,bank)
  set('Chest',chest)
  set('Neck1',rotation(mix(twist,look,.58),mix(lean,nod,.59),mix(bank,cock,.57)))
  set('Neck2',rotation(mix(twist,look,.87),mix(lean,nod,.85),mix(bank,cock,.89)))
  const head=rotation(look,nod,cock)
  set('Head',head)
  for(const [i,{s,k}] of sides.entries()) {
   set(s+'Eye',Q.mul(head,yaw(eyes)))
   // Solve a forward-bending two-bone knee, using the same hinge for the
   // femur and shin, preserving lengths and toe-out in a wide squat.
   const {ankle,q,tipQ}=feet[i]
   const target=sub(ankle,at(id[s+'Leg']))
   let r=hypot(...target)
   // A lifted foot and a dropped pelvis can otherwise fold the knee
   // back on itself. Ease only the airborne ankle away from the hip.
   if(fit&&r<.355){
    r=.355+.044*Math.expm1((r-.355)/.044)
    target[2]=-sqrt(max(0,r*r-target[0]**2-target[1]**2))
   }
   const u=unit(target)
   const pole=Q.rot(yaw(k*(pose.knee??5)),forward)
   const axis=unit(cross(pole,u)), perpendicular=cross(u,axis)
   const along=.5*(r+(thigh*thigh-shin*shin)/r)
   const knee=add(mul(u,along),mul(perpendicular,sqrt(max(0,thigh*thigh-along*along))))
   function segment(v) {
    const z=mul(unit(v),-1)
    return Q.fromMatrixCols(cross(axis,z),axis,z)
   }
   set(s+'Leg',segment(knee))
   set(s+'Shin',segment(sub(target,knee)))
   set(s+'Foot',q)
   set(s+'ToeBase',tipQ)
   const {swing=-6,spread=8,out=-9,elbow=17,raise=0,forward:protract=0,
    twist:pronate=8,wrist=0,side=0,curl=.32,index=curl*.72,thumb=.23}=pose.arm(k)
   // Angles are anatomical: sagittal flexion, abduction and external
   // rotation. Distribute forearm spin before adding wrist deviation.
   set(s+'Shoulder',compose(chest,yaw(-k*protract),roll(k*raise)))
   const upper=compose(yaw(twist),pitch(-swing),roll(k*(spread+(fit?.spread??0))),yaw(k*out))
   const lower=compose(upper,pitch(-elbow),yaw(-k*pronate))
   const finish=roll(-k*90)
   set(s+'Arm',Q.mul(upper,finish))
   set(s+'ForeArm',Q.mul(lower,finish))
   const palm=compose(lower,pitch(-wrist),roll(k*side),finish)
   const hand=s+'Hand'
   set(hand,palm)
   // Stagger the fingertips and distribute the curl across all three
   // knuckles. A separate index allows a pointer with a loose closed hand.
   const digits=['Index','Middle','Ring','Pinky']
   for(let d=0;d<4;d++) {
    const amount=d?curl*(.9+.12*d):index
    for(let j=2;j<=4;j++) {
     set(hand+digits[d]+j,Q.mul(palm,roll(-k*amount*[0,0,48,112,145][j])))
    }
   }
   const opposition=compose(palm,yaw(k*thumb*38),roll(-k*thumb*51))
   set(hand+'Thumb1',opposition)
   set(hand+'Thumb2',compose(opposition,yaw(k*thumb*19)))
   set(hand+'Thumb3',compose(opposition,yaw(k*thumb*37)))
   if(fit){
    const start=at(id[s+'Leg']),axis=sub(at(id[s+'Shin']),start)
    for(const d of [...digits,'Thumb']){
     const point=sub(at(id[hand+d+'End']),start)
     const amount=clamp(point.reduce((v,x,i)=>v+x*axis[i],0)/(thigh*thigh))
     fit.clearance=min(fit.clearance,hypot(...sub(point,mul(axis,amount))))
    }
   }
  }
  return out
 }
 return frame
}

// Contact phase starts at heel strike. The grounded ankle reference
// moves at exactly -speed in this in-place view. The toe and heel rock
// about that moving reference. Recovery curves preserve velocity at both
// contacts, with a faster fold and longer airborne phase at speed.
const gaits = [
 {id:'walk',label:'Walk',n:34,focus:16,stride:1.39,lead:.347,duty:.56,width:.086,
  z:.984,bob:.021,dip:.015,lean:4,shift:.034,turn:5,pump:21,elbow:23,
  recovery:[[.625,-.475],[.736,-.275],[.844,.159],[.947,.386]],
  lift:[[.624,.053],[.671,.111],[.789,.044],[.862,.018],[.935,.024]],
  rock:[[0,-11,95],[.094,0],[.336,0],[.482,17],[.584,46],[.708,31],[.844,0],[.949,-14],[1,-11,95]],
  toe:[[.56,0],[.653,32],[.796,0]]},
 {id:'jog',label:'Jog',n:24,focus:10,stride:2.04,lead:.256,duty:.313,width:.072,
  z:.955,bob:.039,dip:.147,lean:7,shift:.023,turn:4,pump:29,elbow:84,
  recovery:[[.422,-.533],[.579,-.409],[.731,-.012],[.87,.334]],
  lift:[[.401,.127],[.516,.226],[.670,.136],[.82,.067],[.91,.051]],
  rock:[[0,-5,92],[.06,0],[.148,0],[.267,23],[.391,55],[.537,59],[.73,21],[.872,-2],[.953,-8],[1,-5,92]],
  toe:[[.313,0],[.47,47],[.605,38],[.832,0]]},
 {id:'run',label:'Run',n:20,focus:8,stride:2.85,lead:.263,duty:.25,width:.062,
  z:.954,bob:.047,dip:.124,lean:14,shift:.017,turn:3,pump:39,elbow:91,
  recovery:[[.354,-.622],[.486,-.516],[.64,-.17],[.787,.219],[.903,.372]],
  lift:[[.359,.228],[.48,.391],[.572,.324],[.734,.139],[.851,.108],[.931,.078]],
  rock:[[0,3,-36],[.052,0],[.109,0],[.211,25],[.295,61],[.359,70],[.507,78],[.684,34],[.807,11],[.925,0],[.975,4],[1,3,-36]],
  toe:[[.25,0],[.397,61],[.538,69],[.72,21],[.86,0]]},
 {id:'crouch-walk',label:'Crouch walk',n:38,focus:19,stride:1.018,lead:.411,duty:.652,width:.147,
  z:.766,bob:.013,dip:.086,lean:27,shift:.047,turn:8,pump:18,elbow:52,
  recovery:[[.707,-.279],[.814,.006],[.96,.431]],
  lift:[[.724,.026],[.801,.069],[.893,.048],[.955,.018]],
  rock:[[0,-4,37],[.077,0],[.246,0],[.473,17],[.641,39],[.758,32],[.858,13],[.925,-6],[1,-4,37]],
  toe:[[.652,0],[.768,29],[.871,0]]}
]
function gait(g,t) {
 const a=t*tau, drive=cos(a-.14), bounce=cos(2*tau*(t-g.dip))
 const running=g.duty<.5, low=g.id==='crouch-walk'
 const rotate=running?9:5
 return {
  z:g.z-g.bob*bounce,y:g.shift*sin(a+.09),pelvis:-rotate*cos(a+.15),
  tilt:g.lean*.44-1.2*bounce,sway:(low?3.2:2.1)*sin(a+.31),
  twist:(running?9:6.5)*cos(a-.05),lean:g.lean+(running?2.3:1.2)*sin(2*a-.84),
  bank:-(low?4.4:2.1)*sin(a+.43),look:1.4*cos(a-.27),
  nod:g.lean*.24-.95*sin(2*a-.34),cock:-.66*sin(a+.61),knee:g.turn,
  arm(k) {
   const adv=-k*drive, lag=-k*cos(a-.43)
   return {
    swing: (running?-15:low?-12:-7)+g.pump*adv,
    elbow:g.elbow+(running?8:7)*lag+(running?4:3)*sin(2*a),
    spread:(running?16:low?19:11.8)+(running?4:1.9)*k*drive,
    out: (running?-7:low?-7:-9)-(running?8:5)*adv,
    forward:(running?7:3)*adv,raise:(running?3:1)*adv,
    wrist:-5-3*lag,twist:(running?16:11)+4*adv,
    curl:(running?.76:.34)+.032*adv,thumb:running?.42:.24
   }
  },
  foot(k) {
   const p=(t+(k>0?0:.5))%1, {stride,lead,duty}=g
   let x=p<=duty?lead-stride*p:curve(p,[[duty,lead-stride*duty,-stride],...g.recovery,[1,lead,-stride]])
   const swing=clamp((p-duty)/(1-duty))
   let free=sin(PI*swing)**2
   // Low steps spend more time near the ground. Preserve stance velocity
   // through the toe release and match the next contact before heel strike.
   if(g.lowStep&&swing>0){
    const hold=g.lowStep*(1-rise(min(swing,1-swing),.03,.17))
    x=mix(x,lead-stride*(p-(swing>.5?1:0)),hold)
    free*=1-hold
   }
   const rock=curve(p,g.rock)
   // A 30 Hz rotation track bends a supporting leg a little farther
   // between samples. Split that error over the step. Sagitta ~ d²/8r
   // with d the travel per frame and r the loaded leg length.
   const margin=min(.00335,(stride/g.n)**2/(8*.85)*(.71+.16*cos(tau*clamp(p/duty))))*(1-free)
   return {x,y:k*(g.width+.023*free),turn:k*(g.turn+2.2*free),
    lift:margin+curve(p,[[duty,0],...g.lift,[1,0]]),rock,toe:rock<0?rock:curve(p,g.toe)}
  }
 }
}

// Upper body and stationary takes share the same relaxed standing pose.
// Overrides are continuous throughout, including the fingers and shoulders.
function standing(t,o={}) {
 const breath=sin(t*tau), weight=1-cos(t*tau)
 const {width=.119,turn=7,stagger=.018,arm,foot,...body}=o
 return {
  lean:2-.74*breath,twist:1.6*breath,bank:-.57*weight,
  x:.004*breath,y:.009*weight,z:1.011-.0017*breath,tilt:1,sway:.72*weight,
  nod:.88*breath,look:1.38*weight,...body,
  arm:k=>({swing:-7+.94*k*breath,spread:12.5+.63*breath,
   elbow:17+1.5*breath,out:-9,raise:.59*breath,forward:1.6*weight,
   wrist:-2,twist:9,curl:.34+.011*breath,thumb:.24,...arm?.(k)}),
  foot:k=>({x:.017+k*stagger,y:k*width,turn:k*turn,...foot?.(k)})
 }
}
const idle = t => {
 const a=hold(t,.05,.27,.42,.65),b=hold(t,.45,.69,.82,.98)
 return standing(t,{y:.031*a-.023*b,sway:1.4*a-.88*b,bank:-1.6*a+.9*b,
  twist:2.4*a-3.8*b,look:7.5*a-10*b,nod:1.45*sin(2*tau*t),
  eyes:3*pulse(t,0,.1,.33)-4*pulse(t,.39,.5,.72)})
}
function wave(t) {
 const lift=hold(t,.025,.285,.661,.978),w=hold(t,.207,.32,.649,.779)
 const follow=hold(t,.012,.24,.736,.94),beat=4.5*tau*(t-.305)
 const swing=w*sin(beat),tip=w*sin(beat-.91)
 return standing(t,{y:.035*follow,twist:6*lift,bank:1.4*follow,
  look:10*follow,nod:5*pulse(t,.074,.228,.343),cock:4*lift,
  arm:k=>k<0?{
   raise:11*lift,forward:6*lift,swing:-7+26*lift+24*sin(PI*lift),
   spread:11+54*lift+2*swing,out:-9+74*lift+3*swing,
   elbow:17+91*lift+18*swing+16*sin(PI*lift),
   wrist:-2+15*tip,side:3*tip,twist:9+8*lift,
   curl:.34-.269*lift,thumb:.24-.20*lift
  }:{swing:-7-7*lift,elbow:17+6*lift,spread:11+4*lift}})
}
function point(t) {
 const send=hold(t,.086,.334,.66,.93),glance=hold(t,.015,.213,.74,.98)
 const aim=hold(t,.418,.56,.655,.777),finger=hold(t,.179,.31,.69,.813)
 return standing(t,{twist:-8*send,look:23*glance+13*aim,nod:-4*send+3*aim,
  y:-.032*send,x:.02*send,lean:2+4*send,eyes:5*pulse(t,.03,.09,.23),
  arm:k=>k>0?{
   forward:17*send,raise:6*send,spread:11+16*send+12*aim,
   swing:-7+88*send,elbow:17-5*send+42*sin(PI*send),out:-9+8*send,
   twist:9+65*send,side:3*aim,wrist:-2+2*send,
   curl:.34+.41*finger,index:.25-.22*finger,thumb:.24+.16*finger
  }:{swing:-7-5*send,elbow:17+4*send}})
}
function reach(t) {
 const h=hold(t,.11,.42,.59,.91),look=hold(t,.028,.282,.654,.948)
 const touch=hold(t,.377,.492,.55,.691)
 return standing(t,{y:.063*h,x:.059*h,twist:-14*h,lean:2+7*h,bank:-5*h,
  look:17*look,nod:-28*look-5*touch,cock:-4*look,
  arm:k=>k>0?{
   forward:16*h,raise:23*h,spread:11+14*sin(PI*h),swing:-7+130*h+8*touch,
   out:-9+9*h,elbow:17-8*h+35*sin(PI*h),
   twist:9+13*h,wrist:-2+9*h,side:-4*touch,
   curl:.34-.25*h+.31*touch,thumb:.24-.15*h+.22*touch
  }:{swing:-7-23*h,spread:11+8*h,elbow:17+8*h,twist:9+12*h}})
}
function squat(t) {
 const down=hold(t,.05,.421,.537,.908),arms=hold(t,.039,.327,.583,.936)
 const dip=pulse(t,.397,.475,.6),load=down+.038*dip
 return standing(t,{width:.196,turn:16,stagger:0,knee:14,z:1.006-.396*load,
  x:-.204*down,lean:2+29*down,nod:7*down,tilt:17*down,twist:0,bank:0,y:0,
  arm:()=>({swing:-7+77*arms,elbow:17+8*arms,spread:14-11*arms,
   forward:12*arms,out:-9+4*arms,twist:9+76*arms,
   wrist:-2+4*arms,curl:.34-.18*arms})})
}
function stretch(t) {
 const raise=hold(t,.021,.308,.691,.977),tilt=pulse(t,.277,.405,.542)-pulse(t,.515,.643,.746)
 const up=hold(t,.184,.355,.621,.841)
 return standing(t,{lean:2-6*up,bank:19*tilt,sway:4*tilt,nod:-14*up,
  cock:21*tilt,y:.066*tilt,look:7*tilt,twist:5*tilt,
  arm:k=>({swing:-7+13*raise,elbow:17-8*raise+8*sin(PI*raise),
   spread:11+152*raise+20*k*tilt,raise:25*raise+3*k*tilt,out:-9+44*raise,
   forward:6*raise,wrist:-2+9*up,side:-6*up,
   twist:9-19*raise,curl:.34-.24*raise,thumb:.24-.13*raise})})
}
function balance(t) {
 const shift=hold(t,.015,.235,.759,.967),knee=hold(t,.172,.385,.65,.836)
 const arms=hold(t,.09,.306,.68,.921),wobble=sin(t*tau*3)*knee
 return standing(t,{width:.128,turn:4,stagger:0,y:.116*shift,z:1.003+.005*knee,
  x:-.029*knee,bank:2*shift+.95*wobble,sway:-4*knee,twist:-5*knee,
  look:0,lean:2+4*shift,nod:4*shift,
  foot:k=>k>0?{}:{x:.017+.395*knee,y:-.128+.077*knee,lift:.429*knee,
   rock:12*knee+3*wobble,toe:12*knee},
  arm:k=>({swing:-7+13*arms,elbow:17-6*arms,spread:11+71*arms+4*k*wobble,
   out:-9+12*arms,raise:7*arms,forward:3*arms,
   wrist:-2+4*k*wobble,twist:9-3*arms,curl:.34-.19*arms})})
}
function jump(t) {
 // A 16-frame flight. Match vertical speed at take-off and landing,
 // storing the impact in bent hips and knees before standing up again.
 const f=t*72
 const inAir=f>=23 && f<=39,dt=(f-23)/30,velocity=9.81*8/30
 const height=inAir?1.052+velocity*dt-4.905*dt*dt:
  curve(f,[[0,1.008],[4,1.008],[14,.718],[23,1.052,velocity/30],
   [39,1.052,-velocity/30],[45,.746],[61,1.011],[72,1.008]])
 const load=clamp((1.008-height)/.29),tuck=pulse(f,23,31,39)
 const rock=curve(f,[[0,0],[20,0],[21,5],[22,17],[23,38],[24,45],[31,38],[38,45],[39,38],[40,17],[41,6],[42,0],[72,0]])
 const sweep=curve(f,[[0,-7],[5,1],[13,-56],[24,80],[30,149],[35,134],[45,28],[54,-21],[66,-5],[72,-7]])
 const gather=hold(f,15,23,35,47)
 // Compensate just at the rapid load transfer to and from the toe pad.
 const margin=.0022*(hold(f,20,22,23,25)+hold(f,37,39,40,42))
 return standing(t,{width:.157,turn:6,stagger:0,z:height,x:-.124*load,
  y:0,twist:0,bank:0,tilt:12*load,lean:2+32*load,nod:6*load-10*gather,
  foot:()=>({x:.017-.094*tuck,rock,toe:rock*tuck,
   lift:margin+(inAir?height-1.052+.073*tuck:0)}),
  arm:()=>({swing:sweep,elbow:17+12*gather+20*load,spread:13+7*load+18*gather+10*tuck,
   raise:12*gather,forward:6*gather-12*load,out:-9,
   twist:9+24*load,wrist:-2+7*gather,curl:.34-.16*gather})})
}

// A model-free cycle. Use the same foot contacts and leg solver as the
// starter library, resampling the curves at the requested cadence.
export function gaitCycle(skel,Q,id,[pace,lift,stance,drop,lean,swing]){
 const base=gaits.find(g=>g.id===id)
 if(!base)throw Error('Choose walk, jog, run or crouch walk.')
 const n=Math.round(base.n*100/pace)
 // Extra reach in the swing phase is smaller under a lowered pelvis.
 // At fast heel strikes compensate for the longer step between samples.
 const gain=lift/100-(id==='run'?max(0,lift/100-1)*.22*(drop/12)**2:0)
 const phase=id==='run'?max(0,base.n-n)*.078:0
 const g={...base,n,lowStep:id==='run'?0:clamp(3*(1-gain)),width:base.width+stance/100,
  z:base.z-drop/100,lean:base.lean+lean,pump:base.pump*swing/100,
  lift:base.lift.map(([t,d])=>[t,d*gain])}
 const render=createRig(skel,Q)
 // Solve a single shoulder adjustment for the complete cycle. A per-frame
 // reaction makes the arm pop out on every near-contact with the thigh.
 const fit={spread:0,clearance:1}
 let frames
 for(let pass=0;pass<3;pass++){
  fit.clearance=1
  frames=Array.from({length:g.n},(_,i)=>render(gait(g,(i+phase)/g.n),fit))
  if(fit.clearance>=.1)break
  fit.spread+=(.105-fit.clearance)/(.52*rad)
 }
 frames.push(frames[0].map(j=>j.slice()))
 return {frames,focus:Math.round(base.focus*g.n/base.n),loop:true}
}

export function essentials(skel,Q) {
 const render=createRig(skel,Q),library=[]
 function add(id,label,category,n,focus,pose,speed=0) {
  const frames=Array.from({length:n},(_,i)=>render(pose(i/n)))
  frames.push(frames[0].map(j=>j.slice()))
  library.push({id,label,category,frames,focus,loop:true,speed})
 }
 for(const g of gaits)add(g.id,g.label,'Locomotion',g.n,g.focus,t=>gait(g,t),g.stride*30/g.n)
 add('idle','Idle','Poses',150,39,idle)
 add('wave','Wave','Gestures',78,37,wave)
 add('reach','Reach','Gestures',99,49,reach)
 add('point','Point','Gestures',90,44,point)
 add('squat','Squat','Exercise',90,42,squat)
 add('jump','Jump','Exercise',72,31,jump)
 add('balance','Balance','Exercise',129,61,balance)
 add('stretch','Stretch','Exercise',150,60,stretch)
 return library
}
