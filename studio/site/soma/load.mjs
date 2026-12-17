// STUDIO_SOMA is pinned by build.mjs. No network request or GPU allocation
// happens on page load, in the procedural editor or in model-free builds.
export const soma=STUDIO_SOMA
const cacheName='motionbricks-studio-soma-v1'
const MiB=1048576
export const sizeLabel=bytes=>Math.round(bytes/MiB)+' MiB'

export async function cachedBytes(){
 if(!soma)return 0
 try{
  if(!await caches.has(cacheName))return 0
  const keys=await (await caches.open(cacheName)).keys()
  const paths=new Set(keys.map(key=>new URL(key.url).pathname))
  return soma.files.reduce((n,f)=>n+(paths.has(soma.base+f.name)?f.size:0),0)
 }catch{return 0}
}
export async function clearSoma(){
 await caches.delete(cacheName)
}

async function verify(data,file){
 if(data?.byteLength!==file.size)return false
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',data))
 return Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('')===file.sha
}

async function download(url,file,signal,advance){
 const timeout=new AbortController()
 const abort=()=>timeout.abort()
 signal.throwIfAborted()
 signal.addEventListener('abort',abort,{once:true})
 let timer
 const reset=()=>{
  clearTimeout(timer)
  timer=setTimeout(abort,45000)
 }
 try{
  reset()
  const response=await fetch(url,{credentials:'omit',redirect:'error',cache:'no-store',signal:timeout.signal})
  if(!response.ok||!response.body)throw Error('SOMA request failed ('+response.status+').')
  const data=new Uint8Array(file.size)
  const reader=response.body.getReader()
  let offset=0
  for(;;){
   const {value,done}=await reader.read()
   if(done)break
   reset()
   if(offset+value.length>file.size){
    await reader.cancel()
    throw Error('Unexpected SOMA data size.')
   }
   data.set(value,offset)
   offset+=value.length
   advance(offset)
  }
  if(offset!==file.size||!await verify(data,file))throw Error('SOMA file verification failed.')
  return data
 }finally{
  clearTimeout(timer)
  signal.removeEventListener('abort',abort)
 }
}

// Keep one verified copy of each packed file. A partial transfer never
// enters the cache. If storage is blocked or full the current tab still works.
export function hostedSoma(){
 let controller
 async function load(report){
  controller=new AbortController()
  const {signal}=controller
  let cache
  try{cache=await caches.open(cacheName)}catch{}
  const progress=new Map()
  let loaded=0,last=0
  async function read(file){
   signal.throwIfAborted()
   const url=soma.base+file.name
   function advance(bytes){
    loaded+=bytes-(progress.get(file)||0)
    progress.set(file,bytes)
    const now=performance.now()
    if(loaded===soma.size||now-last>80){
     report(loaded,soma.size)
     last=now
    }
   }
   if(cache){
    const hit=await cache.match(url).catch(()=>null)
    if(hit){
     const data=await hit.arrayBuffer().catch(()=>null)
     if(await verify(data,file)){
      signal.throwIfAborted()
      advance(file.size)
      return new Uint8Array(data)
     }
     await cache.delete(url).catch(()=>{})
    }
   }
   for(let attempt=0;;attempt++){
    try{
     const bytes=await download(url,file,signal,advance)
     signal.throwIfAborted()
     if(cache){
      try{await cache.put(url,new Response(bytes))}catch{cache=null}
     }
     return bytes
    }catch(error){
     signal.throwIfAborted()
     advance(0)
     if(attempt===1)throw Error('Could not load SOMA. Check your connection and try again. Verified parts can be reused.',{cause:error})
     await new Promise(resolve=>setTimeout(resolve,350))
    }
   }
  }
  const [license,notice,graph,...parts]=soma.files
  try{
   // Deliver the license and attribution with the model, even for cached sessions.
   await Promise.all([read(license),read(notice)])
   const plan=JSON.parse(new TextDecoder().decode(await read(graph)))
   if(plan.weight_bytes!==soma.bytes||plan.wfmt!=='f16')throw Error('Incompatible SOMA graph.')
   return {graph:plan,async weights(dst){
    let next=0
    async function worker(){
     while(next<parts.length){
      const i=next++,offset=i*soma.step
      const packed=await read(parts[i])
      signal.throwIfAborted()
      const stream=new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))
      const lanes=new Uint8Array(await new Response(stream).arrayBuffer())
      signal.throwIfAborted()
      if(lanes.length!==Math.min(soma.step,soma.bytes-offset))throw Error('Unpacked SOMA size mismatch.')
      const half=lanes.length/2
      for(let j=0;j<half;j++){
       dst[offset+2*j]=lanes[j]
       dst[offset+2*j+1]=lanes[j+half]
      }
     }
    }
    try{await Promise.all([worker(),worker(),worker()])}
    catch(error){controller.abort();throw error}
   }}
  }catch(error){controller.abort();throw error}
 }
 return {bytes:soma.bytes,load,cancel:()=>controller?.abort()}
}
