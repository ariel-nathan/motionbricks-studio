// The browser and live agent tools share one lazily loaded local SOMA runtime.
import {MotionBricks, Skeleton, Q, TX} from '../web/src/motionbricks.js'
import {poseYaw,blendPose} from '../playground/src/kin.js'
import {loadModel, requestDevice} from '../web/src/loader.js'
import {MODE, ModeRuntime} from '../playground/src/movement.js'
import {author, gaitPresets, validGait} from './author.mjs'

const modelToRuntime = [0,0,0,Math.SQRT1_2,0,0,Math.SQRT1_2]
const modelPath = '/web/model/soma_f16'
const lastFrame = 600
const check = (condition,message) => { if(!condition) throw Error(message) }
const copyPose = pose => pose.map(joint=>joint.slice())

function validate(skel,frames,name) {
  check(Array.isArray(frames) && frames.length>0 && frames.length<=lastFrame+1,
    name+' needs 1 to 601 frames at 30 fps.')
  for (const pose of frames) {
    check(Array.isArray(pose) && pose.length===skel.names.length, name+' must use the Studio skeleton.')
    for (let j=0; j<pose.length; j++) {
      const t=pose[j]
      check(Array.isArray(t) && t.length===7 && t.every(Number.isFinite) &&
        Math.abs(Math.hypot(t[3],t[4],t[5],t[6])-1)<.001,
        name+' contains an invalid transform at '+skel.names[j]+'.')
      for (let k=0; k<3; k++) {
        if (j) check(Math.abs(t[k]-skel.reference[j][k])<.0001, name+' changes a bone length.')
        else check(Math.abs(t[k])<=100, name+' is outside the 100 metre workspace.')
      }
    }
  }
}

// Four samples supply the model with both pose and velocity. Extend short
// handles with their endpoint. Closed clips can borrow the opposite handle.
function handle(skel,clip,frame,start) {
  const frames=clip?.frames, label=start?'Start':'End'
  validate(skel,frames,label)
  const last=frames.length-1
  check(clip.loop===undefined || typeof clip.loop==='boolean',label+' loop must be true or false.')
  // Gestures often return to rest at the seam. Their focus captures the
  // expressive pose, so a default transition into a wave reaches its apex.
  if (frame===undefined && clip.loop) frame=clip.focus
  if (frame===undefined) frame=start?last:0
  check(Number.isInteger(frame) && frame>=0 && frame<=last, label+' frame must be between 0 and '+last+'.')
  return Array.from({length:4},(_,i)=>{
    let at=frame+i-(start?3:0)
    if (clip.loop && last && (at<0 || at>last)) at=((at%last)+last)%last
    return copyPose(frames[Math.max(0,Math.min(last,at))])
  })
}

function cameraPath(frames) {
  return frames.map((_,i)=>{
    const radius=Math.min(5,i,frames.length-1-i), xy=[0,0]
    for (let k=i-radius; k<=i+radius; k++) {
      xy[0]+=frames[k][0][0]/(2*radius+1)
      xy[1]+=frames[k][0][1]/(2*radius+1)
    }
    return xy
  })
}

// The network knows the joint positions, but not the thickness or shape
// of the mannequin's soles. Measure the two heel/ball and two toe pads in
// each bone's bind space. A smooth lift keeps the feet above the stage
// without straightening the knees or clipping airborne phases.
function soleProbes(rig) {
  const bind=rig.fk(rig.reference,{p:[0,0,0],q:[.5,.5,.5,.5]})
  return ['Left','Right'].map(side=>{
    const leg=['Leg','Shin','Foot'].map(n=>rig.index[side+n])
    const pads=[
      ['Foot',[-.045,0,-.074]], ['Foot',[.125,0,-.074]],
      ['ToeBase',[.027,0,-.024]], ['ToeBase',[.064,0,-.012]]
    ].map(([part,offset])=>{
      const i=rig.index[side+part]
      return [i,Q.rotInv(bind[i].q,offset)]
    })
    function positions(world) {
      return pads.map(([j,v])=>Q.rot(world[j].q,v).map((x,k)=>x+world[j].p[k]))
    }
    return {leg,positions}
  })
}

