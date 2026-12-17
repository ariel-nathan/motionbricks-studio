// Playground entry: loads the model and the pose source, builds the scene, reads keyboard / gamepad input, steps the
// character at display rate (or a fixed 1/60 s step with ?fixed=1), renders, and exposes `window.pg` for scripted runs.
import { MotionBricks, Skeleton } from '../../web/src/motionbricks.js';
import { loadModel, requestDevice } from '../../web/src/loader.js';
import { loadPoseSource, loadSkeleton } from './posesource.js';
import { Character, M2R } from './character.js';
import { View } from './render.js';
import { MODES } from './movement.js';
import { buildCourse, placeLibraryPoses, PoseToPoseState, scriptInput, STRESS } from './scenarios.js';
import { Stat } from './metrics.js';
import { blendPose, clonePose, fkPositions } from './kin.js';

const $ = (id) => document.getElementById(id);
const qs = new URLSearchParams(location.search);
const initialPose = qs.get('pose');
const MODEL = qs.get('model') || 'f16';
const OUT_HZ = +(qs.get('outhz') || 30);

const app = window.pg = { ready: false, errors: [], debug: qs.get('debug') !== '0', fixed: qs.get('fixed') === '1' };
window.addEventListener('error', (e) => app.errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => app.errors.push(String(e.reason?.stack || e.reason)));
const status = (s) => { $('status').textContent = s; };

