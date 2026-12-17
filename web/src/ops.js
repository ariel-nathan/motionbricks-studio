// WGSL code generation for the (folded, batch-1) MotionBricks SOMA graph.
//
// Memory: binding 1 `mem` = read-write arena (activations, inputs, small constants), bindings 2-4 = the read-only
// matrix-weight buffer seen as u32 / vec2<u32> / vec4<u32> (f32, f16-pair or int8-quad packed). Every tensor element
// in `mem` is one 32-bit word: f32 for FLOAT, i32 for INT64/INT32/BOOL.
//
// A launch = { code, params, tensors, wg }. Structural numbers go into a SLOT-byte uniform block per launch (dynamic
// offset); words TBASE.. hold the word offsets of the launch's tensors. Tensor entries are a value id, {id, base}
// (element offset into a value), {scaleOf: id} (q8 scales of a weight) or {partial: true} (filled by the planner).
//
// Inputs that the planner keeps *virtual* (see fuse.js) are read through generated loader functions that evaluate a
// fused elementwise / affine expression on the fly, so producers of kernel inputs need no launch of their own.

export const MAXR = 6;
export const TBASE = 192;
export const SLOT = 1024; // bytes of uniform data per launch
export const HDR = `struct P { d: array<vec4<u32>, 64> };
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read_write> mem: array<u32>;
@group(0) @binding(2) var<storage, read> wq: array<u32>;
@group(0) @binding(3) var<storage, read> wq2: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read> wq4: array<vec4<u32>>;
fn pu(i: u32) -> u32 { return p.d[i >> 2u][i & 3u]; }
fn pi(i: u32) -> i32 { return bitcast<i32>(pu(i)); }
fn pf(i: u32) -> f32 { return bitcast<f32>(pu(i)); }
fn T(k: u32) -> u32 { return pu(${TBASE}u + k); }
fn ldf(i: u32) -> f32 { return bitcast<f32>(mem[i]); }
fn ldi(i: u32) -> i32 { return bitcast<i32>(mem[i]); }
fn stf(i: u32, v: f32) { mem[i] = bitcast<u32>(v); }
fn sti(i: u32, v: i32) { mem[i] = bitcast<u32>(v); }
`;

const prod = (s) => s.reduce((a, b) => a * b, 1);
export const numel = prod;
export const stridesOf = (s) => { const r = new Array(s.length); let a = 1; for (let i = s.length - 1; i >= 0; i--) { r[i] = a; a *= s[i]; } return r; };
const wt = (t) => (t === 'f32' ? 'f32' : 'i32');
const ld = (t) => (t === 'f32' ? 'ldf' : 'ldi');
const st = (t) => (t === 'f32' ? 'stf' : 'sti');
export const normAxis = (a, r) => (a < 0 ? a + r : a);

export class Params {
  constructor() { this.buf = new ArrayBuffer(SLOT); this.u = new Uint32Array(this.buf); this.i = new Int32Array(this.buf); this.f = new Float32Array(this.buf); this.n = 0; }
  u32(x) { this.u[this.n++] = x >>> 0; return this; }
  i32(x) { this.i[this.n++] = x | 0; return this; }
  f32(x) { this.f[this.n++] = x; return this; }
  arr(a, len = MAXR, signed = false) { for (let k = 0; k < len; k++) { const v = k < a.length ? a[k] : 0; signed ? this.i32(v) : this.u32(v); } return this; }
  check() { if (this.n > TBASE) throw new Error('params overflow'); return this; }
}

export function wg1(total, size = 256) { const n = Math.ceil(total / size); return n <= 65535 ? [n, 1, 1] : [65535, Math.ceil(n / 65535), 1]; }
export const IDX = `let idx = gid.x + gid.y * 65535u * 256u;`;

export function broadcastStrides(inShape, outShape) {
  const r = outShape.length, s = stridesOf(inShape), res = new Array(r).fill(0);
  for (let k = 0; k < inShape.length; k++) {
    const od = r - inShape.length + k;
    res[od] = inShape[k] === 1 && outShape[od] !== 1 ? 0 : s[k];
  }
  return res;
}

// ---------------------------------------------------------------- virtual tensors (see fuse.js)
export const matV = (id, V) => ({ k: 'aff', src: id, base: 0, st: stridesOf(V[id].s), s: V[id].s.slice(), t: V[id].t });
export const isLeaf = (v) => v.k === 'aff' || v.k === 'ksum';
export function isContig(x) {
  if (x.k !== 'aff') return false;
  let acc = 1;
  for (let d = x.s.length - 1; d >= 0; d--) { if (x.s[d] !== 1 && x.st[d] !== acc) return false; acc *= x.s[d]; }
  return true;
}
export const hasKsum = (x) => (x === null ? false : x.k === 'ksum' ? true : x.k === 'aff' ? false : x.args.some(hasKsum));
export const countLeaves = (x) => (x === null ? 0 : isLeaf(x) ? 1 : x.args.reduce((s, a) => s + countLeaves(a), 0));

function emitOp(op, A, ar, x) {
  const [a, b, c] = ar;
  const at = A[0] && A[0].t;
  switch (op) {
    case 'Add': return `${a} + ${b}`; case 'Sub': return `${a} - ${b}`; case 'Mul': return `${a} * ${b}`; case 'Div': return `${a} / ${b}`;
    case 'Max': return `max(${a}, ${b})`; case 'Min': return `min(${a}, ${b})`;
    case 'Less': return `select(0, 1, ${a} < ${b})`; case 'Greater': return `select(0, 1, ${a} > ${b})`;
    case 'Equal': return `select(0, 1, ${a} == ${b})`; case 'LessOrEqual': return `select(0, 1, ${a} <= ${b})`;
    case 'GreaterOrEqual': return `select(0, 1, ${a} >= ${b})`;
    case 'And': return `select(0, 1, (${a} != 0) && (${b} != 0))`; case 'Or': return `select(0, 1, (${a} != 0) || (${b} != 0))`;
    case 'Where': return `select(${c}, ${b}, ${a} != 0)`;
    case 'Relu': return at === 'f32' ? `max(${a}, 0.0)` : `max(${a}, 0)`;
    case 'Abs': return `abs(${a})`; case 'Neg': return `-${a}`; case 'Atan': return `atan(${a})`; case 'Sin': return `sin(${a})`;
    case 'Cos': return `cos(${a})`; case 'Sqrt': return `sqrt(${a})`; case 'Exp': return `exp(${a})`;
    case 'Not': return `select(1, 0, ${a} != 0)`;
    case 'LeakyRelu': return `select(${a} * ${(x.a?.alpha ?? 0.01).toExponential(9)}, ${a}, ${a} >= 0.0)`;
    case 'Cast': {
      const to = x.a.to; // 1 float, 6 int32, 7 int64, 9 bool
      if (to === 1) return at === 'f32' ? a : `f32(${a})`;
      if (to === 9) return `select(0, 1, ${a} != ${at === 'f32' ? '0.0' : '0'})`;
      return at === 'f32' ? `i32(${a})` : a;
    }
    case 'Clip': {
      const lo = b ?? (x.t === 'f32' ? '-3.4e38' : '-2147483647'), hi = c ?? (x.t === 'f32' ? '3.4e38' : '2147483647');
      return `min(max(${a}, ${lo}), ${hi})`;
    }
    default: throw new Error('ew op ' + op);
  }
}

