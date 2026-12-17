// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
// Adapted for MotionBricks Studio from NVIDIA MotionBricks to run in the browser.
// MotionBricks SOMA in the browser: the pose pipeline around the ONNX graph, ported from the Warp kernels of the
// Python runtime (motionbricks/model/soma/kernels.py, model/kernels.py, utils/pose_utils.py), plus a loader that
// runs the graph on WebGPU with GraphRunner.
//
// Pose format = the Python runtime's: per pose, one local transform per skeleton joint, [px, py, pz, qx, qy, qz, qw],
// root (Hips) first, runtime space (model_to_runtime maps SOMA model space, Y-up, to it).
import { GraphRunner } from './runtime.js';

// ---------------------------------------------------------------- contract (motionbricks/model/contract.py, soma/contract.py)
export const SOMA_MODEL_JOINTS = ['Hips', 'Spine1', 'Spine2', 'Chest', 'Neck1', 'Neck2', 'Head', 'Jaw', 'LeftEye', 'RightEye',
  'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandThumbEnd', 'LeftHandMiddleEnd', 'RightShoulder', 'RightArm',
  'RightForeArm', 'RightHand', 'RightHandThumbEnd', 'RightHandMiddleEnd', 'LeftLeg', 'LeftShin', 'LeftFoot', 'LeftToeBase',
  'RightLeg', 'RightShin', 'RightFoot', 'RightToeBase'];
export const HEADING_JOINTS = ['RightLeg', 'LeftLeg'];
export const POSES_PER_TOKEN = 4, CONTEXT_AND_TARGET = 8, BOUNDARY = 3, SAMPLE_RATE = 30;
export const MIN_TOKENS = 6, MAX_TOKENS = 16, FEATURES = 366, CONTACTS = 4;
export const DEFAULT_TOKEN_COUNTS = [8, 9, 10, 11, 12, 13, 14];

