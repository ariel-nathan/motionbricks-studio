// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
// Adapted for MotionBricks Studio from NVIDIA MotionBricks to run in the browser.
// The kinematic character: motion sources (generated segments, clips), the recorder of shown poses, the generation
// loop, and the Idle / Locomotion / Interaction states. Port of app/runtime/common/{character,states,state_machine}.py
// and motionbricks/runtime/{motion_player,motion_recorder}.py, adapted to an asynchronous generator:
//
//   * A generation reads its context from the recorder at the moment it is requested (the last four SHOWN poses at
//     30 Hz) and runs on the GPU while the current motion keeps playing. When it lands, the new segment starts at the
//     time that has passed since the request, so it stays in step, and a short crossfade (CROSSFADE s, only when time
//     did pass) hides the small difference between what was shown meanwhile and what the new motion assumed.
//   * Only one generation is in flight. States do not request another while one is pending; locomotion re-checks its
//     regeneration rules every frame, so the latest input wins once the GPU is free.
//   * In fixed-step mode (automated runs) the step awaits each generation, so runs are reproducible.
import { POSES_PER_TOKEN } from '../../web/src/motionbricks.js';
import { Q, blendPose, clonePose, fkPositions, ground, sampleSeq, smoothstep, tinv, tmul, tvec, twistYaw } from './kin.js';
import { MODE, MODES, ModeRuntime, MovementControl } from './movement.js';
import { BEHAVIORS, boxesOverlap, probeBox, probeSegment } from './primitives.js';
import { generationMetrics } from './metrics.js';