// WGSL statements that evaluate virtual x at the flat (row-major in x.s) index `idxExpr`; leaf offsets and strides
// go to the tensors / params of the launch. dst = { slot, strides } also computes a destination word offset.
export function genEval(x, P, tensors, pfx, idxExpr, dst = null) {
  const leaves = [], lines = [];
  let k = 0;
  const walk = (v) => {
    if (v === null) return null;
    if (isLeaf(v)) { leaves.push(v); return `${pfx}l${leaves.length - 1}`; }
    const ar = v.args.map(walk);
    const name = `${pfx}e${k++}`;
    lines.push(`let ${name}: ${wt(v.t)} = ${wt(v.t)}(${emitOp(v.op, v.args, ar, v)});`);
    return name;
  };
  const root = walk(x);
  const vecs = [...(dst ? [dst.strides] : []), ...leaves.map((l) => l.st)];
  let S = [], ST = vecs.map(() => []);
  x.s.forEach((d, i) => { if (d !== 1) { S.push(d); vecs.forEach((v, j) => ST[j].push(v[i])); } });
  for (let d = S.length - 2; d >= 0; d--) {
    if (ST.every((v) => v[d] === v[d + 1] * S[d + 1])) {
      ST.forEach((v) => { v[d] = v[d + 1]; v.splice(d + 1, 1); });
      S[d] *= S[d + 1]; S.splice(d + 1, 1);
    }
  }
  if (S.length === 0) { S = [1]; ST = ST.map(() => [0]); }
  if (S.length > MAXR) throw new Error('rank > 6 after coalescing');
  const r = S.length;
  const pos = P.n; P.arr(stridesOf(S), r);
  let dpos = -1;
  if (dst) { dpos = P.n; P.arr(ST[0], r); }
  const off = dst ? 1 : 0;
  const lpos = leaves.map((l, j) => { const q = P.n; P.arr(ST[j + off], r, true); if (l.k === 'ksum') { P.u32(l.SK); P.u32(l.zst); } return q; });
  P.check();
  const slot0 = tensors.length;
  leaves.forEach((l) => tensors.push({ id: l.src, base: l.base }));
  let code = `var ${pfx}rem = ${idxExpr};`;
  if (dst) code += ` var ${pfx}od = T(${dst.slot}u);`;
  leaves.forEach((_, j) => { code += ` var ${pfx}o${j} = i32(T(${slot0 + j}u));`; });
  for (let d = 0; d < r; d++) {
    const last = d === r - 1;
    code += `\n  { let c = ${last ? `${pfx}rem` : `${pfx}rem / pu(${pos + d}u)`};${last ? '' : ` ${pfx}rem -= c * pu(${pos + d}u);`}`;
    if (dst) code += ` ${pfx}od += c * pu(${dpos + d}u);`;
    leaves.forEach((_, j) => { code += ` ${pfx}o${j} += i32(c) * pi(${lpos[j] + d}u);`; });
    code += ' }';
  }
  leaves.forEach((l, j) => {
    if (l.k === 'ksum') code += `\n  var ${pfx}l${j} = 0.0; for (var z = 0u; z < pu(${lpos[j] + r}u); z++) { ${pfx}l${j} += ldf(u32(${pfx}o${j} + i32(z * pu(${lpos[j] + r + 1}u)))); }`;
    else code += `\n  let ${pfx}l${j} = ${ld(l.t)}(u32(${pfx}o${j}));`;
  });
  if (lines.length) code += '\n  ' + lines.join('\n  ');
  return { code, val: root, od: `${pfx}od`, leaves: leaves.length };
}

// fn name(e: u32) -> T : element e (row-major) of virtual x
export function makeLoader(name, x, P, tensors) {
  const T_ = wt(x.t);
  if (isContig(x)) {
    const slot = tensors.length; tensors.push({ id: x.src, base: x.base });
    return `fn ${name}(e: u32) -> ${T_} { return ${ld(x.t)}(T(${slot}u) + e); }`;
  }
  const g = genEval(x, P, tensors, '_', 'e');
  return `fn ${name}(e: u32) -> ${T_} {\n  ${g.code}\n  return ${g.val};\n}`;
}

// one launch that writes virtual x into tensor dstId at element dBase, with strides dStr (in x's coordinates)
export function fusedLaunch(x, dstId, dBase, dStr) {
  const total = numel(x.s);
  const P = new Params().u32(total);
  const tensors = [{ id: dstId, base: dBase }];
  const g = genEval(x, P, tensors, '', 'idx', { slot: 0, strides: dStr });
  const code = `${HDR}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  ${IDX}
  if (idx >= pu(0u)) { return; }
  ${g.code}
  ${st(x.t)}(${g.od}, ${g.val});
}`;
  return { kind: 'fused', code, params: P, tensors, wg: wg1(total), leaves: g.leaves };
}

// ---------------------------------------------------------------- strided copy with div/mod (Tile, Resize)
function copyLaunch(srcId, dstId, iter, sStr, div, mod) {
  const total = numel(iter);
  const r = iter.length;
  if (r > MAXR) throw new Error('rank too high ' + r);
  const P = new Params().u32(total).u32(r).arr(stridesOf(iter)).arr(sStr, MAXR, true)
    .arr(div || new Array(r).fill(1)).arr(mod || new Array(r).fill(0x7fffffff)).check();
  const code = `${HDR}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  ${IDX}
  if (idx >= pu(0u)) { return; }
  let rank = pu(1u);
  var rem = idx; var s = 0;
  for (var d = 0u; d < rank; d++) {
    let w = pu(2u + d); let c = rem / w; rem = rem - c * w;
    s += i32((c / pu(14u + d)) % pu(20u + d)) * pi(8u + d);
  }
  mem[T(1u) + idx] = mem[T(0u) + u32(s)];
}`;
  return { code, params: P, tensors: [srcId, dstId], wg: wg1(total) };
}

