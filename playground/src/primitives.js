// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
// Adapted for MotionBricks Studio from NVIDIA MotionBricks to run in the browser.
// Smart Primitive runtime: placed instances of interaction documents (hierarchy, pivots, interaction boxes,
// sequences) and the two bundled behaviors. Port of motionbricks/runtime/{smart_primitive,pivot}.py,
// app/runtime/common/{interaction,smart_primitive_behaviors}.py.
import { Q, clamp, tinv, tmul, tvec, wrapAngle } from './kin.js';

const AXIS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a); return l > 0 ? mul(a, 1 / l) : a; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const axisAngle = (ax, ang) => { const s = Math.sin(ang / 2); return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(ang / 2)]; };

// ---------------------------------------------------------------- probe (soma/presets.INTERACTION_PROBE)
export const PROBE = { width: 1.0, minDepth: 0.75, height: 1.6, near: 0.15, lookahead: 1.0, extraMinSpeed: 2.3, extraTime: 0.25 };
export function probeSegment(pos, dir, speed) {
  let reach = speed * PROBE.lookahead + Math.max(0, speed - PROBE.extraMinSpeed) * PROBE.extraTime;
  const far = Math.max(PROBE.near + PROBE.minDepth, reach);
  return [[pos[0] + dir[0] * PROBE.near, pos[1] + dir[1] * PROBE.near, 0], [pos[0] + dir[0] * far, pos[1] + dir[1] * far, 0]];
}
export function probeBox(seg, heightScale) {
  const d = sub(seg[1], seg[0]), depth = len(d), h = PROBE.height * heightScale;
  const c = mul(add(seg[0], seg[1]), 0.5); c[2] = 0.5 * h;
  const yaw = Math.atan2(d[1], d[0]) - Math.PI / 2;
  return { t: [...c, ...axisAngle([0, 0, 1], yaw)], half: [PROBE.width / 2, depth / 2, h / 2] };
}

// oriented boxes overlap (separating axis test, touching counts)
export function boxesOverlap(a, b) {
  const qa = [a.t[3], a.t[4], a.t[5], a.t[6]], qb = [b.t[3], b.t[4], b.t[5], b.t[6]];
  const A = [Q.rot(qa, [1, 0, 0]), Q.rot(qa, [0, 1, 0]), Q.rot(qa, [0, 0, 1])];
  const B = [Q.rot(qb, [1, 0, 0]), Q.rot(qb, [0, 1, 0]), Q.rot(qb, [0, 0, 1])];
  const T = sub([b.t[0], b.t[1], b.t[2]], [a.t[0], a.t[1], a.t[2]]);
  const axes = [...A, ...B];
  for (const u of A) for (const v of B) { const c = cross(u, v); if (len(c) > 1e-6) axes.push(norm(c)); }
  for (const L of axes) {
    const ra = A.reduce((s, u, i) => s + a.half[i] * Math.abs(dot(u, L)), 0);
    const rb = B.reduce((s, u, i) => s + b.half[i] * Math.abs(dot(u, L)), 0);
    if (Math.abs(dot(T, L)) > ra + rb) return false;
  }
  return true;
}

// ---------------------------------------------------------------- pivots (pivot.py)
function closestPointOnSegment(s, e, p) { const g = sub(e, s); const t = dot(sub(p, s), g) / (dot(g, g) + 1e-6); return add(s, mul(g, clamp(t, 0, 1))); }
function halfLenDir(s, e) { const v = sub(e, s), l = len(v); return [0.5 * l, l > 0 ? mul(v, 1 / l) : v]; }
function closestPointToSegment(s, e, os, oe) {
  const [hl, d] = halfLenDir(s, e), [ohl, od] = halfLenDir(os, oe);
  const c = add(s, mul(d, hl)), oc = add(os, mul(od, ohl));
  const off = sub(c, oc), cs = dot(d, od), al = dot(d, off), oal = dot(od, off);
  const t = (cs * oal - al) / (1 - cs * cs + 1e-6), ot = oal + cs * t;
  const p = add(c, mul(d, clamp(t, -hl, hl))), op = add(oc, mul(od, clamp(ot, -ohl, ohl)));
  const pr = closestPointOnSegment(s, e, op), opr = closestPointOnSegment(os, oe, p);
  const dd = (x) => dot(x, x);
  return dd(sub(op, pr)) < dd(sub(p, opr)) ? pr : p;
}
export function pivotAligned(pv, authored, current, ch) {
  let limits = authored.slice(), pos = current.slice(0, 3), rot = current.slice(3);
  const alignPos = (lim) => {
    if (pv.translation_axis === 'none') return pos;
    const axisW = norm(tvec(lim, AXIS[pv.translation_axis]));
    if (pv.translation_constraint === 'line_projection') {
      const o = lim.slice(0, 3);
      return closestPointToSegment(add(o, mul(axisW, pv.line_min_offset)), add(o, mul(axisW, pv.line_max_offset)), ch.probe[0], ch.probe[1]);
    }
    const o = lim.slice(0, 3), rel = sub(ch.position, o), near = dot(rel, axisW);
    let offset = near; const sp = len(ch.desiredVelocity);
    if (sp > 1e-6) {
      const ray = mul(ch.desiredVelocity, 1 / sp), c = dot(axisW, ray), den = 1 - c * c;
      if (den > 1e-6) offset = (near - c * dot(rel, ray)) / den;
      if (dot(sub(add(o, mul(axisW, offset)), ch.position), ray) < 0) offset = near;
    }
    return add(o, mul(axisW, offset));
  };
  const alignRot = (lim) => {
    if (pv.rotation_axis === 'none') return rot;
    const ax = norm(tvec(lim, AXIS[pv.rotation_axis]));
    let m = tvec(lim, pv.motion_direction); m = sub(m, mul(ax, dot(m, ax)));
    let d = ch.desiredVelocity.slice(); d = sub(d, mul(ax, dot(d, ax)));
    if (!(len(m) > 1e-6) || !(len(d) > 1e-6)) return rot;
    let angle = Math.atan2(dot(ax, cross(m, d)), dot(m, d));
    if (pv.rotation_constraint === 'cone') {
      const half = pv.cone_half_angle_degrees * Math.PI / 180;
      const centers = pv.cone_side === 'both' ? [0, Math.PI] : [pv.cone_side === 'mirrored' ? Math.PI : 0];
      let best = null;
      for (const c of centers) { const del = wrapAngle(angle - c), cl = clamp(del, -half, half); const cand = [Math.abs(del - cl), c + cl]; if (!best || cand[0] < best[0]) best = cand; }
      angle = best[1];
    }
    return Q.mul(axisAngle(ax, angle), [lim[3], lim[4], lim[5], lim[6]]);
  };
  if (pv.operation_order === 'rotation_then_translation') {
    rot = alignRot(limits);
    if (pv.rotation_axis !== 'none') limits = [...limits.slice(0, 3), ...rot];
    pos = alignPos(limits);
  } else { pos = alignPos(limits); rot = alignRot(limits); }
  return [...pos, ...rot];
}

