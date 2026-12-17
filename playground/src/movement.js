// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
// Adapted for MotionBricks Studio from NVIDIA MotionBricks to run in the browser.
// Locomotion modes, movement smoothing and target blending: a port of app/runtime/common/motion.py,
// target_pose_blender.py, soma/presets.py and motionbricks/runtime/{blend_spaces,target_pose}.py.
import { blendTx, clamp, ground, springAngle, spring, tmul, wrapAngle } from './kin.js';

export const SETTINGS = {
  facingHalflife: 0.15, velocityDirectionHalflife: 0.2, speedAccelerationHalflife: 0.6, speedDecelerationHalflife: 0.4,
  speedRegenerationFraction: 0.3, minimumSpeedRegenerationFraction: 0.1, directionRegenerationDot: 0.92,
  maximumDirectionChangeSpeedReduction: 0.25,
};
const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
const DIRECTIONAL = [['Idle', [0, 0]], ['Forward', [1, 0]], ['Backward', [-1, 0]], ['Left', [0, 1]], ['Right', [0, -1]]];
const style = (target, minimum, max, o = {}) => ({
  name: target.toLowerCase().replace(/ /g, '_'), label: target, doc: 'style', type: '1d', targets: [['Idle', [0, 0]], [target, [1, 0]]],
  max, def: max, min: minimum, vs: o.vs ?? 1, ps: o.ps ?? 1.5, early: o.early ?? 2, tokens: o.tokens ?? range(6, 16), crouch: false,
});
// soma/presets.py
export const MODES = [
  { name: 'forward', label: 'Forward', doc: 'forward', type: '1d', targets: [['Idle', [0, 0]], ['Walk', [2.3 / 4.5, 0]], ['Jog', [3 / 4.5, 0]], ['Run', [1, 0]]],
    max: 4.5, def: 2.3, min: 0.8 * 2.3, vs: 0.97, ps: 1.0, early: 10, tokens: range(8, 15), crouch: false },
  { name: 'strafe', label: 'Strafing', doc: 'strafe', type: '2d', targets: DIRECTIONAL, max: 3.0, def: 2.3, min: 0.8 * 2.3, vs: 0.95, ps: 0.9, early: 8, tokens: range(8, 15), crouch: false },
  { name: 'crouch', label: 'Crouching', doc: 'crouch', type: '2d', targets: DIRECTIONAL, max: 2.5, def: 1.5, min: 1.2, vs: 0.9, ps: 0.8, early: 8, tokens: range(8, 15), crouch: true },
  style('Skipping', 1.3, 1.45, { ps: 1.32, tokens: range(6, 14) }),
  style('Vogue', 1.2, 1.3, { ps: 1.3 }),
  style('Injured Torso', 0.7, 0.8, { ps: 1.2, early: 6, tokens: range(8, 17) }),
  style('Injured Leg', 0.7, 0.8, { ps: 1.2 }),
  style('Zombie', 0.7, 0.85, { ps: 1.3 }),
  style('Combat', 0.7, 1.0, { ps: 1.7 }),
];
export const MODE = Object.fromEntries(MODES.map((m) => [m.name, m]));