function constInts(V, id) {
  const v = V[id];
  if (!v || !v.c || !v.c.v) throw new Error('expected small constant input ' + (v && v.n));
  return v.c.v;
}

// ---------------------------------------------------------------- per-op lowering of kernel ops
// vin(j) = virtual tensor for input j (only used for loader-capable inputs; others are stored values)
export function lower(node, V, vin) {
  const op = node.op;
  const out = V[node.o[0]];
  const A = node.a || {};
  if (out && numel(out.s) === 0) return [];
  vin = vin || ((j) => matV(node.i[j], V));
  switch (op) {
    case 'Tile': {
      const x = V[node.i[0]];
      return [copyLaunch(node.i[0], node.o[0], out.s, stridesOf(x.s), null, x.s)];
    }
    case 'Resize': {
      const x = V[node.i[0]];
      if (A.mode !== 'nearest' || (A.coordinate_transformation_mode || 'half_pixel') !== 'asymmetric' || (A.nearest_mode || 'round_prefer_floor') !== 'floor')
        throw new Error('Resize mode unsupported');
      const div = out.s.map((d, k) => { const s = d / x.s[k]; if (!Number.isInteger(s)) throw new Error('non-integer resize'); return s; });
      return [copyLaunch(node.i[0], node.o[0], out.s, stridesOf(x.s), div)];
    }
    case 'Gather': return gather(node, V);
    case 'GatherElements': return elementsOp(node, V, 'gather');
    case 'ScatterElements': return elementsOp(node, V, 'scatter'); // the planner copies the data input first
    case 'ScatterND': return scatterND(node, V); // idem
    case 'OneHot': return oneHot(node, V);
    case 'Softmax': return rowOp(node, V, 'softmax', vin(0));
    case 'LayerNormalization': return rowOp(node, V, 'layernorm', vin(0));
    case 'ReduceL2': case 'ReduceSum': case 'ArgMax': case 'CumSum': return axisOp(node, V);
    case 'TopK': return topk(node, V);
    case 'Gemm': case 'MatMul': case 'Conv': return matmulLike(node, V, vin);
    default: throw new Error('unsupported op ' + op);
  }
}

function gather(node, V) {
  const x = V[node.i[0]], ind = V[node.i[1]], out = V[node.o[0]];
  const r = x.s.length, ax = normAxis(node.a?.axis ?? 0, r);
  const axDim = x.s[ax], inner = prod(x.s.slice(ax + 1)), ni = numel(ind.s);
  const total = numel(out.s);
  const P = new Params().u32(total).u32(ni).u32(inner).u32(axDim);
  const code = `${HDR}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  ${IDX}
  if (idx >= pu(0u)) { return; }
  let ni = pu(1u); let inner = pu(2u); let ad = pu(3u);
  let i = idx % inner; let j = (idx / inner) % ni; let o = idx / (inner * ni);
  var k = ldi(T(1u) + j); if (k < 0) { k += i32(ad); }
  mem[T(2u) + idx] = mem[T(0u) + (o * ad + u32(k)) * inner + i];
}`;
  return [{ code, params: P, tensors: [node.i[0], node.i[1], node.o[0]], wg: wg1(total) }];
}

// GatherElements: out[c] = data[c with axis -> ind[c]];  ScatterElements: out[c with axis -> ind[c]] = upd[c]
function elementsOp(node, V, kind) {
  const x = V[node.i[0]], ind = V[node.i[1]];
  const r = x.s.length, ax = normAxis(node.a?.axis ?? 0, r);
  if (kind === 'scatter' && (node.a?.reduction || 'none') !== 'none') throw new Error('ScatterElements reduction');
  const total = numel(ind.s);
  const P = new Params().u32(total).u32(r).arr(stridesOf(ind.s)).arr(stridesOf(x.s)).u32(ax).u32(x.s[ax]).check();
  const code = `${HDR}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  ${IDX}
  if (idx >= pu(0u)) { return; }
  let rank = pu(1u); let ax = pu(14u); let ad = pu(15u);
  var k = ldi(T(1u) + idx); if (k < 0) { k += i32(ad); }
  var rem = idx; var s = 0u;
  for (var d = 0u; d < rank; d++) {
    let w = pu(2u + d); let c = rem / w; rem = rem - c * w;
    s += select(c, u32(k), d == ax) * pu(8u + d);
  }
  ${kind === 'gather' ? 'mem[T(2u) + idx] = mem[T(0u) + s];' : 'mem[T(0u) + s] = mem[T(2u) + idx];'}
}`;
  // gather: [data, ind, out]; scatter: [out, ind, upd]
  const tensors = kind === 'gather' ? [node.i[0], node.i[1], node.o[0]] : [node.o[0], node.i[1], node.i[2]];
  return [{ code, params: P, tensors, wg: wg1(total) }];
}

function scatterND(node, V) {
  const x = V[node.i[0]], ind = V[node.i[1]];
  if ((node.a?.reduction || 'none') !== 'none') throw new Error('ScatterND reduction');
  const kdepth = ind.s[ind.s.length - 1];
  const nupd = numel(ind.s.slice(0, -1)), slice = numel(x.s.slice(kdepth));
  const P = new Params().u32(nupd * slice).u32(kdepth).u32(slice).arr(stridesOf(x.s)).check();
  const code = `${HDR}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  ${IDX}
  if (idx >= pu(0u)) { return; }
  let kd = pu(1u); let sl = pu(2u);
  let u = idx / sl; let e = idx % sl;
  var off = e;
  for (var d = 0u; d < kd; d++) { off += u32(ldi(T(0u) + u * kd + d)) * pu(3u + d); }
  mem[T(2u) + off] = mem[T(1u) + idx];
}`;
  return [{ code, params: P, tensors: [node.i[1], node.i[2], node.o[0]], wg: wg1(nupd * slice) }];
}

