import {icon} from './icons.mjs'
import {buildPack,readPack} from './pack.mjs'
import {composeClips} from './editing.mjs'
import {gaitControls,gaitPresets} from './author.mjs'
const $=id=>document.getElementById(id)
const element=(tag,text,cls)=>{
 const e=document.createElement(tag)
 if(text!=null)e.textContent=text
 if(cls)e.className=cls
 return e
}
const div=(cls,...nodes)=>{
 const e=element('div',null,cls);e.append(...nodes);return e
}
const button=(text,fn,cls='quiet')=>{
 const e=element('button',text,cls);e.type='button';e.onclick=fn;return e
}
function select(options,value,label){
 const e=element('select')
 for(const [id,text] of options)e.append(new Option(text,id))
 if(value!==undefined)e.value=value
 if(label)e.setAttribute('aria-label',label)
 return e
}
function field(label,control){
 const e=element('label',label,'field');e.append(control);return e
}
function textField(value){
 const e=element('input')
 e.type='text';e.value=value.slice(0,64);e.maxLength=64;e.required=true;e.autocomplete='off'
 return e
}
function checkbox(label,checked){
 const el=element('label',null,'check'),input=element('input')
 input.type='checkbox';input.checked=checked
 el.append(input,element('span',label))
 return {el,input}
}
export function download(name,data){
 const a=element('a')
 const url=typeof data==='string'?data:URL.createObjectURL(data)
 a.download=name;a.href=url;document.body.append(a);a.click();a.remove()
 if(typeof data!=='string')setTimeout(()=>URL.revokeObjectURL(url),30000)
}
export function slider(label,min,max,step,format,fn){
 const el=element('label',null,'control'),out=element('output')
 const input=element('input')
 input.type='range'
 Object.assign(input,{min,max,step})
 input.setAttribute('aria-label',label)
 function set(v){
  input.value=v;out.textContent=format(v)
  input.setAttribute('aria-valuetext',out.textContent)
  input.style.setProperty('--pct',100*(v-min)/(max-min)+'%')
 }
 input.oninput=()=>{const n=Number(input.value);set(n);fn(n)}
 el.append(div('row',element('span',label),out),input)
 return {el,input,set}
}
export function panels(ctx){
 const panel=$('panel'),body=$('contents'),actions=$('actions'),message=$('message')
 let resume=false,locked=false
 const note=(text,kind='note')=>element('p',text,kind)
 const issue=text=>{message.hidden=!text;message.textContent=text||''}
 const selection=id=>select(ctx.motions.map(m=>[m.id,m.label]),id)
 function close(){
  if(locked)return
  panel.close()
  if(resume)ctx.setPlay(true)
 }
 function modal(title){
  if(!panel.open){
   resume=ctx.playing
   ctx.setPlay(false)
  }
  $('dialogTitle').textContent=title
  issue()
  body.replaceChildren();actions.replaceChildren()
  $('form').onsubmit=e=>e.preventDefault()
  if(!panel.open)panel.showModal()
  body.scrollTop=0
 }
 function submit(label,fn){
  const confirm=element('button',label,'primary')
  confirm.type='submit'
  actions.append(button('Cancel',close),confirm)
  $('form').onsubmit=async e=>{
   e.preventDefault()
   if(locked||confirm.disabled)return
   locked=true;issue()
   $('close').disabled=confirm.disabled=true
   confirm.textContent='Working…'
   let done=false
   try{await fn();done=true}catch(e){issue(e.message)}
   finally{locked=false;$('close').disabled=confirm.disabled=false;confirm.textContent=label}
   if(done)close()
  }
 }
 function choice(symbol,title,description,fn){
  const btn=button('',fn,'choice')
  btn.innerHTML=icon(symbol)+'<div></div>'+icon('right')
  btn.querySelector('div').append(document.createTextNode(title),element('span',description))
  body.append(btn)
 }
 $('close').onclick=close
 panel.oncancel=e=>{e.preventDefault();close()}
 panel.onclick=e=>{if(e.target===panel){const r=panel.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close()}}
 function save(pose=false){
  modal('Save as')
  const modes=select([['motion','Full motion'],['pose','Pose at frame '+ctx.frame]],pose||ctx.clip.frames.length===1?'pose':'motion')
  const name=textField(ctx.current.label+(pose?' pose':' variation'))
  body.append(field('Name',name),field('Save',modes),note(ctx.config.storageNote??'The new item appears in Saved. The original stays in the library.'))
  name.focus();name.select()
  submit('Save',async()=>{
   const c=modes.value==='pose'?{frames:[ctx.clip.frames[ctx.frame]],loop:false}:ctx.clip
   const item=await ctx.save(name.value,c)
   if(modes.value==='motion')ctx.markSaved()
   await ctx.openSaved(item)
   resume=false
   ctx.notify('Saved '+item.label)
  })
 }
 function create(){
  modal('Create')
  choice('pose','New pose','Start from the current frame.',()=>save(true))
  choice('spark','Generate transition','Move between two poses.',transition)
  choice('run','Generate gait','Set the stride, direction and stance.',gait)
  choice('compose','Combine motions','Sequence clips with a smooth blend.',sequence)
  choice('import','Import files','Open Studio, GLB or BVH files.',()=>{close();$('file').click()})
 }
 function support(preset){
  if(ctx.config.generation)return ctx.config.generation({body,actions,button,element,note,issue,preset,field,select})
  if(!ctx.config.model){
   body.append(note('Local SOMA files are missing. Install the F16 graph and weights in web/model, then restart Studio.','warning'))
   return false
  }
  if(!navigator.gpu){
   body.append(note('Open Studio in a WebGPU browser to generate motion.','warning'))
   return false
  }
  body.append(note('Runs locally with SOMA. The first use loads 363 MiB of model data.'))
  return true
 }
 const item=id=>id===ctx.current.id?ctx.clip:ctx.get(id)
 function frameNumber(n,max){
  const input=element('input')
  input.type='number';input.step=1;input.min=0;input.max=max;input.value=n;input.required=true
  return input
 }
 function transition(){
  modal('Generate transition')
  const from=selection(ctx.current.id),to=selection(ctx.current.id==='wave'?'reach':'wave')
  const a=frameNumber(ctx.frame,ctx.clip.frames.length-1),b=frameNumber(0,600)
  const name=textField('')
  function update(source,target,start){
   const meta=ctx.motions.find(m=>m.id===source.value)
   const last=meta.id===ctx.current.id?ctx.clip.frames.length-1:meta.frames-1
   target.max=last
   target.value=meta.id===ctx.current.id?ctx.frame:meta.loop?Math.min(last,meta.focus):(start?last:0)
   name.value=(from.selectedOptions[0].text+' to '+to.selectedOptions[0].text).slice(0,64)
  }
  from.onchange=()=>update(from,a,true);to.onchange=()=>update(to,b,false)
  to.onchange()
  const pair=(label,clip,input)=>{
   const frame=field('Frame',input);frame.style.flex='0 0 82px'
   return div('row',field(label,clip),frame)
  }
  body.append(pair('From',from,a),pair('To',to,b),field('Name',name))
  if(support())submit('Generate and save',async()=>{
   const label=name.value
   issue('Generating the transition locally…')
   await ctx.generate('generate_transition',{name:label,fromClip:await item(from.value),toClip:await item(to.value),fromFrame:+a.value,toFrame:+b.value})
   resume=false
  })
 }
 function gait(){
  modal('Generate gait')
  const preset=select(gaitPresets.map(p=>[p.id,p.label]),'gait_forward_'+(['walk','run','jog'].includes(ctx.current.id)?ctx.current.id:'walk'))
  const name=textField('')
  body.append(field('Gait',preset))
  const sliders=gaitControls.map(c=>{
   const s=slider(c.label,c.min,c.max,c.step,v=>v+c.unit,()=>{})
   body.append(s.el);return s
  })
  preset.onchange=()=>{
   const p=gaitPresets.find(p=>p.id===preset.value)
   p.defaults.forEach((v,i)=>sliders[i].set(v))
   name.value=p.label+' take'
  }
  preset.onchange()
  body.append(field('Name',name))
  if(support(preset))submit('Generate and save',async()=>{
   issue('Generating the gait locally…')
   await ctx.generate('generate_gait',{name:name.value,preset:preset.value,values:sliders.map(s=>Number(s.input.value))})
   resume=false
  })
 }
 function sequence(){
  modal('Combine motions')
  const list=div(''),name=textField('Sequence')
  function add(id){
   if(list.children.length>=32)return
   const s=selection(id),remove=button('',()=>row.remove())
   s.style.flex='1'
   remove.innerHTML=icon('minus')
   remove.setAttribute('aria-label','Remove segment')
   const row=div('row',s,remove)
   list.append(row)
  }
  add(ctx.current.id);add(ctx.current.id==='jog'?'run':'jog')
  const time=frameNumber(.3,2);time.step=.05
  const loop=checkbox('Loop sequence',true)
  body.append(list,button('+ Add motion',()=>add('idle'),'outlined'),document.createElement('br'),field('Blend time in seconds',time),field('Name',name),loop.el,note('Clips play from top to bottom. The finished sequence can be up to 20 seconds.'))
  submit('Combine and save',async()=>{
   const segments=await Promise.all([...list.querySelectorAll('select')].map(async s=>({clip:await item(s.value),transition:+time.value})))
   const clip=composeClips(ctx.skel,segments,{loop:loop.input.checked})
   await ctx.openSaved(await ctx.save(name.value,clip));resume=false
  })
 }
 function exportDialog(){
  modal('Export')
  const name=textField(ctx.current.label)
  const format=select([['glb','GLB · 3D model and animations'],['zip','ZIP · Motion pack with GLB and JSON'],['json','JSON · Editable Studio data'],['bvh','BVH · One skeleton animation']],'glb')
  const checks=[],list=div('options')
  for(const m of [ctx.current,...ctx.motions.filter(m=>m.id!==ctx.current.id)]){
   const isCurrent=m.id===ctx.current.id
   const box=checkbox(m.label+(isCurrent&&ctx.dirty?' · edited':''),isCurrent)
   const n=isCurrent?ctx.clip.frames.length:m.frames
   box.el.append(element('small',n===1?'Pose':((n-1)/30).toFixed(2)+' s'))
   box.input.value=m.id
   checks.push(box.input)
   list.append(box.el)
  }
  const all=button('Select all',()=>{
   const value=!checks.every(c=>c.checked)
   checks.forEach(c=>c.checked=value);update()
  })
  const hint=note('')
  function update(){
   const total=checks.filter(c=>c.checked).length
   all.textContent=total===checks.length?'Clear':'Select all'
   hint.textContent=total+' selected · '+(format.value==='bvh'?'Choose one motion per file.':'30 fps · SOMA rig')
  }
  format.onchange=update;list.onchange=update;update()
  body.append(field('File name',name),field('Format',format),div('split',element('h3','Motions'),all),list,hint)
  submit('Download',async()=>{
   const selected=checks.filter(c=>c.checked)
   if(!selected.length||selected.length>64)throw Error('Select 1–64 motions.')
   if(!name.value.trim())throw Error('Enter a file name.')
   const {filename,bytes,type}=await buildPack(ctx.skel,await Promise.all(selected.map(c=>item(c.value))),name.value.trim(),format.value)
   download(filename,new Blob([bytes],{type}))
   ctx.notify('Exported '+filename)
  })
 }
 function agents(){
  modal('Connect an agent')
  if(ctx.config.agents)return ctx.config.agents({ctx,body,actions,button,element,note,issue,checkbox,field,div,submit,modal,close})
  const bridge=ctx.bridge,{entry,custom,installed}=ctx.config
  const toggle=checkbox('Allow live control in this tab',bridge.allow)
  toggle.input.onchange=()=>bridge.setAllow(toggle.input.checked)
  body.append(toggle.el,note('A local MCP client can generate motions and control this viewport. Saved motions stay available when live control is off.'))
  if(!installed)body.append(note('Install the adapter from the repository root with npm --prefix studio/mcp ci.','warning'))
  const code=element('pre')
  function setup(useCodex){
   codex.setAttribute('aria-pressed',String(useCodex))
   json.setAttribute('aria-pressed',String(!useCodex))
   const cfg={command:'node',args:[entry]}
   if(custom)cfg.env={MOTIONBRICKS_HOME:custom}
   code.textContent=useCodex?'[mcp_servers.motionbricks]\ncommand = "node"\nargs = ['+JSON.stringify(entry)+']\ntool_timeout_sec = 180'+(custom?'\n[mcp_servers.motionbricks.env]\nMOTIONBRICKS_HOME = '+JSON.stringify(custom):''):
    JSON.stringify({mcpServers:{motionbricks:cfg}},null,2)
   copy.textContent='Copy configuration'
  }
  const codex=button('Codex',()=>setup(true)),json=button('MCP JSON',()=>setup(false))
  const copy=button('Copy configuration',async()=>{
   try{await navigator.clipboard.writeText(code.textContent);copy.textContent='Copied'}
   catch{getSelection().selectAllChildren(code);issue('Select and copy the configuration above.')}
  },'outlined')
  setup(true)
  const feed=element('ul',null,'entries');feed.id='feed'
  body.append(element('h3','Client configuration'),div('tabs agentTabs',codex,json),code,copy,
   note('After connecting, try “Make a slower wave, mirror it, then show me both and export a motion pack.”'),
   element('h3','Live activity'),feed)
  activity()
 }
 function activity(){
  const feed=$('feed')
  if(!feed)return
  feed.replaceChildren(...ctx.bridge.activity.map(({text,time})=>{
   const li=element('li',text);li.prepend(element('span',time));return li
  }))
  if(!feed.children.length)feed.append(element('li',ctx.bridge.connected?'Waiting for a viewport command.':'Reconnecting to Studio…'))
 }
 function help(){
  modal('Keyboard shortcuts')
  const dl=element('dl')
  for(const [action,keys] of [['Play or pause','Space'],['Step one frame','← →'],['Add or remove a key','K'],['Loop playback','L'],['Search motions','/'],['Show skeleton','B'],['Floor grid','G'],['Focus mode','F'],['Inspect a hand','H'],['Reset view','R'],['Orbit or pan','Drag / Shift + drag'],['Zoom','Scroll'],['Undo','Ctrl + Z'],['Redo','Ctrl + Shift + Z'],['Save as','Ctrl + S'],['Shortcuts','?']]){
   const dd=element('dd');dd.append(element('kbd',keys))
   dl.append(element('dt',action),dd)
  }
  body.append(dl)
 }
 async function importFiles(files){
  if(!files.length)return
  const batch=[]
  try{
   for(const file of files){
    if(file.size>100*1024*1024)throw Error('Choose a file under 100 MiB.')
    const ext=file.name.split('.').pop().toLowerCase()
    const data=new Uint8Array(await file.arrayBuffer())
    batch.push(...await readPack(ctx.skel,data,ext,file.name.slice(0,-ext.length-1).slice(0,64)||'Imported motion'))
    if(batch.length>64||batch.reduce((n,c)=>n+c.frames.length,0)>7200)throw Error('Import up to 64 clips or 7,200 frames at a time.')
   }
   let first
   if(ctx.config.saveAll)[first]=await ctx.config.saveAll(batch)
   else for(const [i,clip] of batch.entries()){
    ctx.busy('Importing '+(i+1)+' of '+batch.length,i/batch.length)
    const saved=await ctx.save(clip.label,clip)
    first??=saved
   }
   await ctx.openSaved(first)
   ctx.notify(batch.length+' imported')
  }catch(e){
   modal('Import motions');body.append(note(e.message),note('Choose a Studio ZIP or JSON, or a GLB or BVH with the SOMA skeleton.'))
  }finally{ctx.busy()}
 }
 $('file').onchange=async()=>{await importFiles([...$('file').files]);$('file').value=''}
 $('import').onclick=()=>$('file').click()
 window.ondragover=e=>e.preventDefault()
 window.ondrop=e=>{e.preventDefault();if(!panel.open)importFiles([...e.dataTransfer.files])}
 for(const [id,fn] of Object.entries({create,save:()=>save(false),export:exportDialog,agents,sequence,transition,gait,shortcuts:help}))$(id).onclick=fn
 return {activity}
}
