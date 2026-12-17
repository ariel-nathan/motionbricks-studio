import * as T from 'three'
import {fkWorld} from '/playground/src/kin.js'
import {makeMannequin} from './figure-model.mjs'

const v = (...args) => new T.Vector3(...args)
const clamp = T.MathUtils.clamp
const up = v(0, 1, 0)
const rigToWorld = new T.Quaternion().setFromAxisAngle(v(1, 0, 0), -Math.PI / 2)

// The backdrop and the floor use display-referred colors. A distance-faded
// grid stays fixed in world space, even when following a travelling clip.
function makeStage(scene) {
  const backdrop = new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({
    vertexShader: `
      varying vec2 ndc;
      void main(){ ndc=position.xy; gl_Position=vec4(ndc,1.,1.); }`,
    fragmentShader: `
      varying vec2 ndc;
      void main(){
        vec2 p=ndc*vec2(.84,.92)-vec2(-.1,.05);
        float light=exp(-1.9*dot(p,p));
        gl_FragColor=vec4((vec3(31.,33.,37.)+vec3(16.,17.,20.)*light)/255.,1.);
      }`,
    depthTest: false, depthWrite: false
  }))
  backdrop.frustumCulled = false
  backdrop.renderOrder = -20
  const anchor = new T.Vector2()
  const pads = Array.from({length: 4}, () => v())
  const blockers = Array.from({length: 5}, () => v())
  const uniforms = {
    blockers: {value: blockers},
    pads: {value: pads}, anchor: {value: anchor}, lines: {value: 1}
  }
  const floor = new T.Mesh(new T.PlaneGeometry(64, 64), new T.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false,
    vertexShader: `
      varying vec2 ground;
      void main(){
        vec4 world=modelMatrix*vec4(position,1.);
        gl_Position=projectionMatrix*viewMatrix*world;
        ground=world.xz;
      }`,
    fragmentShader: `
      varying vec2 ground;
      uniform vec3 pads[4];
      uniform vec2 anchor;
      uniform vec3 blockers[5];
      uniform float lines;
      float grid(vec2 uv,float width){
        vec2 d=max(fwidth(uv),vec2(.000001));
        vec2 p=abs(fract(uv+.5)-.5)/d;
        vec2 cover=(1.-smoothstep(vec2(.0),vec2(width),p))*(1.-smoothstep(vec2(.08),vec2(.4),d));
        return max(cover.x,cover.y);
      }
      float footprint(vec3 heel,vec3 toe) {
        vec2 p=ground-heel.xz, axis=toe.xz-heel.xz;
        float t=clamp(dot(p,axis)/max(.00001,dot(axis,axis)),0.,1.);
        vec2 delta=p-axis*t;
        float height=max(0.,mix(heel.y,toe.y,t));
        float blur=.057+.4*height;
        float r2=dot(delta,delta)/(blur*blur);
        return (.65*exp(-1.1*r2)+.35*exp(-.14*r2))*exp(-11.*height);
      }
      void main(){
        vec2 p=ground-anchor;
        float d2=dot(p,p);
        float apron=exp(-.50*d2);
        float opacity=exp(-.055*d2);
        float minor=grid(ground*4.,1.);
        float major=grid(ground,1.4);
        vec3 color=vec3(39.,42.,47.)+vec3(13.,14.,16.)*apron;
        color+=max(minor*10.,major*19.)*lines;
        float shadow=0.;
        for(int i=0;i<5;i++){
          vec3 center=blockers[i];
          vec2 delta=ground-center.xz+vec2(.60,-.36)*center.y;
          float width=.07+.48*max(0.,center.y);
          shadow+=exp(-dot(delta,delta)/(width*width));
        }
        float soft=exp(-2.2*dot(p,p));
        float contact=footprint(pads[0],pads[1])+footprint(pads[2],pads[3]);
        float lift=clamp(1.-min(pads[1].y,pads[3].y),.15,1.);
        color*=1.-min(.86,.21*soft*lift+.63*contact+.18*shadow/(1.+.22*shadow));
        gl_FragColor=vec4(color/255.,opacity);
      }`
  }))
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -.001
  floor.renderOrder = -10
  scene.add(backdrop, floor)
  return {backdrop, floor, pads, blockers, anchor, lines: uniforms.lines}
}