function oneHot(node, V) {
  const out = V[node.o[0]];
  const ax = normAxis(node.a?.axis ?? -1, out.s.length);
  if (ax !== out.s.length - 1) throw new Error('OneHot axis');
  const depth = constInts(V, node.i[1])[0];
  const total = numel(out.s);
  const P = new Params().u32(total).u32(depth);
  const code = `${HDR}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  ${IDX}
  if (idx >= pu(0u)) { return; }
  let dep = i32(pu(1u)); let j = i32(idx % pu(1u)); var k = ldi(T(0u) + idx / pu(1u));
  if (k < 0) { k += dep; }
  mem[T(2u) + idx] = select(mem[T(1u)], mem[T(1u) + 1u], j == k);
}`;
  if (V[node.i[2]].t !== out.t) throw new Error('OneHot values dtype');
  return [{ code, params: P, tensors: [node.i[0], node.i[2], node.o[0]], wg: wg1(total) }];
}

// row ops over the last axis: one workgroup (256 threads) per row; the input is read through a loader
function rowOp(node, V, kind, xv) {
  const x = V[node.i[0]], r = x.s.length;
  const ax = normAxis(node.a?.axis ?? -1, r);
  if (ax !== r - 1) throw new Error(kind + ' axis must be last');
  const cols = x.s[r - 1], rows = numel(x.s) / cols;
  const P = new Params().u32(rows).u32(cols).f32(node.a?.epsilon ?? 1e-5);
  const ln = kind === 'layernorm';
  const tensors = ln ? [node.o[0], node.i[1], node.i[2]] : [node.o[0]];
  const ldx0 = makeLoader('ldx0', xv, P, tensors);
  if (cols > 4096) throw new Error(kind + ' row too long');
  const code = `${HDR}
var<workgroup> red: array<f32, 256>;
var<workgroup> xr: array<f32, ${cols}>;
${ldx0}
fn ldx(i: u32) -> f32 { return xr[i % ${cols}u]; }
fn wsum(v: f32, t: u32) -> f32 {
  red[t] = v; workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) { if (t < s) { red[t] += red[t + s]; } workgroupBarrier(); }
  let r = red[0]; workgroupBarrier(); return r;
}
fn wmax(v: f32, t: u32) -> f32 {
  red[t] = v; workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) { if (t < s) { red[t] = max(red[t], red[t + s]); } workgroupBarrier(); }
  let r = red[0]; workgroupBarrier(); return r;
}
@compute @workgroup_size(256) fn main(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_index) t: u32) {
  let n = pu(1u); let xb = 0u; let yb = T(0u) + wid.x * n;
  for (var i = t; i < n; i += 256u) { xr[i] = ldx0(wid.x * n + i); }
  workgroupBarrier();
  ${ln ? `let gb = T(1u); let bb = T(2u);
  var s = 0.0;
  for (var i = t; i < n; i += 256u) { s += ldx(xb + i); }
  let mean = wsum(s, t) / f32(n);
  var q = 0.0;
  for (var i = t; i < n; i += 256u) { let d = ldx(xb + i) - mean; q += d * d; }
  let inv = 1.0 / sqrt(wsum(q, t) / f32(n) + pf(2u));
  for (var i = t; i < n; i += 256u) { stf(yb + i, (ldx(xb + i) - mean) * inv * ldf(gb + i) + ldf(bb + i)); }`
    : `var m = -3.402823e38;
  for (var i = t; i < n; i += 256u) { m = max(m, ldx(xb + i)); }
  let mx = wmax(m, t);
  var s = 0.0;
  for (var i = t; i < n; i += 256u) { s += exp(ldx(xb + i) - mx); }
  let inv = 1.0 / wsum(s, t);
  for (var i = t; i < n; i += 256u) { stf(yb + i, exp(ldx(xb + i) - mx) * inv); }`}
}`;
  return [{ code, params: P, tensors, wg: [rows, 1, 1] }];
}

// single-axis ops: ReduceL2 / ReduceSum / ArgMax / CumSum; one thread per (outer, inner)
function axisOp(node, V) {
  const x = V[node.i[0]], r = x.s.length, op = node.op, A = node.a || {};
  let axes;
  if (op === 'ReduceSum') axes = node.i[1] >= 0 ? constInts(V, node.i[1]) : [...Array(r).keys()];
  else if (op === 'CumSum') axes = constInts(V, node.i[1]);
  else axes = A.axes ?? [A.axis ?? 0];
  axes = axes.map((a) => normAxis(a, r));
  if (axes.length !== 1) throw new Error(op + ' multi-axis');
  const ax = axes[0];
  const outer = prod(x.s.slice(0, ax)), n = x.s[ax], inner = prod(x.s.slice(ax + 1));
  if (op === 'ArgMax' && A.select_last_index) throw new Error('ArgMax select_last_index');
  if (op === 'CumSum' && (A.exclusive || A.reverse)) throw new Error('CumSum mode');
  const P = new Params().u32(outer * inner).u32(n).u32(inner);
  const xt = wt(x.t), L = ld(x.t), S = st(V[node.o[0]].t);
  const body = {
    ReduceSum: `var s = ${xt}(0); for (var k = 0u; k < n; k++) { s += ${L}(xb + k * inner); } ${S}(yb + o * inner + i, s);`,
    ReduceL2: `var s = 0.0; for (var k = 0u; k < n; k++) { let v = ${L}(xb + k * inner); s += v * v; } ${S}(yb + o * inner + i, sqrt(s));`,
    ArgMax: `var m = ${L}(xb); var a = 0; for (var k = 1u; k < n; k++) { let v = ${L}(xb + k * inner); if (v > m) { m = v; a = i32(k); } } sti(yb + o * inner + i, a);`,
    CumSum: `var s = ${xt}(0); for (var k = 0u; k < n; k++) { s += ${L}(xb + k * inner); ${S}(T(1u) + b + k * inner, s); }`,
  }[op];
  const code = `${HDR}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x; if (idx >= pu(0u)) { return; }
  let n = pu(1u); let inner = pu(2u);
  let o = idx / inner; let i = idx % inner; let b = o * n * inner + i;
  let xb = T(0u) + b; let yb = T(1u);
  ${body}
}`;
  return [{ code, params: P, tensors: [node.i[0], node.o[0]], wg: [Math.ceil(outer * inner / 64), 1, 1] }];
}

