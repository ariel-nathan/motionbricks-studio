// The ONE place that knows where target poses come from.
//
// The standalone evaluation playground uses its sample pack. Studio supplies
// a separate URL with original controls. Keep the typed source buffer only
// when requested by library editing tools.
//
// PoseSource {
//   info: string                          provenance shown in the UI
//   modeTargets(mode): { [name]: Pose[4] } locomotion blend targets, canonical: at the origin, facing +X (world Z up)
//   primitive(name):  PrimitiveAsset       interaction (hierarchy, raw target poses, settings, boxes, pivots, sequences)
//   clip(name):       { frames: Pose[], loop, rate, source }   idle / sitting loops, source placement
//   library:          [{ id, clip, time, category, poses: Pose[4] }]  4-pose windows for pose-to-pose
// }
// Pose = J local transforms [px,py,pz,qx,qy,qz,qw], root first, world Z up.
import { tmul } from './kin.js';

export const MODE_DOCS = {
  forward: 'locomotion_bs1_linear', strafe: 'locomotion_bs2_directional', crouch: 'locomotion_bs2_directional_crouch',
  style: 'locomotion_style_variations_bs1_linear',
};

export async function loadSkeleton(url = 'data/soma_skeleton.json') {
  const s = await (await fetch(url)).json();
  s.index = Object.fromEntries(s.names.map((n, i) => [n, i]));
  return s;
}

export async function loadPoseSource(base = 'data/nvidia_samples/', { keepData = false } = {}) {
  const [meta, bin] = await Promise.all([
    fetch(base + 'pose_library.json').then((r) => { if (!r.ok) throw new Error('pose library: ' + r.status); return r.json(); }),
    fetch(base + 'pose_library.bin').then((r) => { if (!r.ok) throw new Error('pose data: ' + r.status); return r.arrayBuffer(); }),
  ]);
  const F = new Float32Array(bin);
  if (F.length !== meta.bin.floats) throw new Error('pose library: size mismatch');
  if (meta.bin.sha256) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bin));
    const hex = Array.from(hash, (v) => v.toString(16).padStart(2, '0')).join('');
    if (hex !== meta.bin.sha256) throw new Error('pose library: hash mismatch');
  }
  const J = meta.joints;
  const poses = (ref) => {
    const n = ref.shape[0], out = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = new Array(J);
      for (let j = 0; j < J; j++) { const o = ref.offset + (i * J + j) * 7; p[j] = Array.from(F.subarray(o, o + 7)); }
      out[i] = p;
    }
    return out;
  };
  const asset = (doc) => ({
    file: doc.file, nodes: doc.nodes, boxes: doc.boxes, pivots: doc.pivots, sequences: doc.sequences,
    targets: doc.targets.map((t) => ({ ...t, poses: poses(t.poses) })),
  });
  const modes = Object.fromEntries(Object.entries(meta.modes).map(([k, d]) => [k, asset(d)]));
  const prims = Object.fromEntries(Object.entries(meta.primitives).map(([k, d]) => [k, asset(d)]));
  const clips = Object.fromEntries(Object.entries(meta.clips).map(([k, c]) => [k, { frames: poses(c.frames), loop: c.loop, rate: c.sample_rate, source: c.file }]));
  const library = meta.library.map((e) => ({ id: e.id, clip: e.clip, time: e.time, category: e.category, poses: poses(e.poses) }));
  return {
    info: meta.derived_from,
    raw: keepData ? { metadata: meta, data: F } : undefined,
    digest: meta.bin.sha256,
    playback: meta.playback,
    // locomotion targets in their document's root space (node local transform applied to the root), as Scene
    // Preview's get_local_target_poses() returns them
    modeTargets(mode) {
      const a = modes[MODE_DOCS[mode] || mode];
      const out = {};
      for (const t of a.targets) {
        const node = a.nodes[t.node];
        out[t.name] = t.poses.map((p) => { const q = p.map((x) => x.slice()); q[0] = tmul(node.local, p[0]); return q; });
        out[t.name].source = t.source;
      }
      return out;
    },
    primitive: (name) => prims[name],
    primitiveNames: Object.keys(prims),
    clip: (name) => clips[name],
    clipNames: Object.keys(clips),
    library,
  };
}
