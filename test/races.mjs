// Local edits survive whatever order bootstrap responses arrive in.
//   NODE_PATH=/tmp/probe/node_modules node test/races.mjs
import { createServer } from 'http';
import { createRequire } from 'module';
import { readFileSync, existsSync } from 'fs';
import { extname } from 'path';

const require = createRequire(existsSync('/tmp/probe/package.json') ? '/tmp/probe/package.json' : import.meta.url);
const puppeteer = require('puppeteer-core');
const ROOT = new URL('..', import.meta.url).pathname;
const html = readFileSync(ROOT + 'index.html');
const planJs = readFileSync(ROOT + 'plan.js', 'utf8');
const stalePlan = planJs.replace(/\s*isDoneTitle:\s*isDoneTitle,\s*stripDoneTitle:\s*stripDoneTitle,\s*pickSessionDate:\s*pickSessionDate/, '');
const sw = readFileSync(ROOT + 'sw.js');
const manifest = readFileSync(ROOT + 'manifest.webmanifest');
const KEY = 'testkeytestkey12';

function assert(c, m) { if (!c) throw new Error(m); }

const ver = html.toString().match(/src="plan\.js\?v=([^"]+)"/);
assert(ver, 'index.html loads a versioned plan.js');
assert(sw.includes('plan.js?v=' + ver[1]), 'service worker must cache ' + ver[1]);
assert(sw.includes('lifts-shell-v6'), 'shell cache must move with the page');
assert(!stalePlan.includes('pickSessionDate:'), 'stale fixture still exports pickSessionDate');
console.log('ok shell versions stay together');

function boot(opts) {
  opts = opts || {};
  const done = opts.done || null;
  return {
    date: opts.date || '2026-12-10',
    today: opts.today == null ? '2026-12-09' : opts.today,
    dates: ['2026-12-08', '2026-12-10'],
    days: [
      { date: '2026-12-08', session: 'Lift B', title: 'Lift B', logged: false },
      { date: '2026-12-10', session: 'Lift C', title: 'Lift C', logged: !!done }
    ],
    settings: { goal_weight: 183, rest_main_sec: 180, rest_accessory_sec: 90, rest_warmup_sec: 60, bar_weight: 45, show_warmups: 'Y' },
    exercises: [{ name: 'Squat', type: 'barbell', bar: 45, inc: 5, plateMath: true, rest: 180, chart: true, aliases: [] },
      { name: 'Press', type: 'barbell', bar: 45, inc: 5, plateMath: true, rest: 180, chart: true, aliases: [] }],
    weights: [], last: {},
    session: {
      session: opts.date === '2026-12-08' ? 'Lift B' : 'Lift C',
      title: opts.date === '2026-12-08' ? 'Lift B' : 'Lift C',
      note: opts.note || '', showWarmups: false,
      exercises: [
        { exercise: 'Squat', rest: 180, sets: [{ set: 1, targetWeight: 200, targetReps: '5', note: '', done: done }], warmups: [] },
        { exercise: 'Squat', rest: 180, sets: [{ set: 1, targetWeight: 100, targetReps: '8', note: '', done: opts.done2 || null }], warmups: [] }
      ]
    }
  };
}

function filesFor(stale) {
  return {
    '/index.html': html,
    '/plan.js': Buffer.from(stale ? stalePlan : planJs),
    '/sw.js': sw,
    '/manifest.webmanifest': manifest
  };
}