// ---------------------------------------------------------------- blend spaces
export class BlendSpace {
  constructor(type, values) { // values: [[x, y]] in data order
    this.type = type; this.values = values;
    if (type === '1d') {
      this.order = values.map((_, i) => i).sort((a, b) => values[a][0] - values[b][0]);
      this.keys = this.order.map((i) => values[i][0]);
    } else {
      this.center = values.findIndex((v) => v[0] === 0 && v[1] === 0);
      const order = values.map((_, i) => i).filter((i) => i !== this.center)
        .sort((a, b) => Math.atan2(values[a][1], values[a][0]) - Math.atan2(values[b][1], values[b][0]));
      this.angles = order.map((i) => Math.atan2(values[i][1], values[i][0]));
      this.sectors = order.map((b, upper) => {
        const a = order[(upper - 1 + order.length) % order.length];
        const gap = ((this.angles[upper] - this.angles[(upper - 1 + order.length) % order.length]) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        const [ax, ay] = values[a], [bx, by] = values[b];
        const det = ax * by - ay * bx;
        if (gap >= Math.PI || det <= 0) return null;
        return { a, b, inv: [by / det, -bx / det, -ay / det, ax / det] };
      });
    }
  }
  // -> [[dataIndex, weight]]; 2D weights may sum to < 1 (the reference pose fills the rest)
  evaluate(x, y = 0) {
    if (this.values.length === 1) return [[0, 1]];
    if (this.type === '1d') {
      const k = this.keys, o = this.order;
      x = clamp(x, k[0], k[k.length - 1]);
      let i = 0; while (i < k.length - 2 && x > k[i + 1]) i++;
      const t = (x - k[i]) / (k[i + 1] - k[i]);
      return [[o[i], 1 - t], [o[i + 1], t]];
    }
    if (Math.abs(x) > 1e-6 || Math.abs(y) > 1e-6) {
      const ang = Math.atan2(y, x);
      let upper = this.angles.findIndex((a) => a >= ang); if (upper < 0) upper = 0;
      const s = this.sectors[upper];
      if (s) {
        let a = Math.max(0, s.inv[0] * x + s.inv[1] * y), b = Math.max(0, s.inv[2] * x + s.inv[3] * y);
        const tot = Math.max(1, a + b); a /= tot; b /= tot;
        const c = Math.max(0, 1 - a - b);
        const out = [[s.a, a], [s.b, b]];
        if (this.center >= 0) out.push([this.center, c]);
        return out;
      }
    }
    if (this.center >= 0) return [[this.center, 1]];
    return this.values.map((_, i) => [i, 1 / this.values.length]);
  }
}

// blend_spaces.prepare_directional_poses: quaternion signs that match the reference pose
export function prepareDirectional(poses4, reference) {
  for (const p of poses4) for (let j = 0; j < p.length; j++) {
    const r = reference[j], q = p[j];
    if (r[3] * q[3] + r[4] * q[4] + r[5] * q[5] + r[6] * q[6] < 0) { q[3] = -q[3]; q[4] = -q[4]; q[5] = -q[5]; q[6] = -q[6]; }
  }
}
export function blendLinear(targets, w) { // targets: [poses4], w: [[i, wt]] (two entries)
  const [[i0], [i1, t]] = w;
  return targets[i0].map((pose, f) => (t >= 1 ? targets[i1][f].map((x) => x.slice()) : t <= 0 || i0 === i1 ? pose.map((x) => x.slice()) : pose.map((x, j) => blendTx(x, targets[i1][f][j], t))));
}
export function blendDirectional(targets, w, reference) {
  return targets[0].map((_, f) => reference.map((ref, j) => {
    const acc = [0, 0, 0, 0, 0, 0, 0]; let sum = 0;
    for (const [i, wt] of w) { if (wt <= 0) continue; const x = targets[i][f][j]; for (let k = 0; k < 7; k++) acc[k] += x[k] * wt; sum += wt; }
    const miss = Math.max(0, 1 - sum);
    for (let k = 0; k < 7; k++) acc[k] += ref[k] * miss;
    const l = Math.hypot(acc[3], acc[4], acc[5], acc[6]);
    return [acc[0], acc[1], acc[2], acc[3] / l, acc[4] / l, acc[5] / l, acc[6] / l];
  }));
}
// target_pose.adjust_target_pose_speed: scale the root's ground offsets from pose 0 to a mean speed (30 Hz poses)
export function adjustSpeed(poses, speed) {
  const n = poses.length, s = poses[0][0], e = poses[n - 1][0];
  const src = Math.hypot(e[0] - s[0], e[1] - s[1]) * 30 / (n - 1);
  if (src <= 1e-6) return poses;
  const k = speed / src;
  for (let f = 1; f < n; f++) { const r = poses[f][0]; r[0] = s[0] + (r[0] - s[0]) * k; r[1] = s[1] + (r[1] - s[1]) * k; }
  return poses;
}
// target_pose.place_target_poses: move the roots by a ground placement
export function placePoses(poses, pos, yaw) {
  const g = ground(pos, yaw);
  return poses.map((p) => { const q = p.map((x) => x.slice()); q[0] = tmul(g, p[0]); return q; });
}

// ---------------------------------------------------------------- movement smoothing (MovementControl)
const speedReduction = (speed, max, red) => 1 - red * clamp(speed / max, 0, 1);
const unit2 = (v, fb) => { for (const c of [v, fb]) { const l = Math.hypot(c[0], c[1]); if (Number.isFinite(l) && l > 1e-6) return [c[0] / l, c[1] / l]; } return [1, 0]; };

export class MovementControl {
  constructor(facing, settings = SETTINGS) {
    this.s = settings;
    const a = Math.atan2(facing[1], facing[0]);
    this.inputSpeed = 0; this.inputDir = facing.slice(); this.desiredFacing = facing.slice(); this.lastInputFacing = facing.slice();
    this.facing = facing.slice(); this.facingAngle = a; this.facingRate = 0;
    this.velDir = facing.slice(); this.velAngle = a; this.velRate = 0;
    this.speed = 0; this.speedRate = 0; this.velocity = [0, 0];
  }
  // command: { facing: [x,y], move: [x,y] | null (length = strength 0..1), run: bool }
  update(cmd, mode, dt, prevMode = null) {
    this.read(cmd, mode);
    if (prevMode) this.easeModeSwitch(mode, prevMode);
    this.smooth(mode, dt);
  }
  realign(vel, mode) {
    const speed = Math.hypot(vel[0], vel[1]), d = unit2(vel, this.facing), a = Math.atan2(d[1], d[0]);
    this.speed = speed; this.speedRate = 0; this.velDir = d; this.velAngle = a; this.velRate = 0;
    this.velocity = [d[0] * speed, d[1] * speed];
    if (mode.type === '1d') this.setFacing(d, a, 0);
  }
  face(d) { this.desiredFacing = d.slice(); this.lastInputFacing = d.slice(); this.setFacing(d, Math.atan2(d[1], d[0]), 0); }
  resetVelocity() { this.speed = 0; this.speedRate = 0; this.velocity = [0, 0]; }
  setFacing(d, a, r) { this.facing = d.slice(); this.facingAngle = a; this.facingRate = r; }
  read(cmd, mode) {
    const fd = unit2(cmd.facing || this.desiredFacing, this.desiredFacing);
    const amt = cmd.move ? Math.hypot(cmd.move[0], cmd.move[1]) : 0;
    if (!(amt > 1e-6)) {
      if (mode.type === '2d' || this.speed <= 0) this.desiredFacing = fd;
      this.inputSpeed = 0; return;
    }
    const md = unit2(cmd.move, this.inputDir);
    this.inputDir = md;
    this.desiredFacing = mode.type === '1d' ? md : fd;
    this.lastInputFacing = this.desiredFacing.slice();
    const req = cmd.run ? mode.max : mode.def;
    this.inputSpeed = Math.max(req * Math.min(amt, 1), mode.min);
  }
  easeModeSwitch(mode, prev) {
    if (mode.type === '2d') this.setFacing(this.desiredFacing, Math.atan2(this.desiredFacing[1], this.desiredFacing[0]), 0);
    if (mode.max <= prev.max) {
      const k = speedReduction(this.speed, mode.max, this.s.maximumDirectionChangeSpeedReduction);
      this.speed = Math.min(this.speed * k, mode.max); this.speedRate *= k;
    }
  }
  smooth(mode, dt) {
    const s = this.s;
    [this.velAngle, this.velRate] = springAngle(this.velAngle, this.velRate, this.inputDir, s.velocityDirectionHalflife, dt);
    this.velDir = [Math.cos(this.velAngle), Math.sin(this.velAngle)];
    if (mode.type === '1d') this.setFacing(this.velDir, this.velAngle, this.velRate);
    else {
      [this.facingAngle, this.facingRate] = springAngle(this.facingAngle, this.facingRate, this.desiredFacing, s.facingHalflife, dt);
      this.facing = [Math.cos(this.facingAngle), Math.sin(this.facingAngle)];
    }
    let goal = this.inputSpeed;
    const turnDot = this.velDir[0] * this.inputDir[0] + this.velDir[1] * this.inputDir[1];
    if (turnDot < s.directionRegenerationDot) goal *= speedReduction(this.speed, mode.max, s.maximumDirectionChangeSpeedReduction);
    const hl = goal > this.speed ? s.speedAccelerationHalflife : s.speedDecelerationHalflife;
    [this.speed, this.speedRate] = spring(this.speed, this.speedRate, goal, hl, dt);
    if (this.speed > mode.max) { this.speed = mode.max; this.speedRate = Math.min(this.speedRate, 0); }
    this.velocity = [this.velDir[0] * this.speed, this.velDir[1] * this.speed];
  }
}

// directional_blend_space_value: movement as (forward, left) relative to facing, normalised by max speed
export function directionalValue(facing, vel, max) {
  const vx = vel[0] / max, vy = vel[1] / max;
  return [clamp(vx * facing[0] + vy * facing[1], -1, 1), clamp(vx * -facing[1] + vy * facing[0], -1, 1)];
}

// a loaded locomotion mode: its blend targets (canonical, from the PoseSource) and blend space
export class ModeRuntime {
  constructor(def, source, reference) {
    this.def = def;
    const t = source.modeTargets(def.doc);
    this.targets = def.targets.map(([name]) => { if (!t[name]) throw new Error(`mode ${def.name}: no target ${name}`); return t[name].map((p) => p.map((x) => x.slice())); });
    this.sources = def.targets.map(([name]) => ({ name, ...t[name].source }));
    this.space = new BlendSpace(def.type, def.targets.map(([, v]) => v));
    if (def.type === '2d') for (const p of this.targets) prepareDirectional(p, reference);
    this.reference = reference;
  }
  // BaseTargetPoseBlender.evaluate: blend for the desired velocity, scale speed, place ahead, turn to the facing
  evaluate(movement, groundPos) {
    const d = this.def, speed = Math.hypot(movement.velocity[0], movement.velocity[1]);
    let blended, w;
    if (d.type === '1d') { w = this.space.evaluate(speed / d.max); blended = blendLinear(this.targets, w); }
    else { const v = directionalValue(movement.facing, movement.velocity, d.max); w = this.space.evaluate(v[0], v[1]); blended = blendDirectional(this.targets, w, this.reference); }
    adjustSpeed(blended, speed * d.vs);
    const gp = [groundPos[0] + movement.velocity[0] * d.vs * d.ps, groundPos[1] + movement.velocity[1] * d.vs * d.ps];
    const yaw = Math.atan2(movement.facing[1], movement.facing[0]);
    return { poses: placePoses(blended, gp, yaw), weights: w.map(([i, x]) => [this.def.targets[i][0], +x.toFixed(3)]), place: [...gp, yaw] };
  }
}
export { wrapAngle };
