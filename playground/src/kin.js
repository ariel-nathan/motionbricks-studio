// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
// Adapted for MotionBricks Studio from NVIDIA MotionBricks to run in the browser.
// Pose math for the playground. World space is the Python apps' runtime space: Z up, ground = XY, yaw = atan2(y, x).
// A pose is an array of J local joint transforms [px, py, pz, qx, qy, qz, qw], root first (the library's layout).
import { Q, TX } from '../../web/src/motionbricks.js';
export { Q, TX };

export const Z_UP = [0, 0, 1];
export const yawQuat = (yaw) => [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)];
export const wrapAngle = (a) => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// transforms as arrays
export const tmul = (a, b) => TX.arr(TX.mul(TX.of(a), TX.of(b)));
export const tinv = (a) => TX.arr(TX.inv(TX.of(a)));
export const tpoint = (t, p) => { const r = Q.rot([t[3], t[4], t[5], t[6]], p); return [r[0] + t[0], r[1] + t[1], r[2] + t[2]]; };
export const tvec = (t, v) => Q.rot([t[3], t[4], t[5], t[6]], v);
export const ground = (pos, yaw) => [pos[0], pos[1], 0, ...yawQuat(yaw)];

// spherical interpolation (shortest arc) and transform blend: lerp p, slerp q (pose_utils.blend_transform)
export function slerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let s0, s1;
  if (d > 0.9995) { s0 = 1 - t; s1 = t; } else {
    const th = Math.acos(d), sn = Math.sin(th);
    s0 = Math.sin((1 - t) * th) / sn; s1 = Math.sin(t * th) / sn;
  }
  const q = [a[0] * s0 + bx * s1, a[1] * s0 + by * s1, a[2] * s0 + bz * s1, a[3] * s0 + bw * s1];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
export function blendTx(a, b, t) {
  const q = slerp([a[3], a[4], a[5], a[6]], [b[3], b[4], b[5], b[6]], t);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, q[0], q[1], q[2], q[3]];
}
export const blendPose = (a, b, t) => (t <= 0 ? a.map((x) => x.slice()) : t >= 1 ? b.map((x) => x.slice()) : a.map((x, j) => blendTx(x, b[j], t)));
export const clonePose = (p) => p.map((x) => x.slice());

// sample a 30 Hz pose sequence at time t (seconds), clamped (AnimationBuffer.sample)
export function sampleSeq(frames, t, rate = 30) {
  const n = frames.length;
  if (n === 1) return clonePose(frames[0]);
  const x = clamp(t * rate, 0, n - 1);
  const f = Math.min(Math.floor(x), n - 2);
  return blendPose(frames[f], frames[f + 1], x - f);
}

// world joint positions (and rotations) of a pose
export function fkWorld(skel, pose) {
  const J = pose.length, P = skel.parents;
  const w = new Array(J);
  w[0] = pose[0].slice();
  for (let j = 1; j < J; j++) w[j] = tmul(w[P[j]], pose[j]);
  return w;
}
export const fkPositions = (skel, pose) => fkWorld(skel, pose).map((t) => [t[0], t[1], t[2]]);

// heading of a pose from its hips (the model's alignment rule, in Z-up world): facing = up x (right - left)
export function poseYaw(skel, pose) {
  const w = fkWorld(skel, pose);
  const r = w[skel.index.RightLeg], l = w[skel.index.LeftLeg];
  const ax = r[0] - l[0], ay = r[1] - l[1];
  if (Math.hypot(ax, ay) < 1e-6) { const f = tvec(pose[0], [0, -1, 0]); return Math.atan2(f[1], f[0]); }
  // Z x across = (-ay, ax)
  return Math.atan2(ax, -ay);
}

// critically damped springs (motionbricks.utils.math_utils)
export function spring(x, v, goal, halflife, dt) {
  const damping = (4 * Math.LN2) / (halflife + 1e-5), y = damping / 2;
  const j0 = x - goal, j1 = v + j0 * y, e = Math.exp(-y * dt);
  let nx = e * (j0 + j1 * dt) + goal, nv = e * (v - j1 * y * dt);
  if (Math.abs(nx - goal) <= 1e-4 && Math.abs(nv) <= 1e-4) { nx = goal; nv = 0; }
  return [nx, nv];
}
export function springAngle(angle, rate, dir, halflife, dt) {
  const desired = Math.atan2(dir[1], dir[0]);
  const [a, r] = spring(angle, rate, angle + wrapAngle(desired - angle), halflife, dt);
  return [wrapAngle(a), r];
}

// twist of q about the world Z axis, as a yaw angle (project_to_plane)
export const twistYaw = (q) => 2 * Math.atan2(q[2], q[3]);
