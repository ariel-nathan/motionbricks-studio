// Offline. Only the local rest rig, generators and the starter pack are needed.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {Q} from '../web/src/motionbricks.js'
import {loadPoseSource} from '../playground/src/posesource.js'
import {makeLibrary,validateRecipe} from './library.mjs'
import {author} from './author.mjs'
import {addSaved} from './saved.mjs'

const root=import.meta.dirname,read=path=>readFileSync(join(root,path))
const hash=b=>createHash('sha256').update(b).digest('hex')
const rig=JSON.parse(read('../playground/data/soma_skeleton.json'))
rig.index=Object.fromEntries(rig.names.map((n,i)=>[n,i]))
const built=makeLibrary(rig,Q)
const bytes=read('packs/starter/pose_library.bin')
const json=read('packs/starter/pose_library.json'),meta=JSON.parse(json)
const record=JSON.parse(read('packs/starter/record.json'))
assert.equal(hash(bytes),record.output.binary)
assert.equal(hash(json),record.output.json)
assert.equal(hash(Buffer.from(built.data.buffer)),hash(bytes),'Regenerate the current starter pack')
for(const [field,file] of Object.entries({math:'../web/src/motionbricks.js',rig:'../playground/data/soma_skeleton.json',
 generator:'original-targets.js',author:'author.mjs',library:'library.mjs'})){
 assert.equal(hash(read(file)),record.inputs[field],'Stale '+field)
}
assert.deepEqual({...built.metadata,bin:{...built.metadata.bin,sha256:hash(bytes)}},meta)
assert.equal(record.inputs.performance,null)
assert.deepEqual(record.inputs.recipes,[])
assert.deepEqual(record.inputs.replacements,[])
assert.doesNotMatch(json.toString(),/\.bvh\b|nvidia_samples|__A\d{3}/i)
assert.equal(record.name,'starter')
assert.deepEqual(record.counts,{joints:77,targets:21,windows:41,loops:6,interactions:4})
assert.equal(meta.library.length,record.counts.windows)
assert.equal(meta.library.filter(x=>x.category==='Poses').length,8)
assert.deepEqual(Object.keys(meta.clips),['breath','glance','stretch','shift','low','seat'])
for(const e of meta.library)assert.deepEqual(e.poses.shape,[4,77,7],e.id)
assert.equal(new Set(meta.library.map(x=>x.id)).size,meta.library.length)
const fetchWas=globalThis.fetch
let src,bad=false
try{
 globalThis.fetch=async url=>{
  if(url==='test/pose_library.json')return new Response(json)
  if(url==='test/pose_library.bin'){
   const b=Buffer.from(bytes)
   if(bad)b[42]^=1
   return new Response(b)
  }
  throw Error('Unexpected resource '+url)
 }
 src=await loadPoseSource('test/',{keepData:true})
 bad=true
 await assert.rejects(loadPoseSource('test/'),/hash mismatch/)
}finally{globalThis.fetch=fetchWas}
assert.equal(src.clipNames.length,record.counts.loops)
assert.equal(src.primitiveNames.length,4)
for(const id of src.clipNames){
 const c=src.clip(id),key=src.library.find(k=>k.clip===id)
 assert.equal(c.source,'studio/'+id)
 assert.equal(c.rate,30)
 assert.equal(c.loop,true)
 assert.deepEqual(key.poses,c.frames.slice(0,4))
 assert.equal(key.time,0)
 assert(c.frames[0].every((joint,j)=>joint.every((v,i)=>Math.abs(v-c.frames.at(-1)[j][i])<1e-5)),id+' loop seam')
}
const item={id:'new-pose',label:'Study <1>',poses:src.library[0].poses}
try{
 const rows=[item,item,{...item,id:'bad-size',poses:[item.poses[0]]},{...item,id:'<unsafe>'}]
 const invalid=structuredClone(item)
 invalid.id='bad-rotation'
 invalid.poses[2][5][3]=4
 rows.push(invalid)
 globalThis.fetch=async path=>{
  assert.equal(path,'/api/poses')
  return Response.json(rows)
 }
 assert.equal(await addSaved(src,rig),1)
 assert.equal(await addSaved(src,rig),0)
 assert.equal(src.library[0].id,'workspace/new-pose')
 assert.equal(src.library[0].label,item.label)
 assert.equal(src.library.length,meta.library.length+1)
 assert.equal(src.raw.metadata.library.length,meta.library.length,'Saved entries mutated the base')
}finally{globalThis.fetch=fetchWas}
const maker=author(rig,Q)
const jog={version:3,preset:'gait_forward_jog',label:'Spring jog',values:[103,115,-1,3,4,98]}
const withJog=makeLibrary(rig,Q,{author:maker,replace:[jog]})
const jogClip=meta=>meta.library.find(w=>w.id==='forward Jog').poses
const windowBytes=(m,ref)=>m.data.slice(ref.offset,ref.offset+4*77*7)
const active=jogClip(withJog.metadata)
assert.deepEqual(active,withJog.metadata.modes.locomotion_bs1_linear.targets.find(t=>t.name==='Jog').poses)
assert.deepEqual(withJog.metadata.replaced,[jog.preset])
assert.deepEqual(windowBytes(withJog,active),Float32Array.from(maker.gait(jog.preset,jog.values).flat(2)))
assert.notDeepEqual(windowBytes(withJog,active),windowBytes(built,jogClip(meta)))
for(const slot of meta.library.filter(w=>w.id!=='forward Jog'))
 assert.deepEqual(windowBytes(withJog,slot.poses),windowBytes(built,slot.poses),slot.id+' changed with Jog')
