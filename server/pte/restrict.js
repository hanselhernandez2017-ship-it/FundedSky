'use strict';
// The trading engine's own restrictions per market (QA Dec 28 2026): CLOSE_ONLY / FLATTEN / HALT on one instrument, or on every
// instrument (instrumentId empty, kept under '*'), set by us (PLATFORM) or by the engine's operator. They apply to every account on
// the engine, so they are shown as the market's status (server/pte/market.js quote / market rows / stream) and our order checks word
// a refusal per market (server/pte/tradeapi.js), instead of "this account is paused".
//
// Source: GET /v1/trading (platform token, 'bulk' priority), read at most every refreshMs while something asks (statusOf kicks a
// read in the background when the last one is older) and at once after a general TRADING_MODE_SET item (server/pte/ingest.js
// handleZero -> note()). While the engine has not answered yet or does not answer, the restrictions the webhooks stored are used
// (kv pte.trading: { '<engine instrument id>' | '*': { mode, byOperator, reason, at } }, written by ingest). A good engine read
// always replaces what the webhooks said (a missed OPEN never leaves a market restricted for good).
//
//   statusOf(pteId)  sync: 'open' | 'close_only' | 'halted' (the stricter of that instrument's and the all-markets restriction)
//   info(pteId)      sync: { mode, scope: 'market' | 'all', setBy: 'OPERATOR' | 'PLATFORM' | null, reason } of the strictest one, or null
//   refresh(force)   read the engine now (true), when the last read is older than force ms (a number), or than refreshMs; never throws
//   note(key, v)     a TRADING_MODE_SET item (key: engine instrument id or '*'; v.mode) applied to memory at once, then a re-read
//   events           'change' after the map changed (market.js tells its watchers)

const EventEmitter = require('events');
const ids = require('./ids');

const RANK = ['OPEN', 'CLOSE_ONLY', 'FLATTEN', 'HALT'];
const rank = (m) => Math.max(0, RANK.indexOf(String(m || '').toUpperCase().replace(/^TRADING_/, '')));
const statusOfMode = (m) => { const r = rank(m); return r >= 3 ? 'halted' : r >= 1 ? 'close_only' : 'open'; };

function defaults() {
  return {
    client: () => require('./client'),
    db: () => require('../db'),
    refreshMs: 30000, failMs: 10000, log: (s) => console.error(s)
  };
}

function create(deps) {
  const o = Object.assign(defaults(), deps || {});
  const events = new EventEmitter(); events.setMaxListeners(0);
  // key ('*' or an engine instrument id) -> [{ mode, setBy, reason }]; source: 'engine' | 'kv' | null
  let map = new Map(); let source = null; let at = 0; let tryAt = 0; let p = null; let logged = 0;

  const sig = (m) => JSON.stringify([...m.entries()].sort());
  function set(next, src) {
    const changed = sig(next) !== sig(map); map = next; source = src;
    if (changed) { try { events.emit('change'); } catch (e) { /* a listener failed */ } }
  }
  // GET /v1/trading: a list of { mode, instrumentId, setBy, allPlatforms, reason, tsUs } (or one under restrictions / controls / items)
  function fromEngine(data) {
    const L = Array.isArray(data) ? data : data && typeof data === 'object' ? data.restrictions || data.controls || data.items || [] : [];
    const next = new Map();
    for (const c of Array.isArray(L) ? L : []) {
      if (!c || typeof c !== 'object' || !(rank(c.mode) > 0)) continue;
      const k = typeof c.instrumentId === 'string' && c.instrumentId ? c.instrumentId.slice(0, 64) : '*';
      const v = { mode: RANK[rank(c.mode)], setBy: c.setBy === 'OPERATOR' ? 'OPERATOR' : c.setBy === 'PLATFORM' ? 'PLATFORM' : null, reason: typeof c.reason === 'string' ? c.reason.slice(0, 300) : null };
      next.set(k, (next.get(k) || []).concat([v]));
    }
    return next;
  }
  // kv pte.trading (ingest handleZero): one entry per key, OPEN = lifted
  function fromKv(v) {
    const next = new Map();
    for (const [k, x] of Object.entries(v && typeof v === 'object' ? v : {})) {
      if (!x || typeof x !== 'object' || !(rank(x.mode) > 0)) continue;
      next.set(String(k).slice(0, 64), [{ mode: RANK[rank(x.mode)], setBy: x.byOperator ? 'OPERATOR' : 'PLATFORM', reason: typeof x.reason === 'string' ? x.reason.slice(0, 300) : null }]);
    }
    return next;
  }
  async function read() {
    tryAt = Date.now();
    try {
      const r = await o.client().call('GET', '/v1/trading', { as: { role: 'platform', subject: ids.PLATFORM }, prio: 'bulk' });
      set(fromEngine(r && r.data), 'engine'); at = Date.now(); return;
    } catch (e) {
      // not connected (no engine accounts here) is normal; anything else is logged at most every 10 minutes
      if (e && e.code !== 'NOT_CONFIGURED' && Date.now() - logged > 600000) { logged = Date.now(); o.log('[pte] trading restrictions: ' + ((e && (e.code || e.message)) || 'error')); }
    }
    // never read from the engine yet (or it stopped answering): what the webhooks stored
    if (source !== 'engine' || Date.now() - at > 10 * o.refreshMs) {
      try { const row = await o.db().one("SELECT v FROM kv WHERE k='pte.trading'"); set(fromKv(row && row.v), 'kv'); } catch (e) { /* keep what we have */ }
    }
  }
  // force: true (now), a number of ms (when the last good read is older than that), else the usual refreshMs / failMs
  function refresh(force) {
    if (p) return p;
    const due = typeof force === 'number' ? Date.now() - Math.max(at, tryAt) >= force : force || (at ? Date.now() - at >= o.refreshMs : Date.now() - tryAt >= o.failMs);
    if (!due) return Promise.resolve();
    p = read().catch(() => {}).finally(() => { p = null; });
    return p;
  }
  // the strictest restriction for an instrument: its own and the all-markets one
  function info(pteId) {
    refresh(false);
    let best = null;
    for (const [k, scope] of [[String(pteId || ''), 'market'], ['*', 'all']]) {
      if (!k) continue;
      for (const v of map.get(k) || []) if (!best || rank(v.mode) > rank(best.mode)) best = Object.assign({ scope }, v);
    }
    return best;
  }
  const statusOf = (pteId) => { const x = info(pteId); return x ? statusOfMode(x.mode) : 'open'; };
  function note(key, v) {
    const k = typeof key === 'string' && key ? key.slice(0, 64) : '*';
    const next = new Map(map); const mode = RANK[rank(v && v.mode)];
    if (mode === 'OPEN') next.delete(k); else next.set(k, [{ mode, setBy: v && v.byOperator ? 'OPERATOR' : 'PLATFORM', reason: v && typeof v.reason === 'string' ? v.reason.slice(0, 300) : null }]);
    set(next, source || 'kv');
    // the engine's own list is the truth: read it again now (several controls can be on one key), after any read already in flight
    // (it may have started before this change)
    (p || Promise.resolve()).then(() => refresh(true));
  }
  const _state = () => ({ source, at, map: Object.fromEntries(map) });
  return { statusOf, info, refresh, note, events, statusOfMode, _state };
}

module.exports = Object.assign(create(), { create });
