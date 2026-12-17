// Requires the local Studio server, Chromium WebGPU and the SOMA F16 conversion.
const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const url=new URL(process.env.STUDIO_URL||'http://127.0.0.1:3861/')
assert(url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))

async function main(){
  const browser=await chromium.launch({
    ...process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:'chromium'},
    args:['--enable-gpu']
  })
  try {
    const p=await browser.newPage()
    const errors=[],model=[]
    p.on('pageerror',e=>errors.push(e.message))
    p.on('request',req=>{
      const u=new URL(req.url())
      if (u.pathname.includes('/web/model/')) model.push([req.method(),u.pathname])
      if (u.origin!==url.origin || /nvidia_samples/.test(u.pathname)) errors.push(u.href)
    })
    // Execute the module in isolation to avoid changing the current Studio file.
    await p.route(url.origin+'/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Motion test</title>'}))
    await p.goto(url.origin+'/')
    await p.evaluate(async()=>{
      const {makeInference}=await import('/studio/inference.mjs')
      const {author}=await import('/studio/author.mjs')
      const {Q}=await import('/web/src/motionbricks.js')
      const {fkWorld,blendPose}=await import('/playground/src/kin.js')
      const skel=await (await fetch('/playground/data/soma_skeleton.json')).json()
      skel.index=Object.fromEntries(skel.names.map((n,i)=>[n,i]))
      const a=author(skel,Q), progress=[]
      const idle={frames:a.modes.forward.Idle}, low={frames:a.modes.crouch.Idle}
      const api=makeInference(skel,(message,fraction)=>progress.push([message,fraction]))
      const bind=fkWorld(skel,skel.reference)
      const pads=['Left','Right'].flatMap(side=>[
        ['Foot',[-.045,0,-.074]],['Foot',[.125,0,-.074]],
        ['ToeBase',[.027,0,-.024]],['ToeBase',[.064,0,-.012]]
      ].map(([joint,[x,y,z]])=>{
        const j=skel.index[side+joint]
        return [j,Q.rotInv(bind[j].slice(3),[-y,z,x])]
      }))
      function checkFloor(frames) {
        let lowest=Infinity
        for(let i=0;i<frames.length*2-1;i++) {
          const j=Math.floor(i/2)
          const pose=i%2?blendPose(frames[j],frames[j+1],.5):frames[j]
          const w=fkWorld(skel,pose)
          for(const [j,v] of pads) lowest=Math.min(lowest,w[j][2]+Q.rot(w[j].slice(3),v)[2])
        }
        if(!(lowest>-.002)) throw Error('Sole below floor by '+(-lowest)+' m')
      }
      Object.assign(window,{skel,api,idle,low,progress,checkFloor,Q})
    })
    const bad=await p.evaluate(async()=>{
      const invalid=structuredClone(idle)
      invalid.frames[0][3][4]=NaN
      const run=p=>p.then(()=>'',e=>e.message)
      return Promise.all([
        run(api.transition({frames:[]},low)),
        run(api.transition(idle,low,{toFrame:4})),
        run(api.transition(invalid,low)),
        run(api.gait('missing')),
        run(api.gait('gait_forward_walk',[500]))
      ])
    })
    assert(bad.every(Boolean))
    assert.equal(model.length,0,'validation must precede model loading')
    await p.route('**/web/model/soma_f16.bin',r=>r.fulfill({status:404}))
    const missing=await p.evaluate(()=>api.transition(idle,low).then(()=>'',e=>e.message))
    assert.match(missing,/soma_f16.bin/)
    await p.unroute('**/web/model/soma_f16.bin')
    const transitions=await p.evaluate(async()=>{
      const records=[]
      const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
      const start={frames:[idle.frames[0]]},end={frames:[low.frames[0]]}
      async function verify(from,to,opts){
        const motion=await api.transition(from,to,opts)
        const a=from.frames[opts?.fromFrame??(from.loop?from.focus:from.frames.length-1)]
        const b=to.frames[opts?.toFrame??(to.loop?to.focus:0)]
        const frames=motion.frames
        if (!exact(a,frames[0]) || !exact(b,frames.at(-1))) throw Error('Endpoint mismatch')
        if (motion.loop || frames.length<18 || frames.length>601) throw Error('Transition length')
        const largest=Math.max(...frames.slice(1).map((p,i)=>Math.hypot(...p[0].slice(0,3).map((n,k)=>n-frames[i][0][k]))))
        if (largest>.35) throw Error('Root jump '+largest)
        checkFloor(frames)
        records.push([frames.length,+largest.toFixed(4)])
      }
      const first=verify(start,end)
      const busy=await api.transition(start,end).then(()=>'',e=>e.message)
      if (!busy.includes('Another motion')) throw Error('Concurrent generation')
      await first
      await verify(low,idle,{fromFrame:1,toFrame:2})
      const remote=structuredClone(start)
      remote.frames[0][0][0]+=6.5
      await verify(start,remote)
      remote.frames[0][0][0]-=13
      await verify(start,remote)
      const wave=await (await fetch('/api/clip/wave')).json()
      await verify(start,wave)
      await verify(wave,start)
      return records
    })
    console.log('Transitions [frame count, largest root step in metres]',transitions)
    if(process.argv.includes('--sweep')){
      const sweep=await p.evaluate(async()=>{
        const {gaitControls,gaitPresets}=await import('/studio/author.mjs')
        const library=await (await fetch('/api/library')).json()
        const clips=await Promise.all(library.motions.filter(c=>!c.created).map(async c=>
          (await fetch('/api/clip/'+c.id)).json()))
        let pairs=0,peak=0,total=0
        for(const a of clips)for(const b of clips){
          if(a.id===b.id)continue
          const {frames}=await api.transition(a,b)
          checkFloor(frames)
          for(let i=1;i<frames.length;i++){
            for(let j=0;j<frames[i].length;j++){
              const angle=Q.angle(frames[i-1][j].slice(3),frames[i][j].slice(3))*180/Math.PI
              if(!(angle<60)) throw Error('Rotation spike '+a.id+' to '+b.id+' at '+i+' '+skel.names[j])
              peak=Math.max(peak,angle)
            }
          }
          pairs++
          total+=frames.length
        }
        let variations=0,gaitFrames=0
        for(const preset of gaitPresets) for(const bound of ['min','max']){
          const values=gaitControls.map(control=>control[bound])
          const {frames}=await api.gait(preset.id,values)
          checkFloor(frames)
          variations++
          gaitFrames+=frames.length
        }
        return {pairs,total,peak,variations,gaitFrames}
      })
      assert(sweep.pairs>0)
      console.log('Starter transitions and extreme gait settings',sweep)
    }
    const gaits=await p.evaluate(async()=>{
      const {gaitPresets}=await import('/studio/author.mjs')
      const records=[]
      for (const preset of gaitPresets) {
        const clip=await api.gait(preset.id,preset.defaults)
        const {frames,path}=clip
        checkFloor(frames)
        const [x,y]=path.at(-1).map((v,i)=>v-path[0][i])
        const forward=({Backward:-x,Left:y,Right:-y})[preset.slot]??x
        if (clip.loop || forward<=1 || frames.length!==path.length) throw Error('Bad gait placement '+preset.id)
        records.push([preset.id,frames.length,+x.toFixed(3),+y.toFixed(3)])
      }
      const a=await api.gait('gait_forward_walk',[70,90,1,3,3,90])
      if (a.frames.at(-1)[0][0]>=records[0][2]) throw Error('Slower pace ignored')
      if (progress.at(-1)[1]!==1 || progress.some(([,f])=>!(f>=0 && f<=1))) throw Error('Invalid progress')
      api.dispose()
      const closed=await api.transition(idle,low).then(()=>'',e=>e.message)
      if (!closed.includes('closed')) throw Error('Disposed inference reopened')
      return records
    })
    console.log('Gaits [preset, frame count, x, y]',gaits)
    assert.equal(model.filter(([method,path])=>method==='GET' && path.endsWith('.json')).length,1)
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
