// Graph planner: turns the node list into GPU launches with elementwise + data-movement fusion.
//
// Every value is tracked as a *virtual tensor*:
//   aff  = an affine view of stored data: element (c_0..c_r) lives at src + base + sum(c_d * st_d)
//          (Transpose, Slice, Expand, Reshape/Squeeze/Unsqueeze/Flatten, constant Gather only edit base/st/shape)
//   ksum = like aff, but the element is the sum of SK split-K partials (src + z * zst + ...): the output of a split-K
//          GEMM before its reduction. The reduction is done by whoever reads it, so it costs no launch of its own.
//   ew   = an elementwise expression over virtual arguments that are already broadcast to its shape
//          (affine ops on an ew are pushed down to its leaves)
// A value is stored ("materialized") only when a kernel that cannot read virtual inputs needs it, when an expression
// has several consumers, or when it is a graph output. Storing a contiguous aff view is free (an alias at an offset);
// anything else becomes ONE fused kernel evaluating the whole expression tree. GEMM / Conv / MatMul / LayerNorm /
// Softmax read their main input through a generated loader instead, so the producers of those need no launch.
import { lower, fusedLaunch, attentionLaunch, matV, isContig, hasKsum, countLeaves, normAxis, numel, stridesOf, broadcastStrides } from './ops.js';

const EWOPS = new Set(['Add', 'Sub', 'Mul', 'Div', 'Max', 'Min', 'Less', 'Greater', 'Equal', 'LessOrEqual', 'GreaterOrEqual',
  'And', 'Or', 'Where', 'Relu', 'Abs', 'Neg', 'Atan', 'Sin', 'Cos', 'Sqrt', 'Exp', 'Not', 'LeakyRelu', 'Cast', 'Clip']);
const AFFOPS = new Set(['Transpose', 'Slice', 'Expand', 'Reshape', 'Squeeze', 'Unsqueeze', 'Flatten', 'Identity', 'Gather']);
// inputs read through loaders (virtual allowed)
const LOADABLE = { Gemm: [0], Conv: [0], MatMul: [0, 1], LayerNormalization: [0], Softmax: [0] };
const MAXLEAVES = 14;

// ---------------------------------------------------------------- affine view algebra
function mapAff(x, f) {
  if (x.k === 'aff' || x.k === 'ksum') return f(x);
  const args = [];
  for (const a of x.args) { const r = a === null ? null : mapAff(a, f); if (a !== null && r === null) return null; args.push(r); }
  const shapeFrom = args.find((a) => a !== null);
  return { ...x, args, s: shapeFrom.s.slice() };
}
const broadcastTo = (x, S) => mapAff(x, (a) => {
  const R = S.length, r = a.s.length, st = new Array(R).fill(0);
  for (let d = 0; d < R; d++) { const e = d - (R - r); if (e >= 0 && !(a.s[e] === 1)) st[d] = a.st[e]; }
  return { ...a, st, s: S.slice() };
});
const transpose = (x, perm) => mapAff(x, (a) => ({ ...a, st: perm.map((p) => a.st[p]), s: perm.map((p) => a.s[p]) }));
const sliceV = (x, spec, outS) => mapAff(x, (a) => {
  let base = a.base; const st = a.st.slice();
  for (const [ax, start, step] of spec) { base += start * a.st[ax]; st[ax] = a.st[ax] * step; }
  return { ...a, base, st, s: outS.slice() };
});
// view strides for a reshape (PyTorch computeStride); null if the layout cannot be expressed
function viewStrides(s, st, ns) {
  const n = numel(s);
  if (n !== numel(ns)) throw new Error('reshape size mismatch');
  if (n <= 1) return ns.map(() => 0);
  const S = [], ST = [];
  s.forEach((d, i) => { if (d !== 1) { S.push(d); ST.push(st[i]); } });
  const out = new Array(ns.length);
  let vd = ns.length - 1, chunk = ST[ST.length - 1], tn = 1, vn = 1;
  for (let td = S.length - 1; td >= 0; td--) {
    tn *= S[td];
    if (td === 0 || ST[td - 1] !== tn * chunk) {
      while (vd >= 0 && (vn < tn || ns[vd] === 1)) { out[vd] = vn * chunk; vn *= ns[vd]; vd--; }
      if (vn !== tn) return null;
      if (td > 0) { chunk = ST[td - 1]; tn = 1; vn = 1; }
    }
  }
  while (vd >= 0) { if (ns[vd] !== 1) return null; out[vd] = 0; vd--; }
  return out;
}
const reshape = (x, ns) => mapAff(x, (a) => { const st = viewStrides(a.s, a.st, ns); return st ? { ...a, st, s: ns.slice() } : null; });