// TopK along the last axis, n <= 256 per row: stable rank sort (ties keep the lower index first, like ORT)
function topk(node, V) {
  const x = V[node.i[0]], r = x.s.length, A = node.a || {};
  if (normAxis(A.axis ?? -1, r) !== r - 1) throw new Error('TopK axis');
  const n = x.s[r - 1], rows = numel(x.s) / n, k = constInts(V, node.i[1])[0];
  if (n > 256) throw new Error('TopK n > 256');
  const largest = A.largest ?? 1;
  const P = new Params().u32(n).u32(k);
  const cmp = largest ? '(w > v) || (w == v && j < t)' : '(w < v) || (w == v && j < t)';
  const code = `${HDR}
@compute @workgroup_size(256) fn main(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_index) t: u32) {
  let n = pu(0u); let k = pu(1u); let row = wid.x;
  if (t >= n) { return; }
  let xb = T(0u) + row * n;
  let v = ldf(xb + t);
  var rank = 0u;
  for (var j = 0u; j < n; j++) { let w = ldf(xb + j); if (${cmp}) { rank++; } }
  if (rank < k) { stf(T(1u) + row * k + rank, v); sti(T(2u) + row * k + rank, i32(t)); }
}`;
  return [{ code, params: P, tensors: [node.i[0], node.o[0], node.o[1]], wg: [rows, 1, 1] }];
}

// ---------------------------------------------------------------- Gemm / MatMul / Conv1d
// Weight matrices stored canonically as [K, N] ("kn") go to the skinny GEMM; activation x activation MatMuls (and
// the few non-canonical weights) go to a small tiled GEMM. A (and an activation B) are read through loaders.
export function matmulLike(node, V, vin) {
  const op = node.op, A = node.a || {};
  const a = V[node.i[0]], b = V[node.i[1]], y = V[node.o[0]];
  let M, N, K, batch = [1], aB = [0], bB = [0], cB = [0], sBk, sBn, conv = null, bias = -1;
  let alpha = 1, beta = 1, sBiasM = 0, sBiasN = 0;
  if (op === 'Gemm') {
    if (A.transA) throw new Error('transA');
    [M, K] = a.s; N = y.s[1];
    if (A.transB) { sBk = 1; sBn = K; } else { sBk = N; sBn = 1; }
    alpha = A.alpha ?? 1; beta = A.beta ?? 1;
    if (node.i[2] >= 0) { bias = node.i[2]; const s2 = broadcastStrides(V[bias].s, [M, N]); sBiasM = s2[0]; sBiasN = s2[1]; }
  } else if (op === 'MatMul') {
    const as = a.s, bs = b.s;
    if (as.length === 1 || bs.length === 1) throw new Error('MatMul 1-D');
    M = as[as.length - 2]; K = as[as.length - 1]; N = bs[bs.length - 1];
    const bat = y.s.slice(0, -2);
    batch = bat.length ? [...bat] : [1];
    const aBat = as.slice(0, -2), bBat = bs.slice(0, -2);
    aB = broadcastStrides(aBat.length ? aBat : [1], batch).map((s) => s * M * K);
    bB = broadcastStrides(bBat.length ? bBat : [1], batch).map((s) => s * K * N);
    cB = stridesOf(batch).map((s) => s * M * N);
    while (batch.length > 3 && batch[0] === 1) { batch.shift(); aB.shift(); bB.shift(); cB.shift(); }
    sBk = N; sBn = 1;
  } else { // Conv1d: X [1, Cin, T], W [Cout, Cin, k] -> rows = output time steps, cols = Cout
    if (a.s.length !== 3 || a.s[0] !== 1) throw new Error('Conv1d batch 1 only');
    if ((A.group ?? 1) !== 1 || (A.strides ?? [1])[0] !== 1) throw new Error('Conv group/stride');
    const [, Cin, Tn] = a.s, [Cout, , kw] = b.s, dil = (A.dilations ?? [1])[0], pad = (A.pads ?? [0, 0])[0];
    M = y.s[2]; N = Cout; K = Cin * kw;
    conv = { T: Tn, kw, dil, pad };
    if (node.i[2] >= 0) { bias = node.i[2]; sBiasN = 1; }
  }
  if (b.c && b.c.kn) {
    if (!conv && numel(a.s) !== M * K) throw new Error('batched A with a weight matrix');
    const sCm = conv ? 1 : N, sCn = conv ? M : 1;
    return skinny(node, V, { M, N, K, conv, bias, alpha, beta, sCm, sCn, sBiasM, sBiasN, wf: b.c.f || 'f32' }, vin(0));
  }
  if (conv) throw new Error('Conv weight not in canonical layout');
  while (batch.length < 3) { batch.unshift(1); aB.unshift(0); bB.unshift(0); cB.unshift(0); }
  if (batch.length > 3) throw new Error('batch rank > 3');
  const P = new Params().u32(M).u32(N).u32(K).arr(batch, 3).arr(aB, 3).arr(bB, 3).arr(cB, 3)
    .u32(sBk).u32(sBn).f32(alpha).f32(beta).u32(sBiasM).u32(sBiasN);
  const tensors = [node.o[0], bias >= 0 ? bias : node.o[0]];
  const la = makeLoader('ldAin', vin(0), P, tensors);
  const lb = makeLoader('ldBin', vin(1), P, tensors);
  P.check();
  const TM = 16, TN = 64, TK = 16;
  const code = `${HDR}
var<workgroup> As: array<array<f32, ${TK}>, ${TM}>;
var<workgroup> Bs: array<array<f32, ${TN}>, ${TK}>;
${la}
${lb}
@compute @workgroup_size(16, 16) fn main(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let M = pu(0u); let N = pu(1u); let K = pu(2u);
  let bz = wid.z; let b0 = bz / (pu(4u) * pu(5u)); let b1 = (bz / pu(5u)) % pu(4u); let b2 = bz % pu(5u);
  let aOff = b0 * pu(6u) + b1 * pu(7u) + b2 * pu(8u);
  let bOff = b0 * pu(9u) + b1 * pu(10u) + b2 * pu(11u);
  let cOff = b0 * pu(12u) + b1 * pu(13u) + b2 * pu(14u);
  let sBk = pu(15u); let sBn = pu(16u);
  let m0 = wid.y * ${TM}u; let n0 = wid.x * ${TN}u;
  let tx = lid.x; let ty = lid.y; let t = ty * 16u + tx;
  var acc = vec4<f32>(0.0);
  for (var k0 = 0u; k0 < K; k0 += ${TK}u) {
    { let r = t / ${TK}u; let c = t % ${TK}u; let m = m0 + r; let k = k0 + c;
      var av = 0.0;
      if (m < M && k < K) { av = ldAin(aOff + m * K + k); }
      As[r][c] = av; }
    for (var q = t; q < ${TK * TN}u; q += 256u) {
      let r = q / ${TN}u; let c = q % ${TN}u; let k = k0 + r; let n = n0 + c;
      var bv = 0.0;
      if (k < K && n < N) { bv = ldBin(bOff + k * sBk + n * sBn); }
      Bs[r][c] = bv;
    }
    workgroupBarrier();
    for (var kk = 0u; kk < ${TK}u; kk++) {
      let av = As[ty][kk];
      acc += av * vec4<f32>(Bs[kk][tx * 4u], Bs[kk][tx * 4u + 1u], Bs[kk][tx * 4u + 2u], Bs[kk][tx * 4u + 3u]);
    }
    workgroupBarrier();
  }
  let m = m0 + ty;
  if (m >= M) { return; }
  for (var j = 0u; j < 4u; j++) {
    let n = n0 + tx * 4u + j;
    if (n < N) {
      var v = acc[j] * pf(17u);
      ${bias >= 0 ? 'v += pf(18u) * ldf(T(1u) + m * pu(19u) + n * pu(20u));' : ''}
      stf(T(0u) + cOff + m * N + n, v);
    }
  }
}`;
  return [{ kind: 'gemm', code, params: P, tensors, M, N, K, nbatch: batch[0] * batch[1] * batch[2],
    wg: [Math.ceil(N / TN), Math.ceil(M / TM), batch[0] * batch[1] * batch[2]] }];
}

