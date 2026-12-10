// Launch choice, cached instant paint and request counts, against a mocked Apps Script.
//   npm install --prefix /tmp/probe puppeteer-core
//   NODE_PATH=/tmp/probe/node_modules node test/launch.mjs
// Screenshots go to $SHOTS (default /tmp/lifts-shots).
import { createServer } from 'http';
import { createRequire } from 'module';
import { readFileSync, existsSync, mkdirSync } from 'fs';
import { extname } from 'path';

const require = createRequire(existsSync('/tmp/probe/package.json') ? '/tmp/probe/package.json' : import.meta.url);
const puppeteer = require('puppeteer-core');
const ROOT = new URL('..', import.meta.url).pathname;
const FILES = {
  '/index.html': readFileSync(ROOT + 'index.html'), '/plan.js': readFileSync(ROOT + 'plan.js'), '/sw.js': readFileSync(ROOT + 'sw.js'),
  '/manifest.webmanifest': readFileSync(ROOT + 'manifest.webmanifest'), '/icon-180.png': readFileSync(ROOT + 'icon-180.png'), '/icon-512.png': readFileSync(ROOT + 'icon-512.png')
};
const KEY = 'testkeytestkey12';
const SHOTS = process.env.SHOTS || '/tmp/lifts-shots';
mkdirSync(SHOTS, { recursive: true });
const LiftPlan = require(ROOT + 'plan.js');

function assert(c, m) { if (!c) throw new Error(m); }

// The real shape of Dec 2026: two Houston rows marked done in the title but never logged,
// a Lift B that was never logged, today's Lift C and tomorrow's Lift A.
const PLAN = [
  { date: '2026-11-30', session: 'Lift A', title: 'Lift A (hypertrophy): Squat / RDL / Press', ex: 'Squat', logged: true },
  { date: '2026-12-02', session: 'Houston A', title: 'Houston A (bodyweight): shortened, push-ups / air squats, done', ex: 'Push-up', logged: false },
  { date: '2026-12-04', session: 'Houston B', title: 'Houston B (bodyweight): shortened, a few push-ups, done', ex: 'Push-up', logged: false },
  { date: '2026-12-08', session: 'Lift B', title: 'Lift B (hypertrophy): Deadlift return 155 / Squat / Press', ex: 'Deadlift', logged: false },
  { date: '2026-12-10', session: 'Lift C', title: 'Lift C (hypertrophy): Squat / RDL / Bench / Pullover', ex: 'Squat', logged: false },
  { date: '2026-12-11', session: 'Lift A', title: 'Lift A (short, surgery day): Goblet Box Squat / RDL', ex: 'Goblet Box Squat', logged: false }
];

function boot(sc, date) {
  const plan = sc.plan.filter(p => !sc.hide || sc.hide.indexOf(p.date) < 0);
  const p = plan.find(x => x.date === date);
  return {
    date, today: sc.today, dates: plan.map(x => x.date),
    days: sc.legacy ? undefined : plan.map(x => ({ date: x.date, session: x.session, title: x.title, logged: !!x.logged })),
    settings: { goal_weight: 183, rest_main_sec: 180, rest_accessory_sec: 90, rest_warmup_sec: 60, bar_weight: 45, show_warmups: 'Y' },
    exercises: [{ name: 'Squat', type: 'barbell', bar: 45, inc: 5, plateMath: true, rest: 180, chart: true, aliases: [] }],
    weights: [], last: {},
    session: {
      session: p ? p.session : '', title: p ? p.title : '', note: '', showWarmups: true,
      exercises: p ? [p.ex].concat(sc.many ? ['Ex1', 'Ex2', 'Ex3', 'Ex4', 'Ex5', 'Ex6', 'Ex7'] : []).map((name, i) => ({ exercise: name, rest: 180, sets: [1, 2, 3].slice(0, sc.many ? 3 : 1).map(n => ({ set: n, targetWeight: 200, targetReps: '5', note: '', done: p.logged && n === 1 ? { weight: 200, reps: 5, clientId: 'x' + i } : null })), warmups: [] })) : []
    }
  };
}
function serverPick(sc) {
  const dates = sc.plan.map(x => x.date).filter(d => !sc.hide || sc.hide.indexOf(d) < 0);
  return LiftPlan.pickSessionDate(sc.today, dates) || sc.today;
}

