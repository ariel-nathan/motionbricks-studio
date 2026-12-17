import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {join,extname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {once} from 'node:events'

const dist=join(import.meta.dirname,'dist')
const allowed=new Set(['index.html','studio.js','studio.css','preview.jpg','logo.svg','github.svg','licenses.txt','playground/data/soma_skeleton.json'])
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.html':'text/html; charset=utf-8','.json':'application/json','.jpg':'image/jpeg','.txt':'text/plain'}
export async function preview(port=0){
 const rules=new Map()
 for(const part of readFileSync(join(dist,'_headers'),'utf8').trim().split(/\r?\n\r?\n/)){
  const [path,...lines]=part.split(/\r?\n/)
  rules.set(path,Object.fromEntries(lines.map(line=>{
   const at=line.indexOf(':')
   return [line.slice(0,at).trim(),line.slice(at+1).trim()]
  })))
 }
 const server=createServer((req,res)=>{
  const file=req.url.split('?')[0].slice(1)||'index.html'
  const headers={...rules.get('/*'),...rules.get('/'+file)}
  if(!['GET','HEAD'].includes(req.method)||!allowed.has(file)){
   res.writeHead(404,headers).end()
   return
  }
  const data=readFileSync(join(dist,file))
  res.writeHead(200,{...headers,'Content-Type':types[extname(file)],'Content-Length':data.length}).end(req.method==='HEAD'?undefined:data)
 })
 server.listen(port,'127.0.0.1')
 await once(server,'listening')
 return {server,url:'http://127.0.0.1:'+server.address().port}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 preview(3876).then(({url})=>console.log('MotionBricks browser build at '+url))
}