function startServer(stale) {
  const FILES = filesFor(stale);
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const f = u.pathname === '/' ? '/index.html' : u.pathname;
    if (!FILES[f]) { res.statusCode = 404; res.end('no'); return; }
    const type = extname(f) === '.js' ? 'text/javascript' : extname(f) === '.webmanifest' ? 'application/manifest+json' : 'text/html; charset=utf-8';
    res.setHeader('content-type', type);
    res.end(FILES[f]);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

async function open(browser, port, sc) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  sc.errors = errors;
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.emulateTimezone('America/New_York');
  await page.evaluateOnNewDocument(iso => {
    const R = Date, fixed = new R(iso).getTime();
    window.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } };
  }, '2026-12-10T10:00:00-05:00');
  const seed = sc.seed || { lt_key: KEY };
  await page.evaluateOnNewDocument(s => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.clear();
      Object.keys(s).forEach(k => localStorage.setItem(k, JSON.stringify(s[k])));
      sessionStorage.setItem('seeded', '1');
    }
  }, seed);
  sc.posts = [];
  sc.held = [];
  await page.setRequestInterception(true);
  page.on('request', req => {
    const u = req.url();
    if (u.indexOf('script.google.com') !== -1) {
      if (req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        sc.posts.push(body);
        const ids = body.api === 'logSets' ? (body.items || []).map(i => i.clientId) : [];
        req.respond({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ok: true, data: ids }) }).catch(() => {});
        return;
      }
      const url = new URL(u);
      const date = url.searchParams.get('date');
      const item = { req, date, api: url.searchParams.get('api') };
      if (sc.hold) { sc.held.push(item); return; }
      const data = (sc.reply && sc.reply(item)) || boot({ date: date || '2026-12-10' });
      req.respond({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ok: true, data }) }).catch(() => {});
      return;
    }
    if (u.indexOf('http://127.0.0.1:' + port) === 0) req.continue();
    else req.respond({ status: 404, body: '' });
  });
  await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'domcontentloaded' });
  return { ctx, page };
}

function release(item, data) {
  return item.req.respond({
    status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ ok: true, data })
  });
}

const cached = boot({ note: '' });
const seed = { lt_key: KEY, lt_boot_auto: cached, 'lt_boot_2026-12-10': cached, 'lt_boot_2026-12-08': boot({ date: '2026-12-08' }) };

async function paint(page) {
  await page.waitForFunction(() => document.getElementById('sTitle').textContent.indexOf('Lift C') === 0, { timeout: 6000 });
}

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const server = await startServer(false);
const port = server.address().port;
let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('ok', name); }
  catch (e) { failed++; console.log('FAIL', name, '\n   ', e.message); }
}

