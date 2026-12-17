// Only an explicit --soma build includes the verified, separately licensed model.
import {build,transform} from 'esbuild'
import {packageSoma} from './soma/package.mjs'
import {mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
const site=import.meta.dirname,root=resolve(site,'../..')
const soma=process.argv.includes('--soma')?packageSoma(process.env.STUDIO_SOMA_DIR||join(root,'web/model')):null
const out=join(site,soma?'dist-soma':'dist')
const get=path=>readFileSync(join(site,path))
const text=path=>get(path).toString('utf8')
const domain='https://motionbricks.arielnathan.com'
const title='MotionBricks Studio'
const description='Animate a 3D character in your browser. Pose joints, blend motions, work with AI agents and export GLB, BVH or an editable motion pack.'
const info=[
 ['name','description',description],['property','og:type','website'],['property','og:url',domain+'/'],
 ['property','og:title',title],['property','og:description',description],['property','og:image',domain+'/preview.jpg'],
 ['property','og:image:width','1920'],['property','og:image:height','1080'],
 ['name','twitter:card','summary_large_image'],['name','twitter:title',title],
 ['name','twitter:description',description],['name','twitter:image',domain+'/preview.jpg'],
 ['name','twitter:image:alt','MotionBricks Studio. A running humanoid in the animation editor.']
].map(([type,key,value])=>'<meta '+type+'="'+key+'" content="'+value+'">').join('\n')
const bundle=await build({
 absWorkingDir:root,entryPoints:['studio/studio.mjs'],bundle:true,write:false,platform:'browser',
 define:{STUDIO_SOMA:JSON.stringify(soma?.manifest??null)},
 format:'esm',minify:true,legalComments:'inline',target:'es2022',metafile:true,
 alias:{three:join(root,'playground/node_modules/three/build/three.module.js')},
 plugins:[{name:'browser-adapter',setup(b){
  b.onResolve({filter:/^\.\/bridge\.mjs$/},()=>({path:join(site,'browser.mjs')}))
  b.onResolve({filter:/^\/playground\/src\/kin\.js$/},()=>({path:join(root,'playground/src/kin.js')}))
 }}]
})
for(const path of Object.keys(bundle.metafile.inputs)){
 if(path.startsWith('playground/')&&!path.startsWith('playground/node_modules/three/')&&
    !['playground/src/kin.js','playground/src/movement.js','playground/src/posesource.js'].includes(path))throw Error('Unexpected playground dependency '+path)
 if(/(?:\/local\/|\/packs\/|\/review\/|\/model\/|\/nvidia_samples\/|\/(?:serve|bridge|commands|workspace|server)\.mjs$)/.test(path))throw Error('Unexpected browser dependency '+path)
}
const js=bundle.outputFiles[0].contents
const css=(await transform(text('../studio.css')+'\n'+text('site.css'),{loader:'css',minify:true})).code
const digest=data=>createHash('sha256').update(data).digest('hex').slice(0,12)
const html=text('../studio.html')
 .replace(/<script type="importmap">.*?<\/script>/,info+'\n<link rel="canonical" href="'+domain+'/">\n<link rel="license" href="/licenses.txt">')
 .replace('/studio/studio.css','/studio.css?v='+digest(css))
 .replace('/studio/studio.mjs','/studio.js?v='+digest(js))
 .replaceAll('/studio/logo.svg','/logo.svg')
 .replace('/studio/github.svg','/github.svg')
 .replace(/<a id="playground".*?<\/a>/,'<span id="storage"></span>')
 .replace('<body>','<body>\n<noscript>Enable JavaScript and WebGL 2 to open MotionBricks Studio.</noscript>')
if(!html.includes('id="storage"')||html.includes('importmap')||!html.includes('/studio.js?v='))throw Error('Editor template changed')
const assets={
 'index.html':html,'studio.js':js,'studio.css':css,'logo.svg':get('../logo.svg'),'github.svg':get('../github.svg'),
 'playground/data/soma_skeleton.json':get('../../playground/data/soma_skeleton.json'),
 'preview.jpg':get('preview.jpg'),'_headers':get('_headers'),
 ...soma?.assets,
 'licenses.txt':['../../NOTICE','../../LICENSE','../../playground/node_modules/three/LICENSE','../mcp/node_modules/zod/LICENSE'].map(text).join('\n\n')
}
if(soma)assets['licenses.txt']+='\n\n'+text('soma/NOTICE.txt')+'\n\n'+text('soma/LICENSE.txt')
mkdirSync(out,{recursive:true})
for(const file of readdirSync(out,{recursive:true,withFileTypes:true})){
 const path=join(file.parentPath,file.name).slice(out.length+1).replaceAll('\\','/')
 if(file.isDirectory()&&Object.keys(assets).some(name=>name.startsWith(path+'/')))continue
 if(!file.isFile()||!Object.hasOwn(assets,path))throw Error('Unrecognized file in deployment directory: '+path)
}
for(const [file,value] of Object.entries(assets)){
 const path=join(out,file)
 mkdirSync(resolve(path,'..'),{recursive:true})
 if(!file.endsWith('.bin')&&/localhost:\d+|C:[\\/]Users[\\/]|127\.0\.0\.1:3861/i.test(Buffer.from(value).toString('utf8')))throw Error('Private or local reference in '+file)
 writeFileSync(path,value)
 if(!file.startsWith('soma/'))console.log(digest(value),Buffer.byteLength(value),file)
}
