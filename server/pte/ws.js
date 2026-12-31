'use strict';
// Paper Trading Engine (PTE) stream: platform WebSocket(s) to <gateway>/v1/ws.
// Holds the account journal subscriptions (ws.follow) and shared market subscriptions (ws.market) and hands every frame to listeners.
// It never commits anything: the caller (server/pte/ingest.js) owns the cursor. On every (re)connect each account is subscribed again
// from the caller's committed cursor (opts.getCursors, else the last value given to follow()/ack()), so a dropped or refused event is
// replayed by the engine, and the caller must ignore duplicates (sequence <= its cursor).
//
// Interface (agreed in /tmp/team/pte/plan.md):
//   const s = createStream({ url, getToken, getCursors?, socketFactory?, log? })
//   s.on('event', fn)          fn(event) for each op:"event" frame (eventId, tenantId, accountId, sequence, tsUs, type, data)
//   s.on('market', fn)         fn(frame) for market and candle frames (no replay cursor: refresh from REST on 'resync')
//   s.on('resync', fn)         fn({ reason, accounts:[ids], markets:[keys] }) after a reconnect (subscriptions were sent again)
//   s.on('state', fn)          fn({ conn, state, reason }) connecting | open | closed (for Back Office health)
//   s.on('warn', fn)           fn({ conn, code, message, accountId? }) refusals and unknown errors (never contains the token)
//   s.on('capacity', fn)       fn(capacity()) when the account room crosses warnPct, critPct or runs out (see "Capacity" below)
//   s.follow(accountId, afterSeq)   subscribe (or update the cursor used at the next reconnect); false when the stream is full
//   s.ack(accountId, seq)           advance the in-memory cursor (used when getCursors is not given)
//   s.unfollow(accountId)
//   s.liveness(accountId)           'conn:generation' while the account's subscription is confirmed (the engine said subscribed on
//                                   the connection that is open now), else null. Any change of the value means events may have been
//                                   missed in between (server/pte/live.js trusts a cached account only while it stays the same)
//   s.capacity()                    { used, waiting, cap, pct, level, conns, accountConns, connCap, perConn, reserve, poolConns }
//   s.setLimits(limits)             new limits for this stream (setPoolLimits does it for every stream of a pool)
//   const off = s.market({ channel:'book'|'ticker'|'trades', instrumentId, depth? })   ref counted; off() releases one ref
//   const off = s.market({ channel:'candles', instrumentId, source:'last'|'mark', interval:'1m' })
//   s.start() / s.stop()
//
// Engine asks: GAP with an accountId drops only that subscription, so that account alone is subscribed again on the same socket;
// GAP without an account, SLOW_CONSUMER and TOKEN_EXPIRED replace the socket. Frame shapes are not in the spec yet (engine ask), so
// parsing is tolerant: {op:'event', event} or the event flattened into the frame; codes from op, code or error.code.
// Tokens: getToken({ force }) -> { token, expiresAtMs } (or a bare string). Wired to server/pte/client.js (platform subject) by the
// caller. A connection is replaced refreshLeadMs before its token expires; TOKEN_EXPIRED and that planned replacement (TOKEN_REFRESH) force a fresh token.
// Limits (engine defaults: 200 accounts, 100 market and 50 candle subscriptions per connection, 20 connections per subject):
//   limits { accounts, market, candles, connections, reserve, spreadAt, warnPct, critPct } from opts.limits, else the pool's
//   (setPoolLimits; server/pte/capacity.js sets the platform pool from Back Office or env), else LIMITS. Streams made with the same
//   opts.pool (the ingest's account stream and market.js's market stream both use the platform subject) share one connection count,
//   because the engine counts connections per subject: together they never open more than connections. Account connections stop at
//   connections - reserve, so market data always has reserve connections left (0 unless set).
//   Spreading: a new account goes to the least-filled connection under spreadAt (default half of accounts), a new connection is
//   opened while there is room, and only then are connections filled up to accounts. A reconnect then replays fewer accounts at once.
//   Handshakes: at most handshakeRps connections are opened a second per pool (the engine's WebSocket handshake budget is 20 a
//   second; start() and a mass reconnect queue behind it).
// Capacity: cap = (connections - reserve) x accounts. level 'ok' | 'warn' (used + waiting >= warnPct of cap, default 80) | 'critical'
//   (critPct, default 95) | 'full' (a follow was refused for room). A level goes up at once and down only 5 points under its line.
//   'waiting' counts accounts refused for room that were not followed since.
// Socket: the default factory is Node's built-in WebSocket (Node >= 22; the `ws` package is not a direct dependency). The engine's
// protocol pings are answered by the runtime; on top, a quiet connection gets an app-level {"op":"ping"} and is replaced when nothing
// at all arrives for two ping intervals.