assert.throws(()=>makeLibrary(rig,Q,{replace:[jog,jog]}),/duplicate/)
assert.throws(()=>validateRecipe({...jog,preset:'gait_forward_missing'}),/Unknown gait/)
assert.throws(()=>validateRecipe({...jog,values:[70,63,-1,5,-2,104]}),/range/)
assert.throws(()=>validateRecipe({...jog,values:[97.5,...jog.values.slice(1)]}),/range/)
const simple={version:1,preset:'shade',label:'Look into light',values:[1,5,-24,-7,18,100]}
const recipes=[simple,jog]
const options={author:maker,recipes}
const a=makeLibrary(rig,Q,options)
const browser=makeLibrary(rig,Q,{...options,base:src.raw})
assert.deepEqual(a.metadata,browser.metadata)
assert.equal(hash(Buffer.from(a.data.buffer)),hash(Buffer.from(browser.data.buffer)),'Browser and CLI exports differ')
assert.equal(a.metadata.library.length,43)
assert.deepEqual(windowBytes(a,jogClip(a.metadata)),windowBytes(built,jogClip(meta)))
assert.deepEqual(windowBytes(a,a.metadata.library.at(-1).poses),windowBytes(withJog,active))
assert.equal(src.raw.metadata.bin.sha256,hash(bytes))
assert.throws(()=>validateRecipe({...simple,values:[32,145,124,1]}),/range/)
assert.throws(()=>validateRecipe({...simple,values:Array(6)}),/range/)
assert.throws(()=>validateRecipe({...simple,label:'../sample'}),/short name/)
assert.throws(()=>validateRecipe({...simple,version:2}),/v1 pose/)
assert.throws(()=>makeLibrary(rig,Q,{replace:[simple]}),/v3 gait/)
assert.throws(()=>makeLibrary(rig,Q,{...options,recipes:[simple,simple]}),/Duplicate pose/)
const template={version:1,axes:meta.axes,sample_rate:30,credit:'Test artist',rights:'Round trip test',
 joint_names:rig.names,clips:[{slot:'loop.glance',frames:src.clip('glance').frames,focus:12}]}
