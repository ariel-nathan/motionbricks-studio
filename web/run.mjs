// Drive the installed Microsoft Edge headlessly (puppeteer-core, no browser download) with WebGPU on, open one
// page of mb/web served by serve.mjs, wait for the page to POST its JSON report to /result, save it, and stop the
// browser and server we started.
//   node run.mjs <page path+query> [out.json] [--headed] [--plain] [--shot=file.png] [--timeout=600] [--quiet]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startServer } from './serve.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const pos = args.filter((a) => !a.startsWith('--'));
const page_ = pos[0] || 'probe.html';
const outFile = pos[1] || path.join(ROOT, 'build', 'result.json');
const timeoutS = +([...flags].find((f) => f.startsWith('--timeout='))?.split('=')[1] || 900);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

let resolveResult;
const result = new Promise((r) => (resolveResult = r));
const server = await startServer(0, { onResult: (j) => resolveResult(j) });
const port = server.address().port;
const profile = path.join(ROOT, 'build', 'edge-profile');
fs.mkdirSync(profile, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: !flags.has('--headed'),
  userDataDir: profile,
  args: [
    // --plain: no WebGPU flags at all (what a visitor's browser runs)
    ...(flags.has('--plain') ? [] : ['--enable-unsafe-webgpu',
      '--enable-webgpu-developer-features', // unquantized timestamp queries + adapter info
      '--enable-dawn-features=allow_unsafe_apis']),
    '--force_high_performance_gpu',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--js-flags=--expose-gc',
    ...(flags.has('--headed') ? [] : ['--headless=new']),
  ],
  protocolTimeout: timeoutS * 1000,
});
const pid = browser.process()?.pid;
const t0 = Date.now();
let report;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  page.on('console', (m) => { if (!flags.has('--quiet')) console.log('[page]', m.text()); });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  const url = `http://127.0.0.1:${port}/${page_}`;
  console.log('open', url, 'edge pid', pid);
  await page.goto(url);
  report = await Promise.race([
    result,
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutS * 1000)),
  ]);
  report.browserVersion = await browser.version();
  const shot = [...flags].find((f) => f.startsWith('--shot='))?.split('=')[1];
  if (shot) { await new Promise((r) => setTimeout(r, 1500)); await page.screenshot({ path: shot }); console.log('screenshot', shot); }
  report.wallSeconds = (Date.now() - t0) / 1000;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(report, null, 1));
  console.log('saved', outFile);
} catch (e) {
  console.log('ERROR', e.message);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  if (pid) { try { process.kill(pid); } catch {} }
  server.close();
  server.closeAllConnections?.();
}
process.exit(process.exitCode || 0);
