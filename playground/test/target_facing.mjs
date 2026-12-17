// Print each locomotion target's facing (from the hips) and root travel direction, in degrees (world Z up, 0 = +X).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.fetch = async (url) => { const b = fs.readFileSync(path.join(ROOT, url)); return { ok: true, json: async () => JSON.parse(b), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; };
const { loadPoseSource, loadSkeleton } = await import('../src/posesource.js');
const { poseYaw } = await import('../src/kin.js');
const skel = await loadSkeleton(), src = await loadPoseSource();
const d = (r) => (r * 180 / Math.PI).toFixed(0);
for (const m of ['forward', 'strafe', 'crouch', 'style']) {
  const t = src.modeTargets(m);
  for (const [n, p] of Object.entries(t)) {
    const a = p[0][0], b = p[3][0];
    console.log(m.padEnd(8), n.padEnd(14), 'facing', d(poseYaw(skel, p[0])).padStart(5), ' travel', d(Math.atan2(b[1] - a[1], b[0] - a[0])).padStart(5), ' speed', (Math.hypot(b[0] - a[0], b[1] - a[1]) * 10).toFixed(2), ' root', a.slice(0, 3).map((x) => x.toFixed(2)).join(','));
  }
}