// Raise a passing foot with a small two-link solve, preserving ankle
// orientation and the original bend plane of the knee.
function liftStep(pose,world,leg,h) {
  const diff=(a,b)=>a.map((v,i)=>v-b[i])
  const norm=a=>{const d=Math.hypot(...a);return a.map(x=>x/d)}
  const turn=(a,b)=>{
    const [x,y,z]=norm(a), [i,j,k]=norm(b)
    return Q.norm([y*k-z*j,z*i-x*k,x*j-y*i,1+x*i+y*j+z*k])
  }
  const [hip,knee,foot]=leg.map(j=>world[j])
  const u=diff(knee.p,hip.p), v=diff(foot.p,knee.p), reach=diff(foot.p,hip.p)
  if (reach[2]>=-.1) return
  const d=Math.hypot(...reach), a=Math.hypot(...u), b=Math.hypot(...v)
  const along=(d*d+a*a-b*b)/(2*d)
  const pole=diff(u,reach.map(x=>x*along/d))
  // Near a straight knee the bend direction is ambiguous. Ease out.
  h*=Math.min(1,Math.hypot(...pole)/.06)
  if (h<=.0001) return
  reach[2]+=h
  const length=Math.hypot(...reach)
  if (length<=Math.abs(a-b) || length>=a+b) return
  const aim=norm(reach), dot=aim.reduce((s,x,i)=>s+x*pole[i],0)
  const side=norm(diff(pole,aim.map(x=>dot*x)))
  const span=(length*length+a*a-b*b)/(2*length)
  const offset=Math.sqrt(Math.max(0,a*a-span*span))
  const bent=aim.map((x,i)=>x*span+side[i]*offset)
  const rotations=[Q.mul(turn(u,bent),hip.q),Q.mul(turn(v,diff(reach,bent)),knee.q),foot.q]
  let parent=world[0].q
  for (const [i,j] of leg.entries()) {
    pose[j].splice(3,4,...Q.norm(Q.mul(Q.inv(parent),rotations[i])))
    parent=rotations[i]
  }
}

function groundMotion(frames,rig,soles) {
  const world=pose=>rig.fk(pose.map(TX.of))
  const height=points=>Math.min(...points.map(p=>p[2]))
  const floor=w=>Math.min(...soles.map(sole=>height(sole.positions(w))))
  const data=frames.map(world), heights=data.map(floor), end=frames.length-1
  const first=Math.min(0,heights[0]), last=Math.min(0,heights[end])
  // Respect intentional root offsets in edited endpoints. Build a smooth
  // upper envelope of the required correction. This avoids pumping the
  // pelvis on the frame where contact transfers between heel and toe.
  const lift=heights.map((h,i)=>Math.max(0,first+(last-first)*i/end-h))
  // The arc of an interpolated leg can dip below both 30 Hz samples.
  // Reserve enough clearance for the midpoint without moving either end.
  for (let i=1;i<=end;i++) {
    const mid=floor(world(blendPose(frames[i-1],frames[i],.5)))
    const gap=first+(last-first)*(i-.5)/end-mid-(lift[i-1]+lift[i])*.5
    if (gap<=0) continue
    if (i>1) lift[i-1]+=i===end?gap*2:gap
    if (i<end) lift[i]+=i===1?gap*2:gap
  }
  for (let pass=0;pass<12;pass++) {
    for (let k=1;k<end;k++) {
      const i=pass%2?k:end-k
      lift[i]=Math.max(lift[i],(lift[i-1]+lift[i+1])*.5-.0015)
    }
  }
  for (let i=1;i<end;i++) frames[i][0][2]+=lift[i]

  // A passing shoe can skim the ground while its opposite is planted.
  // Raise only that shoe, and only on travelling clips. At heel strike or
  // toe-off, one nearly stationary pad is enough to keep a foot planted.
  const start=frames[0][0], finish=frames[end][0]
  if (Math.hypot(finish[0]-start[0],finish[1]-start[1])<.25) return
  for (const {leg,positions} of soles) {
    const path=data.map(positions)
    const clearance=path.map((points,i)=>{
      if(!i || i===end) return 0
      const step=Math.min(...points.map((_,k)=>{
        const a=path[i-1][k], b=path[i+1][k]
        return Math.hypot(a[0]-b[0],a[1]-b[1])*.5
      }))
      const desired=Math.min(.032,(step-.017)*.31)
      return Math.max(0,desired-Math.max(0,height(points)+lift[i]))
    })
    for (let i=1;i<end;i++) {
      const h=(clearance[i-1]+2*clearance[i]+clearance[i+1])/4
      if (h>.0001) liftStep(frames[i],data[i],leg,h)
    }
  }
}

