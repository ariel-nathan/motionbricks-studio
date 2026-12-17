import fs from 'fs';
import { planGraph } from '../src/fuse.js';
import { SKINNY } from '../src/ops.js';
SKINNY.hasSubgroups = true;
const g = JSON.parse(fs.readFileSync('model/soma_f32.json', 'utf8'));
const V = g.values.slice();
const plan = planGraph(g, V, {});
const [M, N, K] = process.argv.slice(2).map(Number);
let shown = 0;
for (const L of plan.launches) {
  if (L.kind === 'gemm' && L.M === M && L.N === N && L.K === K && shown < 2) {
    shown++;
    console.log(L.node.name, L.node.op, 'inputs', L.node.i.map((i) => V[i].n + JSON.stringify(V[i].s)));
    const m = L.code.match(/fn ldIn[\s\S]*?\n}/);
    console.log(m ? m[0] : 'no ldIn');
  }
}