// ---------------------------------------------------------------- loading
async function init() {
  status('loading skeleton and poses...');
  const catalog = document.querySelector('meta[name="playground-poses"]')?.content;
  const [skel, source] = await Promise.all([loadSkeleton(), loadPoseSource(catalog)]);
  if (catalog === 'data/studio/') {
    const { addSaved } = await import('/studio/saved.mjs');
    await addSaved(source, skel);
  }
  app.skel = skel; app.source = source;
  status('requesting WebGPU device...');
  const { device } = await requestDevice();
  const ld = await loadModel(`../web/model/soma_${MODEL}`, { onProgress: (d, n) => status(`weights ${(d / 2 ** 20).toFixed(0)} / ${(n / 2 ** 20).toFixed(0)} MB`) });
  status('compiling...');
  app.mb = await MotionBricks.create(device, ld.graph, ld.weights, new Skeleton(skel.names, skel.parents, skel.reference));
  app.loadInfo = { model: MODEL, fromCache: ld.info?.fromCache, ...ld.info };
  // warm the pipelines so the first live generation is not a compile
  const idle = source.playback ? source.clip(source.playback.standing[0]).frames : source.clip('idle_loop_001__A268').frames;
  const warmStart = Math.min(40, idle.length - 4);
  for (let i = 0; i < 3; i++) await app.mb.generate(idle.slice(0, 4), idle.slice(warmStart, warmStart + 4), { modelToRuntime: M2R });
  app.view = new View($('c'), skel);
  setupUI();
  const scenario = qs.get('scenario');
  reset(Object.hasOwn(SCENARIOS, scenario) ? scenario : initialPose && catalog === 'data/studio/' ? 'p2p' : 'roam');
  app.ready = true;
  status('');
  if (!app.fixed || qs.get('autotest') !== '1') requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- scenarios
const SCENARIOS = {
  roam: { label: 'Free roam', start: [0, 0], facing: [1, 0] },
  course: { label: 'Obstacle course', start: [-6, 0], facing: [1, 0] },
  p2p: { label: 'Pose to pose', start: [0, 0], facing: [1, 0] },
  stress: { label: 'Stress test (scripted)', start: [0, 0], facing: [1, 0] },
};
function reset(name = app.scenario) {
  const sc = SCENARIOS[name];
  app.scenario = name;
  app.ch = new Character({ mb: app.mb, skel: app.skel, source: app.source, start: sc.start, facing: sc.facing, fixed: app.fixed || name === 'stress', onGeneration: onGeneration });
  app.view.cam.yaw = Math.atan2(sc.facing[1], sc.facing[0]); app.view.cam.target.set(sc.start[0], sc.start[1], 1);
  let solids = [];
  if (name === 'course') { const c = buildCourse(app.source); app.ch.primitives = c.instances; solids = c.solids; }
  app.view.setObstacles(solids);
  app.waypoints = []; app.view.setMarkers([]);
  app.script = name === 'stress' ? scriptInput(STRESS) : null;
  app.mode = 'forward'; app.standingMode = 'forward'; $('mode').value = 'forward';
  app.gens = []; app.seg = newSegment('live'); app.out = { t: 0, frames: [] }; app.prevFrame = null;
  $('scenario').value = name;
  $('p2p').hidden = name !== 'p2p';
  app.ch.pose = app.ch.source.pose();
  app.view.setPose(app.ch.pose);
}

// ---------------------------------------------------------------- metrics
function newSegment(name) {
  const s = { name, t: 0, frames: 0, gens: 0, nanFrames: 0, labels: {}, start: app.ch ? app.ch.pos.slice() : [0, 0, 0] };
  for (const k of ['latencyMs', 'gpuMs', 'lagMs', 'endErrRootCm', 'endErrRootZCm', 'endErrJointCm', 'startErrJointCm', 'maxStepCm', 'slideMaxCms', 'slideMeanCms', 'minZCm', 'frameStepCm', 'landingStepCm', 'tokens', 'cpuFrameMs', 'displayDtMs']) s[k] = new Stat();
  return s;
}
function onGeneration(g) {
  const s = app.seg;
  g.lagMs = g.lagS * 1000;
  for (const k of ['latencyMs', 'gpuMs', 'lagMs', 'endErrRootCm', 'endErrRootZCm', 'endErrJointCm', 'startErrJointCm', 'maxStepCm', 'slideMaxCms', 'slideMeanCms', 'minZCm', 'tokens']) s[k].add(g[k]);
  s.gens++; s.labels[g.label] = (s.labels[g.label] || 0) + 1; app.landedThisFrame = true;
  app.gens.push(g); if (app.gens.length > 200) app.gens.shift();
}
function summarize(s) {
  const ch = app.ch, out = { name: s.name, simSeconds: +s.t.toFixed(3), frames: s.frames, generations: s.gens, gensPerSimSecond: +(s.gens / Math.max(s.t, 1e-6)).toFixed(2), nanFrames: s.nanFrames,
    moved: +Math.hypot(ch.pos[0] - s.start[0], ch.pos[1] - s.start[1]).toFixed(3), end: { pos: ch.pos.map((x) => +x.toFixed(3)), state: ch.sm.state.name, mode: ch.sm.mode.def.name, speed: +ch.movement.speed.toFixed(3) },
    maxStallS: +(s.maxStall || 0).toFixed(3), labels: s.labels };
  for (const [k, v] of Object.entries(s)) if (v instanceof Stat) out[k] = v.summary();
  return out;
}

// ---------------------------------------------------------------- input
const keys = new Set();
let interactPressed = false;
addEventListener('keydown', (e) => {
  if (!app.ready || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  const k = e.key.toLowerCase();
  if (k === 'c' && !e.repeat) toggleCrouch();
  else if (k === 'f' && !e.repeat) interactPressed = true;
  else if (k === 'g' && !e.repeat) { app.debug = !app.debug; $('debug').checked = app.debug; }
  else if (k === 'r' && !e.repeat) reset();
  else if (k >= '1' && k <= '9' && !e.repeat) setMode(MODES[+k - 1]?.name);
  keys.add(k === ' ' ? 'space' : k);
  if (['w', 'a', 's', 'd', ' '].includes(k)) e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase() === ' ' ? 'space' : e.key.toLowerCase()));
addEventListener('blur', () => keys.clear());
function setMode(m) { if (!m) return; app.mode = m; if (m !== 'crouch') app.standingMode = m; $('mode').value = m; }
function toggleCrouch() { setMode(app.mode === 'crouch' ? app.standingMode : 'crouch'); }

let drag = null;
function setupUI() {
  const c = $('c');
  c.addEventListener('pointerdown', (e) => { drag = [e.clientX, e.clientY]; c.setPointerCapture(e.pointerId); });
  c.addEventListener('pointermove', (e) => { if (!drag) return; const cam = app.view.cam; cam.yaw -= (e.clientX - drag[0]) * 0.006; cam.pitch = Math.min(1.2, Math.max(-0.1, cam.pitch + (e.clientY - drag[1]) * 0.004)); drag = [e.clientX, e.clientY]; });
  c.addEventListener('pointerup', () => { drag = null; });
  c.addEventListener('wheel', (e) => { const cam = app.view.cam; cam.dist = Math.min(14, Math.max(1.8, cam.dist * Math.exp(e.deltaY * 0.001))); e.preventDefault(); }, { passive: false });
  $('scenario').innerHTML = Object.entries(SCENARIOS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  $('scenario').onchange = (e) => reset(e.target.value);
  $('mode').innerHTML = MODES.map((m, i) => `<option value="${m.name}">${i + 1}  ${m.label}</option>`).join('');
  $('mode').onchange = (e) => setMode(e.target.value);
  $('reset').onclick = () => reset();
  $('debug').checked = app.debug; $('debug').onchange = (e) => { app.debug = e.target.checked; };
  // pose to pose
  const cats = new Map();
  app.source.library.forEach((entry, i) => {
    if (!cats.has(entry.category)) {
      const group = document.createElement('optgroup');
      group.label = entry.category;
      cats.set(entry.category, group);
    }
    cats.get(entry.category).append(new Option(entry.label ?? entry.id, String(i)));
  });
  $('lib').replaceChildren(...cats.values());
  if (initialPose) {
    const selected = app.source.library.findIndex((item) => item.id === 'workspace/' + initialPose);
    if (selected >= 0) $('lib').value = String(selected);
  }
  $('addpose').onclick = () => addWaypoint(+$('lib').value, +$('dist').value, +$('turn').value);
  $('clearposes').onclick = () => { app.waypoints = []; app.view.setMarkers([]); };
  $('gopose').onclick = () => runWaypoints();
  $('src').textContent = 'Target poses: ' + app.source.info;
  addEventListener('resize', resize); resize();
}
function resize() { const c = $('c'); app.view.resize(c.clientWidth, c.clientHeight); }

function gamepad() {
  const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
  const p = pads[0]; if (!p) return null;
  const dz = (v) => (Math.abs(v) < 0.15 ? 0 : v);
  const g = { lx: dz(p.axes[0]), ly: dz(p.axes[1]), rx: dz(p.axes[2] ?? 0), ry: dz(p.axes[3] ?? 0), b: p.buttons.map((b) => b.pressed) };
  const prev = app.padPrev || []; app.padPrev = g.b;
  g.edge = (i) => g.b[i] && !prev[i];
  return g;
}

function liveCommand(dt) {
  const cam = app.view.cam, pad = gamepad();
  if (keys.has('q')) cam.yaw += 2.2 * dt;
  if (keys.has('e')) cam.yaw -= 2.2 * dt;
  let fw = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0), lf = (keys.has('a') ? 1 : 0) - (keys.has('d') ? 1 : 0);
  let run = keys.has('shift'), interact = interactPressed; interactPressed = false;
  if (pad) {
    if (pad.lx || pad.ly) { fw = -pad.ly; lf = -pad.lx; }
    cam.yaw -= pad.rx * 2.5 * dt; cam.pitch = Math.min(1.2, Math.max(-0.1, cam.pitch + pad.ry * 1.5 * dt));
    run ||= pad.b[7] || pad.b[10]; interact ||= pad.edge(0);
    if (pad.edge(1)) toggleCrouch();
    if (pad.edge(3)) setMode(MODES[(MODES.findIndex((m) => m.name === app.mode) + 1) % MODES.length].name);
  }
  const f = app.view.facing(), l = Math.hypot(fw, lf), k = l > 1 ? 1 / l : 1;
  const move = l > 1e-3 ? [(f[0] * fw - f[1] * lf) * k, (f[1] * fw + f[0] * lf) * k] : null;
  return { facing: f, move, run, mode: app.mode, interact };
}

// ---------------------------------------------------------------- pose to pose
function addWaypoint(i, dist, turnDeg) {
  const e = app.source.library[i], last = app.waypoints[app.waypoints.length - 1];
  const base = last ? last.place : [app.ch.pos[0], app.ch.pos[1], Math.atan2(app.ch.poseFacing()[1], app.ch.poseFacing()[0])];
  const yaw = base[2] + turnDeg * Math.PI / 180;
  const pos = [base[0] + Math.cos(base[2]) * dist, base[1] + Math.sin(base[2]) * dist];
  const poses = placeLibraryPoses(app.skel, e, pos, yaw);
  app.waypoints.push({ label: e.id, poses, place: [pos[0], pos[1], yaw], entry: e });
  const colors = [0xe67e22, 0xc0392b, 0x8e44ad, 0x16a085, 0x2980b9];
  app.view.setMarkers(app.waypoints.map((w, j) => ({ pose: w.poses[0], color: colors[j % colors.length] })));
}
function runWaypoints() {
  if (!app.waypoints.length) return;
  app.ch.sm.transitionTo(new PoseToPoseState(app.waypoints.slice(), { poses: +$('nposes').value }));
}

// ---------------------------------------------------------------- stepping
async function step(dt, cmd) {
  const ch = app.ch, s = app.seg;
  app.landedThisFrame = false;
  const prev = ch.pose;
  const pose = await ch.step(dt, cmd);
  s.t += dt; s.frames++;
  let bad = false;
  for (const t of pose) for (const x of t) if (!Number.isFinite(x)) bad = true;
  if (bad) { s.nanFrames++; app.errors.push(`NaN pose at t=${ch.time.toFixed(3)}`); }
  // shown-frame joint step, scaled to a 60 Hz frame so it does not depend on the display rate
  if (prev && !bad) {
    const a = fkPositions(app.skel, prev), b = fkPositions(app.skel, pose);
    let m = 0; for (let j = 0; j < a.length; j++) m = Math.max(m, Math.hypot(b[j][0] - a[j][0], b[j][1] - a[j][1], b[j][2] - a[j][2]));
    const v = m * 100 * (1 / 60) / dt;
    s.frameStepCm.add(v); if (app.landedThisFrame) s.landingStepCm.add(v);
  }
  // controller stall: locomotion with input but no generation landing for too long
  if (ch.sm.state === ch.sm.pair.loco && !app.landedThisFrame) { s.stall = (s.stall || 0) + dt; s.maxStall = Math.max(s.maxStall || 0, s.stall); } else s.stall = 0;
  emitFrames(prev, pose, dt);
  return pose;
}
// fixed-rate output for a downstream consumer (e.g. a physics tracker): local transforms + world joint positions
function emitFrames(prev, pose, dt) {
  const o = app.out, ch = app.ch, period = 1 / OUT_HZ, t1 = ch.time, t0 = t1 - dt;
  while (o.t <= t1 + 1e-9) {
    const w = prev ? Math.min(1, Math.max(0, (o.t - t0) / dt)) : 1;
    const local = prev ? blendPose(prev, pose, w) : clonePose(pose);
    const f = { t: +o.t.toFixed(6), local, world: fkPositions(app.skel, local), contacts: ch.source.contact() };
    o.frames.push(f); if (o.frames.length > 300) o.frames.shift();
    dispatchEvent(new CustomEvent('pg-frame', { detail: f }));
    o.t += period;
  }
}

let last = 0, busy = false, fpsT = [], hudT = 0, looping = false;
async function loop(now) {
  looping = true;
  requestAnimationFrame(loop);
  if (busy || !app.ready || app.scripted) return;
  busy = true;
  try {
    const dt = app.fixed || app.scenario === 'stress' ? 1 / 60 : Math.min(1 / 20, Math.max(1 / 240, (now - (last || now)) / 1000 || 1 / 60));
    last = now;
    let cmd;
    if (app.script) {
      cmd = app.script.cmd(app.seg.t);
      if (!cmd) { app.script = null; cmd = { facing: app.ch.movement.facing, move: null, mode: app.ch.sm.mode.def.name }; app.lastStress = summarize(app.seg); console.log('stress test', JSON.stringify(app.lastStress)); }
      else { app.view.cam.yaw = Math.atan2(cmd.facing[1], cmd.facing[0]); app.stressLabel = cmd.label; if (cmd.mode) setMode(cmd.mode); }
    } else cmd = liveCommand(dt);
    const c0 = performance.now();
    await step(dt, cmd);
    frame(dt);
    app.seg.cpuFrameMs.add(performance.now() - c0); app.seg.displayDtMs.add(dt * 1000);
    fpsT.push(now); while (fpsT.length && now - fpsT[0] > 1000) fpsT.shift();
    if (now - hudT > 150) { hud(); hudT = now; }
  } catch (e) { app.errors.push(String(e.stack || e)); status('error: ' + e.message); console.error(e); }
  busy = false;
}
function frame(dt) {
  const v = app.view;
  v.setPose(app.ch.pose);
  v.setDebug(app.debug, app.ch);
  v.follow(app.ch.pos, dt);
  v.render();
}

// ---------------------------------------------------------------- HUD
const f1 = (x) => (x === undefined || x === null || Number.isNaN(x) ? '-' : (+x).toFixed(1));
function hud() {
  const ch = app.ch, g = ch.lastGen;
  $('state').innerHTML = `${ch.sm.state.name} &middot; ${ch.sm.mode.def.label} &middot; ${ch.movement.speed.toFixed(2)} m/s` + (app.stressLabel && app.script ? ` &middot; <b>${app.stressLabel}</b>` : '');
  $('dbg').hidden = !app.debug;
  if (!app.debug) return;
  const rows = [
    ['display', app.scripted ? 'scripted run, fixed 1/60 s steps' : `${fpsT.length} fps${app.fixed || app.scenario === 'stress' ? ' (fixed 1/60 s steps)' : ''}`],
    ['generations', `${ch.generationsPerSecond()} /s (${ch.generations} total)`],
  ];
  if (g) rows.push(
    ['last', `${g.label}`],
    ['frames / tokens', `${g.frames} / ${g.tokens}`],
    ['latency', `${f1(g.latencyMs)} ms (gpu ${f1(g.gpuMs)}), started ${f1(g.lagMs)} ms late`],
    ['end err (raw)', `root ${f1(g.endErrRootCm)} cm, height ${f1(g.endErrRootZCm)} cm, max joint ${f1(g.endErrJointCm)} cm`],
    ['start err (raw)', `max joint ${f1(g.startErrJointCm)} cm`],
    ['max joint step', `${f1(g.maxStepCm)} cm / frame (30 Hz)`],
    ['foot slide', `max ${f1(g.slideMaxCms)}, mean ${f1(g.slideMeanCms)} cm/s (${g.contactFrames} contact steps)`],
    ['lowest joint', `${f1(g.minZCm)} cm (${g.minZJoint})`],
  );
  const s = app.seg;
  rows.push(['shown step', `p95 ${f1(s.frameStepCm.pct(0.95))}, max ${f1(s.frameStepCm.max)} cm @60 Hz; at switches max ${f1(s.landingStepCm.max)}`]);
  $('dbgrows').replaceChildren(...rows.map((cells) => {
    const row = document.createElement('tr');
    for (const value of cells) row.insertCell().textContent = value;
    return row;
  }));
  if (ch.blendInfo) $('blend').textContent = 'blend: ' + ch.blendInfo.weights.filter((w) => w[1] > 0).map(([n, w]) => `${n} ${w}`).join(', ');
}

// ---------------------------------------------------------------- scripted runs (run_check.mjs)
Object.assign(app, {
  reset: (name) => { reset(name); return true; },
  // start a segment: steps as in scenarios.scriptInput
  begin(name, steps) { app.scripted = true; app.seg = newSegment(name); app.segScript = scriptInput(steps); app.errors.length = 0; return app.segScript.total; },
  // run the segment for `seconds` (or to its end), fixed 1/60 s steps, rendering each frame
  async advance({ seconds = Infinity, untilState = null, untilInteraction = null, after = 0, max = 30 } = {}) {
    const dt = 1 / 60, s = app.seg; let ran = 0, inState = 0;
    const was = app.ch.fixed; app.ch.fixed = true;
    try {
      while (ran < seconds && ran < max) {
        const cmd = app.segScript.cmd(s.t) || { facing: app.ch.movement.facing, move: null, mode: app.ch.sm.mode.def.name };
        if (cmd.mode) setMode(cmd.mode);
        app.view.cam.yaw = Math.atan2(cmd.facing[1], cmd.facing[0]);
        const w0 = performance.now();
        await step(dt, cmd);
        if (performance.now() - w0 > 10000) throw new Error('stalled: one step took over 10 s');
        frame(dt); ran += dt;
        if (untilState && app.ch.sm.state.name === untilState) { inState += dt; if (inState >= after) break; }
        if (untilInteraction && app.ch.sm.state === app.ch.sm.interaction && app.ch.sm.interaction.instance?.name === untilInteraction) { inState += dt; if (inState >= after) break; }
        if (!app.segScript.cmd(s.t) && seconds === Infinity && !untilState && !untilInteraction) break;
      }
    } finally { app.ch.fixed = was; }
    hud();
    return { t: s.t, state: app.ch.sm.state.name, interaction: app.ch.sm.state === app.ch.sm.interaction ? app.ch.sm.interaction.instance?.name : null, pos: app.ch.pos, errors: app.errors.slice() };
  },
  end() { app.scripted = false; return summarize(app.seg); },
  // real-time play (display-rate steps, asynchronous generation) of a script, for the frame budget numbers
  async live(name, steps) {
    app.seg = newSegment(name); app.script = scriptInput(steps); app.scripted = false; last = 0;
    if (!looping) requestAnimationFrame(loop);
    while (app.script) await new Promise((r) => setTimeout(r, 100));
    return app.lastStress;
  },
  generationsLog: () => app.gens.map(({ context, target, root, params, ...g }) => g),
  frames: () => app.out.frames,
  addWaypoint: (id, dist, turn) => { addWaypoint(app.source.library.findIndex((e) => e.id === id), dist, turn); return app.waypoints.length; },
  runWaypoints: () => { runWaypoints(); return true; },
  libraryIds: () => app.source.library.map((e) => [e.id, e.category]),
  STRESS,
});

init().catch((e) => { app.errors.push(String(e.stack || e)); status('error: ' + e.message); console.error(e); app.failed = String(e.message); });
