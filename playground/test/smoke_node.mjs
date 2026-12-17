// Controller smoke test in Node, no GPU: a stand-in generator that interpolates from the last context pose to the
// first target pose. Exercises the state machine, blending, placement, primitives and scripts for crashes and NaNs.
//   node test/smoke_node.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.fetch = async (url) => {
  const buf = fs.readFileSync(path.join(ROOT, url));
  return { ok: true, status: 200, json: async () => JSON.parse(buf.toString('utf8')), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
};
const { loadPoseSource, loadSkeleton } = await import('../src/posesource.js');
const { Character } = await import('../src/character.js');
const { blendPose } = await import('../src/kin.js');
const { buildCourse, scriptInput, STRESS } = await import('../src/scenarios.js');

const skel = await loadSkeleton(); const source = await loadPoseSource();
const fake = { async generate(context, target, { allowedTokenCounts = [10] } = {}) {
  const tokens = allowedTokenCounts[Math.floor(allowedTokenCounts.length / 2)], n = tokens * 4 - 6;
  const a = context[3], b = target[0];
  const poses = Array.from({ length: n }, (_, i) => blendPose(a, b, (i + 1) / n));
  return { poses, contacts: poses.map(() => [1, 1, 0, 0]), tokens, ms: { gpu: 0 }, uncorrected: { first: poses[0], last: poses[n - 1] } };
} };
let fails = 0;
async function run(name, steps, setup) {
  const gens = [];
  const ch = new Character({ mb: fake, skel, source, start: [-6, 0], facing: [1, 0], fixed: true, onGeneration: (g) => gens.push(g) });
  setup?.(ch);
  const sc = scriptInput(steps); let t = 0, states = new Set(), nan = 0;
  while (t < sc.total) {
    const cmd = sc.cmd(t);
    const pose = await ch.step(1 / 60, cmd); t += 1 / 60;
    states.add(ch.sm.state.name + '/' + ch.sm.mode.def.name);
    if (pose.some((j) => j.some((x) => !Number.isFinite(x)))) nan++;
  }
  console.log(`${name}: gens ${gens.length}, pos ${ch.pos.map((x) => x.toFixed(2))}, nan ${nan}, states ${[...states].join(', ')}`);
  console.log('   labels', [...new Set(gens.map((g) => g.label))].join(' | '));
  if (nan) fails++;
}
await run('stress', STRESS);
const STY = ['skipping', 'vogue', 'injured_torso', 'injured_leg', 'zombie', 'combat'].map((m) => [3, { mode: m, move: [1, 0] }]);
await run('styles', STY);
await run('course', [[16, { move: [1, 0], run: true }], [10, { move: [1, 0] }], [3, {}], [0.1, { interact: true }], [3, {}]], (ch) => { ch.primitives = buildCourse(source).instances; });
process.exit(fails ? 1 : 0);
