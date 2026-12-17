// The same articulated model is used on the canvas and in asset exports.
// Build in a neutral Y-up bind frame (+X forward, +Z anatomical right),
// then express each section relative to the corresponding SOMA joint.
// No textures or browser globals. T is the caller's Three.js namespace.
export function makeMannequin(T, skel) {
  const groups = [], bind = [], part = {}
  const frame = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -Math.PI / 2)
  for (let i = 0; i < skel.names.length; i++) {
    const g = new T.Group(), q = new T.Quaternion().fromArray(skel.reference[i], 3).normalize()
    const parent = skel.parents[i]
    if (parent >= 0) q.premultiply(bind[parent])
    bind.push(q)
    g.quaternion.copy(q).invert().multiply(frame)
    g.name = skel.names[i] + ' surface'
    groups.push(g)
    part[skel.names[i]] = g
  }

  const finish = (name, color, roughness, metalness = 0) =>
    new T.MeshStandardMaterial({name, color, roughness, metalness})
  const porcelain = finish('Porcelain', 0xe8ebed, .50, .055)
  const frost = finish('Frost', 0xc1c9cc, .48, .13)
  const joint = finish('Graphite', 0x373c43, .45, .21)
  const seal = finish('Elastomer', 0x20242a, .72)
  const titanium = finish('Titanium', 0x82878c, .34, .49)
  const signal = finish('Citron', 0xc7fc47, .35)
  signal.emissive.setHex(0x728c11)

  function mesh(g, geometry, material) {
    const o = new T.Mesh(geometry, material)
    o.castShadow = o.receiveShadow = true
    g.add(o)
    return o
  }
  const sphere = new T.SphereGeometry(1, 24, 16)
  const small = new T.SphereGeometry(1, 12, 8)
  // Profile dimensions are in millimetres. Geometry local units are metres.
  function oval(g, mat, x, y, z, a, b = a, c = a) {
    const o = mesh(g, a < 18 ? small : sphere, mat)
    o.position.set(x, y, z).multiplyScalar(.001)
    o.scale.set(a, b, c).multiplyScalar(.001)
    return o
  }

  // Rounded sections [height, front radius, side radius, front offset,
  // side offset, lift at sides]. A monotone cubic through each column
  // preserves narrow joint clearances and tangent continuity at the seam.
  function shell(g, mat, sections, power = .91, steps = 32, samples = 3) {
    const vertices = [], index = []
    const last = sections.length - 1
    const blend = (a, b) => a * b <= 0 ? 0 : 2 * a * b / (a + b)
    const rounded = d => Math.sign(d) * Math.pow(Math.abs(d), power)
    for (let ring = 0; ring <= last * samples; ring++) {
      const k = Math.min(last - 1, Math.floor(ring / samples))
      const t = ring / samples - k
      const a = sections[k], b = sections[k + 1]
      const dy = b[0] - a[0]
      function at(column) {
        const u = a[column] || 0, w = b[column] || 0
        const delta = (w - u) / dy
        const before = sections[k - 1], after = sections[k + 2]
        const from = before ? blend(delta, (u - (before[column] || 0)) / (a[0] - before[0])) : delta
        const to = after ? blend(delta, ((after[column] || 0) - w) / (after[0] - b[0])) : delta
        return u + (w - u) * t*t * (3 - 2*t) + dy*t*(1-t) * ((1-t)*from - t*to)
      }
      const y = a[0] + t * dy, rx = at(1), rz = at(2), cx = at(3), cz = at(4), lift = at(5)
      for (let i = 0; i < steps; i++) {
        const phi = i * Math.PI * 2 / steps
        const x = rounded(Math.cos(phi)), z = rounded(Math.sin(phi))
        vertices.push((cx + rx * x) * .001, (y + lift * z*z) * .001, (cz + rz * z) * .001)
        if (ring) {
          const a = (ring - 1) * steps + i, b = (ring - 1) * steps + (i + 1) % steps
          index.push(a, a + steps, b, b, a + steps, b + steps)
        }
      }
    }
    const n = last * samples * steps
    for (let i = 1; i < steps - 1; i++) index.push(0, i, i+1, n, n+i+1, n+i)
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
    geometry.setIndex(index)
    geometry.computeVertexNormals()
    return mesh(g, geometry, mat)
  }

  // A continuous understructure sits behind overlapping rigid shells.
  const {Hips, Spine1, Spine2, Chest, Neck1, Neck2, Head} = part
  shell(Hips, joint, [
    [-140,19,19,14],[-131,51,67,4],[-98,88,127,0],[-50,105,144,-8],
    [-13,98,142,-4],[26,81,109,1],[45,69,90,3]
  ])
  shell(Hips, porcelain, [
    [-136,57,41,10,0,28],[-97,103,103,-3,0,32],[-65,114,139,-4,0,27],
    [-32,111,154,-4,0,12],[1,104,146,-1,0,4],[23,92,130,4,0,2],[25,82,109,4,0,2]
  ], .86)
  shell(Spine1, seal, [[-53,77,111,3],[-32,87,122,4],[18,83,114,6],[63,80,104,5],[82,61,88,3]])
  shell(Spine1, frost, [[-22,88,120,4],[-17,94,128,5],[17,90,123,5],[22,85,116,5]])
  shell(Spine2, joint, [[-58,75,102,4],[-40,82,114,6],[35,88,118,5],[86,80,101,8]])
  shell(Spine2, porcelain, [
    [-43,83,114,4],[-38,92,125,4],[-8,97,130,5,0,-4],[22,100,135,6,0,-11],[28,93,130,5,0,-11]
  ], .87)
  shell(Chest, seal, [[-59,80,99,7],[-20,90,122,8],[127,77,100,5]])
  shell(Chest, porcelain, [
    [-39,93,120,9,0,-11],[-35,102,137,9,0,-11],[10,104,142,9,0,-7],
    [83,112,159,8],[141,115,171,10],[185,109,169,8],[226,93,159,2],
    [249,81,143,0],[269,65,108,1],[282,61,76,3],[286,52,57,4]
  ], .86, 48)
  shell(Neck1, joint, [[-7,49,54],[17,54,59,2],[33,48,50,7],[74,43,45,22],[98,39,39,30]])
  shell(Neck2, frost, [[-37,39,39,-9],[-33,50,49,-7],[22,48,49,4],[51,53,56,11],[74,40,48,19]])
  // Featureless brow and chin with a slight rake at the front plane.
  shell(Head, porcelain, [
    [-54,17,14,54],[-50,30,30,48],[-43,46,42,35],[-21,69,61,13],
    [7,89,74,-5],[39,99,78,-10],[68,102,82,-12],[105,96,82,-14],
    [131,81,71,-15],[147,58,53,-13],[157,27,23,-11],[159,6,5,-10]
  ], .88, 48)
  // A recessed orientation mark on the sternum and a small status light.
  oval(Chest, joint, 122, 157, 0, 5.5, 20, 7.5)
  oval(Chest, signal, 126, 159, 0, 2.7, 9.4, 3.6)
  oval(Chest, titanium, -100, 152, 0, 7, 35, 8)
  for (const side of ['Left', 'Right']) {
    const sign = side === 'Right' ? 1 : -1
    const bone = key => part[side + key]
    oval(Head, joint, -19, 35, sign * 75, 18, 20, 6)
    oval(Head, frost, -19, 35, sign * 80, 13, 14, 3)
    oval(Head, signal, -19, 35, sign * 83, 4.2, 4.2, 1)
    const arm = bone('Arm'), lower = bone('ForeArm'), hand = bone('Hand')
    for (const g of [arm, lower, hand]) g.rotateX(-sign * Math.PI / 2)
    oval(arm, joint, 0, 0, 0, 57, 55, 54)
    shell(arm, porcelain, [
      [-261,39,37,1],[-257,45,44,2],[-233,48,45,3],[-176,55,48,5],[-135,58,50,4],
      [-82,61,55,0],[-30,72,69,-3,sign*2],[10,72,73,-3,sign*4],
      [43,60,62,-1,sign*4],[61,40,43,0,sign*3],[68,9,10,0,sign*3]
    ], .94)
    shell(arm, seal, [[-295,34,30],[-277,39,39],[-247,36,35]])
    oval(lower, joint, 0, 0, 0, 44, 44, 46)
    shell(lower, porcelain, [
      [-247,26,31],[-243,28,33],[-187,32,38,1],[-113,43,46,3],
      [-78,48,49,5],[-52,48,47,4],[-32,44,43,4],[-28,35,34,4]
    ], .92)
    shell(lower, joint, [[-260,25,29],[-258,28,32],[-246,27,31]])
    shell(lower, signal, [[-256,27,31],[-255,28.2,32.3],[-250,27.9,32.1],[-249,26,30]])
    oval(hand, joint, 0, 0, 0, 27, 27, 24)
    // The palm spans the metacarpals. Each phalanx pivots about its true
    // joint, including the tip and the opposition joint of the thumb.
    shell(hand, porcelain, [
      [-97,23,8,-1],[-90,36,12,-3],[-76,42,15,-5],[-42,39,18,-4,sign*2],
      [-21,34,19,-1,sign*2],[-11,23,16]
    ], .79, 24)
    oval(hand, frost, 20, -41, -sign*13, 19, 30, 11).rotation.z = .32
    for (const digit of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
      const thumb = digit === 'Thumb', end = thumb ? 3 : 4
      const prefix = side + 'Hand' + digit
      for (let j = thumb ? 1 : 2; j <= end; j++) {
        const g = part[prefix + j], r = (thumb ? 12.6 : digit === 'Pinky' ? 8.3 : 9.6) * (1 - .073*(j-2))
        const child = skel.names.indexOf(prefix + (j === end ? 'End' : j + 1))
        const axis = new T.Vector3().fromArray(skel.reference[child])
        const len = axis.length() * 1000
        g.quaternion.setFromUnitVectors(new T.Vector3(0, -1, 0), axis.normalize())
        oval(g, joint, 0, 0, 0, r*.9)
        const tip = j === end
        const pad = tip ? [
          [-len,r*.23,r*.22],[-len+r*.15,r*.60,r*.53],[-len+r*.47,r*.81,r*.73]
        ] : [[-len+r*.43,r*.76,r*.69]]
        shell(g, porcelain, [
          ...pad,[-len+r*.85,r*.89,r*.79],[-len*.51,r*.97,r*.87],
          [-r*.54,r,r*.94],[-r*.31,r*.78,r*.74]
        ], .86, 14, 2)
      }
    }

    const thigh = bone('Leg'), shin = bone('Shin'), ankle = bone('Foot')
    oval(thigh, joint, 0, 0, 0, 84, 79, 76)
    shell(thigh, porcelain, [
      [-392,46,46,3],[-385,54,55,3],[-351,60,63,2],[-270,71,69,6],
      [-177,84,76,7],[-108,90,82,3],[-59,90,85,1],[-15,81,80,0],
      [8,66,70,-2],[26,41,53,-5],[29,19,25,-5]
    ], .89)
    shell(thigh, seal, [[-436,44,44],[-410,50,51],[-370,42,42]])
    oval(shin, joint, 0, 0, 0, 55, 53, 58)
    oval(shin, titanium, 35, -6, 0, 24, 41, 42)
    oval(shin, frost, 43, -8, 0, 21, 38, 37)
    // Calf mass sits behind the shin. Narrow the Achilles above the heel.
    shell(shin, porcelain, [
      [-387,29,28,-2],[-381,34,33,-1],[-332,37,35,-1],[-251,44,41,-5],
      [-178,55,51,-12],[-119,62,57,-13],[-83,61,55,-8],
      [-59,55,53,-3],[-43,51,49,0],[-38,46,42,0]
    ], .89)
    shell(shin, seal, [[-436,29,29],[-409,33,33],[-371,26,25]])
    oval(ankle, joint, 0, 0, 0, 41, 38, 38)
    // Roll at the ball of the foot. Keep the toe casing independent so
    // the distal pad can stay on the floor as the heel leaves it.
    const toe = bone('ToeBase')
    const foot = (g, mat, sections) => {
      const o = shell(g, mat, sections.map(([x, bottom, top, width]) =>
        [x, (top-bottom)/2, width, -(top+bottom)/2]), .72, 24, 3)
      o.rotation.z = -Math.PI/2
    }
    foot(ankle, joint, [
      [-55,-66,-58,12],[-45,-74,-46,31],[-4,-74,-45,38],[37,-70,-47,37],
      [67,-66,-43,38],[107,-74,-41,47],[125,-74,-43,48],[132,-72,-45,44]
    ])
    foot(ankle, porcelain, [
      [-57,-53,-22,18],[-51,-61,-4,29],[-30,-62,14,38],[0,-61,18,43],
      [34,-58,9,41],[72,-57,-13,43],[102,-62,-21,47],[126,-62,-22,49],[131,-59,-25,43]
    ])
    foot(toe, joint, [
      [-9,-21,21,41],[5,-24,14,48],[27,-23,11,46],[51,-19,5,37],[64,-12,-3,19],[65,-9,-6,9]
    ])
    foot(toe, porcelain, [
      [1,-10,25,45],[10,-12,27,49],[29,-11,25,47],[48,-7,20,42],[63,-3,13,27],[66,1,8,14]
    ])
  }
  return groups
}
