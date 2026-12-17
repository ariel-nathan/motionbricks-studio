import {fkPositions} from '../playground/src/kin.js'
const $=id=>document.getElementById(id)
const bones=[[1,3,4,5],[1,10,11,12],[2,6,7,8,9],[2,13,14,15,16]]
const names=['Head','Neck1','Hips',...['Left','Right'].flatMap(s=>['Arm','ForeArm','Hand','Leg','Shin','Foot','ToeEnd'].map(n=>s+n))]
function points(skel,pose){
 const at=fkPositions(skel,pose)
 return names.map(b=>at[skel.index[b]].map((n,i)=>i<2?n-at[0][i]:n))
}
function drawFigure(ctx,pts,x,y,h,ink){
 const k=h/1.94
 const p=pts.map(([u,v,w])=>[x+k*(.84*u-.54*v),y+h*.96-k*w])
 ctx.strokeStyle=ctx.fillStyle=ink
 ctx.lineCap='round';ctx.lineJoin='round'
 function line(ids,width){
  ctx.beginPath()
  ctx.lineWidth=width*k
  for(const i of ids)ctx.lineTo(...p[i])
  ctx.stroke()
 }
 ctx.globalAlpha=.65
 line(bones[0],.097);line(bones[2],.118)
 ctx.globalAlpha=1
 line([2,1],.195);line([1,0],.09)
 line(bones[1],.105);line(bones[3],.121)
 ctx.beginPath();ctx.arc(p[0][0],p[0][1]-.053*k,.135*k,0,Math.PI*2);ctx.fill()
}
export function glyph(meta){
 const canvas=document.createElement('canvas')
 canvas.className='glyph';canvas.width=96;canvas.height=102
 drawFigure(canvas.getContext('2d'),meta.points,47,6,94,'#e6e8f0')
 return canvas
}
export function filmstrip(skel,seek){
 let clip,keys=[],pending=false
 const strip=$('strip'),rail=$('rail')
 function draw(){
  pending=false
  if(!clip)return
  const w=rail.clientWidth,h=rail.clientHeight,d=Math.max(2,devicePixelRatio||1)
  if(!w||!h)return
  strip.width=w*d;strip.height=h*d
  const ctx=strip.getContext('2d')
  ctx.scale(d,d)
  const last=clip.frames.length-1
  const step=[1,2,5,10,15,20,30,60,90,120,150,300].find(n=>last/n<w/40)||300
  const top=h<45?14:23,bh=h-top
  ctx.font='10px Consolas, monospace'
  for(let i=0;i<=last;i++){
   const x=w*i/(last||1)
   if(i%step===0&&(i===0||i===last||x<w-22)||i===last){
    ctx.fillStyle='#a2a7b1';ctx.textAlign=i===0?'left':i===last?'right':'center'
    ctx.fillText(i,x,9)
   }
   if(h>45&&(i%Math.max(1,Math.round(step/5))===0||i===last)){
    ctx.fillStyle='#52555d';ctx.fillRect(Math.round(x),i%step?18:15,1,i%step?3:6)
   }
  }
  ctx.fillStyle='#30392a';ctx.strokeStyle='#536641'
  ctx.beginPath();ctx.roundRect(.5,top+.5,w-1,bh-1,5);ctx.fill();ctx.stroke()
  const count=Math.max(1,Math.min(last+1,Math.floor(w/Math.max(42,bh*1.2))))
  const inc=w/count
  for(let i=0;i<count;i++){
   const n=Math.round(last*(i+.5)/count)
   if(i){ctx.fillStyle='#445039';ctx.fillRect(i*inc,top+3,1,bh-6)}
   drawFigure(ctx,points(skel,clip.frames[n]),inc*(i+.5),top+3,bh-6,'#c3e393')
  }
  $('markers').replaceChildren(...keys.map(({frame})=>{
   const b=document.createElement('button')
   b.style.left=100*frame/(last||1)+'%'
   b.title='Pose key · frame '+frame;b.setAttribute('aria-label',b.title)
   b.onclick=()=>seek(frame)
   return b
  }))
 }
 function queue(){if(!pending){pending=true;requestAnimationFrame(draw)}}
 new ResizeObserver(queue).observe(rail)
 $('timeline').oninput=e=>seek(+e.target.value)
 return {set(c,k){clip=c;keys=k;queue();$('timeline').max=c.frames.length-1},
  update(n){
   $('timeline').value=n
   const last=clip.frames.length-1
   $('now').textContent=String(n).padStart(2,'0')
   $('end').textContent=String(last).padStart(2,'0')
   $('cursor').style.left=100*n/(last||1)+'%'
  }}
}
