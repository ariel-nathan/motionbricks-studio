// The bridge exposes four-frame pose windows only. The playground remains
// usable with its starter controls if the local workspace is unavailable.
function validWindow(poses,skel){
 return Array.isArray(poses)&&poses.length===4&&poses.every(frame=>
  Array.isArray(frame)&&frame.length===skel.names.length&&frame.every((joint,index)=>
   Array.isArray(joint)&&joint.length===7&&joint.every(Number.isFinite)&&
   Math.abs(Math.hypot(...joint.slice(3))-1)<1e-3&&
   (index===0||joint.slice(0,3).every((v,k)=>Math.abs(v-skel.reference[index][k])<1e-3))))
}

export async function addSaved(source,skel){
 let rows
 try{
  const response=await fetch('/api/poses',{cache:'no-store',signal:AbortSignal.timeout(8000)})
  if(!response.ok)throw Error('HTTP '+response.status)
  rows=await response.json()
  if(!Array.isArray(rows))throw Error('Invalid list')
 }catch(error){
  console.warn('Workspace poses unavailable. Using the starter controls.',error.message)
  return 0
 }
 const known=new Set(source.library.map(item=>item.id))
 const added=[]
 for(const item of rows){
  if(!item||typeof item.id!=='string'||!/^[a-z][a-z0-9-]{0,127}$/.test(item.id)||
     typeof item.label!=='string'||!item.label.trim()||item.label.length>128||!validWindow(item.poses,skel))continue
  const id='workspace/'+item.id
  if(known.has(id))continue
  known.add(id)
  added.push({id,label:item.label,clip:id,time:0,category:'Workspace',poses:item.poses})
 }
 source.library.unshift(...added)
 return added.length
}