// ---------------------------------------------------------------- skinny GEMM for weight matrices ([K, N] canonical)
// The model's matrix products have few rows (M = 1..64 tokens / frames) and big weights, so they are bound by
// streaming the weights once. Workgroup = 256 threads = 16 column groups (vec4 -> 64 columns) x 16 k-slices; it
// keeps MT rows of accumulators in registers, stages A chunks in workgroup memory, and reduces the 16 k-slices in
// workgroup memory. If K is split over SK workgroups to fill the GPU, each writes a partial [SK, M, N]; the planner
// then exposes the output as a "ksum" virtual that the consumer sums while reading (no reduction launch).
export const SKINNY = { targetWG: 320, maxMT: 32, v2: 'auto', hasSubgroups: false, mt2: 8, warps: 2, wg2: 640, unroll: 1, minKR: 64, maxSK: 64 };
function skinny(node, V, o, av) {
  if ((SKINNY.v2 === 'auto' ? SKINNY.hasSubgroups : SKINNY.v2) && o.N % 4 === 0) return skinny2(node, V, o, av);
  const { M, N, K, conv, wf } = o;
  const MT = Math.min(M, SKINNY.maxMT);
  const gx = Math.ceil(N / 64), gy = Math.ceil(M / MT);
  let SK = Math.max(1, Math.min(Math.ceil(SKINNY.targetWG / (gx * gy)), Math.ceil(K / 64)));
  const kchunk = Math.ceil(Math.ceil(K / SK) / 16) * 16;
  SK = Math.ceil(K / kchunk);
  if (SK > 1 && (o.alpha !== 1 || o.beta !== 1)) throw new Error('split-K needs alpha = beta = 1');
  const KC = Math.min(kchunk, 256, Math.floor(3072 / MT / 16) * 16); // A stage <= 12 KB (+4 KB reduction)
  const nvec = N % 4 === 0;
  if (!nvec && wf !== 'f32') throw new Error('packed weight with N % 4 != 0');
  const P = new Params().u32(M).u32(N).u32(K).u32(MT).u32(kchunk).u32(o.sCm).u32(o.sCn)
    .f32(o.alpha).f32(o.beta).u32(o.sBiasM).u32(o.sBiasN);
  if (conv) P.u32(conv.T).u32(conv.kw).u32(conv.dil).u32(conv.pad); else P.u32(0).u32(0).u32(0).u32(0);
  P.u32(SK);
  const out = node.o[0];
  const hasBias = o.bias >= 0;
  // tensor slots: 0 B, 1 C, 2 bias, 3 scales, 4 partials (unused slots point at C), then the A loader's
  const B = node.i[1], C = SK > 1 ? B : out; // with split-K the output itself is not written (it may stay virtual)
  const tensors = [B, C, hasBias && SK === 1 ? o.bias : B, wf === 'q8' ? { scaleOf: B } : B, SK > 1 ? { partial: true } : B];
  const lA = makeLoader('ldIn', av, P, tensors);
  P.check();
  const ldA = conv
    ? `fn ldA(m: u32, k: u32) -> f32 {
  let Tn = pu(11u); let kw = pu(12u); let ci = k / kw; let j = k % kw;
  let t = i32(m) + i32(j * pu(13u)) - i32(pu(14u));
  if (t < 0 || t >= i32(Tn)) { return 0.0; }
  return ldIn(ci * Tn + u32(t));
}`
    : 'fn ldA(m: u32, k: u32) -> f32 { return ldIn(m * pu(2u) + k); }';
  const ldB = !nvec
    ? `fn ldB(k: u32, n: u32) -> vec4<f32> { let N = pu(1u); let b = T(0u) + k * N + n; var r = vec4<f32>(0.0);
  for (var j = 0u; j < 4u; j++) { if (n + j < N) { r[j] = bitcast<f32>(wq[b + j]); } } return r; }`
    : {
      f32: 'fn ldB(k: u32, n: u32) -> vec4<f32> { return bitcast<vec4<f32>>(wq4[(T(0u) + k * pu(1u) + n) >> 2u]); }',
      f16: 'fn ldB(k: u32, n: u32) -> vec4<f32> { let w = wq2[(T(0u) * 2u + k * pu(1u) + n) >> 2u]; return vec4<f32>(unpack2x16float(w.x), unpack2x16float(w.y)); }',
      q8: 'fn ldB(k: u32, n: u32) -> vec4<f32> { return unpack4x8snorm(wq[T(0u) + ((k * pu(1u) + n) >> 2u)]) * 127.0; }',
    }[wf];
  const rows = [...Array(MT).keys()];
  const store = SK > 1
    ? `fn put(m: u32, n: u32, v: vec4<f32>) {
  let M = pu(0u); let N = pu(1u); if (m >= M) { return; }
  let b = T(4u) + (wg_z * M + m) * N + n;
  for (var j = 0u; j < 4u; j++) { if (n + j < N) { stf(b + j, v[j]); } }
}`
    : `fn put(m: u32, n: u32, v: vec4<f32>) {
  let M = pu(0u); let N = pu(1u); if (m >= M) { return; }
  for (var j = 0u; j < 4u; j++) { let nn = n + j; if (nn < N) {
    var x = v[j] * pf(7u);
    ${hasBias ? 'x += pf(8u) * ldf(T(2u) + m * pu(9u) + nn * pu(10u));' : ''}
    stf(T(1u) + m * pu(5u) + nn * pu(6u), x);
  } }
}`;
  const code = `${HDR}
var<workgroup> As: array<f32, ${MT * KC}>;
var<workgroup> red: array<vec4<f32>, 256>;
var<private> wg_z: u32;
${lA}
${ldA}
${ldB}
${store}
@compute @workgroup_size(256) fn main(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_index) t: u32) {
  let M = pu(0u); let N = pu(1u); let K = pu(2u);
  wg_z = wid.z;
  let c4 = t % 16u; let s = t / 16u;
  let n = wid.x * 64u + c4 * 4u;
  let m0 = wid.y * ${MT}u;
  let kbeg = wid.z * pu(4u); let kend = min(K, kbeg + pu(4u));
  let nok = n < N;
  ${rows.map((i) => `var a${i} = vec4<f32>(0.0);`).join(' ')}
  for (var kb = kbeg; kb < kend; kb += ${KC}u) {
    for (var q = t; q < ${MT * KC}u; q += 256u) {
      let r = q / ${KC}u; let c = q % ${KC}u; let m = m0 + r; let k = kb + c;
      var v = 0.0;
      if (m < M && k < kend) { v = ldA(m, k); }
      As[q] = v;
    }
    workgroupBarrier();
    let kl = min(${KC}u, kend - kb);
    if (nok) {
      for (var kk = s; kk < kl; kk += 16u) {
        let b = ldB(kb + kk, n);
        ${rows.map((i) => `a${i} += As[${i * KC}u + kk] * b;`).join('\n        ')}
      }
    }
    workgroupBarrier();
  }
  ${wf === 'q8' ? `let sc = select(vec4<f32>(0.0), bitcast<vec4<f32>>(wq4[(T(3u) + n) >> 2u]), nok);` : ''}
  ${rows.map((i) => `red[t] = a${i}; workgroupBarrier();
  if (s == 0u && nok) { var v = red[c4]; for (var j = 1u; j < 16u; j++) { v += red[j * 16u + c4]; } put(m0 + ${i}u, n, v${wf === 'q8' ? ' * sc' : ''}); }
  workgroupBarrier();`).join('\n  ')}
}`;
  return [{ kind: 'gemm', code, params: P, tensors, wg: [gx, gy, SK], M, N, K, SK, conv: !!conv, bias: o.bias }];
}

