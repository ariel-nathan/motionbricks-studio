// Uncompressed ZIP, with deterministic timestamps. Only local data files.
const utf8=new TextEncoder()
const crcTable=Array.from({length:256},(_,i)=>{
 let c=i
 for(let n=0;n<8;n++)c=(c&1)?0xedb88320^(c>>>1):c>>>1
 return c>>>0
})
export function crc32(bytes){
 let c=-1
 for(const byte of bytes)c=(c>>>8)^crcTable[(c^byte)&255]
 return (c^-1)>>>0
}
function fields(...ints){
 const bytes=new Uint8Array(ints.reduce((n,item)=>n+(Array.isArray(item)?4:2),0))
 const out=new DataView(bytes.buffer)
 let i=0
 for(const n of ints){
  if(Array.isArray(n)){out.setUint32(i,n[0],true);i+=4}
  else{out.setUint16(i,n,true);i+=2}
 }
 return bytes
}
export function archive(files){
 let pos=0,size=0
 const body=[],directory=[]
 for(const [name,value] of Object.entries(files)){
  const filename=utf8.encode(name),data=typeof value==='string'?utf8.encode(value):value
  const common=[20,0x800,0,0,33,[crc32(data)],[data.byteLength],[data.byteLength],filename.length,0]
  const header=fields([0x04034b50],...common)
  const entry=fields([0x02014b50],20,...common,0,0,0,[0],[pos])
  directory.push(entry,filename)
  body.push(header,filename,data)
  size+=entry.length+filename.length
  pos+=header.length+filename.length+data.byteLength
 }
 const count=directory.length/2
 return new Blob([...body,...directory,fields([0x06054b50],0,0,count,count,[size],[pos],0)],{type:'application/zip'})
}
