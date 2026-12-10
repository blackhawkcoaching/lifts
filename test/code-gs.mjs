// Runs Code.gs in a vm against an in-memory fake of the Lift Tracker spreadsheet
// (sizes and headers match the real one) and counts sheet and Drive calls.
//   node test/code-gs.mjs            # checks the working-tree Code.gs
//   node test/code-gs.mjs old.gs     # also compares against another copy of Code.gs
import vm from 'vm';
import { readFileSync } from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const ROOT = new URL('..', import.meta.url).pathname;
const planSrc = readFileSync(ROOT + 'plan.js', 'utf8');

function assert(c, m) { if (!c) throw new Error(m); }

function fixture() {
  const tabs = {};
  const today = '2026-12-10';
  // the real Plan dates (16 of them), last one tomorrow
  const planDates = ['2026-10-28', '2026-10-30', '2026-11-02', '2026-11-06', '2026-11-16', '2026-11-18', '2026-11-20', '2026-11-23',
    '2026-11-25', '2026-11-27', '2026-11-30', '2026-12-02', '2026-12-04', '2026-12-08', '2026-12-10', '2026-12-11'];
  tabs.Plan = [['Date', 'Session', 'Order', 'Exercise', 'Set', 'TargetWeight', 'TargetReps', 'Note', 'RestSec', 'Superset']];
  planDates.forEach(d => { for (let e = 0; e < 6; e++) for (let s = 1; s <= 3; s++) tabs.Plan.push([d, 'Lift A', e + 1, 'Squat' + e, s, 100, 5, '', 120, '']); });
  tabs.Sessions = [['Date', 'Session', 'Title', 'Note']];
  planDates.forEach(d => { const h = d === '2026-12-02' || d === '2026-12-04'; tabs.Sessions.push([d, h ? 'Houston B' : 'Lift A', h ? 'Houston B (bodyweight): shortened, a few push-ups, done' : 'Lift A: Squat', '']); });
  tabs.Log = [['Timestamp', 'Date', 'Session', 'Exercise', 'Set', 'Weight', 'Reps', 'RPE', 'Notes', 'ClientId']];
  planDates.filter(d => d !== '2026-12-04').forEach(d => { for (let e = 0; e < 4; e++) for (let s = 1; s <= 5; s++) tabs.Log.push(['2026-01-01 08:00:00', new Date(d + 'T12:00:00Z'), 'Lift A', 'Squat' + e, s, 100, 5, '', '', 'c' + d + e + s]); });
  tabs.Weight = [['Date', 'Lb', 'Note'], ['2026-12-01', 190, '']];
  tabs.Exercises = [['Name', 'Type', 'BarWeight', 'Increment', 'PlateMath', 'RestSec', 'Chart', 'Aliases']];
  for (let e = 0; e < 6; e++) tabs.Exercises.push(['Squat' + e, 'barbell', 45, 5, 'Y', 180, 'Y', '']);
  tabs.Settings = [['Key', 'Value'], ['goal_weight', 183], ['bar_weight', 45]];
  return { tabs, today };
}

function load(codeSrc, fx) {
  const calls = { sheetReads: 0, drive: 0, cache: 0 };
  const store = {};
  const sheet = name => ({
    getDataRange: () => ({ getValues: () => { calls.sheetReads++; return fx.tabs[name].map(r => r.slice()); } }),
    getRange: () => ({ setValues() {} }), appendRow() {}, deleteRow() {}
  });
  const ctx = {
    console, Date, JSON, Object, Array, String, Number, Math, isFinite, isNaN, parseInt, parseFloat,
    SpreadsheetApp: { getActive: () => ({ getSheetByName: n => fx.tabs[n] ? sheet(n) : null, getSpreadsheetTimeZone: () => 'America/New_York' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => k === 'ACCESS_KEY' ? 'test-only-key' : null }) },
    CacheService: { getScriptCache: () => ({ get: k => { calls.cache++; return store[k] || null; }, put: (k, v) => { store[k] = v; } }) },
    DriveApp: { getFolderById: () => { calls.drive++; if (fx.driveErrors) { fx.driveErrors--; throw new Error('drive down'); } return { getFiles: () => ({ hasNext: () => false }) }; } },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
    Utilities: { formatDate: (d, tz, f) => { const x = new Date(d); return x.toISOString().slice(0, 10); } },
    Session: { getScriptTimeZone: () => 'America/New_York' },
    MimeType: { CSV: 'text/csv' },
    ScriptApp: {}
  };
  ctx.Utilities.formatDate = (d, tz, f) => {
    if (f === 'yyyy-MM-dd') {
      if (tz === 'UTC') return new Date(d).toISOString().slice(0, 10);
      return fx.today && d.__now ? fx.today : new Date(d).toISOString().slice(0, 10);
    }
    return '2026-12-10 08:00:00';
  };
  // "now" is the fixture's today in the sheet time zone
  const RealDate = Date;
  ctx.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fx.today + 'T15:00:00Z'])); if (!a.length) this.__now = true; } static UTC(...a) { return RealDate.UTC(...a); } static now() { return new RealDate(fx.today + 'T15:00:00Z').getTime(); } };
  vm.createContext(ctx);
  vm.runInContext(planSrc + '\nvar LiftPlan_ = LiftPlan;', ctx);
  vm.runInContext(codeSrc, ctx);
  return { ctx, calls, call: (params) => { const out = vm.runInContext('handle_(' + JSON.stringify(params) + ', null)', ctx); return JSON.parse(out.text); } };
}