// v2 (needs subgroups, subgroup size 32): workgroup = W warps, each warp covers 32 columns; lane = 8 column groups
// (vec4) x 4 k-slices, and a lane consumes 4 consecutive k per step: 4 vec4 weight loads, MT vec4 reads of A from
// workgroup memory, 16*MT FMAs. The workgroup's A slice (MT rows x KR) is staged once, through the loader. The 4
// k-slices are reduced with 2 subgroup shuffles (no barriers); K is split over SK workgroups (partials, see fuse.js).
function skinny2(node, V, o, av) {
  const { M, N, K, conv, wf } = o;
  const W = SKINNY.warps, COLS = 32 * W, NT = 32 * W, U = SKINNY.unroll;
  const MT = Math.min(M, SKINNY.mt2);
  const step = 16 * U;
  const KRmax = Math.floor(4096 / MT / step) * step; // A stage <= 16 KB
  if (KRmax < step) throw new Error('MT too large for the A stage');
  const gx = Math.ceil(N / COLS), gy = Math.ceil(M / MT);
  let SK = Math.min(Math.ceil(SKINNY.wg2 / (gx * gy)), Math.ceil(K / SKINNY.minKR));
  SK = Math.max(Math.min(SK, SKINNY.maxSK), Math.ceil(K / KRmax), 1);
  const KR = Math.ceil(Math.ceil(K / SK) / step) * step;
  SK = Math.ceil(K / KR);
  if (SK > 1 && (o.alpha !== 1 || o.beta !== 1)) throw new Error('split-K needs alpha = beta = 1');
  const P = new Params().u32(M).u32(N).u32(K).u32(KR).u32(o.sCm).u32(o.sCn).f32(o.alpha).f32(o.beta).u32(o.sBiasM).u32(o.sBiasN);
  if (conv) P.u32(conv.T).u32(conv.kw).u32(conv.dil).u32(conv.pad); else P.u32(0).u32(0).u32(0).u32(0);
  P.u32(SK);
  const out = node.o[0], hasBias = o.bias >= 0;
  const B = node.i[1], C = SK > 1 ? B : out;
  const tensors = [B, C, hasBias && SK === 1 ? o.bias : B, wf === 'q8' ? { scaleOf: B } : B, SK > 1 ? { partial: true } : B];
  const lA = makeLoader('ldIn', av, P, tensors);
  P.check();
  const ldA = conv
    ? `fn ldA(m: u32, k: u32) -> f32 {
  let Tn = pu(10u); let kw = pu(11u); let ci = k / kw; let j = k % kw;
  let t = i32(m) + i32(j * pu(12u)) - i32(pu(13u));
  if (t < 0 || t >= i32(Tn)) { return 0.0; }
  return ldIn(ci * Tn + u32(t));
}`
    : 'fn ldA(m: u32, k: u32) -> f32 { return ldIn(m * pu(2u) + k); }';
  const ldB = {
    f32: 'fn ldB(k: u32, n: u32) -> vec4<f32> { return bitcast<vec4<f32>>(wq4[(T(0u) + k * pu(1u) + n) >> 2u]); }',
    f16: 'fn ldB(k: u32, n: u32) -> vec4<f32> { let w = wq2[(T(0u) * 2u + k * pu(1u) + n) >> 2u]; return vec4<f32>(unpack2x16float(w.x), unpack2x16float(w.y)); }',
    q8: 'fn ldB(k: u32, n: u32) -> vec4<f32> { return unpack4x8snorm(wq[T(0u) + ((k * pu(1u) + n) >> 2u)]) * 127.0; }',
  }[wf];
  const store = SK > 1
    ? `fn put(m: u32, n: u32, v: vec4<f32>) {
  let M = pu(0u); let N = pu(1u); if (m >= M) { return; }
  let b = T(4u) + (wg_z * M + m) * N + n;
  for (var j = 0u; j < 4u; j++) { stf(b + j, v[j]); }
}`
    : `fn put(m: u32, n: u32, v: vec4<f32>) {
  let M = pu(0u); if (m >= M) { return; }
  for (var j = 0u; j < 4u; j++) { let nn = n + j;
    var x = v[j] * pf(6u);
    ${hasBias ? 'x += pf(7u) * ldf(T(2u) + m * pu(8u) + nn * pu(9u));' : ''}
    stf(T(1u) + m * pu(4u) + nn * pu(5u), x);
  }
}`;
  const rows = [...Array(MT).keys()], KQ = KR / 4;
  const loads = [], fmas = [];
  for (let u = 0; u < U; u++) {
    loads.push(`let k${u} = kb + it * ${step}u + ${16 * u}u + j * 4u;`);
    for (let r = 0; r < 4; r++) loads.push(`let b${u}${r} = ldB(min(k${u} + ${r}u, K - 1u), nn);`);
    rows.forEach((i) => fmas.push(`{ let a = As[${i * KQ}u + ((k${u} - kb) >> 2u)]; a${i} += a.x * b${u}0 + a.y * b${u}1 + a.z * b${u}2 + a.w * b${u}3; }`));
  }
  const code = `enable subgroups;
diagnostic(off, subgroup_uniformity);
${HDR}
var<workgroup> As: array<vec4<f32>, ${MT * KQ}>;
var<private> wg_z: u32;
${lA}
${ldA}
${ldB}
${store}
@compute @workgroup_size(${NT}) fn main(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_index) t: u32) {
  let M = pu(0u); let N = pu(1u); let K = pu(2u);
  wg_z = wid.z;
  let kb = wid.z * ${KR}u; let kend = min(K, kb + ${KR}u);
  let m0 = wid.y * ${MT}u;
  for (var it0 = 0u; it0 < ${Math.ceil(MT * KR / NT)}u; it0++) {
    let q = it0 * ${NT}u + t;
    if (q < ${MT * KR}u) {
      let r = q / ${KR}u; let c = q % ${KR}u; let m = m0 + r; let k = kb + c;
      var v = 0.0;
      if (m < M && k < kend) { v = ldA(m, k); }
      As[q >> 2u][q & 3u] = v;
    }
  }
  workgroupBarrier();
  let lane = t & 31u; let c = lane & 7u; let j = lane >> 3u;
  let n = wid.x * ${COLS}u + (t >> 5u) * 32u + c * 4u;
  let nok = n < N;
  let nn = select(0u, n, nok);
  ${rows.map((i) => `var a${i} = vec4<f32>(0.0);`).join(' ')}
  for (var it = 0u; it < ${KR / step}u; it++) {
    ${loads.join('\n    ')}
    ${fmas.join('\n    ')}
  }
  ${wf === 'q8' ? 'let sc = bitcast<vec4<f32>>(wq4[(T(3u) + nn) >> 2u]);' : ''}
  ${rows.map((i) => `{ var v = a${i}; v += subgroupShuffleXor(v, 8u); v += subgroupShuffleXor(v, 16u);
    if (j == 0u && nok) { put(m0 + ${i}u, n, v${wf === 'q8' ? ' * sc' : ''}); } }`).join('\n  ')}
}`;
  return [{ kind: 'gemm', code, params: P, tensors, wg: [gx, gy, SK], M, N, K, SK, conv: !!conv, bias: o.bias }];
}

