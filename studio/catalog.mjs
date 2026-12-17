import {fkPositions} from '../playground/src/kin.js'

export function summary(clip){
 const {id,label,category,loop,focus=0,created,source}=clip
 const frames=clip.frames.length
 return {id,label,category,frames,loop,duration:+((frames-1)/30).toFixed(4),focus,created,source}
}
const thumbBones=['Head','Neck1','Hips',...['Left','Right'].flatMap(side=>['Arm','ForeArm','Hand','Leg','Shin','Foot','ToeEnd'].map(n=>side+n))]
export function metadata(skel,clip){
 const meta=summary(clip)
 const at=fkPositions(skel,clip.frames[meta.focus])
 meta.points=thumbBones.map(b=>at[skel.index[b]].map((n,i)=>+((i<2?n-at[0][i]:n).toFixed(3))))
 return meta
}
