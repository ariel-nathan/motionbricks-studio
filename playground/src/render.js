// three.js view: a capsule body proxy for the SOMA skeleton, ground grid, obstacles, a follow camera and the debug
// overlays (context / target skeletons, generated root path, probe and interaction boxes, foot contacts).
// The simulation is Z up; everything lives in `world`, a group turned so Z up becomes three's Y up.
import * as THREE from 'three';
import { fkWorld } from './kin.js';

const BONES = [ // [from, to, radius] by joint name; `to` may be an array (midpoint)
  ['Hips', 'Chest', 0.115], ['Chest', 'Neck1', 0.125], ['LeftLeg', 'RightLeg', 0.1], ['Neck1', 'Head', 0.05],
  ['LeftShoulder', 'LeftArm', 0.055], ['LeftArm', 'LeftForeArm', 0.052], ['LeftForeArm', 'LeftHand', 0.042], ['LeftHand', 'LeftHandMiddle2', 0.036],
  ['RightShoulder', 'RightArm', 0.055], ['RightArm', 'RightForeArm', 0.052], ['RightForeArm', 'RightHand', 0.042], ['RightHand', 'RightHandMiddle2', 0.036],
  ['LeftHand', 'LeftHandThumb3', 0.02], ['RightHand', 'RightHandThumb3', 0.02],
  ['LeftLeg', 'LeftShin', 0.078], ['LeftShin', 'LeftFoot', 0.058], ['LeftFoot', 'LeftToeBase', 0.045], ['LeftToeBase', 'LeftToeEnd', 0.035],
  ['RightLeg', 'RightShin', 0.078], ['RightShin', 'RightFoot', 0.058], ['RightFoot', 'RightToeBase', 0.045], ['RightToeBase', 'RightToeEnd', 0.035],
];
const CONTACTS = ['LeftFoot', 'LeftToeBase', 'RightFoot', 'RightToeBase'];