try {
  await test('confirmed set survives a late bootstrap', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => logSet(0, '0'));
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('lt_queue') || '[]').length === 0);
    const id = sc.posts[0].items[0].clientId;
    assert(sc.held.length === 1, 'held ' + sc.held.length);
    await release(sc.held[0], boot({ note: 'LATE' }));
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'LATE');
    const after = await page.evaluate(() => {
      const x = S.boot.session.exercises[0].sets[0];
      return { done: !!(x.done && x.done.clientId), cls: document.querySelector('.set[data-gi="0"]').className };
    });
    assert(after.done && after.cls.indexOf('done') !== -1, JSON.stringify(after) + ' id ' + id);
    assert(!sc.errors.length, sc.errors.join(' | '));
    await ctx.close();
  });

  await test('deferred refresh keeps a confirmed set, undo and edit', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => { UI.down = true; });
    assert(sc.held.length === 1, 'launch request was not held');
    await page.evaluate(() => logSet(0, '0'));
    await release(sc.held[0], boot({ note: 'HELD' }));
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('lt_queue') || '[]').length === 0, { timeout: 4000 });
    await page.evaluate(() => {
      document.getElementById('w_1_0').value = '333';
      document.getElementById('w_1_0').dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.evaluate(() => { window.confirm = function () { return true; }; logSet(0, '0'); });
    await page.waitForFunction(() => !S.boot.session.exercises[0].sets[0].done);
    await page.evaluate(() => { UI.down = false; flushPending(); });
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'HELD');
    const after = await page.evaluate(() => ({
      done: S.boot.session.exercises[0].sets[0].done,
      w: document.getElementById('w_1_0').value,
      note: document.getElementById('sNote').textContent
    }));
    assert(after.done == null && after.w === '333' && after.note === 'HELD', JSON.stringify(after));
    await ctx.close();
  });

  await test('older bootstrap does not overwrite a newer one', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => chooseWorkout('2026-12-10'));
    for (let i = 0; i < 40 && sc.held.length < 2; i++) await new Promise(r => setTimeout(r, 50));
    assert(sc.held.length === 2, 'expected launch and manual, held ' + sc.held.length);
    await release(sc.held[1], boot({ note: 'NEWER' }));
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'NEWER');
    await release(sc.held[0], boot({ note: 'OLDER', done: { clientId: 'old', weight: 50, reps: 1 } }));
    await new Promise(r => setTimeout(r, 400));
    const after = await page.evaluate(() => ({
      note: document.getElementById('sNote').textContent,
      done: S.boot.session.exercises[0].sets[0].done,
      pending: UI.pending
    }));
    assert(after.note === 'NEWER' && !after.done && !after.pending, JSON.stringify(after));
    await ctx.close();
  });

  await test('late sync keeps drafts in storage and across a workout switch', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => {
      const el = document.getElementById('w_0_0');
      el.value = '315';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      window.dispatchEvent(new Event('pagehide'));
    });
    await page.evaluate(() => chooseWorkout('2026-12-08'));
    for (let i = 0; i < 20 && sc.held.length < 2; i++) await new Promise(r => setTimeout(r, 50));
    assert(sc.held.length === 2, 'held ' + sc.held.length + ' ' + sc.held.map(h => h.date).join(','));
    const dec8 = sc.held.filter(h => h.date === '2026-12-08')[0];
    const dec10 = sc.held.filter(h => h.date !== '2026-12-08')[0];
    await release(dec8, boot({ date: '2026-12-08', note: 'B' }));
    await page.waitForFunction(() => document.getElementById('sTitle').textContent.indexOf('Lift B') === 0);
    await release(dec10, boot({ note: 'RAW' }));
    await new Promise(r => setTimeout(r, 300));
    await page.evaluate(() => chooseWorkout('2026-12-10'));
    await page.waitForFunction(() => document.getElementById('sTitle').textContent.indexOf('Lift C') === 0);
    const after = await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('lt_boot_2026-12-10'));
      return { w: document.getElementById('w_0_0').value, stored: stored.session.exercises[0].sets[0]._w };
    });
    assert(after.w === '315' && String(after.stored) === '315', JSON.stringify(after));
    await ctx.close();
  });

  await test('keydown schedules a deferred refresh; weight field does not block', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.focus('#w_0_0');
    await page.keyboard.press('ArrowRight');
    await page.evaluate(() => document.getElementById('w_0_0').blur());
    await release(sc.held[0], boot({ note: 'AFTER-KEY' }));
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'AFTER-KEY', { timeout: 3000 });
    await ctx.close();

    const sc2 = { hold: true, seed };
    const opened = await open(browser, port, sc2);
    await paint(opened.page);
    await opened.page.focus('#wIn');
    await release(sc2.held[0], boot({ note: 'WHILE-WEIGHT' }));
    await opened.page.waitForFunction(() => document.getElementById('sNote').textContent === 'WHILE-WEIGHT', { timeout: 1500 });
    const focused = await opened.page.evaluate(() => document.activeElement && document.activeElement.id);
    assert(focused === 'wIn', 'weight field lost focus ' + focused);
    await opened.ctx.close();
  });

  await test('body weight uses the real local today', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => { document.getElementById('wIn').value = '181'; saveWeight(); });
    await page.waitForFunction(() => (window.__posts || 0) === 0).catch(() => {});
    for (let i = 0; i < 20 && !sc.posts.length; i++) await new Promise(r => setTimeout(r, 50));
    assert(sc.posts.length === 1 && sc.posts[0].item && sc.posts[0].item.date === '2026-12-10', JSON.stringify(sc.posts[0]));
    assert(sc.posts[0].item.date !== '2026-12-09', 'cached today was used');
    await ctx.close();
  });

  await test('queued label follows the group, not the first exercise name', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    const rows = await page.evaluate(() => {
      S.boot.session.exercises[0].sets[0].done = { clientId: 'a', weight: 200, reps: 5, pending: false };
      S.boot.session.exercises[1].sets[0].done = { clientId: 'b', weight: 100, reps: 8, pending: true };
      render();
      clearQueuedLabels();
      return Array.prototype.map.call(document.querySelectorAll('.set'), function (el) {
        return el.getAttribute('data-gi') + ':' + (el.querySelector('.tgt').innerText.indexOf('queued') !== -1);
      });
    });
    assert(rows[0] === '0:false' && rows[1] === '1:true', rows.join(' '));
    await ctx.close();
  });

  await test('newer server completion replaces a done mark the phone did not log', async () => {
    const stale = boot({ done: { clientId: 'from-server', weight: 100, reps: 5 } });
    const sc = { hold: true, seed: { lt_key: KEY, lt_boot_auto: stale, 'lt_boot_2026-12-10': stale } };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await release(sc.held[0], boot({ done: { clientId: 'from-server', weight: 180, reps: 3 }, note: 'UPDATED' }));
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'UPDATED');
    const w = await page.evaluate(() => document.getElementById('w_0_0').value);
    assert(w === '180', 'stale completion stuck at ' + w);
    await ctx.close();
  });

  await test('echoed log does not pin itself over a later server edit', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => {
      const el = document.getElementById('w_0_0');
      el.value = '210';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      logSet(0, '0');
    });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('lt_queue') || '[]').length === 0);
    const id = sc.posts[0].items[0].clientId;
    await release(sc.held[0], boot({ done: { clientId: id, weight: 210, reps: 5 }, note: 'ECHO' }));
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'ECHO');
    await page.evaluate(() => chooseWorkout('2026-12-10'));
    for (let i = 0; i < 40 && sc.held.length < 2; i++) await new Promise(r => setTimeout(r, 50));
    assert(sc.held.length === 2, 'held ' + sc.held.length);
    await release(sc.held[1], boot({ done: { clientId: 'coach', weight: 180, reps: 3 }, note: 'COACH' }));
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'COACH');
    const w = await page.evaluate(() => document.getElementById('w_0_0').value);
    assert(w === '180', 'local completion pinned ' + w);
    await ctx.close();
  });

  await test('launch uploads a queued set', async () => {
    const q = [{ clientId: 'q1', date: '2026-12-10', session: 'Lift C', exercise: 'Squat', set: 1, weight: 155, reps: 5, ts: 1 }];
    const sc = { hold: false, seed: Object.assign({}, seed, { lt_queue: q }) };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    for (let i = 0; i < 40 && !sc.posts.some(p => p.api === 'logSets'); i++) await new Promise(r => setTimeout(r, 50));
    assert(sc.posts.some(p => p.api === 'logSets' && p.items && p.items[0].clientId === 'q1'), JSON.stringify(sc.posts));
    await ctx.close();
  });

  await test('a different launch day waits until the set field is idle', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.focus('#w_0_0');
    await release(sc.held[0], boot({ date: '2026-12-08', today: '2026-12-08', note: 'MOVED' }));
    await new Promise(r => setTimeout(r, 200));
    const during = await page.evaluate(() => document.getElementById('sTitle').textContent);
    assert(during.indexOf('Lift C') === 0, 'switched while editing: ' + during);
    await page.evaluate(() => document.getElementById('w_0_0').blur());
    await page.waitForFunction(() => document.getElementById('sTitle').textContent.indexOf('Lift B') === 0, { timeout: 3000 });
    await ctx.close();
  });

  await test('a deferred day switch survives eviction', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.focus('#w_0_0');
    await release(sc.held[0], boot({ date: '2026-12-08', today: '2026-12-08', note: 'MOVED' }));
    await page.waitForFunction(() => {
      const s = JSON.parse(localStorage.getItem('lt_switch') || 'null');
      return s && s.to === '2026-12-08';
    });
    const during = await page.evaluate(() => document.getElementById('sTitle').textContent);
    assert(during.indexOf('Lift C') === 0, 'painted the switch early: ' + during);
    sc.hold = false;
    sc.reply = (item) => boot({ date: item.date || '2026-12-10', today: '2026-12-08', note: 'RESUME' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('sTitle').textContent.indexOf('Lift B') === 0, { timeout: 6000 });
    await ctx.close();
  });

  await test('undo keeps the typed weight after the server echoes the log', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => {
      const el = document.getElementById('w_0_0');
      el.value = '210';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      logSet(0, '0');
    });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('lt_queue') || '[]').length === 0);
    const id = sc.posts[0].items[0].clientId;
    await release(sc.held[0], boot({ done: { clientId: id, weight: 210, reps: 5 }, note: 'ECHO' }));
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'ECHO');
    await page.evaluate(() => { window.confirm = function () { return true; }; logSet(0, '0'); });
    const w = await page.evaluate(() => document.getElementById('w_0_0').value);
    assert(w === '210', 'undo showed ' + w);
    await ctx.close();
  });

  await test('undo after a server correction shows the corrected values', async () => {
    const sc = { hold: true, seed };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => {
      const el = document.getElementById('w_0_0');
      el.value = '210';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      logSet(0, '0');
    });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('lt_queue') || '[]').length === 0);
    const id = sc.posts[0].items[0].clientId;
    await release(sc.held[0], boot({ done: { clientId: id, weight: 210, reps: 5 }, note: 'ECHO' }));
    await page.waitForFunction(() => document.getElementById('sNote').textContent === 'ECHO');
    await page.evaluate(() => chooseWorkout('2026-12-10'));
    for (let i = 0; i < 40 && sc.held.length < 2; i++) await new Promise(r => setTimeout(r, 50));
    await release(sc.held[1], boot({ done: { clientId: 'coach', weight: 180, reps: 3 }, note: 'COACH' }));
    await page.waitForFunction(() => document.getElementById('w_0_0').value === '180');
    await page.evaluate(() => { window.confirm = function () { return true; }; logSet(0, '0'); });
    const w = await page.evaluate(() => document.getElementById('w_0_0').value);
    assert(w === '180', 'undo showed the old draft ' + w);
    await ctx.close();
  });

  await test('a manual day switch is not re-picked after eviction', async () => {
    const only10 = { lt_key: KEY, lt_boot_auto: cached, 'lt_boot_2026-12-10': cached };
    const sc = { hold: true, seed: only10 };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    await page.evaluate(() => { UI.down = true; chooseWorkout('2026-12-08'); });
    for (let i = 0; i < 40 && sc.held.length < 2; i++) await new Promise(r => setTimeout(r, 50));
    const manual = sc.held.filter(h => h.date === '2026-12-08').pop();
    assert(manual, 'no manual request ' + sc.held.map(h => h.date).join(','));
    await release(manual, boot({ date: '2026-12-08', today: '2026-12-10', note: 'PICKED' }));
    await page.waitForFunction(() => {
      const s = JSON.parse(localStorage.getItem('lt_switch') || 'null');
      return s && s.to === '2026-12-08' && s.manual === 1;
    });
    sc.hold = false;
    sc.reply = (item) => boot({ date: item.date || '2026-12-10', today: '2026-12-10', note: 'RESUME' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('sTitle').textContent.indexOf('Lift B') === 0, { timeout: 6000 });
    await ctx.close();
  });

  await test('an unused day switch does not hijack a later open', async () => {
    const frozen = new Date('2026-12-10T10:00:00-05:00').getTime();
    const sc = { hold: false, seed: Object.assign({}, seed, { lt_switch: { v: 1, day: '2026-12-10', to: '2026-12-08', savedAt: frozen } }) };
    const { ctx, page } = await open(browser, port, sc);
    await paint(page);
    const left = await page.evaluate(() => localStorage.getItem('lt_switch'));
    assert(left == null, 'stale switch kept: ' + left);
    const title = await page.evaluate(() => document.getElementById('sTitle').textContent);
    assert(title.indexOf('Lift C') === 0, title);
    await ctx.close();
  });
} finally {
  await browser.close();
  server.close();
}

const staleServer = await startServer(true);
const stalePort = staleServer.address().port;
const browser2 = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  await test('stale plan.js still launches', async () => {
    const sc = { hold: false, seed, reply: () => boot({ note: 'old-script', today: '2026-12-10' }) };
    const { ctx, page } = await open(browser2, stalePort, sc);
    await paint(page);
    const title = await page.evaluate(() => document.getElementById('sTitle').textContent);
    assert(title.indexOf('Lift C') === 0, title);
    assert(!sc.errors.length, 'page error ' + sc.errors.join(' | '));
    await ctx.close();
  });
} finally {
  await browser2.close();
  staleServer.close();
}

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all race tests passed');
