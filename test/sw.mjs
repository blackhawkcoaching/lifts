// Service worker: shell is served from the cache instantly, refreshed in the background,
// and an open page is told when a newer shell arrived.
//   NODE_PATH=/tmp/probe/node_modules node test/sw.mjs
import { createServer } from 'http';
import { createRequire } from 'module';
import { readFileSync, existsSync } from 'fs';
const require = createRequire(existsSync('/tmp/probe/package.json') ? '/tmp/probe/package.json' : import.meta.url);
const puppeteer = require('puppeteer-core');
const ROOT = new URL('..', import.meta.url).pathname;
const sw = readFileSync(ROOT + 'sw.js'), manifest = readFileSync(ROOT + 'manifest.webmanifest');
const icon180 = readFileSync(ROOT + 'icon-180.png'), icon512 = readFileSync(ROOT + 'icon-512.png');
function assert(c, m) { if (!c) throw new Error(m); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

let shell = 'SHELL-V1', plan = 'PLAN-V1', delay = 0, hits = 0;
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const send = (type, body, extra) => { res.setHeader('content-type', type); Object.keys(extra || {}).forEach(k => res.setHeader(k, extra[k])); setTimeout(() => res.end(body), delay); };
  if (u.pathname === '/sw.js') return send('text/javascript', sw);
  if (u.pathname === '/plan.js') return send('text/javascript', plan, { 'cache-control': 'max-age=600' });
  if (u.pathname === '/' || u.pathname === '/index.html') { hits++; return send('text/html', shell + '<script>navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"});window.__msgs=[];navigator.serviceWorker.addEventListener("message",function(e){window.__msgs.push(e.data.type)});</script>', { 'cache-control': 'max-age=600' }); }
  if (u.pathname === '/manifest.webmanifest') return send('application/manifest+json', manifest);
  if (u.pathname === '/icon-180.png') return send('image/png', icon180);
  if (u.pathname === '/icon-512.png') return send('image/png', icon512);
  res.statusCode = 404; res.end('no');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port, base = 'http://127.0.0.1:' + port;
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage();
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await sleep(2500); // install + activate; activate navigates open windows once
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  assert(await page.evaluate(() => !!navigator.serviceWorker.controller), 'worker never took control');
  await sleep(400);
  const keys = await page.evaluate(() => caches.keys());
  assert(keys.indexOf('lifts-shell-v6') !== -1, 'cache name ' + keys);

  // 1. Offline: the saved shell opens.
  await page.setOfflineMode(true);
  const off = await page.evaluate(() => fetch('/').then(r => r.text()));
  assert(off.indexOf('SHELL-V1') === 0, 'offline shell');
  await page.setOfflineMode(false);

  // 2. A slow network (2.5 s) does not slow the shell down: served from cache.
  delay = 2500;
  const t0 = Date.now();
  const slow = await page.evaluate(() => fetch('/').then(r => r.text()));
  const took = Date.now() - t0;
  assert(slow.indexOf('SHELL-V1') === 0 && took < 800, 'cached shell took ' + took + 'ms');
  console.log('   shell from cache in ' + took + 'ms while the network took 2500ms');
  await sleep(3000);

  // 3. A deploy changes index.html and plan.js: the next request still gets the cache, then the page is told once both are fresh.
  delay = 0; shell = 'SHELL-V2'; plan = 'PLAN-V2';
  const v1 = await page.evaluate(() => fetch('/').then(r => r.text()));
  assert(v1.indexOf('SHELL-V1') === 0, 'first request after deploy is still the cached copy');
  await sleep(1200);
  const msgs = await page.evaluate(() => window.__msgs);
  assert(msgs.indexOf('shell-updated') !== -1, 'page was not told: ' + JSON.stringify(msgs));
  const v2 = await page.evaluate(() => fetch('/').then(r => r.text()));
  const p2 = await page.evaluate(() => fetch('/plan.js').then(r => r.text()));
  assert(v2.indexOf('SHELL-V2') === 0 && p2 === 'PLAN-V2', 'next open is the new shell, plan.js ' + p2);
  console.log('ok service-worker');
} finally { await browser.close(); server.close(); }