// ---------------------------------------------------------------- fused attention: softmax(Q K^T) V for one head per workgroup
// q: virtual [1, H, T, D], kt: virtual [1, H, D, T], v: virtual [1, H, T, D] (all read exactly once, so they may be
// split-K sums); output element (h, i, d) is written at dst + h*s0 + i*s1 + d*s2.
export function attentionLaunch(q, kt, v, H, T, D, dstId, dst, mask = null) {
  const P = new Params().u32(H).u32(T).u32(D).u32(dst[0]).u32(dst[1]).u32(dst[2]);
  const tensors = [{ id: dstId, base: 0 }];
  const lq = makeLoader('ldQ', q, P, tensors), lk = makeLoader('ldK', kt, P, tensors), lv = makeLoader('ldV', v, P, tensors);
  const lm = mask ? makeLoader('ldM', mask, P, tensors) : '';
  P.check();
  const TD = T * D;
  const code = `${HDR}
var<workgroup> Qs: array<f32, ${TD}>;
var<workgroup> Ks: array<f32, ${TD}>;
var<workgroup> Vs: array<f32, ${TD}>;
var<workgroup> Ps: array<f32, ${T * T}>;
${lq}
${lk}
${lv}
${lm}
@compute @workgroup_size(256) fn main(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_index) t: u32) {
  let h = wid.x;
  for (var e = t; e < ${TD}u; e += 256u) {
    Qs[e] = ldQ(h * ${TD}u + e);
    Vs[e] = ldV(h * ${TD}u + e);
    let d = e / ${T}u; let j = e % ${T}u;
    Ks[j * ${D}u + d] = ldK(h * ${TD}u + e);
  }
  workgroupBarrier();
  for (var e = t; e < ${T * T}u; e += 256u) {
    let i = e / ${T}u; let j = e % ${T}u;
    var s = 0.0;
    for (var d = 0u; d < ${D}u; d++) { s += Qs[i * ${D}u + d] * Ks[j * ${D}u + d]; }
    Ps[e] = s${mask ? ' + ldM(h * ' + T * T + 'u + e)' : ''};
  }
  workgroupBarrier();
  if (t < ${T}u) {
    var m = -3.402823e38;
    for (var j = 0u; j < ${T}u; j++) { m = max(m, Ps[t * ${T}u + j]); }
    var s = 0.0;
    for (var j = 0u; j < ${T}u; j++) { s += exp(Ps[t * ${T}u + j] - m); }
    let inv = 1.0 / s;
    for (var j = 0u; j < ${T}u; j++) { Ps[t * ${T}u + j] = exp(Ps[t * ${T}u + j] - m) * inv; }
  }
  workgroupBarrier();
  for (var e = t; e < ${TD}u; e += 256u) {
    let i = e / ${D}u; let d = e % ${D}u;
    var o = 0.0;
    for (var j = 0u; j < ${T}u; j++) { o += Ps[i * ${T}u + j] * Vs[j * ${D}u + d]; }
    stf(T(0u) + h * pu(3u) + i * pu(4u) + d * pu(5u), o);
  }
}`;
  return { kind: 'attn', code, params: P, tensors, wg: [H, 1, 1] };
}