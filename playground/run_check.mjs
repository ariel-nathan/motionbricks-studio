// Automated playground check: opens the playground in headless Edge (WebGPU), drives a fixed input script through
// free roam (walk, run, turn, stop, reversal, strafe, crouch, every style), the obstacle course and the stress test,
// saves screenshots and a JSON of per-segment metrics, and fails on exceptions, NaNs or a stalled controller.
// Fixed 1/60 s steps that wait for each generation, so runs are comparable; one real-time segment at the end
// measures the frame budget with asynchronous generation.
//   node run_check.mjs [--headed] [--model=f16] [--out=check]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { servePlayground } from './serve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const puppeteer = createRequire(path.join(HERE, '../web/package.json'))('puppeteer-core');
const flags = process.argv.slice(2);
const opt = (k, d) => flags.find((f) => f.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const OUT = path.join(HERE, opt('out', 'check'));
const SHOTS = path.join(OUT, 'shots');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
fs.mkdirSync(SHOTS, { recursive: true });

// ---------------------------------------------------------------- the script
// step: [seconds, { move: [forward, left], yaw (deg), run, mode, interact }]
const W = (s, yaw = 0, o = {}) => [s, { move: [1, 0], yaw, ...o }];
const STOP = (s, yaw = 0, o = {}) => [s, { yaw, ...o }];
const STYLES = ['skipping', 'vogue', 'injured_torso', 'injured_leg', 'zombie', 'combat'];
const ROAM = [
  { name: 'idle', steps: [STOP(2)], shots: [1.5] },
  { name: 'walk', steps: [W(3)], shots: [2.5], move: true },
  { name: 'run', steps: [W(3, 0, { run: true })], shots: [2.5], move: true },
  { name: 'turn 90 left while running', steps: [W(2.5, 90, { run: true })], shots: [0.8], move: true },
  { name: 'run to stop', steps: [STOP(2.5, 90)], shots: [0.6, 2.4] },
  { name: 'start walking', steps: [W(2, 90)], shots: [1.0], move: true },
  { name: '180 reversal walking', steps: [W(2.5, -90)], shots: [0.7], move: true },
  { name: 'strafe left', steps: [[2.5, { mode: 'strafe', move: [0, 1], yaw: 0 }]], shots: [2], move: true },
  { name: 'strafe right', steps: [[2.5, { mode: 'strafe', move: [0, -1], yaw: 0 }]], shots: [2], move: true },
  { name: 'strafe backward', steps: [[2.5, { mode: 'strafe', move: [-1, 0], yaw: 0 }]], shots: [2], move: true },
  { name: 'crouch walk', steps: [[3, { mode: 'crouch', move: [1, 0], yaw: 0 }]], shots: [2.5], move: true },
  { name: 'crouch idle', steps: [[2, { mode: 'crouch', yaw: 0 }]], shots: [1.8] },
  { name: 'stand up', steps: [[1.5, { mode: 'forward', yaw: 0 }]], shots: [1.4] },
  ...STYLES.map((s) => ({ name: `style ${s}`, steps: [[4, { mode: s, move: [1, 0], yaw: 0 }]], shots: [3.5], move: true })),
  { name: 'style stop', steps: [[2, { mode: 'combat', yaw: 0 }]], shots: [1.5] },
];
const COURSE = [ // character starts at (-6, 0) facing +X; vault wall x=0, duck bar x=9, jump box x=17, chair x=25
  { name: 'course: run to vault wall', steps: [W(8, 0, { run: true })], until: { untilInteraction: 'vault wall', after: 0.6, max: 10 }, shots: ['until', 1.0], interaction: true },
  { name: 'course: run to duck bar', steps: [W(12, 0, { run: true })], until: { untilInteraction: 'duck bar', after: 0.5, max: 10 }, shots: ['until', 0.8], interaction: true },
  { name: 'course: run to jump box', steps: [W(12, 0, { run: true })], until: { untilInteraction: 'jump box', after: 0.5, max: 10 }, shots: ['until', 0.8], interaction: true },
  { name: 'course: walk to chair and sit', steps: [W(16, 0)], until: { untilInteraction: 'chair', after: 3.5, max: 16 }, shots: ['until'], interaction: true },
  { name: 'course: stand up', steps: [[0.1, { interact: true }], STOP(4)], shots: [1.2, 4] },
];

// ---------------------------------------------------------------- run
const server = await servePlayground(0);
const port = server.address().port;
const profile = path.join(HERE, 'check', 'edge-profile');
fs.mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: EDGE, headless: !flags.includes('--headed'), userDataDir: profile,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    ...(flags.includes('--headed') ? [] : ['--headless=new'])],
  protocolTimeout: 900000,
});
const pid = browser.process()?.pid;
console.log('edge pid', pid, 'server port', port);
const report = { started: new Date().toISOString(), model: opt('model', 'f16'), segments: [], failures: [], warnings: [], pageErrors: [] };
let shotN = 0;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (e) => { report.pageErrors.push(e.message); console.log('[pageerror]', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { report.pageErrors.push(m.text()); console.log('[console.error]', m.text()); } });
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:${port}/playground/index.html?autotest=1&model=${report.model}`);
  await page.waitForFunction('window.pg && (window.pg.ready || window.pg.failed)', { timeout: 300000, polling: 200 });
  const failed = await page.evaluate('window.pg.failed');
  if (failed) throw new Error('playground failed to load: ' + failed);
  report.loadSeconds = (Date.now() - t0) / 1000;
  report.browser = await browser.version();
  console.log(`loaded in ${report.loadSeconds.toFixed(1)} s`);
  const shot = async (seg, tag) => {
    const f = `${String(++shotN).padStart(2, '0')}_${seg.name.replace(/[^a-z0-9]+/gi, '_').replace(/_+$/, '')}${tag ? '_' + tag : ''}.png`;
    await page.screenshot({ path: path.join(SHOTS, f) });
    return path.join(SHOTS, f);
  };
  const runSegments = async (scenario, segs) => {
    if (scenario) await page.evaluate((s) => window.pg.reset(s), scenario);
    for (const seg of segs) {
      const w0 = Date.now();
      await page.evaluate((n, s) => window.pg.begin(n, s), seg.name, seg.steps);
      const shots = []; let tRun = 0, reached = null, afterUntil = false;
      for (const s of seg.shots) {
        let r;
        if (s === 'until') { r = await page.evaluate((u) => window.pg.advance(u), seg.until); reached = r.interaction === seg.until.untilInteraction; afterUntil = true; }
        else { r = await page.evaluate((x) => window.pg.advance({ seconds: x }), afterUntil ? s : s - tRun); }
        tRun = r.t;
        shots.push(await shot(seg, `t${r.t.toFixed(1)}`));
      }
      if (!seg.until) await page.evaluate(() => window.pg.advance());
      const sum = await page.evaluate(() => window.pg.end());
      const errs = await page.evaluate(() => window.pg.errors.slice());
      sum.wallSeconds = (Date.now() - w0) / 1000; sum.screenshots = shots;
      if (seg.until) sum.interactionReached = reached;
      report.segments.push(sum);
      const fail = (m) => { report.failures.push(`${seg.name}: ${m}`); console.log('  FAIL', m); };
      if (errs.length) fail('exceptions: ' + errs.join(' | '));
      if (sum.nanFrames) fail(`${sum.nanFrames} NaN frames`);
      if (sum.maxStallS > 2.5) fail(`controller stalled ${sum.maxStallS} s without a generation in locomotion`);
      if (seg.move && sum.moved < 0.5) fail(`moved only ${sum.moved} m with movement input`);
      if (seg.interaction && !reached) report.warnings.push(`${seg.name}: interaction not triggered (ended in ${sum.end.state})`);
      const g = sum.latencyMs;
      console.log(`${seg.name.padEnd(36)} gens ${String(sum.generations).padStart(3)}  lat p50 ${g?.p50 ?? '-'} ms  endErr p50 ${sum.endErrJointCm?.p50 ?? '-'} cm  slide p95 ${sum.slideMaxCms?.p95 ?? '-'}  shown step max ${sum.frameStepCm?.max ?? '-'}  moved ${sum.moved}  -> ${sum.end.state}/${sum.end.mode}`);
    }
  };
  await runSegments('roam', ROAM);
  await runSegments('course', COURSE);
  // pose to pose: three library windows placed ahead, generated through
  const ids = await page.evaluate(() => window.pg.libraryIds());
  const pick = (cat, k = 0) => ids.filter((e) => e[1] === cat)[k]?.[0];
  report.poseToPose = [pick('crouch', 2), pick('jump', 3), pick('sitting', 0)].filter(Boolean);
  await page.evaluate(() => window.pg.reset('p2p'));
  for (const [i, id] of report.poseToPose.entries()) await page.evaluate((a, d, t) => window.pg.addWaypoint(a, d, t), id, 2.5, i === 1 ? 90 : 0);
  await page.evaluate(() => window.pg.runWaypoints());
  await runSegments(null, [{ name: 'pose to pose', steps: [STOP(8)], shots: [1.5, 3.5, 7.5] }]);
  // stress test: the scenario's own script, fixed steps
  await page.evaluate(() => window.pg.reset('stress'));
  const stressSteps = await page.evaluate(() => window.pg.STRESS);
  await runSegments('stress', [{ name: 'stress test', steps: stressSteps, shots: [6.2, 14.5, 23] }]);
  // real time: free roam with a script at display rate, asynchronous generation
  await page.evaluate(() => window.pg.reset('roam'));
  const live = await page.evaluate(() => window.pg.live('live free roam (real time)', [
    [1, {}], [3, { move: [1, 0] }], [3, { move: [1, 0], run: true }], [2, { move: [1, 0], run: true, yaw: 120 }], [2, { yaw: 120 }],
    [2, { mode: 'strafe', move: [0, 1], yaw: 120 }], [2, { mode: 'crouch', move: [1, 0], yaw: 120 }], [3, { mode: 'zombie', move: [1, 0], yaw: 0 }], [1, { mode: 'forward' }]]));
  live.screenshots = [await shot({ name: 'live free roam' }, 'end')];
  report.segments.push(live);
  const liveErrs = await page.evaluate(() => window.pg.errors.slice());
  if (liveErrs.length) report.failures.push('live: exceptions: ' + liveErrs.join(' | '));
  if (live.nanFrames) report.failures.push(`live: ${live.nanFrames} NaN frames`);
  console.log(`live: ${live.frames} frames in ${live.simSeconds} s, gens ${live.generations} (${live.gensPerSimSecond}/s), latency p50 ${live.latencyMs?.p50} ms p95 ${live.latencyMs?.p95}, cpu/frame p50 ${live.cpuFrameMs?.p50} ms, frame dt p50 ${live.displayDtMs?.p50} ms`);
  report.generations = await page.evaluate(() => window.pg.generationsLog());
  report.sampleOutputFrame = await page.evaluate(() => { const f = window.pg.frames().at(-1); return { t: f.t, joints: f.local.length, local0: f.local[0], world0: f.world[0], contacts: f.contacts }; });
  if (report.pageErrors.length) report.failures.push('page errors: ' + report.pageErrors.join(' | '));
} catch (e) {
  report.failures.push('run: ' + (e.stack || e.message));
  console.log('ERROR', e.message);
} finally {
  await browser.close().catch(() => {});
  if (pid) { try { process.kill(pid); } catch {} }
  server.close(); server.closeAllConnections?.();
}
report.ok = report.failures.length === 0;
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
console.log(report.ok ? 'PASS' : `FAIL (${report.failures.length})`, report.warnings.length ? `warnings: ${report.warnings.join('; ')}` : '', '->', path.join(OUT, 'report.json'));
process.exit(report.ok ? 0 : 1);
