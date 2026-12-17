// Per-generation diagnostics. All positions are world joint positions (forward kinematics of all 77 joints), metres.
//   endErr*:   the generated motion's LAST frame before endpoint correction vs the first target pose (what the model
//              itself reached), root ground distance, root height difference and largest joint distance (cm)
//   startErr*: the FIRST frame before correction vs the last context pose (how well the model continued the context)
//   maxStep:   largest joint displacement between consecutive 30 Hz frames of the played (corrected) motion (cm/frame)
//   slide:     horizontal speed of heel/toe joints while the model says they are in contact (confidence > 0.5), cm/s
//   minZ:      lowest joint height over the motion (cm; feet joints sit a few cm above the sole)
import { fkPositions } from './kin.js';

export const CONTACT_JOINTS = ['LeftFoot', 'LeftToeBase', 'RightFoot', 'RightToeBase'];
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function poseDistance(skel, a, b) {
  const pa = fkPositions(skel, a), pb = fkPositions(skel, b);
  let max = 0; for (let j = 0; j < pa.length; j++) max = Math.max(max, d3(pa[j], pb[j]));
  return { root: Math.hypot(pa[0][0] - pb[0][0], pa[0][1] - pb[0][1]), rootZ: pa[0][2] - pb[0][2], maxJoint: max };
}

export function generationMetrics(skel, gen, context, target) {
  const frames = gen.poses, contacts = gen.contacts;
  const P = frames.map((p) => fkPositions(skel, p));
  const ci = CONTACT_JOINTS.map((n) => skel.index[n]);
  let maxStep = 0, minZ = Infinity, slideMax = 0, slideSum = 0, slideN = 0, minZJoint = 0;
  for (let f = 0; f < P.length; f++) {
    for (let j = 0; j < P[f].length; j++) if (P[f][j][2] < minZ) { minZ = P[f][j][2]; minZJoint = j; }
    if (f === 0) continue;
    for (let j = 0; j < P[f].length; j++) maxStep = Math.max(maxStep, d3(P[f][j], P[f - 1][j]));
    for (let k = 0; k < 4; k++) {
      if (contacts[f][k] > 0.5 && contacts[f - 1][k] > 0.5) {
        const a = P[f][ci[k]], b = P[f - 1][ci[k]];
        const v = Math.hypot(a[0] - b[0], a[1] - b[1]) * 30;
        slideMax = Math.max(slideMax, v); slideSum += v; slideN++;
      }
    }
  }
  const out = {
    frames: frames.length, tokens: gen.tokens,
    maxStepCm: maxStep * 100, minZCm: minZ * 100, minZJoint: skel.names[minZJoint],
    slideMaxCms: slideMax * 100, slideMeanCms: slideN ? slideSum / slideN * 100 : 0, contactFrames: slideN,
  };
  if (gen.uncorrected) {
    const e = poseDistance(skel, gen.uncorrected.last, target[0]);
    const s = poseDistance(skel, gen.uncorrected.first, context[context.length - 1]);
    Object.assign(out, { endErrRootCm: e.root * 100, endErrRootZCm: e.rootZ * 100, endErrJointCm: e.maxJoint * 100,
      startErrRootCm: s.root * 100, startErrJointCm: s.maxJoint * 100 });
  }
  return out;
}

// running summary of numbers
export class Stat {
  constructor() { this.n = 0; this.sum = 0; this.max = -Infinity; this.min = Infinity; this.vals = []; }
  add(x) { if (!Number.isFinite(x)) { this.nan = (this.nan || 0) + 1; return; } this.n++; this.sum += x; this.max = Math.max(this.max, x); this.min = Math.min(this.min, x); this.vals.push(x); }
  get mean() { return this.n ? this.sum / this.n : NaN; }
  pct(p) { if (!this.n) return NaN; const v = this.vals.slice().sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(p * v.length))]; }
  summary(d = 2) { if (!this.n) return null; const r = (x) => +x.toFixed(d); return { n: this.n, mean: r(this.mean), p50: r(this.pct(0.5)), p95: r(this.pct(0.95)), max: r(this.max), min: r(this.min), ...(this.nan ? { nan: this.nan } : {}) }; }
}
