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
// What it means on our engine (server/trade/api.js, engine.js): a market of ours that is not offered is left out of the market list,
// search and pickers, and refuses anything that adds exposure (MSG, code close_only); closing, reducing and cancelling still work, and
// its prices, fills, TP/SL, liquidation and rule checks carry on while anyone holds it (it stays in our feed). An empty engine list is
// ignored (the last good one stays); one under half the size of the list in use is taken only after 10 minutes of the same answer.
'use strict';

const KEY = 'trade.offered';
const REFRESH_MS = 5 * 60000;
const MSG = 'This market is no longer offered. You can still close your position.';
let cur = null; // { set, at, source }
let loaded = null; let refreshing = null; let tried = 0; let saidFail = false;
const SHRINK_MS = 10 * 60000;
let shrink = null; // { key, at }: a much smaller engine list waiting to be confirmed (fromEngine)
let noSave = false; // tests (_reset): never write kv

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
  if (!same && !noSave) Promise.resolve().then(() => db().q("INSERT INTO kv(k, v) VALUES($1, $2::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()", [KEY, JSON.stringify({ ids: L, at: new Date().toISOString() })])).catch(() => {});
  return true;
}
// one read of the engine's instrument list (platform token, lowest priority); quiet when the engine is not set up
async function readEngine() {
  const client = require('../pte/client'); const ids0 = require('../pte/ids');
  const r = await client.call('GET', '/v1/instruments', { as: { role: 'platform', subject: ids0.PLATFORM }, prio: 'bulk' });
  const rows = Array.isArray(r && r.data) ? r.data : [];
  const m = PI().map(rows); const out = [];
  for (const x of rows) { const id = x && m.fromPte[x.instrumentId]; if (id && PI().statusOf(x.status) !== 'DELISTED') out.push(id); }
  return out;
}
function refresh() {
  if (refreshing || Date.now() - tried < REFRESH_MS || (cur && cur.source === 'engine' && Date.now() - cur.at < REFRESH_MS)) return refreshing;
  tried = Date.now();
  refreshing = readEngine().then((L) => { fromEngine(L); saidFail = false; }, (e) => { if (!saidFail) { saidFail = true; console.log('[trade] offered markets: engine list not read (' + (e && (e.code || e.message)) + '); using the ' + now().source + ' list'); } }).finally(() => { refreshing = null; });
  return refreshing;
}
async function ensure() {
  if (!loaded) loaded = db().one('SELECT v FROM kv WHERE k=$1', [KEY]).then((r) => {
    const L = r && r.v && Array.isArray(r.v.ids) ? r.v.ids.filter((x) => typeof x === 'string') : [];
    if (L.length && !cur) cur = { set: new Set(L), at: Date.parse(r.v.at) || 0, source: 'saved' };
  }, () => { loaded = null; });
  await loaded;
  refresh();
}
// tests
function _reset(c) { noSave = true; shrink = null; cur = c ? { set: new Set(c), at: Date.now(), source: 'engine' } : null; loaded = c ? Promise.resolve() : null; tried = c ? Date.now() : 0; }

module.exports = { MSG, KEY, SHRINK_MS, ids, has, exact, status, fromEngine, ensure, refresh, _reset };
