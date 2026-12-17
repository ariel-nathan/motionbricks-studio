// Minimal static file server for mb/web: no watching, no bundling. Sends COOP/COEP (for wasm threads),
// supports HTTP Range requests, and accepts POST /result (the test pages post their JSON report there).
//   node serve.mjs [port]            serves until killed
//   import { startServer } from './serve.mjs'   used by run.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream',
  '.bin': 'application/octet-stream', '.data': 'application/octet-stream', '.css': 'text/css', '.png': 'image/png',
};

export function startServer(port = 0, { onResult, log = false, root = ROOT, allow = null } = {}) {
  const server = http.createServer((req, res) => {
    const headers = {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-cache',
    };
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/result') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, headers).end('ok');
        const body = Buffer.concat(chunks).toString('utf8');
        if (onResult) onResult(JSON.parse(body));
      });
      return;
    }
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(root, p);
    if (!file.startsWith(root) || (allow && !allow.some((a) => p.startsWith(a)))) { res.writeHead(403).end(); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, headers).end('not found'); return; }
      const type = TYPES[path.extname(file)] || 'application/octet-stream';
      const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
      if (log) console.log(req.method, p, range ? req.headers.range : '');
      if (range) {
        const start = range[1] ? +range[1] : st.size - +range[2];
        const end = range[1] && range[2] ? +range[2] : st.size - 1;
        res.writeHead(206, { ...headers, 'Content-Type': type, 'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
        fs.createReadStream(file, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', ETag: `"${st.size}-${Math.round(st.mtimeMs)}"` });
        if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
      }
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = +(process.argv[2] || 8080);
  startServer(port, { log: true }).then(() => console.log(`serving ${ROOT} on http://127.0.0.1:${port}/`));
}