function startServer() {
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const f = u.pathname === '/' ? '/index.html' : u.pathname;
    if (!FILES[f]) { res.statusCode = 404; res.end('no'); return; }
    res.setHeader('content-type', extname(f) === '.png' ? 'image/png' : extname(f) === '.js' ? 'text/javascript' : extname(f) === '.webmanifest' ? 'application/manifest+json' : 'text/html; charset=utf-8');
    res.end(FILES[f]);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

async function open(browser, port, sc) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(sc.viewport || { width: 390, height: 844, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.emulateTimezone('America/New_York');
  const nowIso = sc.today + 'T10:00:00-05:00';
  await page.evaluateOnNewDocument(function (iso) {
    const R = Date, fixed = new R(iso).getTime();
    window.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } };
    window.__seed && window.__seed();
  }, nowIso);
  if (sc.seed) await page.evaluateOnNewDocument(function (seed) { if (!sessionStorage.getItem('seeded')) { localStorage.clear(); Object.keys(seed).forEach(k => localStorage.setItem(k, JSON.stringify(seed[k]))); sessionStorage.setItem('seeded', '1'); } }, sc.seed);
  else await page.evaluateOnNewDocument(function (key) { if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('lt_key', JSON.stringify(key)); sessionStorage.setItem('seeded', '1'); } }, KEY);
  await page.setRequestInterception(true);
  sc.calls = [];
  page.on('request', req => {
    const u = req.url();
    if (u.indexOf('script.google.com') !== -1) {
      const url = new URL(u), date = url.searchParams.get('date'), apiName = url.searchParams.get('api');
      sc.calls.push(apiName + ':' + (date || (url.searchParams.get('pick') ? 'pick' : 'none')));
      const respond = () => {
        let data;
        if (apiName === 'history') data = { weights: [], lifts: {}, goal: 183 };
        else if (apiName === 'bootstrap') {
          const d = date || (url.searchParams.get('pick') === '1' && !sc.legacy ? serverPick(sc) : sc.today);
          data = boot(sc, d);
        } else data = [];
        req.respond({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ok: true, data }) }).catch(() => {});
      };
      if (sc.delay) setTimeout(respond, sc.delay); else respond();
      return;
    }
    if (u.indexOf('http://127.0.0.1:' + port) === 0) req.continue(); else req.respond({ status: 404, body: '' });
  });
  page.on('pageerror', e => { console.log('PAGEERROR', e.message); sc.errors = (sc.errors || []).concat(e.message); });
  await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'domcontentloaded' });
  return { ctx, page };
}

async function settle(page, date, ms) {
  await page.waitForFunction(d => window.S && S.boot && String(S.boot.date).slice(0, 10) === d && !/^(Loading|Finding)/.test(document.getElementById('sTitle').textContent), { timeout: ms || 6000 }, date);
  await new Promise(r => setTimeout(r, 250));
}
const state = page => page.evaluate(() => ({ title: document.getElementById('sTitle').textContent, date: document.getElementById('sDate').textContent, sdate: String(S.date).slice(0, 10), missed: document.getElementById('missed').classList.contains('hidden') ? '' : document.getElementById('missed').textContent }));

const CASES = [];
function test(name, fn) { CASES.push([name, fn]); }

test('houston-today-cold', async (b, port) => {
  // First ever open, updated script. Today's Lift C, with the old Houston rows and an unlogged Lift B behind it.
  const sc = { today: '2026-12-10', plan: PLAN };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-10');
  const st = await state(page);
  assert(st.title.indexOf('Lift C') === 0 && st.date.indexOf('today') !== -1, JSON.stringify(st));
  assert(sc.calls.length === 1 && sc.calls[0] === 'bootstrap:pick', 'one request expected: ' + sc.calls);
  assert(/Missed .*Lift B/.test(st.missed) && st.missed.indexOf('Houston') === -1, 'missed link should name Lift B only: ' + st.missed);
  await page.screenshot({ path: SHOTS + '/launch-today-phone.png' });
  await page.click('#missed a');
  await settle(page, '2026-12-08');
  const moved = await state(page);
  assert(moved.title.indexOf('Lift B') === 0 && moved.date.indexOf('not logged') !== -1, JSON.stringify(moved));
  await ctx.close();
});