const EventEmitter = require('events');

const LIMITS = Object.freeze({ accounts: 200, market: 100, candles: 50, connections: 20, reserve: 0, spreadAt: 0, warnPct: 80, critPct: 95 });
const LEVELS = ['ok', 'warn', 'critical', 'full'];
// Limits as given, each a whole number in its range (anything else keeps the earlier value). -> a new object
const RANGE = { accounts: [1, 1000], market: [1, 1000], candles: [1, 1000], connections: [1, 200], reserve: [0, 199], spreadAt: [0, 1000], warnPct: [50, 99], critPct: [51, 100] };
function cleanLimits(base, x) {
  const out = Object.assign({}, LIMITS, base || {});
  for (const [k, [lo, hi]] of Object.entries(RANGE)) {
    if (!x || x[k] === undefined || x[k] === null || x[k] === '') continue;
    const n = Number(x[k]); if (Number.isInteger(n) && n >= lo && n <= hi) out[k] = n;
  }
  if (out.reserve >= out.connections) out.reserve = out.connections - 1;
  if (out.critPct <= out.warnPct) out.critPct = Math.min(100, out.warnPct + 1);
  return out;
}
// Pools: streams that share one engine subject (and so one connection cap) and one handshake pace
const POOLS = new Map();
const pools = new EventEmitter();
pools.setMaxListeners(50);
function poolOf(name) {
  let p = POOLS.get(name);
  if (!p) { p = { name, limits: null, streams: new Set(), nextAt: 0, handshakeRps: 8 }; POOLS.set(name, p); }
  return p;
}
// every stream of the pool takes the new limits now; streams made later start with them
function setPoolLimits(name, limits) { const p = poolOf(name); p.limits = cleanLimits(p.limits, limits); for (const s of p.streams) s.setLimits(p.limits); return Object.assign({}, p.limits); }
function poolLimits(name) { const p = POOLS.get(name); return p && p.limits ? Object.assign({}, p.limits) : null; }
function poolCapacity(name) { const p = POOLS.get(name); return p ? [...p.streams].map((s) => s.capacity()) : []; }
const RECONNECT_CODES = new Set(['GAP', 'SLOW_CONSUMER', 'TOKEN_EXPIRED']);
const OPEN = 1;
let ownPools = 0;

function frameCode(f) {
  const c = (f && (f.code || (f.error && f.error.code) || ((f.op === 'error' || f.type === 'error') ? '' : (f.op || f.type)))) || '';
  return String(c).toUpperCase();
}

function marketKey(m) {
  if (!m || typeof m.instrumentId !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(m.instrumentId)) throw new Error('PTE market: instrumentId is required');
  if (m.channel === 'candles') {
    const source = m.source === 'mark' ? 'mark' : 'last';
    if (typeof m.interval !== 'string' || !/^[0-9]{1,3}[mhdwM]$/.test(m.interval)) throw new Error('PTE market: candle interval is required, like 1m');
    return { key: 'candles|' + m.instrumentId + '|' + source + '|' + m.interval, kind: 'candles', sub: { op: 'subscribeCandles', instrumentId: m.instrumentId, source, interval: m.interval }, unsub: { op: 'unsubscribeCandles', instrumentId: m.instrumentId, source, interval: m.interval } };
  }
  if (!['book', 'ticker', 'trades'].includes(m.channel)) throw new Error('PTE market: channel must be book, ticker, trades or candles');
  const sub = { op: 'subscribeMarket', channel: m.channel, instrumentId: m.instrumentId };
  if (m.channel === 'book') sub.depth = [5, 10, 20, 50].includes(Number(m.depth)) ? Number(m.depth) : 20;
  const unsub = Object.assign({}, sub, { op: 'unsubscribeMarket' });
  return { key: m.channel + '|' + m.instrumentId + (sub.depth ? '|' + sub.depth : ''), kind: 'market', sub, unsub };
}