// ---------------------------------------------------------------- quaternion / transform math (Warp semantics, f64)
// q = [x, y, z, w]; transform = { p: [x,y,z], q: [x,y,z,w] }
export const Q = {
  mul(a, b) {
    return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  },
  inv(q) { return [-q[0], -q[1], -q[2], q[3]]; },
  rot(q, v) { // Warp quat_rotate
    const [x, y, z, w] = q;
    const c2 = 2 * w * w - 1;
    const d2 = 2 * (x * v[0] + y * v[1] + z * v[2]);
    const cx = y * v[2] - z * v[1], cy = z * v[0] - x * v[2], cz = x * v[1] - y * v[0];
    return [v[0] * c2 + x * d2 + cx * 2 * w, v[1] * c2 + y * d2 + cy * 2 * w, v[2] * c2 + z * d2 + cz * 2 * w];
  },
  rotInv(q, v) { return Q.rot(Q.inv(q), v); },
  norm(q) { const l = Math.hypot(q[0], q[1], q[2], q[3]); return l > 0 ? q.map((x) => x / l) : [0, 0, 0, 1]; },
  fromAxisAngle(a, ang) { const s = Math.sin(ang / 2); return [a[0] * s, a[1] * s, a[2] * s, Math.cos(ang / 2)]; },
  slerp(q0, q1, t) { // Warp quat_slerp: q0 * axis_angle(inv(q0)*q1) scaled by t
    const d = Q.mul(Q.inv(q0), q1);
    const l = Math.hypot(d[0], d[1], d[2]);
    if (l === 0) return q0.slice();
    const sgn = d[3] < 0 ? -1 : 1;
    const axis = [sgn * d[0] / l, sgn * d[1] / l, sgn * d[2] / l];
    const ang = 2 * Math.atan2(l, Math.abs(d[3]));
    return Q.mul(q0, Q.fromAxisAngle(axis, t * ang));
  },
  fromMatrixCols(x, y, z) { // rotation matrix with columns x, y, z -> quaternion (Shepperd)
    const m00 = x[0], m10 = x[1], m20 = x[2], m01 = y[0], m11 = y[1], m21 = y[2], m02 = z[0], m12 = z[1], m22 = z[2];
    const tr = m00 + m11 + m22;
    let q;
    if (tr >= 0) { const h = Math.sqrt(tr + 1); const s = 0.5 / h; q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.5 * h]; }
    else if (m00 >= m11 && m00 >= m22) { const h = Math.sqrt(m00 - m11 - m22 + 1); const s = 0.5 / h; q = [0.5 * h, (m01 + m10) * s, (m20 + m02) * s, (m21 - m12) * s]; }
    else if (m11 >= m22) { const h = Math.sqrt(m11 - m22 - m00 + 1); const s = 0.5 / h; q = [(m01 + m10) * s, 0.5 * h, (m12 + m21) * s, (m02 - m20) * s]; }
    else { const h = Math.sqrt(m22 - m00 - m11 + 1); const s = 0.5 / h; q = [(m20 + m02) * s, (m12 + m21) * s, 0.5 * h, (m10 - m01) * s]; }
    return Q.norm(q);
  },
  angle(a, b) { const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) / (Math.hypot(...a) * Math.hypot(...b)); return 2 * Math.acos(Math.min(1, d)); },
};
const V3 = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; },
};
export const TX = {
  of: (a) => ({ p: [a[0], a[1], a[2]], q: [a[3], a[4], a[5], a[6]] }),
  arr: (t) => [t.p[0], t.p[1], t.p[2], t.q[0], t.q[1], t.q[2], t.q[3]],
  ident: () => ({ p: [0, 0, 0], q: [0, 0, 0, 1] }),
  mul: (a, b) => ({ p: V3.add(a.p, Q.rot(a.q, b.p)), q: Q.mul(a.q, b.q) }),
  inv: (t) => { const qi = Q.inv(t.q); return { p: V3.scale(Q.rot(qi, t.p), -1), q: qi }; },
  blend: (a, b, w) => ({ p: [a.p[0] + (b.p[0] - a.p[0]) * w, a.p[1] + (b.p[1] - a.p[1]) * w, a.p[2] + (b.p[2] - a.p[2]) * w], q: Q.slerp(a.q, b.q, w) }),
};

// ---------------------------------------------------------------- skeleton
export class Skeleton {
  // names: J strings, parents: J ints (-1 root), reference: J x 7 local transforms
  constructor(names, parents, reference) {
    this.names = names; this.parents = parents; this.reference = reference.map(TX.of);
    this.J = names.length;
    this.index = Object.fromEntries(names.map((n, i) => [n, i]));
    const m2p = SOMA_MODEL_JOINTS.map((n) => { const i = this.index[n]; if (i === undefined) throw new Error('skeleton lacks model joint ' + n); return i; });
    if (m2p[0] !== 0) throw new Error('the root must be joint 0');
    const p2m = new Array(this.J).fill(-1);
    m2p.forEach((pj, mj) => { const par = parents[pj]; if (par === -1 || p2m[par] >= 0) p2m[pj] = mj; });
    this.modelToPose = m2p; this.poseToModel = p2m;
    this.rightLeg = this.index[HEADING_JOINTS[0]]; this.leftLeg = this.index[HEADING_JOINTS[1]];
  }
  // local poses (J transforms) -> world transforms, with root_tx applied to the root
  fk(local, rootTx = TX.ident()) {
    const w = new Array(this.J);
    w[0] = TX.mul(rootTx, local[0]);
    for (let j = 1; j < this.J; j++) w[j] = TX.mul(w[this.parents[j]], local[j]);
    return w;
  }
}

function headingFromHips(r, l) {
  let across = [r[0] - l[0], 0, r[2] - l[2]];
  const len = V3.len(across);
  if (len <= 1e-6) return 0;
  across = V3.scale(across, 1 / len);
  const fwd = V3.cross([0, 1, 0], across);
  return Math.atan2(fwd[0], fwd[2]);
}
function rot6d(f, o) {
  const xa = V3.norm([f[o], f[o + 1], f[o + 2]]);
  const za = V3.norm(V3.cross(xa, [f[o + 3], f[o + 4], f[o + 5]]));
  const ya = V3.cross(za, xa);
  return Q.fromMatrixCols(xa, ya, za);
}

