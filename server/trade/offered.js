// SkyX: the markets we offer = the trading engine's (PTE) current instrument list, for every account (owner, Dec 28 2026: SkyX
// lists exactly the engine's pairs, one of each). Our ids (server/pte/instruments.js map, so the engine's AAPLUSDT-PERP is our
// XYZ-AAPL-PERP).
//
//   source   'engine'  the list server/pte/market.js last read (fromEngine), or this file's own read every REFRESH_MS
//            'saved'   the last engine list, kept in kv trade.offered, when the engine has not answered since start-up
//            'table'   the reviewed market table (server/pte/classes.js) when no engine list was ever saved
//            Never our own feed's full list: a market the engine does not list is not offered, whatever Hyperliquid lists.
//   ids() · has(id)        sync; has() also takes an old id of a market (AAPL-PERP for XYZ-AAPL-PERP, instruments.canon)
//   exact(id)              sync; the id itself only. Every check on our own engine and feed uses this (main-dex NET-PERP is not XYZ-NET-PERP)
//   await ensure()         loads the saved list once and starts a background refresh when the list is old (never waits on the engine)
//   status()               { source, at, count } for Back Office
//   start() · stop()       server start-up (after listen) and shutdown: while the engine is connected, reads the list at once and then
//                          every REFRESH_MS, retrying a failed read after RETRY_MS, doubling up to REFRESH_MS
// Logos (server/pte/logos.js): the same read fills the market logo map (no second engine call). The map (our id and ?v hash, never
// an address or image) is kept in kv trade.logos, so logos are listed right after a restart, before the engine has answered.
// What it means on our engine (server/trade/api.js, engine.js): a market of ours that is not offered is left out of the market list,
// search and pickers, and refuses anything that adds exposure (MSG, code close_only); closing, reducing and cancelling still work, and
// its prices, fills, TP/SL, liquidation and rule checks carry on while anyone holds it (it stays in our feed). An empty engine list is
// ignored (the last good one stays); one under half the size of the list in use is taken only after 10 minutes of the same answer.
'use strict';

const KEY = 'trade.offered';
const LOGO_KEY = 'trade.logos';
const REFRESH_MS = 5 * 60000;
const RETRY_MS = 5000;
const MSG = 'This market is no longer offered. You can still close your position.';
let cur = null; // { set, at, source }
let loaded = null; let refreshing = null; let tried = 0; let saidFail = false;
const SHRINK_MS = 10 * 60000;
let shrink = null; // { key, at }: a much smaller engine list waiting to be confirmed (fromEngine)
let noSave = false; // tests (_reset): never write kv
let timer = null; let running = false; let retry = RETRY_MS; let savedLogos = '';

const PI = () => require('../pte/instruments');
const table = () => ({ set: new Set(require('../pte/classes').ids()), at: 0, source: 'table' });
const now = () => cur || table();
function ids() { return now().set; }
function has(id) { if (typeof id !== 'string' || !id) return false; const s = ids(); if (s.has(id)) return true; const c = PI().canon(id); return c !== id && s.has(c); }
// exact: only the id itself (our engine's checks: a Hyperliquid main-dex coin named like an engine stock base, NET-PERP or GOLD-PERP,
// is not the engine's XYZ-NET-PERP and must not count as offered)
function exact(id) { return typeof id === 'string' && !!id && ids().has(id); }
function status() { const c = now(); return { source: c.source, at: c.at || null, count: c.set.size }; }

