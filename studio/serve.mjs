// Loopback-only editor. Serve an explicit asset list, never workspace paths.
import {createServer} from 'node:http'
import {createReadStream,existsSync,readFileSync,statSync,mkdirSync,writeFileSync,renameSync,watch} from 'node:fs'
import {join,dirname,extname} from 'node:path'
import {parseArgs} from 'node:util'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {home,list,getPoses,getClip,cleanLabel,saveClip,validateClip,check} from './workspace.mjs'
import {liveFile,hasModel} from './commands.mjs'

const studio=import.meta.dirname,root=dirname(studio)
const {values:{port,pack}}=parseArgs({options:{port:{type:'string',default:'3861'},pack:{type:'string',default:'starter'}}})
if(!/^[a-z][a-z0-9-]{0,35}$/.test(pack)||!/^\d{2,5}$/.test(port)||+port>65535||String(+port)!==port)throw Error('Invalid pack or port')
const folder=join(studio,'packs',pack)
const packAvailable=existsSync(join(folder,'record.json'))
const routes=new Map()
if(packAvailable){
 const record=JSON.parse(readFileSync(join(folder,'record.json')))
 for(const [filename,key] of [['pose_library.json','json'],['pose_library.bin','binary']]){
  const path=join(folder,filename)
  if(createHash('sha256').update(readFileSync(path)).digest('hex')!==record.output[key])throw Error('Pack mismatch. Rebuild '+pack)
  routes.set('/playground/data/studio/'+filename,path)
 }
}
for(const path of ['web/model/soma_f16.bin','web/model/soma_f16.json','playground/data/soma_skeleton.json',
 ...['motionbricks','loader','ops','runtime','fuse'].map(n=>'web/src/'+n+'.js'),
 ...['main','movement','character','kin','posesource','metrics','scenarios','render','primitives'].map(n=>'playground/src/'+n+'.js'),
 ...['three.module','three.core'].map(n=>'playground/node_modules/three/build/'+n+'.js')])routes.set('/'+path,join(root,path))
for(const name of ['studio','author','original-targets','figure','figure-model','figure-rotate','validation','editing','inference','exchange','saved','pack','zip','icons','panels','timeline','bridge']){
 const file=name+(name==='original-targets'?'.js':'.mjs')
 routes.set('/studio/'+file,join(studio,file))
}
for(const file of ['studio.css','logo.svg','github.svg'])routes.set('/studio/'+file,join(studio,file))
const playgroundPage=()=>readFileSync(join(root,'playground/index.html'),'utf8')
 .replace('<head>','<head><meta name="playground-poses" content="data/studio/">')
 .replace('<body>','<body><a href="/" id="studioLink" style="position:fixed;bottom:65px;left:12px;z-index:2;color:#e5ff95;background:#202226;padding:8px 12px;border-radius:6px;text-decoration:none;font-weight:600">← MotionBricks Studio</a>')