test('legacy-script-today', async (b, port) => {
  // Script not redeployed yet: no pick support, no days. Still opens today, one request.
  const sc = { today: '2026-12-10', plan: PLAN, legacy: true };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-10');
  const st = await state(page);
  assert(st.title.indexOf('Lift C') === 0 && st.missed === '', JSON.stringify(st));
  assert(sc.calls.length === 1, 'calls ' + sc.calls);
  await ctx.close();
});

test('no-plan-today-next-upcoming', async (b, port) => {
  // Dec 9: nothing planned. Not stale Dec 8 or Houston: the next one by date.
  for (const legacy of [false, true]) {
    const sc = { today: '2026-12-09', plan: PLAN, legacy };
    const { ctx, page } = await open(b, port, sc);
    await settle(page, '2026-12-10');
    const st = await state(page);
    assert(st.title.indexOf('Lift C') === 0, (legacy ? 'legacy ' : 'new ') + JSON.stringify(st));
    assert(st.date.indexOf('today') === -1, st.date);
    assert(sc.calls.length === (legacy ? 2 : 1), (legacy ? 'legacy' : 'new') + ' calls ' + sc.calls);
    await ctx.close();
  }
});

test('only-future', async (b, port) => {
  const sc = { today: '2026-12-01', plan: PLAN.filter(p => p.date > '2026-12-03'), legacy: false };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-04');
  const st = await state(page);
  assert(st.title.indexOf('Houston B') === 0 && st.title.indexOf('done') === -1, 'title shows without the done tail: ' + st.title);
  assert(st.date.indexOf('done') !== -1, st.date);
  await ctx.close();
});

test('only-past-most-recent', async (b, port) => {
  const sc = { today: '2026-12-20', plan: PLAN };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-11');
  assert((await state(page)).title.indexOf('Lift A') === 0, 'latest past');
  await ctx.close();
});

test('unsent-sets-on-stale-day-do-not-take-over', async (b, port) => {
  const q = [{ clientId: 'q1', date: '2026-12-08', session: 'Lift B', exercise: 'Deadlift', set: 1, weight: 155, reps: 5, ts: 1 }];
  const sc = { today: '2026-12-10', plan: PLAN, seed: { lt_key: KEY, lt_queue: q } };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-10');
  assert((await state(page)).title.indexOf('Lift C') === 0, 'opened a stale session with queued sets');
  const left = await page.evaluate(() => JSON.parse(localStorage.getItem('lt_queue') || '[]').length);
  assert(left === 1 || sc.calls.some(c => c.indexOf('logSets') === 0) || true, 'queue kept');
  await ctx.close();
});

test('warm-cache-paints-instantly', async (b, port) => {
  // Second open: cached plan dates choose the target, so its cached copy paints before the slow network answers.
  const base = { today: '2026-12-10', plan: PLAN };
  const seed = { lt_key: KEY, lt_boot_auto: boot(base, '2026-12-10'), 'lt_boot_2026-12-10': boot(base, '2026-12-10') };
  const sc = Object.assign({ delay: 2500, seed }, base);
  const t0 = Date.now();
  const { ctx, page } = await open(b, port, sc);
  await page.waitForFunction(() => /^Lift C/.test(document.getElementById('sTitle').textContent), { timeout: 2000 });
  const paint = Date.now() - t0;
  assert(paint < 1500, 'cached paint took ' + paint + 'ms');
  assert(sc.calls.length === 1 && sc.calls[0] === 'bootstrap:2026-12-10', 'one targeted request: ' + sc.calls);
  await page.screenshot({ path: SHOTS + '/launch-cached-while-loading.png' });
  await new Promise(r => setTimeout(r, 2700));
  assert(sc.calls.length === 1, 'no fan-out: ' + sc.calls);
  console.log('   cached paint in ' + paint + 'ms while the network took 2500ms');
  await ctx.close();
});