const test=performance=>makeLibrary(rig,Q,{author:maker,performance})
const imported=test(template)
assert.deepEqual(imported.metadata.contributed_slots,['loop.glance'])
assert.equal(imported.metadata.clips.glance.frames.shape[0],template.clips[0].frames.length)
assert.equal(imported.metadata.clips.glance.focus,12)
const glance=imported.metadata.library.find(x=>x.id==='glance')
assert.equal(glance.time,12/30)
assert.deepEqual(windowBytes(imported,glance.poses),Float32Array.from(template.clips[0].frames.slice(12,16).flat(2)))
const recording=test({...template,clips:[{slot:'pose.Custom pose',frames:template.clips[0].frames,first:12}]})
assert.equal(recording.metadata.library.find(x=>x.id==='Custom pose').category,'Recorded')
assert.throws(()=>test({...template,clips:[{...template.clips[0],focus:121}]}),/Invalid loop focus/)
assert.throws(()=>test({...template,credit:''}),/credit|creator/)
assert.throws(()=>test({...template,rights:' '}),/rights/)
assert.throws(()=>makeLibrary(rig,Q,{replace:[jog],performance:{
 ...template,clips:[{slot:'forward.Jog',frames:maker.modes.forward.Jog}]
}}),/duplicate/)
assert.throws(()=>test({...template,sample_rate:60}),/Hz/)
assert.throws(()=>test({...template,joint_names:rig.names.slice(1)}),/Rig/)
assert.throws(()=>test({...template,clips:[{...template.clips[0],slot:'loop.unknown'}]}),/Unknown loop/)
for(const [edit,pattern] of [
 [frames=>frames.at(-1)[0][0]+=1,/repeat/],
 [frames=>frames[1][2][1]+=1,/Bone/],
 [frames=>frames[2][0][0]=Infinity,/quaternion/],
 [frames=>frames[3][0][6]=4,/unit quaternion/]
]){
 const item=structuredClone(template)
 edit(item.clips[0].frames)
 assert.throws(()=>test(item),pattern)
}
console.log('Verified '+meta.library.length+' pose windows, '+src.clipNames.length+' loops, '+src.primitiveNames.length+' interactions and input hashes.')
console.log('CLI and browser agree on '+a.data.byteLength+' bytes. Workspace import, replacement, loop import and rejection checks passed.')
if(process.argv[2]==='--blender'){
 // Optional end-to-end Blender check with real Studio JSON and ZIP files.
 // Keep the output under ignored review/ for inspection.
 const {mkdtempSync,mkdirSync,writeFileSync}=await import('node:fs')
 const {spawnSync}=await import('node:child_process')
 const {buildPack,readPack}=await import('./pack.mjs')
 const {validateClip}=await import('./workspace.mjs')
 const {essentials}=await import('./essentials.mjs')
 const clips=essentials(rig,Q)
 const cycle=clips.find(c=>c.id==='walk'),wave=clips.find(c=>c.id==='wave')
 const takes=[cycle,{label:'Still',frames:[wave.frames[wave.focus]],loop:false,focus:0},
  {label:'Entry',frames:wave.frames.slice(0,15),loop:false,focus:3}]
 mkdirSync(join(root,'review'),{recursive:true})
 const out=mkdtempSync(join(root,'review','blender-'))
 const run=(blend,...args)=>{
  const options=['--background','--factory-startup','--disable-autoexec',...(blend?[blend]:[]),
   '--python-exit-code','1','--python',join(root,'blender-pose.py'),'--',...args]
  const result=spawnSync(process.env.BLENDER_PATH||'blender',options,{encoding:'utf8',windowsHide:true})
  if(result.error)throw result.error
  assert.equal(result.status,0,result.stdout+'\n'+result.stderr)
 }
 for(const format of ['json','zip']){
  const {bytes}=await buildPack(rig,takes,'Test motions',format)
  writeFileSync(join(out,'test.'+format),bytes)
 }
 for(const [index,clip] of takes.entries()){
  const source=join(out,index?'test.json':'test.zip'),blend=join(out,index+'.blend'),result=join(out,index+'.json')
  run(null,'make','--motion',source,'--clip',String(index+1),'--output',blend)
  run(blend,'export','--output',result)
  const [restored]=await readPack(rig,readFileSync(result),'json')
  validateClip(restored)
  assert.equal(restored.label,clip.label)
  assert.equal(restored.loop,clip.loop)
  assert.equal(restored.focus,clip.focus)
  assert.equal(restored.frames.length,clip.frames.length)
  let position=0,angle=0
  for(const [i,pose] of restored.frames.entries())for(const [j,joint] of pose.entries()){
   const target=clip.frames[i][j]
   position=Math.max(position,Math.hypot(...joint.slice(0,3).map((v,k)=>v-target[k])))
   const qa=Q.norm(joint.slice(3)),qb=Q.norm(target.slice(3))
   const dot=qa.reduce((value,v,k)=>value+v*qb[k],0)
   angle=Math.max(angle,2*Math.acos(Math.min(1,Math.abs(dot))))
  }
  assert(position<.00002&&angle<.0001)
  console.log(clip.label,clip.frames.length+' frames, max '+(position*1000).toFixed(5)+' mm and '+(angle*180/Math.PI).toFixed(5)+' degrees.')
 }
 console.log('Studio round trip passed. Files in '+out)
}else if(process.argv[2]){
 const perf=JSON.parse(readFileSync(process.argv[2]))
 const roundTrip=test(perf)
 const loop=perf.clips[0],key=loop.slot.slice(5)
 const take=src.clip(key)
 assert(take,'Pass a loop exported from an unchanged Blender template')
 assert.equal(roundTrip.metadata.clips[key].focus,meta.clips[key].focus)
 assert.equal(take.frames.length,loop.frames.length)
 let dist=0,turn=0
 for(const [i,pose] of loop.frames.entries())for(const [j,row] of pose.entries()){
  const ref=take.frames[i][j]
  dist=Math.max(dist,Math.hypot(...row.slice(0,3).map((x,k)=>x-ref[k])))
  const q=Q.norm(row.slice(3)),r=Q.norm(ref.slice(3))
  turn=Math.max(turn,2*Math.acos(Math.min(1,Math.abs(q.reduce((s,v,i)=>s+v*r[i],0)))))
 }
 assert(dist<.00002&&turn<.0001)
 console.log(key,loop.frames.length+' Blender frames, max '+(dist*1000).toFixed(5)+' mm and '+(turn*180/Math.PI).toFixed(5)+' degrees.')
}