export function makeInference(skel,progress=()=>{},files=null) {
  check(skel?.names?.length===77 && skel.reference?.length===77 && skel.parents?.length===77,
    'Generation requires the 77-joint SOMA skeleton.')
  const rig=new Skeleton(skel.names,skel.parents,skel.reference)
  const soles=soleProbes(rig)
  let engine,device,maker,busy=false,closed=false
  const controls=()=>maker??=author({...skel,index:rig.index},Q)
  const alive=()=>check(!closed,'This inference session was closed.')
  const connected=d=>{
    alive()
    check(device===d,'The WebGPU device disconnected. Generate again to reconnect.')
  }
  function release() {
    files?.cancel?.()
    const old=device
    engine=device=null
    old?.destroy()
  }
  async function load() {
    if (engine) return engine
    progress('Checking WebGPU',0)
    check(globalThis.navigator?.gpu,'WebGPU is unavailable. Use a browser with hardware acceleration on localhost or HTTPS.')
    let bytes=files?.bytes
    if(!files){
      const assets=await Promise.all(['.json','.bin'].map(ext=>fetch(modelPath+ext,{method:'HEAD'})))
      check(assets.every(r=>r.ok),'Install the local SOMA conversion in web/model/ (soma_f16.json and soma_f16.bin), then retry.')
      bytes=Number(assets[1].headers.get('content-length'))
    }
    alive()
    const {device:d}=await requestDevice()
    if (closed) { d.destroy(); alive() }
    device=d
    d.lost.then(()=>{
      if (device===d) {
        engine=device=null
        progress('GPU disconnected. Generate again to reconnect.',0)
      }
    })
    check(bytes>0 && bytes<=Math.min(d.limits.maxBufferSize,d.limits.maxStorageBufferBindingSize),
      'The GPU must support a storage buffer large enough for the local SOMA weights (363 MiB).')
    const onProgress=(done,total)=>{
      if (device===d) progress('Loading model · '+Math.round(done/1048576)+' / '+Math.round(total/1048576)+' MiB',.8*done/total)
    }
    const {graph,weights}=files?await files.load(onProgress):await loadModel(modelPath,{onProgress})
    connected(d)
    const result=await MotionBricks.create(d,graph,weights,rig,{onStage:stage=>{
      connected(d)
      progress('Preparing WebGPU',({upload:.81,plan:.83,pipelines:.85})[stage]??.85)
    }})
    connected(d)
    engine=result
    return result
  }

  // Keep a single inference in flight. A live tool and a person can both
  // request a preview, but the GPU uses one shared scratch buffer.
  async function exclusive(action) {
    alive()
    check(!busy,'Another motion is generating. Wait for it to finish and retry.')
    busy=true
    try {
      return await action(await load())
    } catch (error) {
      release()
      throw error
    } finally {
      busy=false
    }
  }

  function run(context,targets,tokens,early=0) {
    return exclusive(async model=>{
      const frames=[]
      for (let i=0; i<targets.length; i++) {
        connected(model.device)
        const target=targets[i](context[3][0])
        progress('Generating motion · '+(i+1)+' / '+targets.length,.86+.13*i/targets.length)
        const {poses}=await model.generate(context,target,{modelToRuntime,allowedTokenCounts:tokens})
        connected(model.device)
        check(poses.length>=early+4,'The model produced an incomplete segment.')
        // Preserve the exact edited handles, including finger rotations.
        poses[0]=context[3]
        poses[poses.length-1]=target[0]
        // Every segment starts on the shared last sample of its predecessor.
        const end=i===targets.length-1?poses.length:poses.length-early
        frames.push(...poses.slice(i?1:0,end))
        context=frames.slice(-4)
      }
      groundMotion(frames,rig,soles)
      validate(skel,frames,'Generated motion')
      progress('Motion ready',1)
      return {frames,loop:false,path:cameraPath(frames)}
    })
  }

  async function transition(fromClip,toClip,{fromFrame,toFrame}={}) {
    const context=handle(skel,fromClip,fromFrame,true)
    const goal=handle(skel,toClip,toFrame,false)
    const [x,y]=context[3][0], dx=goal[0][0][0]-x, dy=goal[0][0][1]-y
    // Imported walks and generated gaits can end many metres from the next
    // pose. Add local travel targets instead of stretching one short prediction.
    const distance=Math.hypot(dx,dy)
    const count=Math.max(1,Math.ceil(distance/3.5))
    check(count<=12,'These poses are too far apart. Bring their roots within 42 metres for a single transition.')
    const targets=[]
    if (count>1) {
      // Turn at most a quarter turn before the first travelling pose.
      // A lateral or backwards target avoids a half-turn and a second
      // half-turn back when two upright poses face the same way.
      const angle=Math.atan2(dy,dx), facing=poseYaw(rig,context[3])
      const direction=((Math.round((angle-facing)/(Math.PI/2))%4)+4)%4
      const forward=distance/count<2.55?'gait_forward_walk':'gait_forward_jog'
      const preset=[forward,'gait_strafe_left','gait_strafe_backward','gait_strafe_right'][direction]
      const yaw=Q.fromAxisAngle([0,0,1],angle-direction*Math.PI/2)
      const stride=controls().gait(preset)
      for (let i=1;i<count;i++) targets.push(()=>stride.map(pose=>{
        const sample=copyPose(pose), root=sample[0]
        const pos=Q.rot(yaw,root.slice(0,3))
        sample[0]=[pos[0]+x+i*dx/count,pos[1]+y+i*dy/count,pos[2],...Q.mul(yaw,root.slice(3))]
        return sample
      }))
    }
    targets.push(()=>goal)
    return run(context,targets,undefined,10)
  }

  async function gait(presetId,values) {
    const preset=gaitPresets.find(p=>p.id===presetId)
    check(preset,'Unknown gait preset.')
    if (values===undefined) values=preset.defaults
    check(validGait(presetId,values) && Array.from(values).every(Number.isFinite),'Check the six gait settings and their ranges.')
    const {mode,slot}=preset, template=MODE[mode], source=controls()
    const goal=source.gait(presetId,values)
    // Scale both placement and speed normalization so pace changes travel
    // without changing which of the edited targets is active.
    const def={...template,max:template.max*values[0]/100}
    const runtime=new ModeRuntime(def,{modeTargets:()=>({...source.modes[mode],[slot]:goal})},skel.reference)
    const velocity=def.targets.find(([name])=>name===slot)[1].map(v=>v*def.max)
    const movement={facing:[1,0],velocity}
    const place=root=>runtime.evaluate(movement,root).poses
    return run(source.modes[mode].Idle.map(copyPose),[place,place,place],def.tokens,def.early)
  }

  function dispose() {
    closed=true
    release()
    maker=null
  }
  return {transition,gait,dispose,prepare:()=>exclusive(()=>{})}
}