const mime={'.svg':'image/svg+xml','.js':'text/javascript','.mjs':'text/javascript','.bin':'application/octet-stream','.css':'text/css','.json':'application/json'}
const token=randomBytes(32).toString('hex')
const clients=new Map(),jobs=new Map()
function active(){
 return [...clients.values()].filter(c=>c.allow).sort((a,b)=>b.active-a.active)[0]
}
const send=(res,event,data)=>res.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n')
function publish(){
 const file=liveFile+'.'+randomUUID()
 writeFileSync(file,JSON.stringify({port:Number(port),token}),{flag:'wx',mode:0o600})
 renameSync(file,liveFile)
}
function events(res){
 const id=randomUUID()
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store',Connection:'keep-alive'})
 const client={id,res,allow:false,active:0}
 clients.set(id,client)
 send(res,'session',{id})
 const timer=setInterval(()=>res.write(': connected\n\n'),15000)
 res.on('close',()=>{
  clients.delete(id)
  clearInterval(timer)
  for(const job of jobs.values())if(job.client===client)job.end({error:'Studio tab closed during request'})
 })
}
function dispatch({name,args}){
 const c=active()
 if(name==='studio_status')return {connected:!!c,active:c?.state}
 check(c,'Open Studio and enable live control under Agents.')
 check(['capture_view','preview_motion','generate_transition','generate_gait'].includes(name),'Unsupported live operation')
 check(![...jobs.values()].some(job=>job.client===c),'Studio is handling a live operation. Try again shortly.')
 return new Promise(resolve=>{
  const id=randomUUID()
  const end=value=>{clearTimeout(timer);jobs.delete(id);resolve(value)}
  const timer=setTimeout(()=>end({error:'Studio did not answer. Bring its tab to the front and retry.'}),135000)
  jobs.set(id,{client:c,end})
  send(c.res,'command',{id,name,args})
 })
}
mkdirSync(join(home,'motions'),{recursive:true})
let refresh
const watcher=watch(join(home,'motions'),(_,name)=>{
 if(name&&!name.endsWith('.mbc'))return
 clearTimeout(refresh)
 refresh=setTimeout(()=>{for(const c of clients.values())send(c.res,'library',{})},80)
})
watcher.unref()
async function readJSON(req,max){
 check(req.headers['content-type']?.split(';')[0]==='application/json','Expected JSON')
 const chunks=[]
 let size=0
 for await(const chunk of req){size+=chunk.length;check(size<=max,'Request too large');chunks.push(chunk)}
 return JSON.parse(Buffer.concat(chunks).toString())
}
const server=createServer(async(req,res)=>{
 const finish=(code,text='',type='text/plain; charset=utf-8')=>res.writeHead(code,{'Content-Type':type,'Content-Length':Buffer.byteLength(text)}).end(req.method==='HEAD'?undefined:text)
 const json=(body,code=200)=>finish(code,JSON.stringify(body),'application/json')
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Cross-Origin-Resource-Policy','same-origin')
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('X-Frame-Options','DENY')
 const host=req.headers.host,origin=req.headers.origin
 if(!['127.0.0.1:'+port,'localhost:'+port].includes(host)||origin&&origin!=='http://'+host)return finish(403)
 if(['cross-site','same-site'].includes(req.headers['sec-fetch-site'])&&req.headers['sec-fetch-mode']!=='navigate')return finish(403)
 try{
  const path=new URL(req.url,'http://127.0.0.1').pathname
  if(req.method==='POST'){
   if(path==='/agent'){
    if(origin||req.headers.authorization!=='Bearer '+token)return finish(403)
    return json(await dispatch(await readJSON(req,16384)))
   }
   if(origin!=='http://'+host||req.headers['x-motionbricks']!=='studio')return finish(403)
   if(path==='/api/activity'){
    const {id,allow,state}=await readJSON(req,1024)
    const c=clients.get(id)
    check(c,'Reconnect the Studio tab')
    c.allow=allow===true
    c.active=Date.now()
    c.state=state
    if(c.allow)publish()
    return json({ok:true})
   }
   if(path==='/api/reply'){
    const {client,id,result}=await readJSON(req,10*1024*1024)
    const job=jobs.get(id)
    check(job&&job.client.id===client,'Live request is no longer active')
    job.end(result)
    return json({ok:true})
   }
   if(path==='/api/save'){
    const data=await readJSON(req,10*1024*1024)
    const job=jobs.get(data.job)
    const source=job&&job.client.id===data.client?'agent':'studio'
    cleanLabel(data.name)
    validateClip(data)
    return json(saveClip(data.name,data,source))
   }
   return finish(404)
  }
  if(!['GET','HEAD'].includes(req.method))return finish(405)
  if(path==='/api/events'&&req.method==='GET')return events(res)
  if(path==='/api/library')return json({motions:list({points:true})})
  if(path==='/api/poses')return json(getPoses())
  if(path==='/api/config')return json({model:hasModel(),playground:packAvailable,command:'node',entry:join(studio,'mcp.mjs').replaceAll('\\','/'),
   installed:existsSync(join(studio,'mcp/node_modules/@modelcontextprotocol/sdk/package.json')),custom:process.env.MOTIONBRICKS_HOME?home.replaceAll('\\','/'):null})
  if(path.startsWith('/api/clip/'))return json(getClip(path.slice('/api/clip/'.length)))
  if(path==='/'||path==='/studio.html')return finish(200,readFileSync(join(studio,'studio.html'),'utf8'),'text/html; charset=utf-8')
  if(path==='/playground')return res.writeHead(302,{Location:'/playground/'+new URL(req.url,'http://127.0.0.1').search}).end()
  if(path==='/playground/'||path==='/playground/index.html'){
   if(!packAvailable)return finish(404,'Prepare the playground with node studio/build.mjs and restart Studio.')
   return finish(200,playgroundPage(),'text/html; charset=utf-8')
  }
  const file=routes.get(path)
  if(!file||!existsSync(file))return finish(404,'Missing local asset')
  const {size,mtimeMs}=statSync(file)
  const headers={'Accept-Ranges':'bytes','Content-Type':mime[extname(file)],ETag:'"'+size+'-'+Math.round(mtimeMs)+'"','Cache-Control':'no-cache'}
  const range=req.method==='GET'&&req.headers.range
  let start=0,end=size-1
  if(range){
   const parts=/^bytes=(\d+)-(\d*)$/.exec(range)
   start=parts?Number(parts[1]):-1
   if(parts?.[2])end=Math.min(end,Number(parts[2]))
   if(start<0||start>end)return res.writeHead(416,{'Content-Range':'bytes */'+size}).end()
   headers['Content-Range']='bytes '+start+'-'+end+'/'+size
  }
  headers['Content-Length']=end-start+1
  res.writeHead(range?206:200,headers)
  if(req.method==='HEAD')return res.end()
  const stream=createReadStream(file,{start,end})
  stream.on('error',()=>res.destroy())
  res.once('close',()=>stream.destroy())
  stream.pipe(res)
 }catch(e){
  if(!res.headersSent)json({error:e.code?'Could not access the local workspace':e.message},400)
  else res.destroy()
 }
})
server.listen(Number(port),'127.0.0.1',()=>console.log('MotionBricks Studio http://127.0.0.1:'+port+'/'))