// ---------------------------------------------------------------- planner
// opts.loaders (default true): kernels read virtual inputs; opts.splitk (default true): split-K outputs stay virtual
export function planGraph(g, V, opts = {}) {
  const useLoaders = opts.loaders ?? true, useKsum = opts.splitk ?? true;
  const consumers = new Array(V.length).fill(0);
  for (const n of g.nodes) for (const i of n.i) if (i >= 0) consumers[i]++;
  g.outputs.forEach((o) => consumers[o]++);
  const virt = new Array(V.length);
  const own = [], alias = new Map(), launches = [];
  const stored = new Set();
  V.forEach((v, i) => { if (v.c) { virt[i] = matV(i, V); stored.add(i); } });
  g.inputs.forEach((i) => { virt[i] = matV(i, V); stored.add(i); });
  let node = null;
  const push = (L) => { L.node = node; launches.push(L); };

  function need(id) {
    if (stored.has(id)) return id;
    const x = virt[id];
    if (isContig(x)) alias.set(id, { src: x.src, base: x.base });
    else { own.push(id); push(fusedLaunch(x, id, 0, stridesOf(x.s))); }
    stored.add(id); virt[id] = matV(id, V);
    return id;
  }
  // a kernel input may stay virtual if the kernel reads each element about once (then a split-K sum is fine too)
  // and the partial sums per thread stay few (these kernels run one workgroup of 256 threads per row / head)
  const maxSK = (x) => (x === null ? 0 : x.k === 'ksum' ? x.SK : x.k === 'aff' ? 0 : Math.max(...x.args.map(maxSK)));
  const canLoad = (x, op, perWG = 0) => useLoaders && countLeaves(x) <= 8 && (!hasKsum(x) || maxSK(x) * perWG <= 256 * 16);
  const users = new Map();
  g.nodes.forEach((n) => n.i.forEach((i) => { if (i >= 0) { if (!users.has(i)) users.set(i, []); users.get(i).push(n); } }));
  // fused attention: MatMul(Q, K^T) -> Softmax(last axis) -> MatMul(., V), intermediates used nowhere else
  const attn = new Map(), skip = new Set();
  if (opts.attention ?? true) for (const n of g.nodes) {
    if (n.op !== 'MatMul' || V[n.i[1]].c) continue;
    let u = users.get(n.o[0]) || [];
    if (u.length !== 1 || consumers[n.o[0]] !== 1) continue;
    let add = null, mask = -1;
    if (u[0].op === 'Add') { // additive attention mask
      add = u[0]; mask = add.i[0] === n.o[0] ? add.i[1] : add.i[0];
      if (add.i[0] === add.i[1] || consumers[add.o[0]] !== 1 || numel(V[add.o[0]].s) !== numel(V[n.o[0]].s)) continue;
      u = users.get(add.o[0]) || [];
      if (u.length !== 1) continue;
    }
    if (u[0].op !== 'Softmax') continue;
    const sm = u[0];
    if (normAxis(sm.a?.axis ?? -1, 4) !== 3) continue;
    const u2 = users.get(sm.o[0]) || [];
    if (u2.length !== 1 || u2[0].op !== 'MatMul' || u2[0].i[0] !== sm.o[0] || consumers[sm.o[0]] !== 1) continue;
    const q = V[n.i[0]].s, k = V[n.i[1]].s, v = V[u2[0].i[1]].s;
    if (q.length !== 4 || k.length !== 4 || v.length !== 4 || q[0] !== 1 || k[0] !== 1 || v[0] !== 1) continue;
    const [, H, T, D] = q;
    if (k[1] !== H || k[2] !== D || k[3] !== T || v[1] !== H || v[2] !== T || v[3] !== D || 3 * T * D + T * T > 4096) continue;
    attn.set(u2[0], { mm1: n, H, T, D, mask }); skip.add(n); skip.add(sm); if (add) skip.add(add);
  }
  // several consumers that each take a constant part (q/k/v split): keep the producer virtual
  const partUsers = (id) => (users.get(id) || []).every((u) => u.op === 'Gather' && V[u.i[1]].c && V[u.i[1]].s.length === 0 && u.i[0] === id);

  for (const n of g.nodes) {
    node = n;
    const op = n.op, out = n.o[0], S = V[out].s;
    if (numel(S) === 0) { virt[out] = matV(out, V); stored.add(out); continue; }
    if (skip.has(n)) continue;
    if (attn.has(n)) {
      const A = attn.get(n);
      const ld = (id) => { if (canLoad(virt[id], 'attn', 3 * A.T * A.D)) return virt[id]; need(id); return virt[id]; };
      const vq = ld(A.mm1.i[0]), vk = ld(A.mm1.i[1]), vv = ld(n.i[1]);
      let dstId = out, dst = stridesOf(S);
      const u = users.get(out) || [];
      if (consumers[out] === 1 && u.length === 1 && u[0].op === 'Transpose') {
        // write the output already transposed, so the Transpose (and usually the Reshape after it) is a free view
        const perm = u[0].a.perm, ys = perm.map((p) => S[p]), sy = stridesOf(ys);
        dstId = V.length;
        V.push({ n: V[out].n + '#transposed', s: ys, t: 'f32' }); consumers.push(1); virt.push(null);
        own.push(dstId); stored.add(dstId);
        dst = S.map((_, k) => sy[perm.indexOf(k)]);
        virt[out] = { k: 'aff', src: dstId, base: 0, st: dst, s: S.slice(), t: 'f32' };
      } else { own.push(out); stored.add(out); virt[out] = matV(out, V); }
      let vm = null;
      if (A.mask >= 0) {
        vm = broadcastTo(virt[A.mask], [1, A.H, A.T, A.T]);
        if (!canLoad(vm, 'attn', 3 * A.T * A.D)) { need(A.mask); vm = broadcastTo(virt[A.mask], [1, A.H, A.T, A.T]); }
      }
      push(attentionLaunch(vq, vk, vv, A.H, A.T, A.D, dstId, dst.slice(1), vm));
      continue;
    }
    if (EWOPS.has(op)) {
      const build = () => ({ k: 'ew', op, a: n.a, t: V[out].t, s: S.slice(),
        args: n.i.map((i) => (i < 0 ? null : broadcastTo(virt[i], S))) });
      let x = build();
      if (op === 'Clip') x.args = [x.args[0], x.args[1] ?? null, x.args[2] ?? null];
      if (countLeaves(x) > MAXLEAVES) { n.i.forEach((i) => { if (i >= 0 && !isContig(virt[i])) need(i); }); x = build(); }
      virt[out] = x;
      if (consumers[out] > 1) need(out);
      continue;
    }
    if (AFFOPS.has(op)) {
      const r = affine(n, virt[n.i[0]], V);
      if (r !== undefined) {
        let y = r;
        if (y === null) { need(n.i[0]); y = affine(n, virt[n.i[0]], V); }
        if (y) { virt[out] = y; if (consumers[out] > 1 && !(y.k === 'aff') && !(partUsers(out) && !hasKsum(y))) need(out); continue; }
      }
      // not expressible (e.g. Gather with dynamic or irregular indices): kernel below
    }
    if (op === 'Concat') {
      const r = S.length, ax = normAxis(n.a.axis, r), os = stridesOf(S);
      own.push(out); stored.add(out);
      let off = 0;
      for (const id of n.i) {
        if (numel(V[id].s) > 0) push(fusedLaunch(virt[id], out, off * os[ax], os));
        off += V[id].s[ax];
      }
      virt[out] = matV(out, V);
      continue;
    }
    if (op === 'ScatterND' || op === 'ScatterElements') {
      own.push(out); stored.add(out);
      push(fusedLaunch(virt[n.i[0]], out, 0, stridesOf(S)));
      need(n.i[1]); need(n.i[2]);
      for (const L of lower(n, V)) push(L);
      virt[out] = matV(out, V);
      continue;
    }
    // kernel op: loader-capable inputs may stay virtual, the rest are stored
    const la = LOADABLE[op] || [];
    const vins = {};
    n.i.forEach((i, j) => {
      if (i < 0) return;
      const perWG = op === 'LayerNormalization' || op === 'Softmax' ? V[i].s[V[i].s.length - 1] : 0;
      if (la.includes(j) && canLoad(virt[i], op, perWG)) vins[j] = virt[i];
      else need(i);
    });
    const Ls = lower(n, V, (j) => vins[j] ?? matV(n.i[j], V));
    const G = Ls.length === 1 && Ls[0].kind === 'gemm' && Ls[0].SK > 1 ? Ls[0] : null;
    if (G && useKsum && consumers[out] === 1 && !g.outputs.includes(out)) {
      // split-K: partials go to their own buffer; the output (sum of partials + bias) stays virtual
      const pid = V.length;
      V.push({ n: V[out].n + '#partials', s: [G.SK * G.M * G.N], t: 'f32' });
      consumers.push(1); virt.push(null);
      own.push(pid); stored.add(pid);
      G.tensors = G.tensors.map((t) => (t && t.partial ? pid : t));
      for (const L of Ls) push(L);
      const st = op === 'Conv' ? [0, 1, G.N] : stridesOf(S);
      let x = { k: 'ksum', src: pid, base: 0, st, s: S.slice(), t: 'f32', SK: G.SK, zst: G.M * G.N };
      if (G.bias >= 0) {
        const bst = op === 'Conv' ? [0, 1, 0] : broadcastStrides(V[G.bias].s, S);
        need(G.bias);
        x = { k: 'ew', op: 'Add', a: {}, t: 'f32', s: S.slice(), args: [x, { k: 'aff', src: G.bias, base: 0, st: bst, s: S.slice(), t: 'f32' }] };
      }
      virt[out] = x;
      continue;
    }
    if (G) { // partials kept but reduced right away (output needed in storage)
      const pid = V.length;
      V.push({ n: V[out].n + '#partials', s: [G.SK * G.M * G.N], t: 'f32' });
      consumers.push(1); virt.push(null);
      own.push(pid); stored.add(pid);
      G.tensors = G.tensors.map((t) => (t && t.partial ? pid : t));
      for (const L of Ls) push(L);
      const st = op === 'Conv' ? [0, 1, G.N] : stridesOf(S);
      let x = { k: 'ksum', src: pid, base: 0, st, s: S.slice(), t: 'f32', SK: G.SK, zst: G.M * G.N };
      if (G.bias >= 0) {
        const bst = op === 'Conv' ? [0, 1, 0] : broadcastStrides(V[G.bias].s, S);
        need(G.bias);
        x = { k: 'ew', op: 'Add', a: {}, t: 'f32', s: S.slice(), args: [x, { k: 'aff', src: G.bias, base: 0, st: bst, s: S.slice(), t: 'f32' }] };
      }
      virt[out] = x;
      need(out);
      continue;
    }
    for (const L of Ls) push(L);
    for (const o of n.o) { own.push(o); stored.add(o); virt[o] = matV(o, V); }
  }
  node = null;
  for (const o of g.outputs) need(o);
  return { launches, own, alias };
}