export class View {
  constructor(canvas, skel) {
    this.skel = skel;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    r.setPixelRatio(Math.min(2, devicePixelRatio)); r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    const s = this.scene = new THREE.Scene();
    s.background = new THREE.Color(0xeef1f5); s.fog = new THREE.Fog(0xeef1f5, 25, 60);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.05, 200);
    s.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6));
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 40 });
    s.add(sun, sun.target);
    const w = this.world = new THREE.Group(); w.rotation.x = -Math.PI / 2; s.add(w);
    // ground
    const g = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 1 }));
    g.receiveShadow = true; w.add(g);
    const grid = new THREE.GridHelper(200, 200, 0xb5bcc6, 0xcfd4db); grid.rotation.x = Math.PI / 2; grid.position.z = 0.001; w.add(grid);
    // body
    const J = (n) => { const i = skel.index[n]; if (i === undefined) throw new Error('no joint ' + n); return i; };
    this.bones = BONES.map(([a, b, rad]) => [J(a), J(b), rad]);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8796ad, roughness: 0.55, metalness: 0.05 });
    this.cyl = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 14), mat, this.bones.length);
    this.sph = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 12), mat, this.bones.length * 2 + 1);
    for (const m of [this.cyl, this.sph]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; w.add(m); }
    this.headIdx = [J('Head'), J('HeadEnd')];
    // debug overlays
    this.debug = new THREE.Group(); w.add(this.debug);
    const lines = (color, n) => { const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3)); const l = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 })); l.frustumCulled = false; this.debug.add(l); return l; };
    this.ctxLines = lines(0x8e44ad, 4 * 80); this.tgtLines = lines(0xe67e22, 4 * 80); this.blendLines = lines(0x27ae60, 80);
    const pathGeo = new THREE.BufferGeometry(); pathGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(64 * 3), 3));
    this.path = new THREE.Line(pathGeo, new THREE.LineBasicMaterial({ color: 0x2c7be5 })); this.path.frustumCulled = false; this.debug.add(this.path);
    this.probe = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: 0x16a085 })); this.debug.add(this.probe);
    this.contactDots = CONTACTS.map(() => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), new THREE.MeshBasicMaterial({ color: 0xe74c3c })); this.debug.add(m); return m; });
    this.contactIdx = CONTACTS.map(J);
    this.boxGroup = new THREE.Group(); this.debug.add(this.boxGroup);
    this.obstacles = new THREE.Group(); w.add(this.obstacles);
    this.markers = new THREE.Group(); w.add(this.markers);
    this.cam = { yaw: Math.PI, pitch: 0.32, dist: 4.6, target: new THREE.Vector3(0, 0, 1) };
    this.tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), v: new THREE.Vector3(), s: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) };
  }
  resize(w, h) { this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }

  setPose(pose) {
    const W = fkWorld(this.skel, pose), P = W.map((t) => new THREE.Vector3(t[0], t[1], t[2]));
    this.lastWorld = W;
    const { m, q, s, up } = this.tmp;
    let k = 0;
    this.bones.forEach(([a, b, r], i) => {
      const pa = P[a], pb = P[b], d = new THREE.Vector3().subVectors(pb, pa), L = Math.max(1e-4, d.length());
      q.setFromUnitVectors(up, d.normalize());
      m.compose(new THREE.Vector3().addVectors(pa, pb).multiplyScalar(0.5), q, s.set(r, L, r)); this.cyl.setMatrixAt(i, m);
      m.compose(pa, q.identity(), s.set(r, r, r)); this.sph.setMatrixAt(k++, m);
      m.compose(pb, q, s.set(r, r, r)); this.sph.setMatrixAt(k++, m);
    });
    const hc = new THREE.Vector3().addVectors(P[this.headIdx[0]], P[this.headIdx[1]]).multiplyScalar(0.5);
    m.compose(hc, q.identity(), s.set(0.1, 0.1, 0.12)); this.sph.setMatrixAt(k++, m);
    this.cyl.instanceMatrix.needsUpdate = true; this.sph.instanceMatrix.needsUpdate = true;
    return W;
  }
  skeletonLines(line, poses, maxPoses) {
    const a = line.geometry.attributes.position.array; a.fill(0);
    let o = 0;
    for (const pose of poses.slice(0, maxPoses)) {
      const W = fkWorld(this.skel, pose);
      for (let j = 1; j < W.length; j++) { const p = W[this.skel.parents[j]], c = W[j]; a.set([p[0], p[1], p[2], c[0], c[1], c[2]], o); o += 6; if (o >= a.length) break; }
    }
    line.geometry.attributes.position.needsUpdate = true; line.geometry.setDrawRange(0, o / 3);
  }
  setDebug(on, ch) {
    this.debug.visible = on;
    if (!on || !ch) return;
    const g = ch.lastGen;
    if (g) {
      this.skeletonLines(this.ctxLines, g.context, 4);
      this.skeletonLines(this.tgtLines, g.target, g.params.num_poses_to_use);
      const a = this.path.geometry.attributes.position.array; a.fill(0); const n = Math.min(64, g.root.length);
      for (let i = 0; i < n; i++) a.set([g.root[i][0], g.root[i][1], 0.02], i * 3);
      this.path.geometry.attributes.position.needsUpdate = true; this.path.geometry.setDrawRange(0, n);
    }
    if (ch.blendInfo && ch.sm.state === ch.sm.pair.loco) this.skeletonLines(this.blendLines, [ch.blendInfo.poses[0]], 1);
    else this.blendLines.geometry.setDrawRange(0, 0);
    if (ch.probe) { const b = ch.probe; this.probe.position.set(b.t[0], b.t[1], b.t[2]); this.probe.quaternion.set(b.t[3], b.t[4], b.t[5], b.t[6]); this.probe.scale.set(b.half[0] * 2, b.half[1] * 2, b.half[2] * 2); }
    const c = ch.source.contact(), W = this.lastWorld;
    this.contactDots.forEach((d, i) => { const p = W[this.contactIdx[i]]; d.position.set(p[0], p[1], p[2]); d.visible = c[i] > 0.5; });
    while (this.boxGroup.children.length) this.boxGroup.remove(this.boxGroup.children[0]);
    for (const inst of ch.primitives) for (const b of inst.boxes()) {
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(b.half[0] * 2, b.half[1] * 2, b.half[2] * 2)), new THREE.LineBasicMaterial({ color: inst.interactable ? 0xe74c3c : 0x95a5a6 }));
      e.position.set(b.t[0], b.t[1], b.t[2]); e.quaternion.set(b.t[3], b.t[4], b.t[5], b.t[6]); this.boxGroup.add(e);
    }
  }
  setObstacles(list) { // [{ center [x,y,z], size [w,d,h], yaw, color }]
    while (this.obstacles.children.length) this.obstacles.remove(this.obstacles.children[0]);
    for (const o of list) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(...o.size), new THREE.MeshStandardMaterial({ color: o.color ?? 0xc8a96b, roughness: 0.8 }));
      m.position.set(...o.center); m.rotation.z = o.yaw || 0; m.castShadow = true; m.receiveShadow = true; this.obstacles.add(m);
    }
  }
  setMarkers(list) { // pose-to-pose placed targets: [{ pose, color }]
    while (this.markers.children.length) this.markers.remove(this.markers.children[0]);
    for (const { pose, color } of list) {
      const geo = new THREE.BufferGeometry(), W = fkWorld(this.skel, pose), a = [];
      for (let j = 1; j < W.length; j++) { const p = W[this.skel.parents[j]], c = W[j]; a.push(p[0], p[1], p[2], c[0], c[1], c[2]); }
      geo.setAttribute('position', new THREE.Float32BufferAttribute(a, 3));
      this.markers.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color })));
    }
  }
  // follow camera: orbit (yaw, pitch) around a smoothed point above the character (sim Z-up coordinates)
  follow(pos, dt) {
    const c = this.cam, k = 1 - Math.exp(-dt / 0.12);
    c.target.x += (pos[0] - c.target.x) * k; c.target.y += (pos[1] - c.target.y) * k; c.target.z = 1.0;
    const cp = Math.cos(c.pitch), eye = [c.target.x - Math.cos(c.yaw) * cp * c.dist, c.target.y - Math.sin(c.yaw) * cp * c.dist, c.target.z + Math.sin(c.pitch) * c.dist];
    const toThree = (p) => new THREE.Vector3(p[0], p[2], -p[1]);
    this.camera.position.copy(toThree(eye)); this.camera.lookAt(toThree([c.target.x, c.target.y, c.target.z]));
    this.sun.position.copy(toThree([c.target.x + 4, c.target.y - 6, 12])); this.sun.target.position.copy(toThree([c.target.x, c.target.y, 0]));
  }
  facing() { return [Math.cos(this.cam.yaw), Math.sin(this.cam.yaw)]; }
  render() { this.renderer.render(this.scene, this.camera); }
}