// ---------------------------------------------------------------- encode (guide alignment + model inputs + conditions)
// context: 4 poses, target: 1-4 poses (each an array of J [7] arrays or transforms)
export function encodeInputs(skel, context, target, { modelToRuntime = TX.ident(), headingAlignment = [1, 0], allowedTokenCounts = DEFAULT_TOKEN_COUNTS } = {}) {
  if (context.length !== POSES_PER_TOKEN) throw new Error('context must have 4 poses');
  const nt = target.length;
  if (nt < 1 || nt > 4) throw new Error('target must have 1 to 4 poses');
  const asTx = (pose) => pose.map((t) => (Array.isArray(t) ? TX.of(t) : t));
  const guide = [...context.map(asTx), ...Array.from({ length: 4 }, (_, i) => asTx(target[Math.min(i, nt - 1)]))];
  const r2m = TX.inv(Array.isArray(modelToRuntime) ? TX.of(modelToRuntime) : modelToRuntime);
  const world = guide.map((pose) => skel.fk(pose, r2m));
  // alignment of the last context pose to the desired heading
  const lc = POSES_PER_TOKEN - 1;
  const hips = world[lc][0].p;
  const cur = headingFromHips(world[lc][skel.rightLeg].p, world[lc][skel.leftLeg].p);
  const des = Math.atan2(headingAlignment[0], headingAlignment[1]);
  const align = { p: [hips[0], 0, hips[2]], q: Q.fromAxisAngle([0, 1, 0], cur - des) };
  const aligned = (p) => Q.rotInv(align.q, V3.sub(p, align.p));
  const qAinv = Q.inv(align.q);
  const NJ = SOMA_MODEL_JOINTS.length;
  const gr = new Float32Array(8 * 5), lr = new Float32Array(8 * 4), lp = new Float32Array(8 * 267);
  for (let f = 0; f < CONTEXT_AND_TARGET; f++) {
    const nf = f === lc ? f : Math.min(f + 1, CONTEXT_AND_TARGET - 1);
    const W = world[f], Wn = world[nf];
    const ch = aligned(W[0].p), nh = aligned(Wn[0].p);
    const chd = headingFromHips(aligned(W[skel.rightLeg].p), aligned(W[skel.leftLeg].p));
    const nhd = headingFromHips(aligned(Wn[skel.rightLeg].p), aligned(Wn[skel.leftLeg].p));
    const dh = Math.atan2(Math.sin(nhd - chd), Math.cos(nhd - chd));
    gr.set([ch[0], ch[1], ch[2], Math.cos(chd), Math.sin(chd)], f * 5);
    lr.set([dh * SAMPLE_RATE, (nh[0] - ch[0]) * SAMPLE_RATE, (nh[2] - ch[2]) * SAMPLE_RATE, ch[1]], f * 4);
    const rp = [ch[0], 0, ch[2]];
    for (let mj = 0; mj < NJ; mj++) {
      const pj = skel.modelToPose[mj];
      const jp = aligned(W[pj].p);
      const jq = Q.mul(qAinv, W[pj].q);
      if (mj > 0) { const c = V3.sub(jp, rp); lp.set(c, f * 267 + (mj - 1) * 3); }
      const xa = Q.rot(jq, [1, 0, 0]), ya = Q.rot(jq, [0, 1, 0]);
      lp.set([...xa, ...ya], f * 267 + (NJ - 1) * 3 + mj * 6);
    }
  }
  const hg = new Int32Array(8), hl = new Int32Array(8), hp = new Int32Array(8);
  for (let i = 0; i < 8; i++) {
    const v = i < POSES_PER_TOKEN + nt ? 1 : 0;
    hg[i] = v; hp[i] = v;
    hl[i] = i === POSES_PER_TOKEN - 1 || i === POSES_PER_TOKEN + nt - 1 ? 0 : v;
  }
  const allowed = new Int32Array(MAX_TOKENS - MIN_TOKENS + 1);
  for (const t of allowedTokenCounts) { if (t < MIN_TOKENS || t > MAX_TOKENS) throw new Error('token count out of range'); allowed[t - MIN_TOKENS] = 1; }
  return {
    inputs: { global_root_values: gr, has_global_root_values: hg, local_root_values: lr, has_local_root_values: hl, local_poses: lp, has_local_poses: hp, allowed_pred_num_tokens: allowed },
    alignment: align, guide,
  };
}

