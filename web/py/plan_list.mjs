import fs from 'fs';
import { planGraph } from '../src/fuse.js';
import { SKINNY, numel } from '../src/ops.js';
SKINNY.hasSubgroups = true;
const g = JSON.parse(fs.readFileSync('model/soma_f32.json', 'utf8'));
const V = g.values.slice();
const plan = planGraph(g, V, {});
const [a, b] = process.argv.slice(2).map(Number);
plan.launches.slice(a, b).forEach((L, k) => {
  const n = L.node;
  console.log(a + k, L.kind || '-', n ? n.op : 'out', n ? n.name.slice(-60) : '', 'wg', L.wg.join('x'), L.kind === 'fused' ? 'leaves ' + L.leaves : '', L.SK ? 'SK ' + L.SK : '');
});
const by = {};
for (const L of plan.launches) { const k = (L.kind || '-') + ':' + (L.node ? L.node.op : 'out'); by[k] = (by[k] || 0) + 1; }
console.log(Object.entries(by).sort((x, y) => y[1] - x[1]).map(([k, v]) => k + ' ' + v).join(', '));
