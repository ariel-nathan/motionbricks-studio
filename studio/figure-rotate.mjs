// Screen-sized manipulation handles. Offsets are the same local XYZ
// rotation channels used by the keyframe editor and motion recipes.
import * as T from 'three'

const rad = Math.PI / 180
const axes = [
  ['x', 28,-16,'#ff988c'],
  ['y',-28,-16,'#8be699'],
  ['z',  0, 32,'#88bcff']
]
const wrap = a => a > 180 ? a - 360 : a < -180 ? a + 360 : a

function rotateInView(bone, tip, camera, initial) {
  const {x,y,z} = initial
  const offset = new T.Quaternion().setFromEuler(new T.Euler(x*rad, y*rad, z*rad, 'XYZ'))
  const start = bone.quaternion.clone()
  const before = offset.multiply(start.clone().invert())
  const basis = camera.quaternion.clone()
  const out = new T.Vector3(0,0,1).applyQuaternion(basis)
  // Swing the outgoing segment toward the drag. A small depth bias
  // keeps a bend editable when the bone is edge-on to the camera.
  const segment = tip.position.clone().sub(bone.position).normalize()
  segment.addScaledVector(out, segment.dot(out) < -.12 ? -.3 : .3).normalize()
  const spin = new T.Quaternion(), euler = new T.Euler()
  const axis = new T.Vector3(), move = new T.Vector3()
  let prior = [x,y,z]
  return (dx,dy) => {
    move.set(dx,-dy,0).applyQuaternion(basis)
    axis.crossVectors(segment,move)
    const angle = axis.length() * .010
    spin.setFromAxisAngle(axis.normalize(),angle)
    // World swing applied before the start transform, then stripped of
    // the parent and original local rotation, leaving only editable XYZ.
    euler.setFromQuaternion(spin.premultiply(before).multiply(start), 'XYZ')
    const a = [euler.x/rad,euler.y/rad,euler.z/rad]
    const b = [wrap(a[0]+180),wrap(180-a[1]),wrap(a[2]+180)]
    const cost = values => values.reduce((total,n,i) => total + wrap(n-prior[i])**2, 0)
    prior = cost(b) < cost(a) ? b : a
    return {x:Math.round(prior[0]), y:Math.round(prior[1]), z:Math.round(prior[2])}
  }
}

export function rotationHandles(canvas,camera,scene,skel,joints,render) {
  const texture = document.createElement('canvas')
  const size = 92
  texture.width = texture.height = size * 3
  const ctx = texture.getContext('2d')
  ctx.scale(3,3)
  ctx.translate(size/2,size/2)
  const map = new T.CanvasTexture(texture)
  map.colorSpace = T.SRGBColorSpace
  const graphic = new T.Sprite(new T.SpriteMaterial({
    map, sizeAttenuation:false, transparent:true, depthWrite:false, depthTest:false
  }))
  graphic.frustumCulled = false
  graphic.renderOrder = 7
  graphic.visible = false
  scene.add(graphic)
  const project = new T.Vector3()
  const title = canvas.title, cursor = canvas.style.cursor
  let handlers, bone, tip, active, drag

  function draw() {
    ctx.clearRect(-size/2,-size/2,size,size)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = 'bold 11px system-ui,sans-serif'
    for (const [channel,x,y,color] of axes) {
      ctx.beginPath()
      ctx.moveTo(x*.4,y*.4)
      ctx.lineTo(x,y)
      ctx.strokeStyle = '#111217cc'
      ctx.lineWidth = 2.6
      ctx.stroke()
      ctx.strokeStyle = color
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(x,y,10,0,2*Math.PI)
      ctx.fillStyle = active === channel ? color : '#181a1ffc'
      ctx.fill()
      ctx.strokeStyle = '#111217'
      ctx.lineWidth = 2.5
      ctx.stroke()
      ctx.strokeStyle = color
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.fillStyle = active === channel ? '#181a1f' : color
      ctx.fillText(channel.toUpperCase(),x,y+.25)
    }
    map.needsUpdate = true
  }
  draw()
  function highlight(channel) {
    if (active === channel) return
    active = channel
    draw()
    canvas.style.cursor = !channel ? cursor : channel === 'free' ? 'move' : 'ew-resize'
    canvas.title = !channel ? title : channel === 'free' ? 'Drag to rotate this joint' :
      'Drag right or up to increase '+channel.toUpperCase()+' rotation'
  }
  function end() {
    const applied = drag?.apply
    drag = null
    highlight(null)
    if (applied) handlers.end?.()
  }
  function update(selected,height,hide) {
    if (selected !== bone) {
      end()
      bone = selected
      const id = joints.indexOf(bone)
      tip = bone && (/^(Left|Right)Hand$/.test(bone.name)
        ? joints[skel.names.indexOf(bone.name+'Middle2')]
        : joints[skel.parents.indexOf(id)])
    }
    graphic.visible = !!(handlers && tip && !hide)
    if (!graphic.visible) return
    graphic.position.copy(bone.position)
    graphic.scale.setScalar(size * 2 * Math.tan(camera.fov * rad / 2) / height)
  }
  function hit(e) {
    if (!graphic.visible || e.shiftKey) return null
    const rect = canvas.getBoundingClientRect()
    project.copy(bone.position).project(camera)
    if (Math.abs(project.z) > 1) return null
    const x = e.clientX - rect.left - rect.width*(1+project.x)/2
    const y = e.clientY - rect.top - rect.height*(1-project.y)/2
    const limit = e.pointerType === 'touch' ? 16 : 12
    if (Math.hypot(x,y) < limit+1) return 'free'
    return axes.find(([,i,j]) => Math.hypot(x-i,y-j) < limit)?.[0] ?? null
  }
  function hover(e) {
    const channel = e ? hit(e) : null
    if (!drag && active !== channel) {
      highlight(channel)
      render()
    }
    return !!channel
  }
  function begin(e) {
    const channel = hit(e)
    if (!channel) return false
    highlight(channel)
    drag = {channel, x:e.clientX, y:e.clientY}
    return true
  }
  function move(e) {
    if (!drag) return
    const {channel} = drag
    if (!drag.apply) {
      const value = handlers.start(bone.name)
      if (value === false) return end()
      const {x=0,y=0,z=0} = value || {}
      const from = {x,y,z}
      drag.last = from
      drag.apply = channel === 'free' ? rotateInView(bone,tip,camera,from) :
        (dx,dy) => ({...from,[channel]:T.MathUtils.clamp(Math.round(from[channel]+.5*(dx-dy)),-180,180)})
    }
    const next = drag.apply(e.clientX-drag.x,e.clientY-drag.y)
    if (next.x === drag.last.x && next.y === drag.last.y && next.z === drag.last.z) return
    drag.last = next
    handlers.change(bone.name,next)
  }
  function dispose() {
    end()
    scene.remove(graphic)
    graphic.material.dispose()
    map.dispose()
  }
  return {
    begin, move, end, hover, update, dispose,
    set(callbacks) { end(); handlers = callbacks; render() }
  }
}