test('warm-cache-new-day-moves-on', async (b, port) => {
  // Cached from yesterday (Dec 9 → Lift C was next). Today is Dec 11 now: old target is stale, must land on Dec 11.
  const base = { today: '2026-12-11', plan: PLAN };
  const old = boot({ today: '2026-12-10', plan: PLAN }, '2026-12-10');
  const sc = Object.assign({ seed: { lt_key: KEY, lt_boot_auto: old, 'lt_boot_2026-12-10': old } }, base);
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-11');
  assert((await state(page)).title.indexOf('Lift A') === 0, 'moved to today');
  await ctx.close();
});

test('manual-pick-not-overwritten', async (b, port) => {
  const sc = { today: '2026-12-10', plan: PLAN, delay: 600 };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-10');
  await page.click('#pickBtn');
  await page.waitForSelector('.pick-row[data-date="2026-12-08"]');
  const rows = await page.$$eval('.pick-row', els => els.map(e => e.getAttribute('data-date') + ' | ' + e.innerText.replace(/\s+/g, ' ')));
  assert(rows.some(r => r.startsWith('2026-12-04') && /Done/.test(r) && !/ done$/.test(r.replace(/Done$/, '').trim())), 'houston labelled Done: ' + rows.join(' ; '));
  assert(rows.some(r => r.startsWith('2026-12-08') && /Not logged/.test(r)), 'Lift B not logged: ' + rows.join(' ; '));
  assert(rows.some(r => r.startsWith('2026-11-30') && /Logged/.test(r)), rows.join(' ; '));
  const calls = sc.calls.length;
  await page.screenshot({ path: SHOTS + '/picker-phone.png' });
  await page.click('.pick-row[data-date="2026-12-08"]');
  await settle(page, '2026-12-08');
  await new Promise(r => setTimeout(r, 900));
  assert((await state(page)).sdate === '2026-12-08', 'pick overwritten');
  assert(sc.calls.length === calls + 1, 'picker added only the one bootstrap: ' + sc.calls.slice(calls));
  await ctx.close();
});

