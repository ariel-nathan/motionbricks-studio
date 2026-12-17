// Scenarios: free roam, obstacle course, pose-to-pose, scripted stress test.
// Each scenario's setup(app) places the character and primitives and may return a scripted input source.
import { clonePose, ground, poseYaw, tinv, tmul, yawQuat } from './kin.js';
import { PrimitiveInstance } from './primitives.js';

const deg = Math.PI / 180;
const place = (x, y, yawDeg) => [x, y, 0, ...yawQuat(yawDeg * deg)];

// ---------------------------------------------------------------- obstacle course
// Interaction documents and their placement come from NVIDIA's Gym scene (soma_gym.scene.json), laid out in a row
// along +X. Solids are drawn from world-aligned offsets (metres from the instance position, approach along +X);
// sizes follow the Gym's Wall (0.25 x 2.0 x 0.85), Box and Seat. The duck bar is a beam whose underside is the
// bottom of the Gym's Bar (1.45 m).
export const COURSE = [
  { name: 'vault wall', doc: 'jump_0_75m', behavior: 'VelocityMatching', at: [0, 0, -90],
    solids: [{ center: [0, 0, 0.425], size: [0.25, 2.0, 0.85] }] },
  { name: 'duck bar', doc: 'avoidance', at: [9, 0, -90], behavior: 'VelocityMatching',
    solids: [{ center: [0, 0, 1.51], size: [0.12, 2.4, 0.12], color: 0x7d8a9c }, { center: [0, 1.2, 0.785], size: [0.1, 0.1, 1.57], color: 0x7d8a9c }, { center: [0, -1.2, 0.785], size: [0.1, 0.1, 1.57], color: 0x7d8a9c }] },
  { name: 'jump box', doc: 'jump_0_5m', at: [17, 0, -90], behavior: 'VelocityMatching',
    solids: [{ center: [0, 0, 0.25], size: [0.6, 0.6, 0.5] }] },
  { name: 'chair', doc: 'sit', at: [25, 0, 90], behavior: 'Sitting',
    solids: [{ center: [0, 0, 0.21], size: [0.42, 0.42, 0.42], color: 0x8c6d46 }, { center: [0.19, 0, 0.6], size: [0.05, 0.42, 0.8], color: 0x8c6d46 }] },
];

export function buildCourse(src) {
  const instances = [], solids = [];
  for (const c of COURSE) {
    const p = place(...c.at);
    instances.push(new PrimitiveInstance(c.name, src.primitive(c.doc), p, c.behavior));
    for (const s of c.solids) {
      solids.push({ center: [c.at[0] + s.center[0], c.at[1] + s.center[1], s.center[2]], size: s.size, yaw: 0, color: s.color });
    }
  }
  return { instances, solids };
}

// ---------------------------------------------------------------- pose-to-pose
// Place a 4-pose library window: its first pose's hips land on `pos` (ground), turned so the pose faces `yaw`.
export function placeLibraryPoses(skel, entry, pos, yaw) {
  const first = entry.poses[0], r = first[0];
  const turn = yaw - poseYaw(skel, first);
  const off = tmul(ground(pos, turn), tinv([r[0], r[1], 0, 0, 0, 0, 1]));
  return entry.poses.map((p) => { const q = clonePose(p); q[0] = tmul(off, p[0]); return q; });
}

// generate through a list of placed targets, one after another, then go idle (a state of the character)
export class PoseToPoseState {
  constructor(waypoints, { early = 0, poses = 4, tokens = null } = {}) { this.name = 'Pose-to-pose'; this.wp = waypoints; this.opts = { early, poses, tokens }; this.i = -1; }
  enter(ch) { this.i = 0; this.gen(ch); }
  exit() {}
  gen(ch) {
    const w = this.wp[this.i];
    ch.generate(w.poses, { transition_early_by_frames: this.opts.early, num_poses_to_use: this.opts.poses, allowed_token_counts: this.opts.tokens || [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] }, 'pose', w.label);
  }
  update(ch, sm, dt) {
    if (ch.pending || ch.timeToTransition > dt || this.done) return;
    this.i++;
    if (this.i < this.wp.length) this.gen(ch);
    else { this.done = true; ch.movement.face(ch.poseFacing()); sm.transitionTo(sm.pair.idle); }
  }
}

// ---------------------------------------------------------------- scripted input
// A script is a list of [seconds, command] steps; command fields: move [forward, left] relative to the facing yaw
// (deg), yaw (deg, absolute camera/facing yaw), run, mode, interact. Returns cmd(t) in world space.
export function scriptInput(steps) {
  const ends = []; let t = 0;
  for (const s of steps) { t += s[0]; ends.push(t); }
  const total = t;
  const at = (time) => { const i = ends.findIndex((e) => time < e); return i < 0 ? null : { i, step: steps[i][1], t0: i ? ends[i - 1] : 0 }; };
  return { total, steps, ends, at,
    cmd(time) {
      const a = at(time); if (!a) return null;
      const s = a.step, yaw = (s.yaw ?? 0) * deg, f = [Math.cos(yaw), Math.sin(yaw)];
      let move = null;
      if (s.move) { const [fw, lf] = s.move; move = [f[0] * fw - f[1] * lf, f[1] * fw + f[0] * lf]; }
      return { facing: f, move, run: !!s.run, mode: s.mode, interact: !!s.interact && time - a.t0 < 0.05, label: s.label };
    } };
}

// abrupt input changes on a fixed script, so runs are comparable
export const STRESS = [
  [1.0, { label: 'idle' }],
  [2.5, { label: 'run forward', move: [1, 0], run: true }],
  [2.0, { label: '180 reversal at run', move: [1, 0], run: true, yaw: 180 }],
  [1.5, { label: 'max speed to stop', yaw: 180 }],
  [2.0, { label: 'walk', move: [1, 0], yaw: 180 }],
  [1.5, { label: '90 snap', move: [1, 0], yaw: 90 }],
  [1.5, { label: '90 snap back', move: [1, 0], yaw: 180 }],
  [2.0, { label: 'strafe: target behind', mode: 'strafe', move: [-1, 0], yaw: 180 }],
  [1.5, { label: 'strafe: left', mode: 'strafe', move: [0, 1], yaw: 180 }],
  [1.5, { label: 'strafe: right', mode: 'strafe', move: [0, -1], yaw: 180 }],
  [1.5, { label: 'crouch forward', mode: 'crouch', move: [1, 0], yaw: 180 }],
  [1.0, { label: 'crouch reverse', mode: 'crouch', move: [-1, 0], yaw: 180 }],
  [1.5, { label: 'stand up and run', mode: 'forward', move: [1, 0], run: true, yaw: 0 }],
  [0.6, { label: 'stop', mode: 'forward', yaw: 0 }],
  [0.6, { label: 'start', move: [1, 0], run: true, yaw: 0 }],
  [0.6, { label: 'stop', yaw: 0 }],
  [0.6, { label: 'start reversed', move: [1, 0], run: true, yaw: 180 }],
  [2.0, { label: 'settle', yaw: 180 }],
];