function db() { return require('../db'); }
const logos = () => require('../pte/logos');
const put = (key, v) => db().q("INSERT INTO kv(k, v) VALUES($1, $2::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()", [key, JSON.stringify(v)]);
// the engine's current list of our ids; saved when it changed
function fromEngine(list) {
  const L = [...new Set((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x))].sort();
  if (!L.length) return false;
  const same = cur && cur.source !== 'table' && cur.set.size === L.length && L.every((x) => cur.set.has(x));
  // a list under half the size of the one in use (a partial answer, or the engine pointed at a test set) is taken only once the
  // engine has sent that same list for SHRINK_MS: until then the list in use stays, so traders on our engine do not lose markets
  // to one bad read
  const prev = cur && cur.source !== 'table' ? cur.set.size : 0;
  if (!same && prev && L.length < prev / 2) {
    const key = L.join(',');
    if (!shrink || shrink.key !== key) { shrink = { key, at: Date.now() }; console.log('[trade] offered markets: the engine listed ' + L.length + ' markets (was ' + prev + '); kept the current list until it lists the same for ' + SHRINK_MS / 60000 + ' minutes'); return false; }
    if (Date.now() - shrink.at < SHRINK_MS) return false;
    console.log('[trade] offered markets: taking the engine\'s smaller list (' + L.length + ' markets, was ' + prev + ')');
  }
  shrink = null;
  cur = { set: new Set(L), at: Date.now(), source: 'engine' };
  if (!same && !noSave) Promise.resolve().then(() => put(KEY, { ids: L, at: new Date().toISOString() })).catch(() => {});
  return true;
}
// one read of the engine's instrument list (platform token, lowest priority): our ids, and [our id, instrument] for the logo map
async function readEngine() {
  const client = require('../pte/client'); const ids0 = require('../pte/ids');
  const r = await client.call('GET', '/v1/instruments', { as: { role: 'platform', subject: ids0.PLATFORM }, prio: 'bulk' });
  const rows = Array.isArray(r && r.data) ? r.data : [];
  const m = PI().map(rows); const list = []; const pairs = [];
  for (const x of rows) { const id = x && m.fromPte[x.instrumentId]; if (id && PI().statusOf(x.status) !== 'DELISTED') { list.push(id); pairs.push([id, x]); } }
  return { list, pairs };
}
const fresh = () => !!cur && cur.source === 'engine' && Date.now() - cur.at < REFRESH_MS;
// resolves true when the engine listed markets. A list held back as too small (fromEngine) does not replace the logos either.
// now_: the start-up loop's retry, which has its own backoff and skips the once-per-REFRESH_MS gate that requests go through
function refresh(now_) {
  if (refreshing || fresh() || (!now_ && Date.now() - tried < REFRESH_MS)) return refreshing;
  tried = Date.now();
  refreshing = readEngine().then((r) => { if (fromEngine(r.list)) logos().setList(r.pairs); saidFail = false; return r.list.length > 0; }, (e) => { if (!saidFail) { saidFail = true; console.log('[trade] offered markets: engine list not read (' + (e && (e.code || e.message)) + '); using the ' + now().source + ' list'); } return false; }).finally(() => { refreshing = null; });
  return refreshing;
}
// waits for a read in flight, at most ms (the logo route, for a logo restored from kv whose address is not known yet)
function reading(ms) {
  if (!refreshing) return Promise.resolve();
  return Promise.race([refreshing, new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); })]);
}
// the engine integration is set up (whether or not it answers)
const connected = async () => !!(await require('../pte/client').engineHost());
async function loadLogos() {
  if (!(await connected())) return;
  const r = await db().one('SELECT v FROM kv WHERE k=$1', [LOGO_KEY]);
  const m = r && r.v && r.v.logos;
  if (m) { savedLogos = JSON.stringify(m); logos().restore(m); }
}
function saveLogos(map) {
  const s = JSON.stringify(map); if (s === savedLogos) return;
  savedLogos = s;
  Promise.resolve().then(() => put(LOGO_KEY, { logos: map, at: new Date().toISOString() })).catch(() => { savedLogos = ''; });
}
async function load() {
  if (!loaded) loaded = db().one('SELECT v FROM kv WHERE k=$1', [KEY]).then(async (r) => {
    const L = r && r.v && Array.isArray(r.v.ids) ? r.v.ids.filter((x) => typeof x === 'string') : [];
    if (L.length && !cur) cur = { set: new Set(L), at: Date.parse(r.v.at) || 0, source: 'saved' };
    await loadLogos().catch((e) => console.error('[trade] saved logos not read: ' + e.message));
  }).catch(() => { loaded = null; });
  await loaded;
}
async function ensure() { await load(); refresh(); }

async function step() {
  let wait = null;
  try {
    await load();
    if (await connected()) {
      if (fresh() || (await refresh(true))) wait = cur && cur.source === 'engine' ? Math.max(1000, cur.at + REFRESH_MS + 50 - Date.now()) : REFRESH_MS;
    }
  } catch (e) { console.error('[trade] offered markets: ' + e.message); }
  if (!running) return;
  if (wait === null) { wait = retry; retry = Math.min(REFRESH_MS, retry * 2); } else retry = RETRY_MS;
  timer = setTimeout(step, wait); if (timer.unref) timer.unref();
}
function start() {
  if (running) return;
  // every list read, this file's and server/pte/market.js's, is saved
  running = true; retry = RETRY_MS; logos().onList = saveLogos;
  step();
}
function stop() { running = false; clearTimeout(timer); timer = null; }
// tests
function _reset(c) { noSave = true; shrink = null; cur = c ? { set: new Set(c), at: Date.now(), source: 'engine' } : null; loaded = c ? Promise.resolve() : null; tried = c ? Date.now() : 0; }

module.exports = { MSG, KEY, LOGO_KEY, SHRINK_MS, ids, has, exact, status, fromEngine, ensure, refresh, reading, start, stop, _reset };