function jointDots(geometry, size, mode, pixelRatio) {
  // Pixel-space round markers remain legible when zooming into fingers.
  const dots = new T.Points(geometry, new T.ShaderMaterial({
    uniforms: {diameter: {value: size * pixelRatio}},
    transparent: true, depthTest: false, depthWrite: false,
    vertexShader: `
      uniform float diameter;
      void main(){
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        gl_PointSize=diameter;
      }`,
    fragmentShader: `
      void main(){
        float r=length(gl_PointCoord-.5)*2.;
        float aa=max(.01,fwidth(r));
        vec3 ink=vec3(.078,.094,.112),lime=vec3(.78,.99,.35);
        float alpha=1.-smoothstep(1.-aa,1.,r);
        ${mode === 'ring' ? `
          vec3 color=mix(lime,ink,smoothstep(.76,.81,r));
          alpha *= 1.-smoothstep(.13,.18,r)+smoothstep(.50,.56,r);
        ` : `
          vec3 color=mix(lime,ink,smoothstep(.5,.85,r));
        `}
        gl_FragColor=vec4(color,alpha);
      }`
  }))
  dots.frustumCulled = false
  dots.renderOrder = mode === 'ring' ? 6 : 5
  return dots
}

// Approximate diffuse contact with small spheres travelling with the rig.
// Evaluate per vertex, avoiding a full-screen SSAO pass or texture noise.
function contactLighting(materials, joint) {
  const volumes = [], sources = []
  function add(a,b,t,radius) {
    volumes.push(new T.Vector4(0,0,0,radius))
    sources.push({a:joint[a].position,b:joint[b].position,t})
  }
  add('Head','HeadEnd',.29,.087)
  add('Neck1','Neck2',.66,.056)
  add('Chest','Neck1',.59,.137)
  add('Spine1','Chest',.68,.107)
  add('Hips','Spine1',.1,.104)
  for (const side of ['Left','Right']) {
    add(side+'Arm',side+'ForeArm',.07,.072)
    add(side+'Arm',side+'ForeArm',.56,.062)
    add(side+'ForeArm',side+'Hand',.13,.045)
    add(side+'ForeArm',side+'Hand',.49,.043)
    add(side+'Hand',side+'HandMiddle2',.74,.043)
    add(side+'Leg',side+'Shin',.09,.084)
    add(side+'Leg',side+'Shin',.49,.083)
    add(side+'Leg',side+'Shin',.89,.068)
    add(side+'Shin',side+'Foot',.29,.059)
    add(side+'Shin',side+'Foot',.71,.047)
    add(side+'Foot',side+'ToeBase',.46,.061)
  }
  for (const mat of materials) {
    mat.onBeforeCompile = program => {
      program.uniforms.body = {value: volumes}
      program.vertexShader = `
        varying float shade;
        uniform vec4 body[${volumes.length}];
        ` + program.vertexShader.replace('#include <project_vertex>', `
          #include <project_vertex>
          vec3 n = inverseTransformDirection(transformedNormal, viewMatrix);
          vec3 p = (modelMatrix * vec4(transformed,1.)).xyz;
          float blocked = 0.;
          for(int i=0;i<${volumes.length};i++){
            vec3 d=body[i].xyz-p;
            float r2=body[i].w*body[i].w;
            float d2=dot(d,d)+.35*r2;
            blocked+=max(0.,dot(d,n))*inversesqrt(d2)*r2/d2;
          }
          shade=blocked/(1.+blocked);
        `)
      program.fragmentShader = 'varying float shade;\n' +
        program.fragmentShader.replace('#include <aomap_fragment>', `
          #include <aomap_fragment>
          reflectedLight.indirectDiffuse *= 1. - .95*shade;
          reflectedLight.directDiffuse *= 1. - .55*shade;
        `)
    }
  }
  const point = v()
  return () => {
    for (let i = 0; i < sources.length; i++) {
      const {a,b,t} = sources[i]
      point.lerpVectors(a,b,t)
      volumes[i].set(point.x,point.y,point.z,volumes[i].w)
    }
  }
}