export const M2R = [0, 0, 0, Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // SOMA model space (Y up) -> world (Z up)
const CROSSFADE = 0.1;
const CLIP_FACING_YAW = -Math.PI / 2; // clips face -Y at their start, once model_to_runtime is applied
const IDLE_CLIPS = ['idle_loop_001__A268', 'neutral_looking_around_R_001__A542', 'warm_up_neck_001__A359', 'legs_relax_002__A407'];
const CROUCH_IDLE_CLIPS = ['crouch_idle_001__A529'];
const CLIP_TRANSITION = { transition_early_by_frames: 0, num_poses_to_use: 4, allowed_token_counts: null };

// ---------------------------------------------------------------- recorder (MotionRecorder + update_from_recorder)
export class Recorder {
  constructor(capacity = 32) { this.cap = capacity; this.poses = []; this.dts = []; }
  fill(pose) { this.poses = Array.from({ length: this.cap }, () => clonePose(pose)); this.dts = new Array(this.cap).fill(0); }
  record(dt, pose) {
    this.poses.push(clonePose(pose)); this.dts[this.dts.length - 1] = dt; this.dts.push(0);
    if (this.poses.length > this.cap) { this.poses.shift(); this.dts.shift(); }
  }
  // four poses 1/30 s apart, ending at the latest recorded pose; blends the two recorded poses around each time
  context() {
    const n = this.poses.length, out = [];
    for (let k = POSES_PER_TOKEN - 1; k >= 0; k--) {
      let back = k / 30, i = n - 1;
      while (i > 0 && back > this.dts[i - 1] + 1e-9) { back -= this.dts[i - 1]; i--; }
      if (i === 0 || this.dts[i - 1] <= 0) { out.push(clonePose(this.poses[i])); continue; }
      out.push(blendPose(this.poses[i], this.poses[i - 1], Math.min(1, back / this.dts[i - 1])));
    }
    return out;
  }
}

// ---------------------------------------------------------------- motion sources
class SegmentSource { // generated motion: 30 Hz frames, transition point `early` frames before the end
  constructor(gen, early) { this.gen = gen; this.frames = gen.poses; this.contacts = gen.contacts; this.early = early; this.t = 0; this.kind = 'generated'; }
  get duration() { return Math.max(0, this.frames.length - 1 - this.early) / 30; }
  get timeToTransition() { return Math.max(0, this.duration - this.t); }
  advance(dt) { this.t += dt; }
  pose() { return sampleSeq(this.frames, this.t); }
  contact() { const x = Math.min(this.t * 30, this.frames.length - 1), f = Math.min(Math.floor(x), this.frames.length - 1); return this.contacts[f]; }
}
class ClipSource { // a clip placed by root_offset, once or looping
  constructor(clip, offset, loop) {
    this.clip = clip; this.offset = offset; this.loop = loop; this.t = 0; this.kind = 'clip';
    this.duration = Math.max(clip.frames.length - 1, 1) / clip.rate;
  }
  get timeToTransition() { return 0; }
  advance(dt) { this.t += dt; if (this.loop) this.t %= this.duration; }
  pose() { const p = sampleSeq(this.clip.frames, this.t, this.clip.rate); p[0] = tmul(this.offset, p[0]); return p; }
  contact() { return [0, 0, 0, 0]; }
}

// ---------------------------------------------------------------- the character
export class Character {
  constructor({ mb, skel, source, start = [0, 0], facing = [1, 0], fixed = false, onGeneration }) {
    this.mb = mb; this.skel = skel; this.src = source; this.fixed = fixed; this.onGeneration = onGeneration;
    this.reference = skel.reference.map((t) => t.slice());
    this.modes = Object.fromEntries(MODES.map((m) => [m.name, new ModeRuntime(m, source, this.reference)]));
    this.movement = new MovementControl(facing.slice());
    this.pos = [start[0], start[1], 0]; this.velocity = [0, 0];
    this.recorder = new Recorder();
    this.time = 0; this.pending = null; this.queue = null; this.generations = 0; this.genTimes = [];
    this.fade = null; this.lastGen = null; this.history = [];
    this.primitives = []; this.autoInteract = true;
    this.sm = new StateMachine(this);
    this.sm.start();
  }

  // ---- what other code reads
  get timeToTransition() { return this.source.timeToTransition; }
  properties() {
    const sp = this.movement.speed;
    return { position: this.pos.slice(), velocity: [...this.velocity, 0], facing: [...this.movement.facing, 0],
      desiredVelocity: [...this.movement.velocity, 0], probe: probeSegment(this.pos, this.movement.velDir, sp) };
  }

  // ---- one display frame: input -> states -> playback -> record
  async step(dt, cmd) {
    this.applyLanded();
    this.sm.update(dt, cmd);
    if (this.fixed && this.pending) { await this.pending.promise; this.applyLanded(); }
    const prev = this.pos.slice();
    this.source.advance(dt);
    if (this.fade) this.fade.from.advance(dt);
    this.time += dt;
    this.pose = this.samplePose();
    this.pos = [this.pose[0][0], this.pose[0][1], 0];
    this.velocity = [(this.pos[0] - prev[0]) / dt, (this.pos[1] - prev[1]) / dt];
    this.recorder.record(dt, this.pose);
    this.updateInteractions(cmd);
    return this.pose;
  }
  samplePose() {
    const cur = this.source.pose();
    if (!this.fade) return cur;
    const w = smoothstep(0, 1, (this.time - this.fade.t0) / CROSSFADE);
    if (w >= 1) { this.fade = null; return cur; }
    return blendPose(this.fade.from.pose(), cur, w);
  }

  // ---- generation (BaseCharacter.generate_to_target_poses), asynchronous
  generate(target, params, kind = 'generated', label = '') {
    if (this.pending) { this.queue = { target, params, kind, label }; return; }
    const context = this.recorder.context();
    const used = target.slice(0, params.num_poses_to_use);
    const req = { t0: this.time, wall0: performance.now(), context, target, params, kind, label };
    req.promise = this.mb.generate(context, used, {
      modelToRuntime: M2R, diagnostics: true,
      ...(params.allowed_token_counts ? { allowedTokenCounts: params.allowed_token_counts } : {}),
    }).then((gen) => { req.gen = gen; req.wall1 = performance.now(); }, (err) => { req.error = err; });
    this.pending = req;
  }
  applyLanded() {
    const req = this.pending;
    if (!req || (!req.gen && !req.error)) return;
    this.pending = null;
    if (req.error) throw req.error;
    const seg = new SegmentSource(req.gen, req.params.transition_early_by_frames);
    const elapsed = this.time - req.t0;
    seg.t = elapsed;
    if (elapsed > 1e-6 && this.source) this.fade = { from: this.source, t0: this.time };
    else this.fade = null;
    this.source = seg; this.playbackKind = req.kind;
    this.generations++; this.genTimes.push(performance.now());
    const m = generationMetrics(this.skel, req.gen, req.context, req.target);
    const rec = { i: this.generations, t: +req.t0.toFixed(3), kind: req.kind, label: req.label, state: this.sm.state.name,
      mode: this.sm.mode.def.name, latencyMs: req.wall1 - req.wall0, gpuMs: req.gen.ms.gpu, lagS: elapsed, ...m,
      context: req.context, target: req.target, params: req.params, root: req.gen.poses.map((p) => [p[0][0], p[0][1], p[0][2]]) };
    this.lastGen = rec;
    this.onGeneration?.(rec);
    if (this.queue) { const q = this.queue; this.queue = null; this.generate(q.target, q.params, q.kind, q.label); }
  }
  generationsPerSecond(now = performance.now()) { while (this.genTimes.length && now - this.genTimes[0] > 1000) this.genTimes.shift(); return this.genTimes.length; }

  // ---- clips
  alignClip(clip, groundPos, facing) { // _align_clip: turn the clip's start to `facing`, put it at groundPos
    const r0 = clip.frames[0][0];
    const srcYaw = twistYaw([r0[3], r0[4], r0[5], r0[6]]);
    const srcGround = ground([r0[0], r0[1]], srcYaw);
    const yaw = Math.atan2(facing[1], facing[0]) - (this.src.playback?.yaw ?? CLIP_FACING_YAW) + srcYaw;
    return tmul(ground(groundPos, yaw), tinv(srcGround));
  }
  generateClipTransition(name) { // place the clip one second of actual velocity ahead and generate into its start
    const clip = this.src.clip(name);
    const off = this.alignClip(clip, [this.pos[0] + this.velocity[0], this.pos[1] + this.velocity[1]], this.movement.lastInputFacing);
    this.currentClip = { name, clip, offset: off };
    const target = [0, 1, 2, 3].map((i) => { const p = clonePose(clip.frames[Math.min(i, clip.frames.length - 1)]); p[0] = tmul(off, p[0]); return p; });
    this.generate(target, CLIP_TRANSITION, 'clip-transition', name);
  }
  startClip(name, loop, alignToCurrent, offset) {
    const clip = this.src.clip(name);
    if (alignToCurrent) offset = tmul(this.pose[0], tinv(clip.frames[0][0]));
    this.currentClip = { name, clip, offset };
    this.fade = null;
    this.source = new ClipSource(clip, offset, loop); this.playbackKind = 'clip';
  }
  poseFacing() { const f = tvec(this.pose[0], [0, 1, 0]); const l = Math.hypot(f[0], f[1]); return l > 1e-6 ? [f[0] / l, f[1] / l] : this.movement.facing; }

  // ---- interactions (ScenePreview._update_smart_primitive_interaction / _dispatch_interaction_input)
  updateInteractions(cmd) {
    const box = probeBox(probeSegment(this.pos, this.movement.velDir, this.movement.speed), this.sm.pair.probeScale);
    this.probe = box;
    let nearest = null, best = Infinity;
    for (const inst of this.primitives) {
      inst.interactable = inst.boxes().some((b) => boxesOverlap(b, box));
      if (!inst.interactable) inst.blocked = false;
      else { const d = Math.hypot(inst.placement[0] - this.pos[0], inst.placement[1] - this.pos[1]); if (d < best) { best = d; nearest = inst; } }
    }
    const sm = this.sm;
    if (sm.state === sm.interaction) { if (cmd.interact) sm.interaction.interact(); return; }
    if (nearest && (cmd.interact || (this.autoInteract && !nearest.blocked)) && !this.pending) sm.startInteraction(nearest);
  }

  // per-frame output for a physics tracker: local transforms + world joint positions
  frame() { return { t: this.time, local: clonePose(this.pose), world: fkPositions(this.skel, this.pose), contacts: this.source.contact() }; }
}

// ---------------------------------------------------------------- states
class IdleState {
  constructor(name, clips) { this.name = name; this.clips = clips; }
  choose(ch) { const c = this.clips.filter((n) => n !== ch.currentClip?.name); const pool = c.length ? c : this.clips; return pool[Math.floor(ch.rng() * pool.length)]; }
  start(ch) { // start directly in an idle loop
    ch.movement.resetVelocity();
    const name = this.choose(ch), clip = ch.src.clip(name);
    ch.startClip(name, true, false, ch.alignClip(clip, ch.pos, ch.movement.lastInputFacing));
    ch.pose = ch.source.pose(); ch.recorder.fill(ch.pose);
  }
  enter(ch) { ch.movement.resetVelocity(); ch.generateClipTransition(this.choose(ch)); }
  exit() {}
  update(ch, sm) {
    if (ch.movement.inputSpeed > 0) { sm.transitionTo(sm.pair.loco); return; }
    if (!ch.pending && ch.playbackKind === 'clip-transition' && ch.timeToTransition <= sm.dt) ch.startClip(ch.currentClip.name, true, false, ch.currentClip.offset);
  }
}

class LocomotionState {
  constructor(name, modeNames, ch) { this.name = name; this.modes = modeNames; this.active = ch.modes[modeNames[0]]; this.force = true; this.prevVel = [0, 0]; }
  select(ch, name) { const m = ch.modes[name]; if (m !== this.active) { this.active = m; this.force = true; } }
  enter(ch) { ch.movement.realign(ch.velocity, this.active.def); this.gen(ch); }
  exit() {}
  update(ch, sm) {
    if (ch.movement.inputSpeed <= 0) { sm.transitionTo(sm.pair.idle); return; }
    if (ch.pending) return;
    if (this.force || ch.timeToTransition <= sm.dt || this.needsRegeneration(ch.movement)) this.gen(ch, this.force ? 'mode' : ch.timeToTransition <= sm.dt ? 'transition' : 'input');
  }
  gen(ch, why = 'enter') {
    const d = this.active.def, ev = this.active.evaluate(ch.movement, ch.pos);
    ch.blendInfo = ev;
    ch.generate(ev.poses, { transition_early_by_frames: d.early, num_poses_to_use: 4, allowed_token_counts: d.tokens }, 'locomotion', `${d.name}:${why}`);
    this.prevVel = ch.movement.velocity.slice(); this.force = false;
  }
  needsRegeneration(mv) { // LocomotionState._needs_regeneration
    const s = mv.s, prev = Math.hypot(this.prevVel[0], this.prevVel[1]), max = this.active.def.max;
    if (mv.speed > 0 && prev <= 1e-6) return true;
    const delta = mv.speed - prev, remaining = delta > 0 ? max - prev : prev;
    if (Math.abs(delta) > Math.max(remaining * s.speedRegenerationFraction, max * s.minimumSpeedRegenerationFraction)) return true;
    if (prev <= 1e-6) return false;
    return (mv.velDir[0] * this.prevVel[0] + mv.velDir[1] * this.prevVel[1]) / prev < s.directionRegenerationDot;
  }
}

class InteractionState {
  constructor() { this.name = 'Interaction'; this.steps = []; this.index = -1; this.clip = false; }
  configure(inst) { this.instance = inst; }
  enter(ch, sm) { this.character = ch; this.sm = sm; this.behavior = BEHAVIORS[this.instance.behavior]; this.behavior.enter(this); }
  exit(ch) { this.index = -1; this.onComplete = null; ch.movement.face(ch.poseFacing()); this.instance.blocked = true; this.instance.resetPivots(); this.instance = null; this.clip = false; }
  get looping() { return this.clip && this.clipLoop; }
  playSequence(si, onComplete) {
    const ch = this.character;
    this.instance.alignPivot(si, ch.properties());
    this.steps = this.instance.sequenceTargets(si); this.seqName = this.instance.asset.sequences[si].name;
    this.clip = false; this.index = 0; this.onComplete = onComplete || (() => this.finish());
    this.genStep();
  }
  playClip(name, loop, onComplete) {
    this.character.startClip(name, loop, true);
    this.clip = true; this.clipLoop = loop; this.index = -1; this.onComplete = onComplete || (() => this.finish());
  }
  genStep() { const s = this.steps[this.index]; this.character.generate(s.poses, s.params, 'interaction', `${this.instance.name}:${this.seqName}:${s.name}`); }
  finish() { this.sm.resumeMovement(); }
  interact() { this.behavior.interact(this); }
  update(ch, sm) {
    if (this.clip) { const src = ch.source; if (!this.clipLoop && src.t + sm.dt >= src.duration) this.complete(); return; }
    if (this.index < 0 || ch.pending || ch.timeToTransition > sm.dt) return;
    this.index++;
    if (this.index < this.steps.length) this.genStep(); else this.complete();
  }
  complete() { const f = this.onComplete; this.clip = false; this.index = -1; this.onComplete = null; f(); }
}

class StateMachine {
  constructor(ch) {
    this.ch = ch;
    const standing = MODES.filter((m) => !m.crouch).map((m) => m.name);
    this.standing = { idle: new IdleState('Idle', ch.src.playback?.standing ?? IDLE_CLIPS), loco: new LocomotionState('Locomotion', standing, ch), probeScale: 1 };
    this.crouching = { idle: new IdleState('Crouching Idle', ch.src.playback?.low ?? CROUCH_IDLE_CLIPS), loco: new LocomotionState('Crouching Locomotion', ['crouch'], ch), probeScale: 0.6 };
    this.interaction = new InteractionState();
    this.pair = this.standing; this.state = this.pair.idle; this.dt = 1 / 60;
    let seed = 12345; ch.rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  }
  get mode() { return this.pair.loco.active; }
  start() { this.pair.idle.start(this.ch); }
  transitionTo(s) { if (s === this.state) return; this.state.exit(this.ch, this); this.state = s; s.enter(this.ch, this); }
  resumeMovement() { this.transitionTo(this.ch.movement.inputSpeed > 0 ? this.pair.loco : this.pair.idle); }
  startInteraction(inst) { this.interaction.configure(inst); this.transitionTo(this.interaction); }
  update(dt, cmd) {
    this.dt = dt;
    const prevPair = this.pair, prevMode = prevPair.loco.active.def;
    if (cmd.mode && cmd.mode !== this.mode.def.name) {
      this.pair = MODE[cmd.mode].crouch ? this.crouching : this.standing;
      this.pair.loco.select(this.ch, cmd.mode);
    }
    const mode = this.mode.def;
    this.ch.movement.update(cmd, mode, dt, mode !== prevMode ? prevMode : null);
    if (prevPair !== this.pair && (this.state === prevPair.idle || this.state === prevPair.loco)) this.resumeMovement();
    this.state.update(this.ch, this, dt);
  }
}
export { Q };
