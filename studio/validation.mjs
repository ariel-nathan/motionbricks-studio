export const check=(ok,message)=>{if(!ok)throw new Error(message)}
export const validId=id=>typeof id==='string'&&/^[a-z][a-z0-9-]{0,127}$/.test(id)
export function cleanLabel(name){
 check(typeof name==='string'&&name.trim().length>0&&name.length<=64&&!/[\\/\x00-\x1f\x7f]/.test(name),'Name your motion using 1–64 characters without slashes')
 return name.trim()
}
export function validateMotion(skel,clip){
 const {frames,loop}=clip??{}
 check(Array.isArray(frames)&&frames.length>0&&frames.length<=601,'A pose or motion must have 1–601 frames at 30 fps')
 check(typeof loop==='boolean','Set loop to true or false')
 for(const pose of frames){
  check(Array.isArray(pose)&&pose.length===skel.names.length,'Expected the 77-joint SOMA rig')
  for(let i=0;i<pose.length;i++){
   const j=pose[i]
   check(Array.isArray(j)&&j.length===7&&j.every(Number.isFinite),'Each joint needs XYZ and a quaternion')
   check(Math.abs(Math.hypot(j[3],j[4],j[5],j[6])-1)<.001,'Expected a unit quaternion at '+skel.names[i])
   for(let k=0;k<3;k++)check(i?Math.abs(j[k]-skel.reference[i][k])<.0001:Math.abs(j[k])<=100,'Translation outside the rig at '+skel.names[i])
  }
 }
 return clip
}