export function makeFigure(canvas, skel) {
  const renderer = new T.WebGLRenderer({canvas, antialias: true, alpha: true, preserveDrawingBuffer: true})
  const pixelRatio = Math.min(devicePixelRatio || 1, 2)
  renderer.setPixelRatio(pixelRatio)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.type = T.PCFShadowMap
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(29, 1, .018, 600)
  const stage = makeStage(scene)
  scene.add(new T.HemisphereLight(0xf1f5ff, 0x918475, 1.13))
  const key = new T.DirectionalLight(0xfff6ed, 2.15)
  const lightOffset = v(3.1, 4.5, -2.2)
  key.position.copy(lightOffset)
  key.castShadow = true
  key.shadow.mapSize.set(1024, 1024)
  Object.assign(key.shadow.camera, {left: -1.48, right: 1.48, top: 1.48, bottom: -1.48, near: .1, far: 11})
  key.shadow.bias = -.00026
  key.shadow.normalBias = .0036
  key.shadow.radius = 3.4
  key.shadow.intensity = .68
  scene.add(key, key.target)
  const rim = new T.DirectionalLight(0xd1e4ff, 2.11)
  rim.position.set(-3, 2.3, 1.5)
  const fill = new T.DirectionalLight(0xeff5ff, .54)
  fill.position.set(1.2, 1.7, 3)
  scene.add(rim, fill)

  const surfaces = makeMannequin(T, skel)
  const joints = [], byName = Object.create(null), materials = new Set(), pickable = []
  for (let i = 0; i < surfaces.length; i++) {
    const node = new T.Group()
    node.name = skel.names[i]
    node.add(surfaces[i])
    surfaces[i].traverse(o => {
      if (!o.isMesh) return
      materials.add(o.material)
      pickable.push(o)
      o.userData.joint = node.name
    })
    byName[node.name] = node
    joints.push(node)
    scene.add(node)
  }
  const updateShading = contactLighting(materials, byName)
  const points = new T.BufferGeometry()
  const positions = new T.BufferAttribute(new Float32Array(joints.length * 3), 3)
  points.setAttribute('position', positions)
  const segments = new T.BufferGeometry()
  segments.setAttribute('position', positions)
  segments.setIndex(skel.parents.flatMap((p, i) => p < 0 ? [] : [p, i]))
  const skeleton = new T.LineSegments(segments, new T.LineBasicMaterial({
    color: 0xb7cfca, transparent: true, opacity: .9, depthTest: false, depthWrite: false
  }))
  skeleton.frustumCulled = false
  skeleton.renderOrder = 4
  const dots = jointDots(points, 7, 'dots', pixelRatio)
  const mark = new T.BufferGeometry()
  mark.setAttribute('position', new T.Float32BufferAttribute([0,0,0], 3))
  const ring = jointDots(mark, 25, 'ring', pixelRatio)
  const hover = jointDots(mark, 13, 'ring', pixelRatio)
  scene.add(skeleton, dots, ring, hover)
  ring.visible = hover.visible = skeleton.visible = dots.visible = false

  const track = v(), boots = v(), right = v(), left = v(), pan = v(), pivot = v()
  const pointers = new Map()
  const presets = {perspective: [.97, .105], front: [0, .015], side: [Math.PI / 2, .015], back: [Math.PI, .015]}
  let [azimuth, pitch] = presets.perspective
  let fixed = false, shot = null
  let distance = 4.34, focus = null, fullView, pickHandler, selected, restHeight = .892
  let ready = false, disposed = false, stageHeight = 1, hovered = null
  let handles, loadingHandles, capturing = false
  async function onRotate(callbacks) {
    // View-only pages use neither the manipulator nor its event handling.
    if (!handles && callbacks) {
      loadingHandles ??= import('./figure-rotate.mjs')
      try {
        const {rotationHandles} = await loadingHandles
        if (disposed) return
        handles ??= rotationHandles(canvas,camera,scene,skel,joints,render)
      } catch (error) {
        console.warn('Joint handles unavailable, use the rotation sliders.', error)
        return
      }
    }
    handles?.set(callbacks)
  }
  // Fit the entire sampled take once, including hand and foot extrema.
  // A fixed envelope keeps the framing stable during a stride or jump.
  const bounds = [], center = v(), framingShift = v()
  const extent = joints.map(o => {
    const n = o.name
    if (n === 'Head') return .112
    if (n === 'HeadEnd') return .018
    if (n === 'Chest' || n === 'Hips') return .14
    if (n.includes('Hand')) return n.endsWith('Hand') ? .037 : .012
    if (n.includes('Toe')) return .025
    return .07
  })
  function fitClip(frames, path) {
    bounds.length = 0
    center.set(0, 0, 0)
    restHeight = .892
    if (!frames?.length) return
    let top = -Infinity, bottom = Infinity
    let x1 = Infinity, x2 = -Infinity, z1 = Infinity, z2 = -Infinity
    const n = Math.min(96, frames.length)
    for (let k = 0; k < n; k++) {
      const i = n === 1 ? 0 : Math.round(k*(frames.length - 1)/(n - 1))
      const sample = fkWorld(skel, frames[i])
      const fx = path?.[i]?.[0] ?? 0, fy = path?.[i]?.[1] ?? 0
      for (let j = 0; j < sample.length; j++) {
        const [px, py, y] = sample[j], x = px - fx, z = fy - py
        const r = extent[j]
        if (j === 0) {
          x1 = Math.min(x, x1)
          x2 = Math.max(x, x2)
          z1 = Math.min(z, z1)
          z2 = Math.max(z, z2)
        }
        top = Math.max(top, y + r)
        bottom = Math.min(bottom, y - r)
        bounds.push({x,y,z,r})
      }
    }
    center.x = (x1 + x2) * .5
    center.z = (z1 + z2) * .5
    restHeight = .5 * (top + bottom) + .013
    render()
  }

  function fitDistance() {
    const sinA = Math.sin(azimuth), cosA = Math.cos(azimuth)
    const sinP = Math.sin(pitch), cosP = Math.cos(pitch)
    const ty = Math.tan(T.MathUtils.degToRad(camera.fov / 2))
    const tx = ty * camera.aspect
    // Leave room for the floating view controls on short displays.
    const height = stageHeight
    const top = ty*(1-2*clamp(40/height, .075, .20))
    const bottom = ty*(1-2*clamp((height > 550 ? 72 : 63)/height, .11, .25))
    let above = -Infinity, below = -Infinity, d = 4.34
    for (let i = 0; i < bounds.length; i++) {
      const p = bounds[i]
      const dx = p.x - center.x, dy = p.y - restHeight, dz = p.z - center.z
      const horizontal = dx*sinA - dz*cosA
      const forward = dx*cosA + dz*sinA
      const vertical = dy*cosP - forward*sinP
      const depth = forward*cosP + dy*sinP
      d = Math.max(d, depth + (Math.abs(horizontal) + p.r) / (tx * .84))
      above = Math.max(above, depth * top + vertical + p.r)
      below = Math.max(below, depth * bottom - vertical + p.r)
    }
    // The two screen-space constraints intersect at one common distance
    // and a shift along camera up. The applied shift stays fixed per take.
    const fit = (above + below) / (top + bottom)
    framingShift.set(-cosA*sinP, cosP, -sinA*sinP).multiplyScalar(above - fit*top)
    return Math.max(d, fit)
  }
  function framing() {
    if (!focus && fixed) return 1
    if (!focus && bounds.length) return fitDistance() / 4.34
    if (focus === 'both') return Math.max(1.05, 2.15 * (right.distanceTo(left) + .24) / Math.min(1, camera.aspect))
    return Math.max(1, .68 / camera.aspect)
  }
  function render() {
    if (!ready || disposed) return
    const d = distance * framing()
    if (focus === 'boots') pivot.copy(boots)
    else if (focus === 'both') pivot.copy(left).lerp(right, .5)
    else if (focus) pivot.copy(focus === 'left' ? left : right)
    else if (shot) pivot.copy(shot)
    else {
      pivot.copy(track).add(center).addScaledVector(up, restHeight)
      if (!fixed && bounds.length) pivot.add(framingShift)
    }
    pivot.add(pan)
    camera.position.set(d*Math.cos(azimuth)*Math.cos(pitch), d*Math.sin(pitch), d*Math.sin(azimuth)*Math.cos(pitch)).add(pivot)
    camera.lookAt(pivot)
    if (selected) ring.position.copy(selected.position)
    handles?.update(selected, stageHeight, capturing)
    renderer.render(scene, camera)
  }
  function setPose(pose, follow) {
    const world = fkWorld(skel, pose)
    for (let i = 0; i < joints.length; i++) {
      const t = world[i], bone = joints[i]
      bone.position.set(t[0], t[2], -t[1])
      bone.quaternion.fromArray(t, 3).normalize().premultiply(rigToWorld)
      bone.position.toArray(positions.array, i * 3)
    }
    updateShading()
    positions.needsUpdate = true
    const P = name => byName[name].position
    track.set(follow?.[0] ?? 0, 0, -(follow?.[1] ?? 0))
    const hip = P('Hips')
    stage.anchor.set(hip.x, hip.z)
    stage.blockers[0].copy(hip)
    stage.blockers[1].copy(P('LeftShin'))
    stage.blockers[2].copy(P('RightShin'))
    stage.blockers[3].lerpVectors(P('LeftShin'), P('LeftFoot'), .6)
    stage.blockers[4].lerpVectors(P('RightShin'), P('RightFoot'), .6)
    stage.floor.position.set(hip.x, -.001, hip.z)
    key.target.position.copy(hip)
    key.position.copy(hip).add(lightOffset)
    // Use the model's actual heel and articulated toe pads for contact.
    for (const [i, name] of ['LeftFoot','LeftToeBase','RightFoot','RightToeBase'].entries()) {
      const joint = byName[name]
      const pad = stage.pads[i]
      if (i % 2) pad.set(.022, -.024, 0)
      else pad.set(-.023, -.074, 0)
      pad.applyQuaternion(joint.children[0].quaternion).applyQuaternion(joint.quaternion).add(joint.position)
    }
    if (follow) boots.copy(track)
    else boots.copy(P('LeftFoot')).lerp(P('RightFoot'), .5)
    boots.y = .30
    left.copy(P('LeftHand')).lerp(P('LeftHandMiddle2'), .8)
    right.copy(P('RightHand')).lerp(P('RightHandMiddle2'), .8)
    if (!bounds.length) restHeight = .892 + Math.max(0, hip.y - 1.05) * .78 - Math.max(0, .83 - hip.y) * .56
    if (hover.visible && hovered) {
      // Retain the hover marker during playback until the highlighted joint
      // moves out from under the pointer.
      const tolerance = .011 * distance
      if (hovered.position.distanceToSquared(hoverOrigin) > tolerance * tolerance) hover.visible = false
      else hover.position.copy(hovered.position)
    }
    renderer.shadowMap.needsUpdate = true
    ready = true
    render()
  }
  // Angles in degrees, positive yaw toward the character's left.
  // Target is an absolute runtime XYZ point, in metres with Z up. Omit
  // it to track the take, or omit distance to retain automatic framing.
  function setCamera({yaw = -azimuth*180/Math.PI, pitch: elevation = pitch*180/Math.PI,
    target, distance: meters} = {}, immediate = true) {
    if (!Number.isFinite(yaw) || !Number.isFinite(elevation) || Math.abs(elevation) >= 90 ||
        (meters != null && (!Number.isFinite(meters) || meters < .03 || meters > 55)) ||
        (target != null && (!Array.isArray(target) || target.length !== 3 || !target.every(Number.isFinite)))) {
      throw Error('Use finite camera angles, a distance from 0.03 to 55 m, and an XYZ target')
    }
    azimuth = -yaw*Math.PI/180
    pitch = elevation*Math.PI/180
    shot = target ? v(target[0], target[2], -target[1]) : null
    distance = meters ?? 4.34
    fixed = meters != null
    focus = fullView = null
    pan.set(0,0,0)
    if (immediate) render()
  }

  // Pick a clear oblique view of the moving hand on entry. Keep this
  // orientation until the user orbits, so wrist roll stays visible.
  function aimHand(which) {
    const prefix = which === 'right' ? 'RightHand' : 'LeftHand'
    const center = which === 'right' ? right : left
    const wrist = byName[prefix].position
    const along = byName[prefix + 'Middle2'].position.clone().sub(wrist).normalize()
    const across = byName[prefix + 'Index2'].position.clone().sub(byName[prefix + 'Pinky2'].position)
    const normal = across.cross(along).normalize()
    const outward = center.clone().sub(byName.Chest.position)
    outward.y = 0
    outward.normalize()
    let best = -Infinity
    const dir = v(), delta = v()
    for (const angle of [.16,.43,-.15,.75,1.1]) {
      for (let i = 0; i < 20; i++) {
        const theta = i * Math.PI/10
        dir.set(Math.cos(theta)*Math.cos(angle), Math.sin(angle), Math.sin(theta)*Math.cos(angle))
        let score = 1.7*Math.abs(dir.dot(normal)) - 1.1*Math.abs(dir.dot(along)) +
          .65*dir.dot(outward) + .26*dir.x - .2*Math.abs(angle-.2)
        for (let j = 0; j < joints.length; j++) {
          const bone = joints[j]
          if (bone.name.startsWith(prefix)) continue
          delta.copy(bone.position).sub(center)
          const d = dir.dot(delta)
          if (d < .025 || d > .74) continue
          const span = extent[j] + .10
          score -= 2*Math.max(0, 1 - (delta.lengthSq() - d*d) / (span*span))
        }
        if (score > best) {
          best = score
          azimuth = theta
          pitch = angle
        }
      }
    }
  }

  function view(which = 'perspective') {
    if (!Object.hasOwn(presets, which)) throw Error('Unknown camera view')
    azimuth = presets[which][0]
    pitch = presets[which][1]
    distance = 4.34
    shot = null
    fixed = false
    focus = null
    fullView = null
    pan.set(0,0,0)
    render()
  }
  function inspect(enabled, hands) {
    if (!enabled) {
      if (!fullView) return
      azimuth = fullView.azimuth
      pitch = fullView.pitch
      distance = fullView.distance
      pan.copy(fullView.pan)
      focus = fullView = null
    } else {
      const which = ['right','left','both','boots'].includes(hands) ? hands : right.y >= left.y ? 'right' : 'left'
      if (which === focus) return
      if (!focus) fullView = {azimuth, pitch, distance, pan: pan.clone()}
      focus = which
      if (which === 'left' || which === 'right') aimHand(which)
      else {
        azimuth = which === 'boots' ? 1.12 : .27
        pitch = which === 'boots' ? .21 : .39
      }
      distance = which === 'boots' ? 2.24 : which === 'both' ? 1.06 : .74
      pan.set(0,0,0)
    }
    render()
  }
  function bones(show) {
    skeleton.visible = dots.visible = !!show
    for (const m of materials) {
      m.transparent = !!show
      m.opacity = show ? .17 : 1
      m.depthWrite = !show
      m.needsUpdate = true
    }
    render()
  }
  function select(name) {
    selected = byName[name] || null
    ring.visible = !!selected
    hover.visible = false
    render()
  }

  const ray = new T.Raycaster(), ndc = new T.Vector2(), projected = v(), hoverOrigin = v()
  function pick(e) {
    if (!ready || !pickHandler) return null
    const r = canvas.getBoundingClientRect()
    ndc.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2)
    ray.setFromCamera(ndc, camera)
    const hit = ray.intersectObjects(pickable, false)[0]
    let name = hit?.object.userData.joint, score = e.pointerType === 'touch' ? 18 : 11
    // Projected handles take precedence over the surrounding body, unless
    // blocked by a nearer limb. Skeleton mode also exposes hidden joints.
    for (const bone of joints) {
      const depth = bone.position.distanceTo(camera.position)
      if (!dots.visible && hit && depth - hit.distance > .134) continue
      projected.copy(bone.position).project(camera)
      if (projected.z < -1 || projected.z > 1) continue
      const d = Math.hypot((projected.x - ndc.x)*r.width/2, (projected.y - ndc.y)*r.height/2)
      const rank = d + depth * .05
      if (rank < score) {
        score = rank
        name = bone.name
      }
    }
    if (!dots.visible && name && (/End$/.test(name) || /Eye$/.test(name) || name === 'Jaw')) {
      return byName[hit?.object.userData.joint]?.name ?? skel.names[skel.parents[skel.names.indexOf(name)]]
    }
    return name || null
  }
  function zoom(factor) {
    distance = clamp(distance * factor, .24, 10)
    render()
  }
  function hideHover() {
    if (!hover.visible) return
    hover.visible = false
    render()
  }
  const abort = new AbortController()
  const listen = (event, handler, options = {}) => canvas.addEventListener(event, handler, {...options, signal: abort.signal})
  listen('contextmenu', e => e.preventDefault())
  listen('pointerdown', e => {
    hideHover()
    canvas.setPointerCapture(e.pointerId)
    if (pointers.size) handles?.end()
    for (const p of pointers.values()) p.tap = p.rotate = false
    const p = new T.Vector2(e.clientX, e.clientY)
    p.tap = !pointers.size && e.button === 0 && !e.shiftKey
    p.start = p.clone()
    p.rotate = p.tap && handles?.begin(e)
    pointers.set(e.pointerId, p)
  })
  listen('pointermove', e => {
    const p = pointers.get(e.pointerId)
    if (!p) {
      if (handles?.hover(e)) return hideHover()
      const name = pick(e)
      if (!name || selected === byName[name]) return hideHover()
      hovered = byName[name]
      hoverOrigin.copy(hovered.position)
      if (hover.visible && hover.position.equals(hoverOrigin)) return
      hover.visible = true
      hover.position.copy(hoverOrigin)
      return render()
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y
    const other = Array.from(pointers.values()).find(q => q !== p)
    const span = other ? p.distanceTo(other) : 0
    p.set(e.clientX, e.clientY)
    if (p.tap && p.distanceTo(p.start) <= 4) return
    p.tap = false
    if (p.rotate) return handles.move(e)
    if (other) {
      const next = p.distanceTo(other)
      if (span > 1 && next > 1) zoom(span / next)
    } else if (e.shiftKey || e.buttons & 6) {
      const scale = 2 * distance * framing() * Math.tan(T.MathUtils.degToRad(camera.fov * .5)) / stageHeight
      pan.add(v(-dx, dy, 0).applyQuaternion(camera.quaternion).multiplyScalar(scale))
      render()
    } else {
      azimuth -= dx * .009
      pitch = clamp(pitch + dy * .006, -.26, 1.48)
      render()
    }
  })
  function release(e) {
    const p = pointers.get(e.pointerId)
    pointers.delete(e.pointerId)
    if (p?.rotate) {
      handles.end()
      render()
    }
    if (p?.tap && e.type === 'pointerup' && pickHandler) {
      // A tap without dragging still reaches the next finger or wrist
      // beneath an editing handle. A tap on an empty handle keeps focus.
      const target = pick(e)
      if (!p.rotate || target && target !== selected?.name) pickHandler(target)
    }
  }
  listen('pointerup', release)
  listen('pointerleave', () => { handles?.hover(null); hideHover() })
  listen('lostpointercapture', release)
  listen('pointercancel', release)
  listen('wheel', e => {
    e.preventDefault()
    hover.visible = false
    zoom(Math.exp(e.deltaY * (e.deltaMode === 1 ? .025 : .001)))
  }, {passive: false})
  function resize() {
    const {clientWidth: w, clientHeight: h} = canvas
    if (!w || !h) return
    stageHeight = h
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    render()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()

  function capture({transparent = false} = {}) {
    if (!ready) throw Error('Choose a pose before capturing the stage')
    const over = hover.visible
    try {
      hover.visible = false
      capturing = true
      stage.floor.visible = stage.backdrop.visible = !transparent
      render()
      return canvas.toDataURL('image/png')
    } finally {
      capturing = false
      hover.visible = over
      stage.floor.visible = stage.backdrop.visible = true
      render()
    }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    handles?.dispose()
    observer.disconnect()
    abort.abort()
    const resources = new Set()
    scene.traverse(o => {
      if (o.geometry) resources.add(o.geometry)
      if (o.material) resources.add(o.material)
    })
    for (const r of resources) r.dispose()
    key.shadow.dispose()
    renderer.dispose()
  }
  return {
    setPose, fitClip, bones, view, onRotate, camera: setCamera, inspect, capture, dispose, select,
    reset: () => view(), onPick: fn => { pickHandler = fn },
    grid: show => { stage.lines.value = show ? 1 : 0; render() }
  }
}
