import {makeLibrary} from './library.mjs'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,mkdirSync,lstatSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {endianness} from 'node:os'
const here=import.meta.dirname
const {values:flags}=parseArgs({options:{recipe:{type:'string',multiple:true},replace:{type:'string',multiple:true},
 performance:{type:'string'},name:{type:'string'},gaits:{type:'string',default:'classic'}}})
if(!['classic','fitted'].includes(flags.gaits))throw Error('Choose --gaits classic or --gaits fitted')
const modified=flags.recipe||flags.replace||flags.performance||flags.gaits!=='classic'
const name=flags.name??(modified?'custom':'starter')
if(!/^[a-z][a-z0-9-]{0,35}$/.test(name)||name==='starter'&&modified||/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(name))throw Error('Choose a new lowercase pack name')
if(endianness()!=='LE')throw Error('This packer expects a little-endian host')
const dest=join(here,'packs',name)
const port=resolve(here,'..')
const {Q}=await import(pathToFileURL(join(port,'web/src/motionbricks.js')))
const hash=data=>createHash('sha256').update(data).digest('hex')
const read=path=>JSON.parse(readFileSync(path,'utf8'))
const rig=join(port,'playground/data/soma_skeleton.json')
const skel=read(rig)
skel.index=Object.fromEntries(skel.names.map((n,i)=>[n,i]))
const recipes=(flags.recipe||[]).map(read)
const replace=(flags.replace||[]).map(read)
const performance=flags.performance?read(flags.performance):undefined
const {metadata,data}=makeLibrary(skel,Q,{recipes,replace,performance,correctedGaits:flags.gaits==='fitted'})
const bytes=Buffer.from(data.buffer)
metadata.bin.sha256=hash(bytes)
const json=JSON.stringify(metadata,null,2)+'\n'
if(/nvidia_samples|__A\d{3}|\.bvh\b/i.test(json))throw Error('Unexpected data reference in pack')
const history={name,source:metadata.derived_from,
 inputs:{gaits:flags.gaits,rig:hash(readFileSync(rig)),math:hash(readFileSync(join(port,'web/src/motionbricks.js'))),
 generator:hash(readFileSync(join(here,'original-targets.js'))),
 author:hash(readFileSync(join(here,'author.mjs'))),library:hash(readFileSync(join(here,'library.mjs'))),
 recipes:recipes.map(r=>hash(JSON.stringify(r))),
 replacements:replace.map(r=>hash(JSON.stringify(r))),
 performance:performance?{sha256:hash(readFileSync(flags.performance)),credit:performance.credit,rights:performance.rights}:null},
 counts:{joints:metadata.joints,targets:Object.values(metadata.modes).reduce((n,m)=>n+m.targets.length,0),
 windows:metadata.library.length,loops:Object.keys(metadata.clips).length,interactions:Object.keys(metadata.primitives).length},
 output:{json:hash(json),binary:hash(bytes),bytes:bytes.length}}
// Never overwrite a local pack. Repeating the same command is a no-op
// after verifying the bytes of every generated file.
const files={
 'pose_library.bin':bytes,
 'pose_library.json':Buffer.from(json),
 'record.json':Buffer.from(JSON.stringify(history,null,2)+'\n')
}
mkdirSync(join(here,'packs'),{recursive:true})
const existing=lstatSync(dest,{throwIfNoEntry:false})
if(existing){
 if(!existing.isDirectory()||!Object.entries(files).every(([key,value])=>{
  const path=join(dest,key)
  const info=lstatSync(path,{throwIfNoEntry:false})
  return info?.isFile()&&info.size===value.length&&readFileSync(path).equals(value)
 }))throw Error('Pack '+name+' already exists with different files. Use --name with a fresh pack name.')
}else{
 mkdirSync(dest)
 for(const [key,value] of Object.entries(files))writeFileSync(join(dest,key),value,{flag:'wx'})
}
console.log((existing?'Verified ':'Built ')+name,history.counts,history.output.bytes+' bytes')