// ---------------------------------------------------------------- decode + endpoint correction
export function decodeOutput(skel, motions, tokens, alignment, { modelToRuntime = TX.ident() } = {}) {
  if (Array.isArray(modelToRuntime)) modelToRuntime = TX.of(modelToRuntime);
  const raw = Math.min(Math.max(tokens * POSES_PER_TOKEN, 0), motions.length / FEATURES);
  const n = Math.max(0, raw - 2 * BOUNDARY);
  const NJ = SOMA_MODEL_JOINTS.length;
  const rotOff = 5 + (NJ - 1) * 3;
  const poses = [], contacts = [];
  for (let f = 0; f < n; f++) {
    const base = (BOUNDARY + f) * FEATURES;
    const F = motions.subarray(base, base + FEATURES);
    contacts.push(Array.from(F.subarray(FEATURES - CONTACTS), (c) => Math.min(1, Math.max(0, c))));
    const rots = new Array(NJ);
    const rot = (mj) => rots[mj] || (rots[mj] = rot6d(F, rotOff + mj * 6));
    const hipsT = TX.mul(alignment, { p: [F[0], F[1], F[2]], q: rot(0) });
    const pose = new Array(skel.J);
    pose[0] = TX.mul(modelToRuntime, hipsT);
    for (let j = 1; j < skel.J; j++) {
      const mj = skel.poseToModel[j];
      if (mj < 0) { pose[j] = { p: skel.reference[j].p.slice(), q: skel.reference[j].q.slice() }; continue; }
      const pm = skel.poseToModel[skel.parents[j]];
      pose[j] = { p: skel.reference[j].p.slice(), q: Q.norm(Q.mul(Q.inv(rot(pm)), rot(mj))) };
    }
    poses.push(pose);
  }
  return { poses, contacts };
}

