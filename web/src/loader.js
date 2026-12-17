// Model loading for the browser: the graph JSON plus the weight blob, fetched as parallel HTTP Range chunks that are
// written straight into the GPU buffer's mapped range (peak JS memory = a few chunks, not the 360-720 MB blob), and
// kept in the Cache API so later visits load from disk without touching the network.
//
//   const { graph, weights, info } = await loadModel('model/soma_f16', { onProgress });
//   const mb = await MotionBricks.create(device, graph, weights, skeleton);   // weights = async fill(dstU8)
//
// The cache key of each chunk is `${url}?mbchunk=<etag>:<start>-<end>` (stored as a synthetic Request) tagged with the blob's
// ETag/Last-Modified/size, so a changed file is fetched again. If the server ignores Range (status 200) the whole
// response is streamed instead.

const CACHE = 'motionbricks-webgpu-v1';

async function openCache(use) {
  if (!use || typeof caches === 'undefined') return null;
  try { return await caches.open(CACHE); } catch { return null; }
}

export async function loadModel(base, { chunkMB = 16, parallel = 6, cache = true, onProgress } = {}) {
  const t0 = performance.now();
  const info = { base, fromCache: 0, fromNetwork: 0, chunks: 0 };
  const graphP = fetch(base + '.json').then((r) => { if (!r.ok) throw new Error(base + '.json: ' + r.status); return r.json(); });
  const url = new URL(base + '.bin', location.href).href;
  const head = await fetch(url, { method: 'HEAD' });
  if (!head.ok) throw new Error(url + ': ' + head.status);
  const size = +head.headers.get('content-length');
  const tag = head.headers.get('etag') || head.headers.get('last-modified') || String(size);
  const ranges = head.headers.get('accept-ranges') === 'bytes';
  const graph = await graphP;
  if (graph.weight_bytes && graph.weight_bytes !== size) throw new Error(`weight size ${size} != graph.weight_bytes ${graph.weight_bytes}`);
  info.bytes = size;
  const store = await openCache(cache);
  const chunk = chunkMB << 20;

  // fill(dst): writes the blob into dst (a Uint8Array of >= size bytes, e.g. the mapped GPU buffer)
  async function fill(dst) {
    let done = 0;
    const report = (n) => { done += n; onProgress?.(done, size); };
    if (!ranges) { // stream the whole body
      const r = await fetch(url);
      const rd = r.body.getReader();
      let off = 0;
      for (;;) { const { value, done: end } = await rd.read(); if (end) break; dst.set(value, off); off += value.length; report(value.length); }
      info.fromNetwork = size; return;
    }
    const jobs = [];
    for (let s = 0; s < size; s += chunk) jobs.push([s, Math.min(size, s + chunk)]);
    info.chunks = jobs.length;
    let next = 0;
    const puts = [];
    async function worker() {
      while (next < jobs.length) {
        const [s, e] = jobs[next++];
        const key = new Request(`${url}?mbchunk=${encodeURIComponent(tag)}:${s}-${e}`); // (the Cache API ignores #fragments)
        let buf = null;
        if (store) { const hit = await store.match(key); if (hit) { buf = await hit.arrayBuffer(); info.fromCache += buf.byteLength; } }
        if (!buf) {
          const r = await fetch(url, { headers: { Range: `bytes=${s}-${e - 1}` }, cache: 'no-store' });
          if (r.status !== 206) throw new Error('range request failed: ' + r.status);
          buf = await r.arrayBuffer();
          info.fromNetwork += buf.byteLength;
          if (store) puts.push(store.put(key, new Response(buf.slice(0), { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {}));
        }
        if (buf.byteLength !== e - s) throw new Error(`chunk ${s}-${e}: got ${buf.byteLength} bytes`);
        dst.set(new Uint8Array(buf), s);
        report(buf.byteLength);
      }
    }
    await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, worker));
    info.ms = performance.now() - t0;
    info.cached = Promise.all(puts); // resolves when the Cache API writes are done
  }
  return { graph, weights: fill, info };
}

// remove cached chunks of every model (e.g. after an update)
export async function clearModelCache() { if (typeof caches !== 'undefined') await caches.delete(CACHE); }

// a device with what the runtime uses: big storage bindings, subgroups (faster GEMM) and timestamps when available
export async function requestDevice(adapter) {
  adapter = adapter || await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU is not available');
  const want = ['subgroups', 'timestamp-query', 'shader-f16'].filter((f) => adapter.features.has(f));
  const L = adapter.limits;
  const device = await adapter.requestDevice({ requiredFeatures: want, requiredLimits: {
    maxStorageBufferBindingSize: L.maxStorageBufferBindingSize, maxBufferSize: L.maxBufferSize,
    maxStorageBuffersPerShaderStage: Math.min(8, L.maxStorageBuffersPerShaderStage),
    maxComputeWorkgroupStorageSize: L.maxComputeWorkgroupStorageSize } });
  return { adapter, device };
}
