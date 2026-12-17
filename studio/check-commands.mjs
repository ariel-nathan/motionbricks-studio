// Headless smoke test. No model, open tab or MCP installation needed.
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
const temp=mkdtempSync(join(tmpdir(),'mb-commands-'))
process.env.MOTIONBRICKS_HOME=temp
try{
 const {execute}=await import('./commands.mjs')
 const {skel,getPoses}=await import('./workspace.mjs')
 const {readPack}=await import('./pack.mjs')
 const status=await execute('studio_status')
 assert.equal(status.connected,false)
 assert.equal(status.saved,0)
 assert.equal(status.motions,12)
 assert.equal((await execute('describe_rig')).joints.length,77)
 const pose=await execute('create_pose',{name:'Take 1',base:'wave',frame:25,rotations:[{joint:'Head',x:-18}]})
 assert.equal(pose.frames,1)
 const at=await execute('inspect_motion',{id:pose.id,joints:['Head']})
 assert.equal(at.joints.length,1)
 const c=await execute('create_motion',{name:'Turn',base:pose.id,duration:1.2,keyframes:[
  {frame:0},{frame:18,rotations:[{joint:'Head',x:20}]},{frame:36}]})
 assert.equal(c.frames,37)
 const seq=await execute('compose_motion',{name:'Turn and reach',segments:[{id:c.id},{id:'reach',to:66,transition:.4}]})
 assert.equal(seq.frames,115)
 const poses=getPoses()
 assert.equal(poses.length,15)
 assert(poses.every(p=>p.poses.length===4))
 const single=poses.find(p=>p.id===pose.id)
 assert.deepEqual(single.poses[0],single.poses[3])
 const ids=[pose.id,c.id,seq.id]
 for(const format of ['glb','json','bvh','zip']){
  const exp=await execute('export_pack',{name:'Demo',format,ids:format==='bvh'?[seq.id]:ids})
  assert.equal(dirname(dirname(exp.path)),join(temp,'exports'))
  const bytes=readFileSync(exp.path)
  const back=await readPack(skel,bytes,format)
  assert.equal(back.at(-1).frames.length,seq.frames)
  if(format==='zip'){
   bytes[bytes.length-310]^=1
   await assert.rejects(readPack(skel,bytes,format))
  }
  if(format==='json'){
   const data=JSON.parse(bytes)
   data.clips[1].frames[0][5][1]+=2
   await assert.rejects(readPack(skel,Buffer.from(JSON.stringify(data)),format))
  }
 }
 for(const [name,args] of [
  ['inspect_motion',{id:'../outside'}],['create_pose',{name:'../file'}],
  ['create_motion',{base:'walk',name:'Invalid',speed:0}],['inspect_motion',{id:'walk',frame:900}],
  ['create_pose',{name:'Broken',rotations:[{joint:'missing',z:12}]}],
  ['export_pack',{name:'Demo',ids:['walk','walk']}],['capture_view',{}]
 ])await assert.rejects(execute(name,args))
 assert.equal(readdirSync(join(temp,'motions')).length,3)
 writeFileSync(join(temp,'motions',c.id+'.mbc'),'bad')
 assert.equal(getPoses().length,14)
 console.log('Workspace, keyframes, composition, four export formats, damaged files and invalid inputs passed.')
}finally{
 rmSync(temp,{recursive:true,force:true})
}
