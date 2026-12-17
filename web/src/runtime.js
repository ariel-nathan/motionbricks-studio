// A minimal static-shape ONNX graph executor on WebGPU, built for the MotionBricks SOMA graph.
// - One storage buffer `mem` = [weights blob | arena of intermediates]; views alias their input (no copy).
// - Every node lowers (ops.js) to compute launches; pipelines are deduplicated by WGSL source and share one
//   pipeline layout: binding 0 = 256-byte uniform slot (dynamic offset), binding 1 = mem.
// - One generation = one command buffer: write inputs, ~1.4k dispatches in a single compute pass, copy outputs to a
//   mappable buffer, then mapAsync (that await is the GPU sync point).
import { numel, TBASE, SLOT, SKINNY } from './ops.js';
import { planGraph } from './fuse.js';

const ALIGN = 256;
const align = (x) => Math.ceil(x / ALIGN) * ALIGN;

export class GraphRunner {
  constructor(device, graph) {
    this.device = device;
    this.g = graph;
    this.V = graph.values.slice(); // the planner appends pseudo values (split-K partials)
  }

  // weights: ArrayBuffer | Uint8Array with the compiled .bin, or an async function(dstU8) that fills it (streaming)
  async init(weights, { onStage } = {}) {
    const dev = this.device, g = this.g, V = this.V;
    const t0 = performance.now();
    const wbytes = align(g.weight_bytes);
    // storage locations: matrix weights ("kn") stay in the read-only weight buffer (byte offset = c.o); every other
    // tensor, including the ~1.4 MB of small constants, lives in the read-write arena.
    this.loc = new Array(V.length);
    let arena = 0;
    const alloc = (i) => { const sz = Math.max(numel(V[i].s), 1) * 4; this.loc[i] = arena; arena = align(arena + sz); };
    const consts = [];
    V.forEach((v, i) => { if (v.c) { if (v.c.kn) this.loc[i] = v.c.o; else { alloc(i); consts.push(i); } } });
    g.inputs.forEach(alloc);
    // plan launches (fusion), then give storage to the values the plan materializes; aliases are offsets
    const t1 = performance.now();
    // the subgroup GEMM assumes 32-wide subgroups laid out along local_invocation_index (NVIDIA / AMD wave32 / Intel?)
    const ai = dev.adapterInfo || {};
    SKINNY.hasSubgroups = dev.features.has('subgroups') && ai.subgroupMinSize === 32 && ai.subgroupMaxSize === 32;
    const plan = planGraph(g, V, this.planOpts);
    this.launches = plan.launches;
    // storage of materialized values: lifetime-based reuse (greedy by size) unless planOpts.reuse === false
    const ownSet = new Set(plan.own.filter((id) => this.loc[id] === undefined));
    const rootOf = (id) => { while (plan.alias.has(id)) id = plan.alias.get(id).src; return id; };
    const NL = this.launches.length, first = new Map(), last = new Map();
    this.launches.forEach((L, k) => L.tensors.forEach((t) => {
      const id = typeof t === 'object' ? t.id : t;
      if (id === undefined) return;
      const r = rootOf(id);
      if (!ownSet.has(r)) return;
      if (!first.has(r)) first.set(r, k);
      last.set(r, k);
    }));
    g.outputs.forEach((o) => { const r = rootOf(o); if (ownSet.has(r)) last.set(r, NL); });
    const items = [...ownSet].map((id) => ({ id, size: align(Math.max(numel(V[id].s), 1) * 4), a: first.get(id) ?? 0, b: last.get(id) ?? NL }));
    let top = 0;
    if (this.planOpts?.reuse === false) for (const it of items) { it.off = top; top += it.size; }
    else {
      items.sort((x, y) => y.size - x.size || x.a - y.a);
      const placed = [];
      for (const it of items) {
        const conf = placed.filter((p) => !(p.b < it.a || it.b < p.a)).sort((p, q) => p.off - q.off);
        let off = 0;
        for (const p of conf) { if (off + it.size <= p.off) break; off = Math.max(off, p.off + p.size); }
        it.off = off; placed.push(it); top = Math.max(top, off + it.size);
      }
    }
    for (const it of items) this.loc[it.id] = arena + it.off;
    this.activationBytes = top;
    arena = align(arena + top);
    const resolve = (id) => {
      if (this.loc[id] !== undefined) return this.loc[id];
      const a = plan.alias.get(id);
      if (!a) throw new Error('value without storage: ' + V[id].n);
      return (this.loc[id] = resolve(a.src) + 4 * a.base);
    };
    for (const id of plan.alias.keys()) resolve(id);
    this.stored = new Set([...plan.own, ...plan.alias.keys()]);
    this.weightBytes = wbytes;
    this.arenaBytes = arena;
    const tPlan = performance.now() - t1;
    this.wbuf = dev.createBuffer({ size: wbytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
    const wmap = new Uint8Array(this.wbuf.getMappedRange());
    if (typeof weights === 'function') await weights(wmap);
    else wmap.set(weights instanceof Uint8Array ? weights : new Uint8Array(weights));
    this.mem = dev.createBuffer({ size: arena, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
    const amap = new Uint8Array(this.mem.getMappedRange());
    for (const i of consts) { const o = V[i].c.o, n = numel(V[i].s) * 4; amap.set(wmap.subarray(o, o + n), this.loc[i]); }
    this.mem.unmap();
    this.wbuf.unmap();
    onStage?.('upload', performance.now() - t0);
    // params: tensor word offsets go to words TBASE..
    const t3 = performance.now();
    const N = this.launches.length;
    const pdata = new Uint8Array(N * SLOT);
    this.launches.forEach((L, k) => {
      const u = L.params.u;
      if (L.tensors.length > SLOT / 4 - TBASE) throw new Error('too many tensors');
      L.tensors.forEach((t, j) => {
        const byteOff = typeof t !== 'object' ? this.loc[t] : t.scaleOf !== undefined ? V[t.scaleOf].c.so
          : this.loc[t.id] + 4 * (t.base || 0);
        if (byteOff === undefined) throw new Error('no location for tensor of ' + L.node.name);
        u[TBASE + j] = byteOff / 4;
      });
      pdata.set(new Uint8Array(L.params.buf), k * SLOT);
    });
    this.pbuf = dev.createBuffer({ size: N * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(this.pbuf, 0, pdata);
    onStage?.('plan', tPlan + performance.now() - t3);
    // pipelines (deduplicated by source), compiled in parallel
    const t2 = performance.now();
    this.bgl = dev.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: SLOT } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
    ] });
    const layout = dev.createPipelineLayout({ bindGroupLayouts: [this.bgl] });
    const uniq = new Map();
    for (const L of this.launches) if (!uniq.has(L.code)) uniq.set(L.code, null);
    dev.pushErrorScope('validation');
    await Promise.all([...uniq.keys()].map(async (code) => {
      const module = dev.createShaderModule({ code });
      try {
        uniq.set(code, await dev.createComputePipelineAsync({ layout, compute: { module, entryPoint: 'main' } }));
      } catch (e) {
        const info = await module.getCompilationInfo();
        throw new Error('pipeline failed: ' + e.message + '\n' + info.messages.map((m) => m.lineNum + ': ' + m.message).join('\n') + '\n' + code);
      }
    }));
    this.numPipelines = uniq.size;
    this.launches.forEach((L) => { L.pipe = uniq.get(L.code); });
    this.bg = dev.createBindGroup({ layout: this.bgl, entries: [
      { binding: 0, resource: { buffer: this.pbuf, offset: 0, size: SLOT } },
      { binding: 1, resource: { buffer: this.mem } },
      { binding: 2, resource: { buffer: this.wbuf } },
      { binding: 3, resource: { buffer: this.wbuf } },
      { binding: 4, resource: { buffer: this.wbuf } },
    ] });
    const err = await dev.popErrorScope();
    if (err) throw new Error('validation: ' + err.message);
    onStage?.('pipelines', performance.now() - t2);
    // io
    this.inputIds = Object.fromEntries(g.inputs.map((i) => [V[i].n, i]));
    let ro = 0;
    this.readLayout = g.outputs.map((i) => { const o = { id: i, off: ro, bytes: numel(V[i].s) * 4 }; ro = align(ro + o.bytes); return o; });
    this.readBytes = ro;
    this.readBufs = [];
    this.timing = null;
    return this;
  }

  _readBuf() {
    return this.readBufs.pop() || this.device.createBuffer({ size: this.readBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  }

  encode(enc, from = 0, to = this.launches.length, span = false) {
    let desc;
    if (span && (from === 0 || to === this.launches.length)) {
      const tw = { querySet: this.spanQ };
      if (from === 0) tw.beginningOfPassWriteIndex = 0;
      if (to === this.launches.length) tw.endOfPassWriteIndex = 1;
      desc = { timestampWrites: tw };
    }
    const pass = enc.beginComputePass(desc);
    let last = null;
    const L_ = this.launches, bg = this.bg, off = [0];
    for (let k = from; k < to; k++) {
      const L = L_[k];
      if (L.pipe !== last) { pass.setPipeline(L.pipe); last = L.pipe; }
      off[0] = k * SLOT;
      pass.setBindGroup(0, bg, off);
      pass.dispatchWorkgroups(L.wg[0], L.wg[1], L.wg[2]);
    }
    pass.end();
  }

  writeInputs(inputs) {
    for (const [name, data] of Object.entries(inputs)) {
      const id = this.inputIds[name];
      if (id === undefined) throw new Error('unknown input ' + name);
      if (data.length !== numel(this.V[id].s)) throw new Error(`input ${name}: ${data.length} != ${numel(this.V[id].s)}`);
      this.device.queue.writeBuffer(this.mem, this.loc[id], data.buffer, data.byteOffset, data.byteLength);
    }
  }

  // inputs: { name: Float32Array | Int32Array }. Returns { name: Float32Array | Int32Array } (copies).
  // chunks > 1 submits the launches in several command buffers as they are encoded, so the GPU starts while the CPU
  // is still encoding. span = GPU timestamps around the whole graph (this.gpuSpanMs after the call).
  async run(inputs, { profile = false, span = false, chunks = this.chunks || 1 } = {}) {
    const dev = this.device, V = this.V;
    const t0 = performance.now();
    this.writeInputs(inputs);
    if (span && !this.spanQ) {
      this.spanQ = dev.createQuerySet({ type: 'timestamp', count: 2 });
      this.spanB = dev.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      this.spanR = dev.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
    let enc = dev.createCommandEncoder();
    if (profile) this._encodeProfiled(enc);
    else {
      const n = this.launches.length, per = Math.ceil(n / chunks);
      for (let s = 0; s < n; s += per) {
        this.encode(enc, s, Math.min(n, s + per), span);
        if (s + per < n) { dev.queue.submit([enc.finish()]); enc = dev.createCommandEncoder(); }
      }
    }
    const rb = this._readBuf();
    for (const o of this.readLayout) enc.copyBufferToBuffer(this.mem, this.loc[o.id], rb, o.off, o.bytes);
    if (span) { enc.resolveQuerySet(this.spanQ, 0, 2, this.spanB, 0); enc.copyBufferToBuffer(this.spanB, 0, this.spanR, 0, 16); }
    const t1 = performance.now();
    dev.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const t2 = performance.now();
    this.cpuMs = { encode: t1 - t0, wait: t2 - t1 };
    if (span) {
      await this.spanR.mapAsync(GPUMapMode.READ);
      const t = new BigInt64Array(this.spanR.getMappedRange().slice(0));
      this.spanR.unmap();
      this.gpuSpanMs = Number(t[1] - t[0]) / 1e6;
    }
    const m = rb.getMappedRange();
    const out = {};
    for (const o of this.readLayout) {
      const v = V[o.id];
      out[v.n] = v.t === 'f32' ? new Float32Array(m.slice(o.off, o.off + o.bytes)) : new Int32Array(m.slice(o.off, o.off + o.bytes));
    }
    rb.unmap();
    this.readBufs.push(rb);
    if (profile) await this._readProfile();
    return out;
  }

  // ---------------------------------------------------------------- per-launch GPU timing (one pass per launch)
  _encodeProfiled(enc) {
    const n = this.launches.length;
    if (!this.qset) {
      this.qset = this.device.createQuerySet({ type: 'timestamp', count: 2 * n });
      this.qbuf = this.device.createBuffer({ size: 16 * n, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      this.qread = this.device.createBuffer({ size: 16 * n, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
    this.launches.forEach((L, k) => {
      const pass = enc.beginComputePass({ timestampWrites: { querySet: this.qset, beginningOfPassWriteIndex: 2 * k, endOfPassWriteIndex: 2 * k + 1 } });
      pass.setPipeline(L.pipe); pass.setBindGroup(0, this.bg, [k * SLOT]); pass.dispatchWorkgroups(L.wg[0], L.wg[1], L.wg[2]);
      pass.end();
    });
    enc.resolveQuerySet(this.qset, 0, 2 * n, this.qbuf, 0);
    enc.copyBufferToBuffer(this.qbuf, 0, this.qread, 0, 16 * n);
  }

  async _readProfile() {
    await this.qread.mapAsync(GPUMapMode.READ);
    const t = new BigInt64Array(this.qread.getMappedRange().slice(0));
    this.qread.unmap();
    const per = this.launches.map((L, k) => Number(t[2 * k + 1] - t[2 * k]) / 1e6);
    this.timing = { per, span: Number(t[2 * this.launches.length - 1] - t[0]) / 1e6 };
  }

  // read every arena tensor (debug): returns Map(valueId -> typed array)
  async readAll() {
    const dev = this.device;
    const rb = dev.createBuffer({ size: this.arenaBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = dev.createCommandEncoder();
    enc.copyBufferToBuffer(this.mem, 0, rb, 0, this.arenaBytes);
    dev.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const m = rb.getMappedRange();
    const res = new Map();
    this.V.forEach((v, i) => {
      const l = this.loc[i];
      if (l === undefined || (v.c && v.c.kn)) return;
      const o = l, n = numel(v.s);
      res.set(i, v.t === 'f32' ? new Float32Array(m.slice(o, o + n * 4)) : new Int32Array(m.slice(o, o + n * 4)));
    });
    rb.unmap(); rb.destroy();
    return res;
  }

  destroy() { this.mem?.destroy(); this.wbuf?.destroy(); this.pbuf?.destroy(); this.readBufs.forEach((b) => b.destroy()); }
}