export function correctEndpoints(poses, lastContext, firstTarget) {
  const n = poses.length;
  if (n < 2) return poses;
  const J = poses[0].length;
  const rootDelta = (gen, guide) => ({ p: V3.sub(guide.p, gen.p), q: Q.norm(Q.mul(Q.inv(Q.norm(gen.q)), Q.norm(guide.q))) });
  const sd = new Array(J), ed = new Array(J);
  sd[0] = rootDelta(poses[0][0], lastContext[0]);
  ed[0] = rootDelta(poses[n - 1][0], firstTarget[0]);
  for (let j = 1; j < J; j++) {
    sd[j] = TX.mul(TX.inv(poses[0][j]), lastContext[j]);
    ed[j] = TX.mul(TX.inv(poses[n - 1][j]), firstTarget[j]);
  }
  // slerp(identity, d, t) (Warp semantics) = rotation about a fixed axis by t * angle: precompute axis and angle
  const pre = (q) => {
    const l = Math.hypot(q[0], q[1], q[2]);
    if (l === 0) return null;
    const sgn = q[3] < 0 ? -1 : 1;
    return [sgn * q[0] / l, sgn * q[1] / l, sgn * q[2] / l, 2 * Math.atan2(l, Math.abs(q[3]))];
  };
  const slerpI = (a, t, out) => {
    if (!a) { out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1; return out; }
    const h = t * a[3] / 2, s = Math.sin(h);
    out[0] = a[0] * s; out[1] = a[1] * s; out[2] = a[2] * s; out[3] = Math.cos(h); return out;
  };
  const sa = sd.map((d) => pre(d.q)), ea = ed.map((d) => pre(d.q));
  const qs = [0, 0, 0, 1], qe = [0, 0, 0, 1];
  for (let f = 0; f < n; f++) {
    const we = f / (n - 1), ws = 1 - we;
    const r = poses[f][0];
    const q = Q.mul(Q.mul(r.q, slerpI(sa[0], ws, qs)), slerpI(ea[0], we, qe));
    poses[f][0] = { p: [r.p[0] + sd[0].p[0] * ws + ed[0].p[0] * we, r.p[1] + sd[0].p[1] * ws + ed[0].p[1] * we, r.p[2] + sd[0].p[2] * ws + ed[0].p[2] * we], q: Q.norm(q) };
    for (let j = 1; j < J; j++) {
      // pose * blend(I, sd, ws) * blend(I, ed, we), blend(I, d, w) = (w * d.p, slerp(I, d.q, w))
      const P = poses[f][j];
      const bs = { p: [sd[j].p[0] * ws, sd[j].p[1] * ws, sd[j].p[2] * ws], q: slerpI(sa[j], ws, qs) };
      const c = TX.mul(P, bs);
      const be = { p: [ed[j].p[0] * we, ed[j].p[1] * we, ed[j].p[2] * we], q: slerpI(ea[j], we, qe) };
      poses[f][j] = TX.mul(c, be);
    }
  }
  return poses;
}

// ---------------------------------------------------------------- the generator
export class MotionBricks {
  // device: GPUDevice; graph: compiled graph JSON; weights: ArrayBuffer | async fill function; skeleton: Skeleton
  static async create(device, graph, weights, skeleton, opts = {}) {
    const mb = new MotionBricks();
    mb.device = device; mb.skel = skeleton;
    mb.runner = await new GraphRunner(device, graph).init(weights, opts);
    return mb;
  }

  // context: 4 poses; target: 1-4 poses; returns { poses (n x J x 7), contacts (n x 4), tokens, ms }
  // diagnostics: also return { uncorrected: { first, last } }, the first and last poses before endpoint correction
  async generate(context, target, { modelToRuntime = [0, 0, 0, 0, 0, 0, 1], headingAlignment = [1, 0], allowedTokenCounts = DEFAULT_TOKEN_COUNTS, correctGeneratedDiff = true, diagnostics = false } = {}) {
    const t0 = performance.now();
    const m2r = Array.isArray(modelToRuntime) ? TX.of(modelToRuntime) : modelToRuntime;
    const enc = encodeInputs(this.skel, context, target, { modelToRuntime: m2r, headingAlignment, allowedTokenCounts });
    const t1 = performance.now();
    const out = await this.runner.run(enc.inputs);
    const t2 = performance.now();
    const tokens = out.pred_num_tokens[0];
    if (!allowedTokenCounts.includes(tokens)) throw new Error(`model chose ${tokens} tokens, outside the allowed set`);
    const dec = decodeOutput(this.skel, out.pred_global_motions, tokens, enc.alignment, { modelToRuntime: m2r });
    const uncorrected = diagnostics && dec.poses.length ? { first: dec.poses[0].map(TX.arr), last: dec.poses[dec.poses.length - 1].map(TX.arr) } : undefined;
    if (correctGeneratedDiff) correctEndpoints(dec.poses, enc.guide[POSES_PER_TOKEN - 1], enc.guide[POSES_PER_TOKEN]);
    const t3 = performance.now();
    return {
      poses: dec.poses.map((p) => p.map(TX.arr)), contacts: dec.contacts, tokens, inputs: enc.inputs, raw: out.pred_global_motions, uncorrected,
      ms: { encode: t1 - t0, gpu: t2 - t1, decode: t3 - t2, total: t3 - t0 },
    };
  }
}
