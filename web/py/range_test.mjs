import { startServer } from '../serve.mjs';
const srv = await startServer(0);
const port = srv.address().port;
const r = await fetch(`http://127.0.0.1:${port}/model/soma_f32.bin`, { headers: { Range: 'bytes=754974720-756886015' } });
const b = await r.arrayBuffer();
console.log(r.status, r.headers.get('content-range'), r.headers.get('content-length'), b.byteLength);
const h = await fetch(`http://127.0.0.1:${port}/model/soma_f32.bin`, { method: 'HEAD' });
console.log('HEAD', h.status, h.headers.get('content-length'));
srv.close();
