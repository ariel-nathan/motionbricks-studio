// Exercise the viewport independently of the open editor. No model required.
const {chromium} = require('playwright')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const url = new URL(process.env.STUDIO_URL || 'http://127.0.0.1:3861')
assert(url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))

async function main() {
  const browser = await chromium.launch({
    ...process.env.CHROMIUM_PATH ? {executablePath: process.env.CHROMIUM_PATH} : {channel: 'chromium'},
    args: ['--enable-gpu']
  })
  try {
    const errors = []
    const p = await browser.newPage({viewport: {width: 820, height: 720}})
    p.on('pageerror', e => errors.push(e.message))
    p.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await p.route(url.origin + '/', route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style>
        <script type="importmap">{"imports":{"three":"/playground/node_modules/three/build/three.module.js"}}</script>
        <canvas></canvas>`
    }))
    await p.goto(url.origin)
    await p.evaluate(async () => {
      const {makeFigure} = await import('/studio/figure.mjs')
      const {fkWorld} = await import('/playground/src/kin.js')
      const json = async path => (await fetch(path)).json()
      const s = await json('/playground/data/soma_skeleton.json')
      const stage = document.querySelector('canvas')
      const clips = {}
      for (const id of ['walk', 'idle', 'jump', 'stretch', 'balance', 'wave']) clips[id] = await json('/api/clip/' + id)
      const f = makeFigure(stage, s)
      const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true})
      const picks = []
      f.onPick(name => { picks.push(name); f.select(name) })
      function load(id) {
        f.fitClip(clips[id].frames)
        f.setPose(clips[id].frames[clips[id].focus])
      }
      // Check actual transparent pixels, not just skeleton endpoints.
      async function bounds(transparent = true) {
        const img = new Image()
        img.src = f.capture({transparent})
        await img.decode()
        const w = ctx.canvas.width = img.width, h = ctx.canvas.height = img.height
        ctx.drawImage(img, 0, 0)
        const pixels = ctx.getImageData(0, 0, w, h).data
        let x0 = w, y0 = h, x1 = -1, y1 = -1
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          if (pixels[(y*w + x)*4 + 3] < 127) continue
          x0 = Math.min(x0,x); x1 = Math.max(x1,x)
          y0 = Math.min(y0,y); y1 = Math.max(y1,y)
        }
        return [x0/w, y0/h, 1-(x1+1)/w, 1-(y1+1)/h]
      }
      const pose = clips.idle.frames[0]
      const world = fkWorld(s, pose)
      function screen(name) {
        const [x,y,z] = world[s.names.indexOf(name)]
        const scale = innerHeight / (2*Math.tan(14.5*Math.PI/180)*(4.34-x))
        return [innerWidth*.5 + y*scale, innerHeight*.5 - (z-.88)*scale]
      }
      Object.assign(window, {f, stage, clips, load, picks, bounds, pose, screen})
    })
    const capture = () => p.evaluate(() => f.capture())
    const shot = async name => {
      const image = await capture()
      if (process.env.REPORT_DIR) {
        fs.mkdirSync(process.env.REPORT_DIR, {recursive:true})
        fs.writeFileSync(path.join(process.env.REPORT_DIR, 'figure-' + name + '.png'), Buffer.from(image.split(',')[1], 'base64'))
      }
      return image
    }
    const checkFrame = async (id, view = 'perspective') => {
      const bounds = await p.evaluate(([id,view]) => { load(id); f.view(view); return window.bounds() }, [id,view])
      assert(bounds.every(edge => edge > .012) && bounds[1]+bounds[3] < .52,
        id + ' ' + view + ' cropped or too small ' + bounds.join(','))
    }
    await checkFrame('walk')
    const original = await shot('walk')
    assert.deepEqual(await p.evaluate(() => bounds(false)), [0,0,0,0])
    await p.evaluate(() => f.grid(false))
    assert(await capture() !== original)
    await p.evaluate(() => { f.grid(true); f.bones(true) })
    assert(await shot('skeleton') !== original)
    await p.evaluate(() => { f.bones(false); f.inspect(true,'right') })
    assert(await shot('hand') !== original)
    await p.evaluate(() => f.inspect(false))
    assert(await capture() === original)
    for (const view of ['front','side','back']) await checkFrame('idle', view)
    await p.evaluate(() => {
      f.camera({yaw: 0, pitch: 0, distance: 4.34, target: [0,0,.88]}, false)
      f.setPose(pose)
    })
    const before = await capture()
    for (const name of ['Head','Hips','LeftShin','RightHand']) {
      const point = await p.evaluate(name => screen(name), name)
      await p.mouse.click(...point)
      assert.equal(await p.evaluate(() => picks.at(-1)), name)
    }
    assert(await shot('selected') !== before)
    await p.mouse.click(25,20)
    assert.equal(await p.evaluate(() => picks.at(-1)), null)
    assert(await capture() === before)
    // Drag a channel and the center of the selected ring. Feed the
    // results back through the same keyframe math used by the inspector.
    const arm = await p.evaluate(async () => {
      const {editClip} = await import('/studio/editing.mjs')
      const {fkWorld} = await import('/playground/src/kin.js')
      const skel = await (await fetch('/playground/data/soma_skeleton.json')).json()
      const s = window.dragState = {starts:0,ends:0,value:{x:0,y:0,z:0}}
      await f.onRotate({
        start(name) {
          if (name !== 'RightArm') throw Error('Incorrect drag target ' + name)
          s.starts++
          return s.value
        },
        change(joint,value) {
          s.value = value
          const next = editClip(skel,{loop:false,frames:[pose]},{
            keyframes:[{frame:0,rotations:[{joint,...value}]}]
          }).frames[0]
          f.setPose(next)
          s.hand = fkWorld(skel,next)[skel.names.indexOf('RightHand')].slice(0,3)
        },
        end() {s.ends++}
      })
      f.select('RightArm')
      return screen('RightArm')
    })
    async function drag([x,y],dx,dy) {
      await p.mouse.move(x,y)
      await p.mouse.down()
      await p.mouse.move(x+dx,y+dy,{steps:6})
      await p.mouse.up()
      return p.evaluate(() => dragState)
    }
    const axis = await drag([arm[0]+28,arm[1]-16],40,0)
    assert.deepEqual(axis.value,{x:20,y:0,z:0})
    const free = await drag(arm,-60,0)
    assert.equal(free.starts,2)
    assert.equal(free.ends,2)
    assert(free.hand[1] < axis.hand[1] - .12,'The right hand should swing toward screen left')
    await p.evaluate(() => { f.setPose(pose); f.select('RightHand'); f.bones(true) })
    const finger = await p.evaluate(() => screen('RightHandMiddle1'))
    await p.mouse.click(...finger)
    assert.match(await p.evaluate(() => picks.at(-1)), /^RightHand[A-Za-z]+1$/)
    await p.evaluate(() => { f.select(null); f.bones(false) })
    await p.mouse.move(400,360)
    await p.mouse.down()
    await p.mouse.move(480,320,{steps:4})
    await p.mouse.up()
    assert.equal(await p.evaluate(() => picks.length), 6)
    assert(await capture() !== before)
    for (const size of [{width:820,height:720},{width:360,height:520}]) {
      await p.setViewportSize(size)
      await p.waitForFunction(() => stage.width === innerWidth && stage.height === innerHeight)
      for (const id of ['walk','stretch','jump','balance','wave']) await checkFrame(id)
    }
    await p.evaluate(() => f.dispose())
    assert.deepEqual(errors, [])
    console.log('Verified viewport framing, camera, PNG alpha, overlays, inspection, orbit, picks and joint drags')
  } finally {
    await browser.close()
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