// The stream address from a base (https://host[/prefix][/v1]) or a full stream address (client.wsUrl(): wss://host[/prefix]/v1/ws):
// the prefix is kept, so https://host/pte gives wss://host/pte/v1/ws. Query and fragment are dropped; '..' or '//' is refused.
function wsUrl(base) {
  const u = new URL(String(base || ''));
  let p = u.pathname.replace(/\/+$/, '');
  if (!/\/v1\/ws$/.test(p)) p = p.replace(/\/v1$/i, '') + '/v1/ws';
  if (/\.\.|\/\/|%2e/i.test(p)) throw new Error('PTE stream: bad gateway path');
  u.pathname = p; u.search = ''; u.hash = '';
  if (u.protocol === 'https:') u.protocol = 'wss:';
  else if (u.protocol === 'http:') u.protocol = 'ws:';
  if (u.protocol !== 'wss:' && u.protocol !== 'ws:') throw new Error('PTE stream: gateway URL must be http(s) or ws(s)');
  if (u.protocol !== 'wss:' && process.env.NODE_ENV === 'production') throw new Error('PTE stream: production needs a wss:// (https) gateway');
  return u.toString();
}

function createStream(opts) {
  const o = Object.assign({
    refreshLeadMs: 60000, authTimeoutMs: 10000, pingMs: 25000, backoffBaseMs: 500, backoffMaxMs: 30000, stableMs: 10000,
    pingFrame: { op: 'ping' }, handshakeRps: 8
  }, opts || {});
  if (typeof o.getToken !== 'function') throw new Error('PTE stream: getToken is required');
  const url = wsUrl(o.url);
  const pool = poolOf(typeof o.pool === 'string' && o.pool ? o.pool : 'own:' + (++ownPools));
  if (Number(o.handshakeRps) > 0) pool.handshakeRps = Number(o.handshakeRps);
  let lim = cleanLimits(pool.limits, o.limits);
  const factory = o.socketFactory || ((u) => new WebSocket(u));
  const log = o.log || (() => {});
  const em = new EventEmitter();
  em.setMaxListeners(50);

  const accounts = new Map(); // accountId -> { cursor, conn }
  const markets = new Map(); // key -> { refs, conn, kind, sub, unsub }
  const conns = [];
  let running = false;
  let nextId = 1;

  const emit = (name, arg) => { try { em.emit(name, arg); } catch (e) { log('pte ws listener failed: ' + (e && e.message)); } };

  function newConn() {
    const c = { id: nextId++, gen: 0, sock: null, state: 'closed', accounts: new Set(), markets: new Set(), attempt: 0, timers: {}, lastRx: 0, openedAt: 0, reason: 'start', wanted: true };
    conns.push(c);
    return c;
  }

  function clearTimers(c) { for (const k of Object.keys(c.timers)) { clearTimeout(c.timers[k]); clearInterval(c.timers[k]); } c.timers = {}; }

  function count(c, kind) { let n = 0; for (const k of c.markets) if (markets.get(k).kind === kind) n++; return n; }

  const wanted = () => conns.filter((c) => c.wanted);
  const poolConns = () => { let n = 0; for (const x of pool.streams) n += x._wanted(); return n; };
  const accountConns = () => wanted().filter((c) => c.accounts.size || !c.markets.size).length;
  const soft = () => Math.max(1, Math.min(lim.accounts, lim.spreadAt || Math.ceil(lim.accounts / 2)));
  function open() {
    const c = newConn();
    if (running) connect(c);
    return c;
  }
  function pick(kind) {
    const W = wanted(); const roomInPool = poolConns() < lim.connections;
    if (kind === 'accounts') {
      const least = (max) => W.filter((c) => !c.markets.size && c.accounts.size < max).sort((a, b) => a.accounts.size - b.accounts.size || a.id - b.id)[0];
      return least(soft()) || (roomInPool && accountConns() < lim.connections - lim.reserve ? open() : null) || least(lim.accounts) || null;
    }
    for (const c of W) if (!c.accounts.size && count(c, kind) < lim[kind]) return c;
    return roomInPool ? open() : null;
  }

  function send(c, obj) {
    if (!c.sock || c.state !== 'open' || c.sock.readyState !== OPEN) return false;
    try { c.sock.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
  }

  // the pool's handshake pace: resolves when this connection may open its socket (stop() clears the waits)
  const gateTimers = new Set();
  function gate() {
    const t = Date.now(); const gap = Math.ceil(1000 / pool.handshakeRps); const at = Math.max(t, pool.nextAt);
    pool.nextAt = at + gap;
    if (at <= t) return Promise.resolve();
    return new Promise((r) => { const h = setTimeout(() => { gateTimers.delete(h); r(); }, at - t); gateTimers.add(h); });
  }

  async function connect(c) {
    if (!running || !c.wanted || c.state === 'connecting' || c.state === 'authing' || c.state === 'open') return;
    c.state = 'connecting';
    emit('state', { conn: c.id, state: 'connecting', reason: c.reason });
    let tok;
    try {
      tok = await o.getToken({ force: c.reason === 'TOKEN_EXPIRED' || c.reason === 'TOKEN_REFRESH' || c.forceToken === true });
      c.forceToken = false;
    } catch (e) {
      c.state = 'closed';
      emit('warn', { conn: c.id, code: (e && e.code) || 'TOKEN', message: 'Could not get an engine token for the stream.' });
      return retry(c, 'token');
    }
    const token = typeof tok === 'string' ? tok : tok && tok.token;
    const exp = tok && typeof tok === 'object' ? Number(tok.expiresAtMs) || 0 : 0;
    if (!token) { c.state = 'closed'; return retry(c, 'token'); }
    if (!running || !c.wanted) { c.state = 'closed'; return; }
    await gate();
    if (!running || !c.wanted) { c.state = 'closed'; return; }
    let sock;
    try { sock = factory(url); } catch (e) { c.state = 'closed'; return retry(c, 'socket'); }
    c.sock = sock;
    c.state = 'authing';
    c.lastRx = Date.now();
    const mine = () => c.sock === sock;
    sock.onopen = () => {
      if (!mine()) return;
      try { sock.send(JSON.stringify({ op: 'auth', token })); } catch (e) { /* close follows */ }
      c.timers.auth = setTimeout(() => { if (mine() && c.state === 'authing') drop(c, 'AUTH_TIMEOUT', true); }, o.authTimeoutMs);
    };
    sock.onmessage = (ev) => { if (mine()) onFrame(c, ev && ev.data, exp); };
    sock.onerror = () => { /* the close event follows and carries the reconnect */ };
    sock.onclose = (ev) => {
      if (!mine()) return;
      const reason = c.dropReason || ('CLOSE_' + ((ev && ev.code) || 0));
      c.dropReason = null;
      c.sock = null;
      clearTimers(c);
      const was = c.state;
      c.state = 'closed';
      emit('state', { conn: c.id, state: 'closed', reason });
      if (!running || !c.wanted) return;
      c.reason = reason;
      const quick = RECONNECT_CODES.has(reason) || reason === 'TOKEN_REFRESH';
      if (was === 'open' && Date.now() - c.openedAt >= o.stableMs) c.attempt = 0;
      retry(c, reason, quick && c.attempt === 0);
    };
  }

  function retry(c, why, now) {
    if (!running || !c.wanted) return;
    const n = c.attempt++;
    const cap = Math.min(o.backoffMaxMs, o.backoffBaseMs * Math.pow(2, n));
    const delay = now ? 0 : Math.round(cap / 2 + Math.random() * cap / 2);
    log('pte ws conn ' + c.id + ' reconnect in ' + delay + ' ms (' + why + ')');
    clearTimeout(c.timers.retry);
    c.timers.retry = setTimeout(() => { delete c.timers.retry; connect(c); }, delay);
  }

  function drop(c, reason, hard) {
    if (!c.sock) return;
    c.dropReason = reason;
    try { c.sock.close(hard ? 4000 : 1000, reason.slice(0, 60)); } catch (e) { /* already closing */ }
  }

  async function onOpenAuthed(c, exp) {
    clearTimeout(c.timers.auth);
    c.state = 'open';
    c.gen++;
    c.openedAt = Date.now();
    emit('state', { conn: c.id, state: 'open', reason: c.reason });
    if (exp) {
      const wait = Math.max(1000, exp - Date.now() - o.refreshLeadMs);
      c.timers.refresh = setTimeout(() => { if (c.state === 'open') drop(c, 'TOKEN_REFRESH'); }, wait);
    }
    if (o.pingMs > 0 && o.pingFrame) {
      c.timers.ping = setInterval(() => {
        const quiet = Date.now() - c.lastRx;
        if (quiet >= 2 * o.pingMs) return drop(c, 'NO_PONG', true);
        if (quiet >= o.pingMs && !c.pinged) c.pinged = send(c, o.pingFrame);
      }, Math.max(50, Math.floor(o.pingMs / 2)));
    }
    const ids = [...c.accounts];
    let cur = {};
    if (ids.length && typeof o.getCursors === 'function') {
      try { cur = (await o.getCursors(ids)) || {}; } catch (e) { emit('warn', { conn: c.id, code: 'CURSOR', message: 'Could not read stream cursors; reconnecting.' }); return drop(c, 'CURSOR'); }
      if (c.state !== 'open') return;
    }
    for (const id of ids) {
      const a = accounts.get(id);
      if (!a) continue;
      const s = Number(cur[id]);
      if (Number.isSafeInteger(s) && s >= 0) a.cursor = s;
      a.acked = 0;
      send(c, subFrame(id, a.cursor));
    }
    const keys = [...c.markets];
    for (const k of keys) send(c, markets.get(k).sub);
    if (c.reason !== 'start') emit('resync', { conn: c.id, reason: c.reason, accounts: ids, markets: keys });
    c.reason = 'start';
  }

  // GAP on one account (the socket stays open): read the caller's committed cursor for it and subscribe again on the same socket.
  async function resubscribe(c, id) {
    const a = accounts.get(id);
    a.acked = 0;
    if (typeof o.getCursors === 'function') {
      try {
        const cur = (await o.getCursors([id])) || {};
        const s = Number(cur[id]);
        if (Number.isSafeInteger(s) && s >= 0) a.cursor = s;
      } catch (e) { return drop(c, 'CURSOR'); }
    }
    if (accounts.get(id) !== a || c.state !== 'open') return;
    send(c, subFrame(id, a.cursor));
    emit('resync', { conn: c.id, reason: 'GAP', accounts: [id], markets: [] });
  }

  function subFrame(id, cursor) {
    const f = { op: 'subscribe', accountId: id };
    if (cursor !== null && cursor !== undefined) f.afterSeq = cursor;
    return f;
  }

  function onFrame(c, raw, exp) {
    c.lastRx = Date.now();
    const pinged = c.pinged;
    c.pinged = false;
    let f;
    try { f = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')); } catch (e) { return emit('warn', { conn: c.id, code: 'BAD_FRAME', message: 'The engine sent a frame that is not JSON.' }); }
    if (!f || typeof f !== 'object') return;
    const op = String(f.op || f.type || '');
    if (op === 'event') {
      if (f.event && typeof f.event === 'object') return emit('event', f.event);
      const ev = Object.assign({}, f);
      delete ev.op;
      return emit('event', ev);
    }
    if (op === 'authenticated') return c.state === 'authing' ? onOpenAuthed(c, exp) : undefined;
    if (op === 'ping') return send(c, { op: 'pong' });
    if (op === 'subscribed' && f.accountId) { const a = accounts.get(f.accountId); if (a && a.conn === c && c.accounts.has(f.accountId)) a.acked = c.gen; return; }
    if (op === 'pong' || op === 'subscribed' || op === 'unsubscribed') return;
    const code = frameCode(f);
    if (code === 'GAP' && f.accountId && accounts.has(f.accountId) && c.accounts.has(f.accountId)) {
      emit('warn', { conn: c.id, code, accountId: f.accountId, message: 'Engine dropped one account subscription (GAP); subscribing it again from the saved cursor.' });
      return resubscribe(c, f.accountId);
    }
    if (RECONNECT_CODES.has(code)) {
      emit('warn', { conn: c.id, code, accountId: f.accountId, message: 'Engine asked the stream to reconnect (' + code + ').' });
      return drop(c, code);
    }
    // An engine that does not know {"op":"ping"} answers BAD_REQUEST; that reply still proves the connection is alive.
    if (pinged && code === 'BAD_REQUEST' && !f.accountId) return;
    if (op === 'error' || f.error) {
      const ra = accounts.get(f.accountId || (f.error && f.error.accountId));
      if (ra && ra.conn === c) ra.acked = 0;
      const msg = String((f.error && f.error.message) || f.message || '').slice(0, 300);
      emit('warn', { conn: c.id, code: code || 'ERROR', accountId: f.accountId || (f.error && f.error.accountId), message: msg || 'Engine stream error.' });
      if (c.state === 'authing') { c.forceToken = true; drop(c, code || 'AUTH_FAILED', true); }
      return;
    }
    if (f.channel || f.instrumentId || /candle|book|ticker|trade/i.test(op)) return emit('market', f);
  }

  function follow(accountId, afterSeq) {
    if (typeof accountId !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(accountId)) throw new Error('PTE follow: bad account id');
    const seq = afterSeq === undefined || afterSeq === null ? null : Number(afterSeq);
    if (seq !== null && !(Number.isSafeInteger(seq) && seq >= 0)) throw new Error('PTE follow: afterSeq must be a whole number >= 0');
    const a = accounts.get(accountId);
    if (a) { if (seq !== null && (a.cursor === null || seq > a.cursor)) a.cursor = seq; return true; }
    const c = pick('accounts');
    if (!c) {
      const fresh = !waiting.has(accountId); waiting.add(accountId);
      if (fresh) emit('warn', { code: 'LIMIT', accountId, message: 'Stream is full: ' + (lim.connections - lim.reserve) + ' connections x ' + lim.accounts + ' accounts.' });
      level(true);
      return false;
    }
    waiting.delete(accountId);
    accounts.set(accountId, { cursor: seq, conn: c, acked: 0 });
    c.accounts.add(accountId);
    send(c, subFrame(accountId, seq));
    level();
    return true;
  }

  function ack(accountId, seq) {
    const a = accounts.get(accountId);
    const s = Number(seq);
    if (a && Number.isSafeInteger(s) && s >= 0 && (a.cursor === null || s > a.cursor)) a.cursor = s;
  }

  function unfollow(accountId) {
    waiting.delete(accountId);
    const a = accounts.get(accountId);
    if (!a) return level();
    accounts.delete(accountId);
    a.conn.accounts.delete(accountId);
    send(a.conn, { op: 'unsubscribe', accountId });
    retire(a.conn);
    level();
  }

  // ---------- capacity ----------
  const waiting = new Set(); // accounts refused for room, not followed since
  let lvl = 'ok';
  function capacity() {
    const cap = Math.max(0, lim.connections - lim.reserve) * lim.accounts; const used = accounts.size; const w = waiting.size;
    const pct = cap ? Math.round(((used + w) / cap) * 1000) / 10 : 100;
    return { used, waiting: w, cap, pct, level: lvl, conns: wanted().length, accountConns: conns.filter((c) => c.wanted && c.accounts.size).length, connCap: lim.connections, perConn: lim.accounts, reserve: lim.reserve, poolConns: poolConns(), warnPct: lim.warnPct, critPct: lim.critPct };
  }
  // the level from the numbers, with 5 points of hysteresis on the way down; 'full' while any account waits for room
  function level(refused) {
    const k = capacity(); const p = k.pct; const was = LEVELS.indexOf(lvl);
    let n = waiting.size || refused ? 3 : p >= lim.critPct ? 2 : p >= lim.warnPct ? 1 : 0;
    if (n < was) { const line = [0, lim.warnPct, lim.critPct, 100][was]; if (was < 3 && p > line - 5) n = was; }
    if (n === was) return;
    lvl = LEVELS[n];
    const out = Object.assign(capacity(), { level: lvl, from: LEVELS[was] });
    emit('capacity', out);
    try { pools.emit('capacity', Object.assign({ pool: pool.name }, out)); } catch (e) { log('pte ws capacity listener failed: ' + (e && e.message)); }
  }
  function setLimits(x) { lim = cleanLimits(lim, x); level(); return Object.assign({}, lim); }
  function liveness(accountId) {
    const a = accounts.get(accountId);
    if (!a || !running || !a.acked || a.conn.state !== 'open' || a.acked !== a.conn.gen) return null;
    return a.conn.id + ':' + a.conn.gen;
  }

  function market(m) {
    const d = marketKey(m);
    let e = markets.get(d.key);
    if (e) e.refs++;
    else {
      const c = pick(d.kind);
      if (!c) { emit('warn', { code: 'LIMIT', message: 'Stream is full for ' + d.kind + ' subscriptions.' }); return () => {}; }
      e = { refs: 1, conn: c, kind: d.kind, sub: d.sub, unsub: d.unsub };
      markets.set(d.key, e);
      c.markets.add(d.key);
      send(c, d.sub);
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const x = markets.get(d.key);
      if (!x || --x.refs > 0) return;
      markets.delete(d.key);
      x.conn.markets.delete(d.key);
      send(x.conn, x.unsub);
      retire(x.conn);
    };
  }

  // Close a spare connection with nothing on it (keeps at least one so the stream stays warm).
  function retire(c) {
    if (c.accounts.size || c.markets.size || conns.filter((x) => x.wanted).length <= 1) return;
    c.wanted = false;
    clearTimers(c);
    drop(c, 'IDLE');
    if (!c.sock) c.state = 'closed';
    conns.splice(conns.indexOf(c), 1);
  }

  function start() {
    if (running) return;
    running = true;
    pool.streams.add(api);
    if (!conns.length) newConn();
    for (const c of conns) { c.attempt = 0; connect(c); }
  }

  function stop() {
    running = false;
    pool.streams.delete(api);
    for (const h of gateTimers) clearTimeout(h);
    gateTimers.clear();
    for (const c of conns) { clearTimers(c); drop(c, 'STOP'); c.state = 'closed'; }
  }

  function status() {
    return conns.map((c) => ({ conn: c.id, state: c.state, accounts: c.accounts.size, market: count(c, 'market'), candles: count(c, 'candles'), attempt: c.attempt }));
  }

  const api = { on: em.on.bind(em), off: em.off.bind(em), once: em.once.bind(em), follow, ack, unfollow, market, start, stop, status, capacity, setLimits, liveness, limits: () => Object.assign({}, lim),
    cursor: (id) => (accounts.has(id) ? accounts.get(id).cursor : undefined), _wanted: () => conns.filter((c) => c.wanted).length };
  pool.streams.add(api);
  return api;
}

module.exports = { createStream, wsUrl, marketKey, frameCode, LIMITS, cleanLimits, setPoolLimits, poolLimits, poolCapacity, pools };