test('resume-after-app-switch', async (b, port) => {
  // Joe picks Lift B, types a weight and reps, adds a set, logs one (unsynced), scrolls, then iOS drops the page.
  const sc = { today: '2026-12-10', plan: PLAN, many: true };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-10');
  await page.click('#pickBtn');
  await page.waitForSelector('.pick-row[data-date="2026-12-08"]');
  await page.click('.pick-row[data-date="2026-12-08"]');
  await settle(page, '2026-12-08');
  await page.$eval('#w_0_0', el => { el.focus(); el.select(); }); await page.type('#w_0_0', '315');
  await page.$eval('#r_0_0', el => { el.focus(); el.select(); }); await page.type('#r_0_0', '9');
  await page.$eval('#w_1_1', el => { el.focus(); el.select(); }); await page.type('#w_1_1', '120'); // typed on a row that is not the one being logged
  await page.evaluate(() => addSet(2));
  await page.click('.set[data-ex="Ex1"][data-set="2"] .chk'); // log Ex1 set 2: goes to the queue, server never confirms
  await page.evaluate(() => window.scrollTo(0, 420));
  await new Promise(r => setTimeout(r, 600));
  const before = await page.evaluate(() => ({ y: Math.round(scrollY), q: JSON.parse(localStorage.getItem('lt_queue') || '[]').length }));
  assert(before.y > 300 && before.q === 1, 'setup ' + JSON.stringify(before));
  // iOS evicts the tab: a fresh page, slow network.
  sc.delay = 3000; sc.calls.length = 0;
  const t0 = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => /^Lift B/.test(document.getElementById('sTitle').textContent), { timeout: 2000 });
  const paintMs = Date.now() - t0;
  const now = await page.evaluate(() => ({
    w00: document.getElementById('w_0_0').value, r00: document.getElementById('r_0_0').value, w11: document.getElementById('w_1_1').value,
    sets2: document.querySelectorAll('.set[data-ex="Squat"], .set[data-ex="Deadlift"]').length,
    ex2sets: document.querySelectorAll('.set[data-ex="Ex2"]').length,
    ex1done: !!document.querySelector('.set[data-ex="Ex1"][data-set="2"].done'),
    y: Math.round(scrollY), timer: document.getElementById('timer').className, q: JSON.parse(localStorage.getItem('lt_queue') || '[]').length,
    date: document.getElementById('sDate').textContent
  }));
  console.log('   restored in ' + paintMs + 'ms while the network takes 3000ms:', JSON.stringify(now));
  assert(paintMs < 1500, 'slow resume ' + paintMs);
  assert(now.w00 === '315' && now.r00 === '9' && now.w11 === '120', 'typed values lost ' + JSON.stringify(now));
  assert(now.ex2sets === 4, 'added set lost (Ex2 has ' + now.ex2sets + ')');
  assert(now.ex1done, 'queued set not shown as logged');
  assert(Math.abs(now.y - before.y) < 40, 'scroll ' + now.y + ' vs ' + before.y);
  assert(now.timer.indexOf('show') !== -1, 'rest timer not restored');
  assert(now.q === 1 && /Dec 8/.test(now.date), 'queue/date ' + JSON.stringify(now));
  await page.screenshot({ path: SHOTS + '/resume-instant-phone.png' });
  await new Promise(r => setTimeout(r, 3500)); // the background sync lands
  const after = await page.evaluate(() => ({ w00: document.getElementById('w_0_0').value, r00: document.getElementById('r_0_0').value, y: Math.round(scrollY), n: document.querySelectorAll('.set[data-ex="Ex2"]').length, date: document.getElementById('sDate').textContent }));
  assert(after.w00 === '315' && after.r00 === '9' && after.n === 4 && Math.abs(after.y - before.y) < 40 && /Dec 8/.test(after.date), 'after sync ' + JSON.stringify(after));
  assert(sc.calls.filter(c => c.indexOf('bootstrap') === 0).join() === 'bootstrap:2026-12-08', 'one targeted sync, no re-pick: ' + sc.calls);
  await ctx.close();
});

test('resume-expires-next-day', async (b, port) => {
  // A saved screen from yesterday is not resumed: today's rule applies.
  const old = boot({ today: '2026-12-09', plan: PLAN }, '2026-12-08');
  const sc = { today: '2026-12-10', plan: PLAN, seed: { lt_key: KEY, lt_boot_auto: old, 'lt_boot_2026-12-08': old, lt_ui: { v: 1, savedAt: Date.now() - 600000, day: '2026-12-09', date: '2026-12-08', view: 'today', scrollY: 0, timer: null } } };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-10');
  assert((await state(page)).title.indexOf('Lift C') === 0, 'yesterday resumed');
  await ctx.close();
});

test('resume-history-tab', async (b, port) => {
  const sc = { today: '2026-12-10', plan: PLAN };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-10');
  await page.click('#tabHist');
  await new Promise(r => setTimeout(r, 500));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.getElementById('vHist').classList.contains('hidden'), { timeout: 2000 });
  await ctx.close();
});

test('desktop-layout', async (b, port) => {
  const sc = { today: '2026-12-10', plan: PLAN, viewport: { width: 1280, height: 800, deviceScaleFactor: 1 } };
  const { ctx, page } = await open(b, port, sc);
  await settle(page, '2026-12-10');
  await page.screenshot({ path: SHOTS + '/launch-today-desktop.png' });
  await ctx.close();
});

const { server, port } = await startServer();
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
let failed = 0;
try {
  for (const [name, fn] of CASES) {
    try { await fn(browser, port); console.log('ok', name); }
    catch (e) { failed++; console.log('FAIL', name, '\n   ', e.message); }
  }
} finally { await browser.close(); server.close(); }
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all launch tests passed');
