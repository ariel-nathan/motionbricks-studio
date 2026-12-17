export const configure=()=>request('/api/config')
export async function request(url,body){
 const res=await fetch(url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-MotionBricks':'studio'},body:JSON.stringify(body)})
 const data=await res.json()
 if(!res.ok)throw Error(data.error||'Studio could not complete this action')
 return data
}
export function connect({command,library,update,readState,notify}){
 const channel=new EventSource('/api/events')
 const activity=[]
 let client=null,connected=false,active=false,allow=localStorage.getItem('motionbricks.live')!=='off'
 const log=(text)=>{
  activity.unshift({text,time:new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})})
  activity.splice(8)
  update()
 }
 async function focus(){
  if(!client)return
  try{
   await request('/api/activity',{id:client,allow,state:readState()})
   connected=true
  }catch{connected=false}
  update()
 }
 const on=(event,fn)=>channel.addEventListener(event,e=>fn(JSON.parse(e.data)))
 on('session',async({id})=>{client=id;await focus();library()})
 channel.onerror=()=>{client=null;connected=false;update()}
 on('library',library)
 on('command',async({id,name,args})=>{
  active=true
  update()
  let result
  try{
   if(!allow)throw Error('This tab has disabled live control.')
   result=await command(name,args,{job:id,client})
   log(name.replaceAll('_',' ')+(args.name?' · '+args.name:''))
  }catch(e){
   result={error:e.message}
   log('Failed · '+name.replaceAll('_',' '))
  }
  try{await request('/api/reply',{id,client,result})}catch(e){notify(e.message)}
  active=false
  await focus()
 })
 window.addEventListener('focus',focus)
 window.addEventListener('pagehide',()=>channel.close())
 window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
 return {get connected(){return connected},get active(){return active},get allow(){return allow},activity,focus,
  setAllow(value){allow=value;localStorage.setItem('motionbricks.live',value?'on':'off');focus()}}
}