// returns a virtual, null (retry on stored input), or undefined (not affine: use a kernel)
function affine(n, x, V) {
  const op = n.op, S = V[n.o[0]].s, A = n.a || {};
  const X = V[n.i[0]];
  switch (op) {
    case 'Reshape': case 'Squeeze': case 'Unsqueeze': case 'Flatten': case 'Identity': return reshape(x, S);
    case 'Expand': return broadcastTo(x, S);
    case 'Transpose': return transpose(x, A.perm || [...Array(X.s.length).keys()].reverse());
    case 'Slice': {
      const c = (id) => V[id].c.v;
      const r = X.s.length;
      const starts = c(n.i[1]);
      const axes = n.i[3] >= 0 ? c(n.i[3]).map((a) => normAxis(a, r)) : starts.map((_, k) => k);
      const steps = n.i[4] >= 0 ? c(n.i[4]) : starts.map(() => 1);
      const spec = axes.map((ax, k) => {
        const dim = X.s[ax];
        let s0 = starts[k]; if (s0 < 0) s0 += dim;
        s0 = steps[k] > 0 ? Math.min(Math.max(s0, 0), dim) : Math.min(Math.max(s0, -1), dim - 1);
        return [ax, s0, steps[k]];
      });
      return sliceV(x, spec, S);
    }
    case 'Gather': {
      const ind = V[n.i[1]];
      if (!ind.c || !ind.c.v) return undefined;
      const r = X.s.length, ax = normAxis(A.axis ?? 0, r), dim = X.s[ax];
      const idx = ind.c.v.map((i) => (i < 0 ? i + dim : i));
      if (ind.s.length === 0) {
        return mapAff(x, (a) => ({ ...a, base: a.base + idx[0] * a.st[ax], st: a.st.filter((_, d) => d !== ax), s: S.slice() }));
      }
      if (ind.s.length === 1) {
        const step = idx.length > 1 ? idx[1] - idx[0] : 1;
        if (!idx.every((v, k) => v === idx[0] + k * step)) return undefined;
        return mapAff(x, (a) => { const st = a.st.slice(); st[ax] = a.st[ax] * step; return { ...a, base: a.base + idx[0] * a.st[ax], st, s: S.slice() }; });
      }
      return undefined;
    }
    default: return undefined;
  }
}