// ---------------------------------------------------------------- a placed instance
export class PrimitiveInstance {
  constructor(name, asset, placement, behavior) {
    this.name = name; this.asset = asset; this.placement = placement; this.behavior = behavior;
    this.local = asset.nodes.map((n) => n.local.slice());
    this.local[0] = tmul(placement, this.local[0]);
    this.targetByNode = new Map(asset.targets.map((t, i) => [t.node, i]));
    this.pivotByNode = new Map(asset.pivots.map((p) => [p.node, p]));
    this.update();
    this.authored = new Map(asset.pivots.map((p) => [p.node, this.world[p.node].slice()]));
    this.blocked = false; // auto interact once per approach
  }
  update() {
    const n = this.asset.nodes;
    this.world = n.map(() => null);
    for (let i = 0; i < n.length; i++) this.world[i] = n[i].parent < 0 ? this.local[i].slice() : tmul(this.world[n[i].parent], this.local[i]);
  }
  setWorld(node, t) {
    const p = this.asset.nodes[node].parent;
    this.local[node] = p < 0 ? t : tmul(tinv(this.world[p]), t);
    this.update();
  }
  resetPivots() { for (const [node, t] of this.authored) this.setWorld(node, t); }
  sequenceIndex(name) { return this.asset.sequences.findIndex((s) => s.name === name); }
  alignPivot(si, ch) {
    const node = this.asset.sequences[si].pivot_node;
    if (node < 0) return;
    this.setWorld(node, pivotAligned(this.pivotByNode.get(node), this.authored.get(node), this.world[node], ch));
  }
  // four placed poses + settings per step (get_world_target_poses_for_sequence)
  sequenceTargets(si) {
    return this.asset.sequences[si].nodes.map((node) => {
      const t = this.asset.targets[this.targetByNode.get(node)];
      return { name: t.name, params: t.params, source: t.source, poses: t.poses.map((p) => { const q = p.map((x) => x.slice()); q[0] = tmul(this.world[node], p[0]); return q; }) };
    });
  }
  boxes() { return this.asset.boxes.map((b) => ({ t: this.world[b.node], half: b.half_extents })); }
}

// ---------------------------------------------------------------- behaviors (smart_primitive_behaviors.py)
export const BEHAVIORS = {
  // pick the sequence whose authored start speed is closest to the character's speed, align its pivot, play it
  VelocityMatching: {
    enter(ix) {
      const inst = ix.instance, ch = ix.character.properties();
      const speed = Math.hypot(ch.velocity[0], ch.velocity[1]);
      let si = 0, best = Infinity;
      inst.asset.sequences.forEach((s, i) => { const d = Math.abs(s.start_speed - speed); if (d < best) { best = d; si = i; } });
      inst.alignPivot(si, ch);
      ix.playSequence(si);
    },
    interact() {},
  },
  // sit down, loop the sitting clip, stand up on the next press
  Sitting: {
    enter(ix) { ix.playSequence(ix.instance.sequenceIndex('Sit'), () => ix.playClip(ix.character.src.playback?.seat ?? 'sit_on_chair_loop', true)); },
    interact(ix) { if (ix.looping) ix.playSequence(ix.instance.sequenceIndex('Stand')); },
  },
};
