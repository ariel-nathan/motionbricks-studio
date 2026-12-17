// Node-only. A release explicitly opts into this one reproducible conversion.
// Never traverse the model directory or package user files and sample clips.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {gzipSync} from 'node:zlib'

const sha=data=>createHash('sha256').update(data).digest('hex')
const graphHash='d7d48c3a0ee6132597bd2224ccee2be63a995899e652319d5f33cc6b193f1dcf'
const weightsHash='57d37f88de8e5359d419d4f970adac94121eb3a89215c0cdcf188f7107a6d876'
const step=8*1024*1024

export function packageSoma(dir){
 const graph=readFileSync(join(dir,'soma_f16.json'))
 const weights=readFileSync(join(dir,'soma_f16.bin'))
 if(sha(graph)!==graphHash||sha(weights)!==weightsHash)
  throw Error('Unexpected SOMA conversion. Use the pinned FP32 source and F16 conversion in the Studio README.')
 const files=[],contents=[]
 function add(name,bytes){
  if(bytes.length>25*1024*1024)throw Error('Static asset is too large: '+name)
  files.push({name,size:bytes.length,sha:sha(bytes)})
  contents.push(bytes)
 }
 for(const name of ['LICENSE.txt','NOTICE.txt'])add(name,readFileSync(join(import.meta.dirname,name)))
 add('graph.json',graph)
 for(let start=0;start<weights.length;start+=step){
  const block=weights.subarray(start,start+step)
  // Group low and high bytes so gzip can compress FP16 exponents together.
  // The browser reverses the shuffle directly into the mapped GPU buffer.
  const lanes=Buffer.allocUnsafe(block.length),half=block.length/2
  for(let i=0;i<half;i++){
   lanes[i]=block[2*i]
   lanes[i+half]=block[2*i+1]
  }
  add('weights-'+String(start/step).padStart(2,'0')+'.bin',gzipSync(lanes,{level:5}))
 }
 const size=files.reduce((n,f)=>n+f.size,0)
 const version=sha(JSON.stringify(files)).slice(0,16)
 const base='soma/'+version+'/'
 const assets=Object.fromEntries(files.map(({name},i)=>[base+name,contents[i]]))
 console.log('SOMA',version,files.length,'files,',size,'transfer bytes,',weights.length,'weight bytes')
 return {assets,manifest:{base:'/'+base,files,step,size,bytes:weights.length}}
}