const codeNew = readFileSync(ROOT + 'Code.gs', 'utf8');
function run(code, params) {
  const fx = fixture();
  const h = load(code, fx);
  const res = h.call(Object.assign({ api: 'bootstrap', k: 'test-only-key' }, params));
  return { res, calls: h.calls };
}

// 1. pick=1 returns today's session; plain call also works
let a = run(codeNew, { pick: '1' });
assert(a.res.ok, JSON.stringify(a.res));
assert(a.res.data.date === '2026-12-10', 'pick=1 date ' + a.res.data.date);
assert(Array.isArray(a.res.data.days) && a.res.data.days.length >= 10, 'days summary');
const houston = a.res.data.days.find(d => d.date === '2026-12-04');
assert(houston && houston.logged === false && /done$/.test(houston.title), 'Houston row in days: ' + JSON.stringify(houston));
let b = run(codeNew, {});
assert(b.res.data.date === '2026-12-10', 'plain call keeps today');
let c = run(codeNew, { date: '2026-12-04' });
assert(c.res.data.date === '2026-12-04', 'explicit date');
console.log('ok bootstrap pick/days', JSON.stringify(a.calls));

// 2. second bootstrap inside the throttle window skips the Drive scan
{
  const fx = fixture(); const h = load(codeNew, fx);
  h.call({ api: 'bootstrap', k: 'test-only-key', pick: '1' }); const first = h.calls.drive;
  h.call({ api: 'bootstrap', k: 'test-only-key', date: '2026-12-08' });
  assert(first === 1 && h.calls.drive === 1, 'drive scans ' + h.calls.drive);
  console.log('ok inbox scan throttled (1 Drive scan for 2 requests)');
}

// A failed Drive scan must not start the two-minute throttle.
{
  const fx = fixture(); fx.driveErrors = 1; const h = load(codeNew, fx);
  h.call({ api: 'bootstrap', k: 'test-only-key', pick: '1' });
  h.call({ api: 'bootstrap', k: 'test-only-key', pick: '1' });
  assert(h.calls.drive === 2, 'failed scan was not retried, drive ' + h.calls.drive);
  h.call({ api: 'bootstrap', k: 'test-only-key', pick: '1' });
  assert(h.calls.drive === 2, 'successful scan did not throttle, drive ' + h.calls.drive);
  console.log('ok failed inbox scan is retried');
}

// 3. optional comparison with the previous Code.gs
const oldPath = process.argv[2];
if (oldPath) {
  const codeOld = readFileSync(oldPath, 'utf8');
  const o = run(codeOld, {});
  const n = run(codeNew, { pick: '1' });
  console.log('per bootstrap request  old: sheet reads=' + o.calls.sheetReads + ' drive scans=' + o.calls.drive + '   new: sheet reads=' + n.calls.sheetReads + ' drive scans=' + n.calls.drive + ' (second request within 2 min: 0)');
  const strip = d => { const x = JSON.parse(JSON.stringify(d)); delete x.days; return x; };
  const o2 = run(codeOld, { date: '2026-12-10' }), n2 = run(codeNew, { date: '2026-12-10' });
  assert(JSON.stringify(strip(o2.res.data)) === JSON.stringify(strip(n2.res.data)), 'bootstrap payload changed beyond days');
  console.log('ok payload identical to old Code.gs apart from the new days field');
}
