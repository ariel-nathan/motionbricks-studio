// Serve the playground: a static server rooted at mb/ (so the page can import ../web/src and load ../web/model),
// exposing only the playground and the library + weights. No watching, no bundling.
//   node serve.mjs [port]   ->   http://127.0.0.1:<port>/playground/
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../web/serve.mjs';

export const MB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ALLOW = ['/playground/', '/web/src/', '/web/model/'];
export const servePlayground = (port = 0, opts = {}) => startServer(port, { root: MB_ROOT, allow: ALLOW, ...opts });

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = +(process.argv[2] || 8090);
  servePlayground(port).then(() => console.log(`playground: http://127.0.0.1:${port}/playground/   (pid ${process.pid}, Ctrl+C to stop)`));
}
