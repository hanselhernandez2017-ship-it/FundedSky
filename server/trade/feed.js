// SkyX price service: the single source of truth for every price a fill, a trigger, a funding payment or a
// liquidation uses. Browsers get prices from here only (server/trade/api.js streams them); they never call Hyperliquid.
//
//   transport   TRADE_FEED=hyperliquid (hl.live(): one websocket + REST) or replay (replay.create(): synthetic, same formats).
//               Default: hyperliquid in production, replay everywhere else (this sandbox cannot reach api.hyperliquid.xyz).
//   markets     metaAndAssetCtxs for the main dex and "xyz" -> instruments.build (our ids and categories; delisted and unlisted
//               ones hidden), plus mark, oracle, funding, open interest, previous day price and 24h volume for every market.
//               Every 60 s while the socket is live (markets with an open order, a position or a viewer get mark, oracle,
//               funding and open interest from activeAssetCtx over the socket anyway); every 15 s while the socket is down or
//               before the first list has loaded. Hyperliquid weighs each call 20 (of ~1200 per minute per IP): 40 a minute
//               normally, 160 while the socket is down (hl.js Budget, Backoff).
//   429         hl.js backs off per request type (5 s doubling to 5 min, jitter, Retry-After) and logs once per episode; the
//               feed keeps its last good data meanwhile. Market data older than CTX_ALERT_MS (5 min) raises one 'risk' alert
//               per episode (and one when it is fresh again). Back Office > Platforms > Feed Health shows the age and any hold.
//   live        websocket allMids (main and xyz) always; l2Book, trades, activeAssetCtx and candle only while someone needs them
//               (a browser watching, an open order or position: watch()/unwatch(), with a 30 s linger before unsubscribing).
//               While the socket is down, allMids is polled over REST every 2 s (restMids); the socket reconnects with backoff.
//   books       Hyperliquid's l2Book has two speeds: the default sends 20 levels every 5 s; fast:true sends 5 levels every 0.5 s
//               (frames marked fast:true). Without fast, books arrived about once every 5 to 12 s (production log, Dec 29 2026).
//               Every watched book holds both (TRADE_BOOK_FAST=0 turns fast off; dropped for good if Hyperliquid refuses it): a fast
//               frame sets the top 5 levels, and the levels beyond come from the newest 20-level book (socket or REST, at most
//               TRADE_BOOK_DEEP_MAX_MS 30 s old). Every frame emits book(id) at once (the stream sends it within 100 ms). A market a browser is viewing (watch(id, 'book', null, true)) also gets bbo (best bid and offer,
//               every block it changes) for its quote, and a REST l2Book read at most every TRADE_BOOK_POLL_MS (1 s) while it has
//               had no book for 1 s (socket down, or the subscription gone quiet), within the budget's 'poll' tier (35%), at
//               most 3 markets a pass, most viewers first. A book subscription with no message for 15 s while the socket talks
//               is sent again (at most once a minute; the 20-level one after 30 s, it only sends every 5 s). The socket always wins: a socket book is compared by Hyperliquid's time
//               only with the last socket book of the same speed (older: dropped; same time and same top: a duplicate), never with a REST answer,
//               whose time can run ahead of the socket's; a REST book older than the one held is ignored. REST polls only while
//               the socket has given that market no book for TRADE_BOOK_WS_QUIET_MS (2 s), which keeps the weight budget free.
//               One log line a minute: per watched market every l2Book frame the socket sent (raw, before any check; fast and
//               deep apart), the ones
//               taken, each drop reason (unreadable, empty, crossed, guard, older, duplicate), REST books, bbo; then the
//               subscription answers (subscribed / unsubscribed) and error frames of the minute, and books for coins we do not list.
//               The first answer of each kind (coin aside) is logged whole, so what Hyperliquid accepted shows. The same figures in
//               Back Office > Platforms > Feed Health (bookStats()).
//   guard       every mid, mark, book and trade print is checked against the last good mid (Guard below). A jump of more than
//               TRADE_JUMP_PCT (8%) is ignored, unless TRADE_CONFIRM_N (3) prints agree on the new level over at least 2 s.
//               While a big move waits for confirmation the market reads as halted (price check), so nothing fills on the old price.
//               A market with no good mid for TRADE_STALE_MS (20 s) is halted: no orders, no fills, no triggers, no liquidation
//               until a good price arrives again. 'halt' and 'resume' events say so.
// Events: tick(id) after a good mid; book(id); trades(id, list); ctx(id); candle(id, iv, bar); halt(id); resume(id); markets().
'use strict';

const EventEmitter = require('events');
const HL = require('./hl');
const INS = require('./instruments');

const envNum = (k, d) => { const v = parseFloat(process.env[k]); return Number.isFinite(v) && v > 0 ? v : d; };
const inc = (o, k) => { o[k] = (o[k] || 0) + 1; };
// the same book: equal level counts and equal top levels (price and size) on both sides
// a fast frame's levels with the deeper book's levels beyond them (only when the fast side is full, 5 levels: a shorter side is
// the whole side); 'bid': lower prices are deeper
const FAST_LEVELS = 5;
const deeper = (top, tail, bid) => { if (!tail || !tail.length || top.length < FAST_LEVELS) return top; const edge = top[top.length - 1][0]; const more = tail.filter((x) => (bid ? x[0] < edge : x[0] > edge)); return more.length ? top.concat(more) : top; };
const sameBook = (a, b) => a.bids.length === b.bids.length && a.asks.length === b.asks.length && a.bids[0][0] === b.bids[0][0] && a.bids[0][1] === b.bids[0][1] && a.asks[0][0] === b.asks[0][0] && a.asks[0][1] === b.asks[0][1];

// ---------- bad-tick guard ----------
class Guard {
  constructor(o = {}) { this.jump = o.jumpPct || 0.08; this.confirmN = o.confirmN || 3; this.confirmMs = o.confirmMs == null ? 2000 : o.confirmMs; this.staleMs = o.staleMs || 20000; this.S = new Map(); this.rejected = 0; }
  // -> { ok, reason } ; a good price becomes the new reference
  check(key, px, t = Date.now()) {
    if (!(px > 0) || !Number.isFinite(px)) { this.rejected++; return { ok: false, reason: 'not a price' }; }
    const s = this.S.get(key);
    if (!s) { this.S.set(key, { last: px, at: t, pend: null }); return { ok: true }; }
    const dev = Math.abs(px / s.last - 1);
    if (dev <= this.jump) { s.last = px; s.at = t; s.pend = null; return { ok: true }; }
    // a big move: only accepted once several prints agree on the new level for long enough (a real gap, not one bad tick)
    if (s.pend && Math.abs(px / s.pend.px - 1) <= this.jump / 4) {
      s.pend.n++; s.pend.px = px; s.pend.last = t;
      if (s.pend.n >= this.confirmN && t - s.pend.first >= this.confirmMs) { s.last = px; s.at = t; s.pend = null; return { ok: true, reason: 'confirmed gap' }; }
    } else s.pend = { px, n: 1, first: t, last: t };
    this.rejected++; return { ok: false, reason: 'jump ' + (dev * 100).toFixed(1) + '%' };
  }
  // within the allowed move of the last good price (books and prints are compared, never become the reference)
  near(key, px) { const s = this.S.get(key); return !!s && px > 0 && Math.abs(px / s.last - 1) <= this.jump; }
  last(key) { const s = this.S.get(key); return s ? s.last : null; }
  // the time of the last good price, refreshed when the same price arrives again
  seen(key, t = Date.now()) { const s = this.S.get(key); if (s) s.at = t; }
  stale(key, t = Date.now()) { const s = this.S.get(key); return !s || t - s.at > this.staleMs; }
  // a big move is waiting for confirmation (its last print at most 2 x confirmMs ago): the last good price may be far from the real
  // one, so quote() reads the market as halted ('price check') and nothing fills or triggers on the old price until it is settled
  pending(key, t = Date.now()) { const s = this.S.get(key); return !!(s && s.pend && t - (s.pend.last || s.pend.first) <= Math.max(1000, this.confirmMs * 2)); }
}

class Feed extends EventEmitter {
  constructor(o = {}) {
    super(); this.setMaxListeners(0);
    this.t = o.transport; this.dexes = o.dexes || ['', 'xyz']; this.levCap = o.levCap || envNum('TRADE_LEV_CAP', 20);
    this.guard = o.guard || new Guard({ jumpPct: envNum('TRADE_JUMP_PCT', 0.08), confirmN: envNum('TRADE_CONFIRM_N', 3), staleMs: envNum('TRADE_STALE_MS', 20000) });
    this.inst = new Map(); this.byCoin = new Map(); this.q = new Map(); this.books = new Map(); this.prints = new Map();
    this.subs = new Map(); this.sock = null; this.timers = []; this.backoff = 1000; this.lastMsg = 0; this.started = false; this.cache = new Map();
    this.stats = { msgs: 0, rejected: 0, reconnects: 0, restMids: 0 }; this.bars = new Map(); this.markMaxAge = o.markMaxAge || 5000;
    this.marketsMs = o.marketsMs || 60000; this.marketsDownMs = o.marketsDownMs || 15000; this.ctxAlertMs = o.ctxAlertMs || 300000;
    this.alert = o.alert || ((kind, text) => require('../integrations').alert(kind, text)); this.ctxAlerted = 0; this.marketsTry = 0;
    // order books: per-market counters (bk), REST fallback for viewed markets, resubscribing a quiet subscription, bbo for quotes
    this.bk = new Map(); this.bookRates = []; this.bookRatesAt = 0; this.bookRateFrom = Date.now();
    this.bookPollMs = o.bookPollMs || envNum('TRADE_BOOK_POLL_MS', 1000); this.bookStaleMs = o.bookStaleMs || 1000; this.bookPollMax = o.bookPollMax || 3;
    this.bookResubMs = o.bookResubMs || 15000; this.bookResubGapMs = o.bookResubGapMs || 60000; this.bookWsQuietMs = o.bookWsQuietMs || envNum('TRADE_BOOK_WS_QUIET_MS', 2000);
    // fast books (5 levels every 0.5 s) beside the 20-level ones (every 5 s): resubscribe the 20-level one only after bookDeepResubMs
    // without a frame; deep levels older than bookDeepMaxMs are not shown under a fast top
    this.fastBook = o.fastBook != null ? !!o.fastBook : process.env.TRADE_BOOK_FAST !== '0';
    this.bookDeepResubMs = o.bookDeepResubMs || (o.bookResubMs ? o.bookResubMs * 2 : 30000); this.bookDeepMaxMs = o.bookDeepMaxMs || envNum('TRADE_BOOK_DEEP_MAX_MS', 30000); this.bookFastHoldMs = o.bookFastHoldMs || 2000;
    // a walk past a fast top's 5 levels reads REST depth first when the levels under it are older than this (depthFor)
    this.bookDeepStaleMs = o.bookDeepStaleMs || envNum('TRADE_BOOK_DEEP_STALE_MS', 6000);
    // that read waits at most bookDepthTimeoutMs (other REST reads keep hl.js's 8 s); a market whose read timed out or failed is not
    // read again for bookDepthCoolMs (walks use the book held), and callers asking at the same time share one read (depthIn)
    this.bookDepthTimeoutMs = o.bookDepthTimeoutMs || envNum('TRADE_BOOK_DEPTH_TIMEOUT_MS', 1200); this.bookDepthCoolMs = o.bookDepthCoolMs || envNum('TRADE_BOOK_DEPTH_COOL_MS', 10000);
    this.depthIn = new Map(); this.depthWin = Feed.depthZero();
    this.ackShapes = new Set();
    // socket notes for the minute line: subscription answers by type, error frames, l2Book frames for coins we do not list
    this.wsNotes = { acks: {}, errs: 0, err: '', unknown: new Map() };
    this.bbo = o.bbo != null ? !!o.bbo : process.env.TRADE_BBO !== '0'; this.log = o.log || ((m) => console.log(m));
  }
  get name() { return this.t.name; }

  async start() {
    if (this.started) return; this.started = true;
    this.startedAt = Date.now();
    await this.loadMarkets().catch((e) => (e.quiet ? null : this.warn('markets', 'market list: ' + e.message)));
    this.connect();
    const every = (ms, fn) => { const h = setInterval(() => { Promise.resolve().then(fn).catch((e) => (e.quiet ? null : this.warn('feed:' + (fn.name || ms), e.message))); }, ms); if (h.unref) h.unref(); this.timers.push(h); };
    every(15000, () => (this.marketsDue() ? this.loadMarkets() : null));
    every(30000, () => this.checkCtx());
    every(1000, () => this.checkStale());
    every(20000, () => { if (this.sock && this.sock.open) this.sock.send(JSON.stringify({ method: 'ping' })); });
    every(2000, () => (!this.sock || !this.sock.open || Date.now() - this.lastMsg > 10000 ? this.restMids() : null));
    every(10000, () => { if (this.sock && this.sock.open && Date.now() - this.lastMsg > 45000) { console.log('[trade] websocket silent for 45 s, reconnecting'); this.sock.close(); } });
    every(500, () => this.bookTick());
    every(60000, () => this.bookReport());
  }
  // one log line per kind of problem per minute (an unreachable Hyperliquid would otherwise log every 2 seconds)
  warn(key, msg) { const now = Date.now(); this.warned = this.warned || new Map(); const w = this.warned.get(key) || { at: 0, n: 0 };
    if (now - w.at >= 60000) { console.error(`[trade] ${msg}${w.n ? ` (and ${w.n} more like it in the last minute)` : ''}`); this.warned.set(key, { at: now, n: 0 }); } else { w.n++; this.warned.set(key, w); } }
  stop() { this.started = false; for (const h of this.timers) clearInterval(h); this.timers = []; if (this.sock) { const s = this.sock; this.sock = null; s.close(); } }

  // ---------- markets ----------
  // the socket is up and talking: activeAssetCtx covers every market that has an order, a position or a viewer
  sockLive(now = Date.now()) { return !!(this.sock && this.sock.open && now - this.lastMsg <= 10000); }
  marketsDue(now = Date.now()) { if (this.marketsBusy) return false; const iv = this.marketsAt && this.sockLive(now) ? this.marketsMs : this.marketsDownMs; return now - this.marketsTry >= iv - 1000; }
  async loadMarkets() {
    if (this.marketsBusy) return; this.marketsBusy = true; this.marketsTry = Date.now();
    try { await this.loadMarkets1(); } finally { this.marketsBusy = false; }
  }
  // market data (list and ctx) age; one 'risk' alert when it passes ctxAlertMs, one when it is fresh again
  ctxAge(now = Date.now()) { const since = this.marketsAt || this.startedAt; return since ? now - since : null; }
  checkCtx(now = Date.now()) {
    const age = this.ctxAge(now); if (age == null) return;
    const lim = this.t.limits ? this.t.limits().filter((x) => x.type === 'metaAndAssetCtxs').length > 0 : false;
    if (age > this.ctxAlertMs && !this.ctxAlerted) {
      this.ctxAlerted = now; this.ctxAlertFrom = now - age; const min = Math.round(age / 60000);
      const why = lim ? 'Hyperliquid is rate-limiting our requests (HTTP 429); we are backing off.' : 'The market list request keeps failing.';
      const px = this.sockLive(now) ? 'Prices and fills are not affected: the price socket is live, and markets with open orders or positions get mark, oracle, funding and open interest over it.' : 'The price socket is down too, so prices come over REST and may halt.';
      const text = `:warning: SkyX: Hyperliquid market data (market list, funding, oracle, open interest) is ${this.marketsAt ? min + ' minutes old' : 'missing since start-up ' + min + ' minutes ago'}. ${why} ${px} See Back Office > Platforms > Feed Health.`;
      console.error('[trade] ' + text.replace(/^:warning: /, ''));
      Promise.resolve().then(() => this.alert('risk', text)).catch(() => {});
    } else if (age <= this.ctxAlertMs && this.ctxAlerted) {
      const mins = Math.max(1, Math.round(((this.marketsAt || now) - this.ctxAlertFrom) / 60000)); this.ctxAlerted = 0;
      const text = `:white_check_mark: SkyX: Hyperliquid market data is fresh again (it was stale for about ${mins} minutes).`;
      console.log('[trade] ' + text.replace(/^:white_check_mark: /, ''));
      Promise.resolve().then(() => this.alert('risk', text)).catch(() => {});
    }
  }
  async loadMarkets1() {
    const metas = [];
    for (const dex of this.dexes) { const j = await this.t.info(dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' }); metas.push({ dex, assets: HL.parseMeta(j) }); }
    const list = INS.build(metas, this.levCap); const seen = new Set(); const now = Date.now();
    const ctxByCoin = new Map(); for (const m of metas) for (const a of m.assets) ctxByCoin.set(a.coin, a.ctx);
    for (const ins of list) {
      seen.add(ins.id); this.inst.set(ins.id, ins); this.byCoin.set(ins.coin, ins.id);
      const q = this.q.get(ins.id) || { id: ins.id, mid: null, midAt: 0, mark: null, markAt: 0, halted: false, bid: null, ask: null };
      const c = ctxByCoin.get(ins.coin) || {};
      if (q.mid == null && (c.mid || c.mark)) { const p = c.mid || c.mark; if (this.guard.check(ins.id, p, now).ok) { q.mid = p; q.midAt = now; } }
      if (c.mark && (q.mid == null || this.guard.near(ins.id, c.mark))) { q.mark = c.mark; q.markAt = now; }
      if (c.oracle) q.oracle = c.oracle; if (c.funding != null) q.funding = c.funding; if (c.prevDayPx) q.prevDayPx = c.prevDayPx; if (c.dayNtlVlm != null) q.dayNtlVlm = c.dayNtlVlm; if (c.oi != null) q.oi = c.oi;
      this.q.set(ins.id, q);
    }
    // a market that left the list (delisted, or taken off a category list) is halted and hidden
    for (const id of [...this.inst.keys()]) if (!seen.has(id)) { const q = this.q.get(id); if (q && !q.halted) { q.halted = true; q.haltWhy = 'delisted'; this.emit('halt', id); } this.inst.delete(id); }
    this.marketsAt = now; this.emit('markets');
  }
  list() { return [...this.inst.values()]; }
  instrument(id) { return this.inst.get(id) || null; }
  trending(n = 12) { return this.list().map((i) => [i.id, (this.q.get(i.id) || {}).dayNtlVlm || 0]).sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0]); }

  // ---------- socket ----------
  connect() {
    if (!this.started) return;
    try {
      this.sock = this.t.socket({
        onOpen: () => { this.backoff = 1000; this.lastMsg = Date.now(); for (const st of this.bk.values()) { st.f.hlT = 0; st.d.hlT = 0; } for (const dex of this.dexes) this.sock.send(HL.subMsg(dex ? { type: 'allMids', dex } : { type: 'allMids' })); const t0 = Date.now(); for (const s of this.subs.values()) if (s.n > 0 || s.linger) { this.sock.send(HL.subMsg(s.sub)); s.at = t0; } },
        onMessage: (raw) => { try { this.onMessage(raw); } catch (e) { this.stats.msgErr = (this.stats.msgErr || 0) + 1; this.warn('onMessage', 'feed message handling failed: ' + e.message); } },
        onClose: (why) => { if (!this.started) return; this.stats.reconnects++; const wait = this.backoff; this.backoff = Math.min(30000, this.backoff * 2); console.log(`[trade] ${this.t.name} socket ${why}; reconnecting in ${wait / 1000}s`); const h = setTimeout(() => this.connect(), wait); if (h.unref) h.unref(); }
      });
    } catch (e) { console.error('[trade] socket', e.message); const h = setTimeout(() => this.connect(), this.backoff); if (h.unref) h.unref(); this.backoff = Math.min(30000, this.backoff * 2); }
  }
  onMessage(raw) {
    this.lastMsg = Date.now(); this.stats.msgs++;
    const m = HL.parseMessage(raw); const now = Date.now();
    if (m.kind === 'mids') return this.takeMids(m.mids, now);
    if (m.kind === 'book') return this.takeBook(m.book, now, 'ws');
    if (m.channel === 'l2Book') return this.badBook(m.coin, now, m.fast);
    if (m.kind === 'bbo') return this.takeBbo(m.bbo, now);
    if (m.kind === 'trades') { const by = new Map(); for (const x of m.trades) { const id = this.byCoin.get(x.coin); if (!id || !this.guard.near(id, x.px)) continue; if (!by.has(id)) by.set(id, []); by.get(id).push(x); }
      for (const [id, L] of by) { const P = this.prints.get(id) || []; P.push(...L); if (P.length > 60) P.splice(0, P.length - 60); this.prints.set(id, P); this.emit('trades', id, L); } return; }
    if (m.kind === 'ctx') return this.takeCtx(m.coin, m.ctx, now);
    if (m.kind === 'candle') { const id = this.byCoin.get(m.candle.coin); if (id && this.guard.near(id, m.candle.c)) { this.liveBar(id, m.candle); this.emit('candle', id, m.candle.iv, m.candle); } return; }
    if (m.kind === 'ack') return this.takeAck(m);
    if (m.kind === 'error') { this.wsNotes.errs++; this.wsNotes.err = m.msg; this.warn('feedError', 'feed error message: ' + m.msg);
      if (/already/i.test(m.msg)) return;
      if (/\bfast\b/i.test(m.msg) && this.fastBook) this.noFast(m.msg); else if (/bbo/i.test(m.msg) && this.bbo) this.noBbo(); }
  }
  // a subscriptionResponse: counted per minute by answer and type ('un:' for unsubscribe, ' fast' for fast books); the first answer of
  // each kind (the coin left out) is logged whole, so the log shows exactly what Hyperliquid accepted (for example whether fast stayed)
  takeAck(m) {
    const sub = m.sub && typeof m.sub === 'object' ? m.sub : {}; const un = m.method === 'unsubscribe';
    inc(this.wsNotes.acks, (un ? 'un:' : '') + (sub.type || '?') + (sub.fast ? ' fast' : ''));
    const shape = (un ? 'un:' : '') + JSON.stringify(Object.assign({}, sub, sub.coin != null ? { coin: '*' } : {}));
    if (this.ackShapes.has(shape) || this.ackShapes.size >= 100) return; this.ackShapes.add(shape);
    this.log('[trade] Hyperliquid subscriptionResponse (first of its kind): ' + JSON.stringify(m.data).slice(0, 300));
  }
  takeMids(mids, now = Date.now()) {
    for (const [coin, px] of Object.entries(mids)) {
      const id = this.byCoin.get(coin); if (!id) continue; const q = this.q.get(id); if (!q) continue;
      if (px === q.mid) { this.guard.seen(id, now); q.midAt = now; this.resume(id, q); continue; }
      const g = this.guard.check(id, px, now);
      if (!g.ok) { this.stats.rejected++; continue; }
      if (g.reason) console.log(`[trade] ${id}: price gap accepted after confirmation (${q.mid} -> ${px})`);
      q.mid = px; q.midAt = now; this.resume(id, q); this.emit('tick', id);
    }
  }
  // src: 'ws' (the socket) or 'rest' (an l2Book read). t is when we took it; hlT is Hyperliquid's own time.
  // The socket always wins. A socket book is compared only with the last socket book (one clock, in order): older is dropped, the
  // same time with the same top and depth is a duplicate. It is taken even when a REST answer held has a later time (counted as
  // 'behind': REST answers can carry a time ahead of the socket's, and comparing the two dropped nearly every socket book).
  // A REST answer older than the book held, from either source, is ignored (a slow answer never replaces a newer book).
  // Every socket frame is counted (raw) before any check, and each drop by reason (bookReport).
  takeBook(b, now = Date.now(), src = 'rest') {
    const ws = src === 'ws'; const id = this.byCoin.get(b.coin);
    if (!id) { if (ws) this.noteUnknown(b.coin); return; }
    const st = this.bkOf(id); const D = ws ? st.dw : st.dr; const fast = ws && this.isFast(b); if (ws) this.noteRaw(st, fast, now);
    // short: a socket frame not marked fast with no more than 5 levels a side. Taken as top-only like a fast frame, so it never replaces
    // deeper levels (should Hyperliquid's fast frames ever come unmarked); real 20-level frames are unaffected. Counted, logged once.
    // Only on a coin we hold a fast subscription for (otherwise a short frame is simply a thin market's whole book).
    const short = ws && !fast && b.bids.length <= FAST_LEVELS && b.asks.length <= FAST_LEVELS && this.fastBook && this.subs.has(this.subKey({ type: 'l2Book', coin: b.coin, fast: true })); const topOnly = fast || short;
    if (short) this.noteShort(st, b);
    if (!b.bids.length || !b.asks.length) { st.rej++; inc(D, 'empty'); return; }
    const bb = b.bids[0][0], ba = b.asks[0][0];
    if (bb >= ba) { this.stats.rejected++; st.rej++; inc(D, 'crossed'); return; }
    if (!this.guard.near(id, (bb + ba) / 2)) { this.stats.rejected++; st.rej++; inc(D, 'guard'); return; }
    const cur = this.books.get(id);
    if (ws) {
      // each speed is in order on its own clock (a 20-level snapshot can be stamped before the last fast one and is still good)
      const S = topOnly ? st.f : st.d;
      if (S.hlT && b.t < S.hlT) { st.old++; inc(D, 'older'); return; }
      if (S.hlT && b.t === S.hlT && S.bids && sameBook(S, b)) { inc(D, 'duplicate'); return; }
      if (cur && cur.src === 'rest' && cur.hlT > b.t) { st.behind++; st.behindMax = Math.max(st.behindMax, cur.hlT - b.t); }
      Object.assign(S, { bids: b.bids, asks: b.asks, hlT: b.t, at: now }); if (!topOnly) st.tail = S;
      // the top: this fast frame, or for a 20-level frame the last fast one while it is fresh and not older; levels beyond a fast top
      // from the newest 20-level book (socket or REST) while it is younger than bookDeepMaxMs
      const top = topOnly || (st.f.at && now - st.f.at <= this.bookFastHoldMs && st.f.hlT >= b.t) ? st.f : st.d;
      const tail = top === st.f && st.tail && now - st.tail.at <= this.bookDeepMaxMs ? st.tail : null;
      this.books.set(id, { bids: deeper(top.bids, tail && tail.bids, true), asks: deeper(top.asks, tail && tail.asks, false), t: top.at, hlT: top.hlT || now, src, fast: top === st.f, deepAt: top === st.f ? (tail ? tail.at : 0) : top.at });
      const q = this.q.get(id); if (q) { q.bid = top.bids[0][0]; q.ask = top.asks[0][0]; q.bookAt = top.at; }
      st.ws++; st.wsAt = now; if (fast) st.wsF++; else st.wsD++;
      this.emit('book', id); return;
    }
    if (cur && cur.hlT && b.t && b.t < cur.hlT) { st.old++; inc(D, 'older');
      // older than a fast top, but still the newest depth: its levels go under the fast top (the top stays)
      if (cur.fast && st.f.bids) { st.tail = { bids: b.bids, asks: b.asks, hlT: b.t, at: now }; this.books.set(id, Object.assign({}, cur, { bids: deeper(st.f.bids, b.bids, true), asks: deeper(st.f.asks, b.asks, false), deepAt: now })); this.emit('book', id); }
      return; }
    this.books.set(id, { bids: b.bids, asks: b.asks, t: now, hlT: b.t || now, src }); const q = this.q.get(id); if (q) { q.bid = bb; q.ask = ba; q.bookAt = now; }
    st.tail = { bids: b.bids, asks: b.asks, hlT: b.t || now, at: now };
    st.rest++; st.restAt = now;
    this.emit('book', id);
  }
  // a fast frame: Hyperliquid marks each one fast:true. An unmarked frame is taken as a 20-level one (still a fresh book; the minute line
  // would then show fast 0/s while deep runs at about 2/s)
  isFast(b) { return b.fast === true; }
  noteShort(st, b) {
    st.short++; if (this.saidShort) return; this.saidShort = true;
    this.log(`[trade] order book: an l2Book frame without the fast mark and only ${b.bids.length}/${b.asks.length} levels (${b.coin}); such frames are taken as top-only so they never replace the 20-level depth. If the minute line shows fast 0/s with "short" frames, Hyperliquid's fast frames come unmarked.`);
  }
  noteRaw(st, fast, now) { st.raw++; st.rawAt = now; if (fast) { st.rawF++; st.rawFAt = now; } else { st.rawD++; st.rawDAt = now; } }
  // f / d: the last fast and 20-level socket frames (bids, asks, Hyperliquid time hlT, our time at); tail: the newest 20-level book
  // from either source; raw / ws counters split by speed (F fast, D deep); resubAt / resubFAt per speed
  bkOf(id) { let s = this.bk.get(id); if (!s) this.bk.set(id, s = { ws: 0, rest: 0, rej: 0, old: 0, bbo: 0, wsAt: 0, restAt: 0, pollAt: 0, polling: false, resubAt: 0, resubFAt: 0, resubs: 0, raw: 0, rawAt: 0, rawF: 0, rawD: 0, rawFAt: 0, rawDAt: 0, wsF: 0, wsD: 0, short: 0, f: { hlT: 0, at: 0, bids: null, asks: null }, d: { hlT: 0, at: 0, bids: null, asks: null }, tail: null, behind: 0, behindMax: 0, dw: {}, dr: {}, dx: Feed.depthZero(), depthCoolUntil: 0 }); return s; }
  // an l2Book frame we could not read: counted on its market (raw, dropped 'unreadable'), or with the unknown coins
  badBook(coin, now = Date.now(), fast = false) { const id = coin && this.byCoin.get(coin); if (!id) return this.noteUnknown(coin ? coin : '(unreadable)'); const st = this.bkOf(id); this.noteRaw(st, !!fast, now); inc(st.dw, 'unreadable'); }
  noteUnknown(coin) { const U = this.wsNotes.unknown; if (U.size < 50 || U.has(coin)) U.set(coin, (U.get(coin) || 0) + 1); }
  // best bid and offer (Hyperliquid 'bbo', every block it changes): the quote's bid and ask between books; never the book itself
  takeBbo(x, now = Date.now()) {
    const id = this.byCoin.get(x.coin); if (!id) return; const q = this.q.get(id); if (!q) return;
    if (!(x.bid > 0 && x.ask > 0) || x.bid >= x.ask || !this.guard.near(id, (x.bid + x.ask) / 2)) { this.stats.rejected++; return; }
    const b = this.books.get(id); if (q.bbo && x.t && q.bbo.hlT > x.t) return;
    q.bbo = { bid: x.bid, ask: x.ask, hlT: x.t || now, at: now }; this.bkOf(id).bbo++;
    if (b && b.hlT >= q.bbo.hlT && b.bids[0][0] === x.bid && b.asks[0][0] === x.ask) return;
    this.emit('bbo', id);
  }
  // Hyperliquid refused the bbo subscription: stop asking for it (books still set the quote's bid and ask)
  noBbo() { this.bbo = false; let n = 0; for (const [k, s] of [...this.subs]) if (s.sub.type === 'bbo') { if (s.linger) clearTimeout(s.linger); this.subs.delete(k); n++; } console.log(`[trade] bbo subscription refused by the feed; quotes use the order book only (${n} dropped)`); }
  // Hyperliquid refused the fast book subscription: stop asking for it (the 20-level books and the REST fallback carry on)
  noFast(msg) { this.fastBook = false; let n = 0; for (const [k, s] of [...this.subs]) if (s.sub.type === 'l2Book' && s.sub.fast) { if (s.linger) clearTimeout(s.linger); this.subs.delete(k); n++; }
    console.log(`[trade] fast order book subscription refused by the feed (${JSON.stringify(String(msg || '').slice(0, 160))}); books use the 20-level feed and REST only (${n} dropped)`); }
  takeCtx(coin, c, now = Date.now()) {
    const id = this.byCoin.get(coin); if (!id || !c) return; const q = this.q.get(id); if (!q) return;
    if (c.mark && this.guard.near(id, c.mark)) { q.mark = c.mark; q.markAt = now; } else if (c.mark) this.stats.rejected++;
    if (c.oracle && this.guard.near(id, c.oracle)) q.oracle = c.oracle; if (c.funding != null) q.funding = c.funding;
    if (c.prevDayPx) q.prevDayPx = c.prevDayPx; if (c.dayNtlVlm != null) q.dayNtlVlm = c.dayNtlVlm; if (c.oi != null) q.oi = c.oi;
    this.emit('ctx', id);
  }
  resume(id, q) { if (q.halted && q.haltWhy !== 'delisted') { q.halted = false; q.haltWhy = ''; console.log(`[trade] ${id}: prices fresh again, trading resumed`); this.emit('resume', id); } }
  checkStale(now = Date.now()) {
    for (const [id, q] of this.q) { if (q.halted || !this.inst.has(id)) continue; if (this.guard.stale(id, now)) { q.halted = true; q.haltWhy = 'stale'; console.log(`[trade] ${id}: no good price for ${Math.round(this.guard.staleMs / 1000)} s, trading halted`); this.emit('halt', id); } }
  }
  // REST fallback while the socket is down: one timer, never two runs at once, one call per dex (weight 2 each, so at most 120 a
  // minute); the first failure ends the run (the next dex is not asked), a 429 hold on allMids stops every run without any network
  // call until it lifts, and other failures are logged at most once a minute
  async restMids() {
    if (this.restBusy) return; this.restBusy = true; this.stats.restMids++;
    try { for (const dex of this.dexes) { const j = await this.t.info(dex ? { type: 'allMids', dex } : { type: 'allMids' }); this.takeMids(HL.parseMids(j)); } }
    catch (e) { if (!e.quiet) this.warn('restMids', 'prices over REST: ' + e.message); }
    finally { this.restBusy = false; }
  }

  // ---------- demand-driven subscriptions ----------
  subKey(sub) { return JSON.stringify(sub); }
  subOf(ins, kind, iv) { if (kind === 'bookFast') return { type: 'l2Book', coin: ins.coin, fast: true }; return kind === 'candle' ? { type: 'candle', coin: ins.coin, interval: iv } : { type: kind === 'book' ? 'l2Book' : kind === 'ctx' ? 'activeAssetCtx' : kind === 'bbo' ? 'bbo' : 'trades', coin: ins.coin }; }
  // viewer: a browser is looking at this market's book (api.js stream), so it also gets bbo and the REST fallback (bookTick)
  watch(id, kind, iv, viewer) {
    const ins = this.inst.get(id); if (!ins) return false;
    if (kind === 'book' && viewer && this.bbo) this.watch(id, 'bbo');
    // every book watcher (browsers, and the engine for open orders and positions) also holds the fast book; viewers count on the deep one
    if (kind === 'book' && this.fastBook) this.watch(id, 'bookFast');
    const sub = this.subOf(ins, kind, iv);
    const k = this.subKey(sub); const s = this.subs.get(k) || { sub, n: 0, v: 0, linger: null, at: 0 };
    if (s.linger) { clearTimeout(s.linger); s.linger = null; } else if (!s.n && this.sock && this.sock.open) { this.sock.send(HL.subMsg(sub)); s.at = Date.now(); }
    // refused while being sent (an error frame answered at once): not kept
    if (kind === 'bookFast' && !this.fastBook) return false;
    s.n++; if (viewer) s.v = (s.v || 0) + 1; this.subs.set(k, s); return true;
  }
  unwatch(id, kind, iv, viewer) {
    const ins = this.inst.get(id); if (!ins) return;
    if (kind === 'book' && viewer) this.unwatch(id, 'bbo');
    if (kind === 'book') this.unwatch(id, 'bookFast');
    const sub = this.subOf(ins, kind, iv);
    const k = this.subKey(sub); const s = this.subs.get(k); if (!s || !s.n) return; s.n--; if (viewer && s.v > 0) s.v--;
    if (!s.n) { s.linger = setTimeout(() => { s.linger = null; if (!s.n) { this.subs.delete(k); if (this.sock && this.sock.open) this.sock.send(HL.subMsg(sub, false)); } }, 30000); if (s.linger.unref) s.linger.unref(); }
  }

  // ---------- order book upkeep (every 500 ms) ----------
  // 1. a book subscription that has had no l2Book frame of its speed (raw, taken or not) for bookResubMs (fast) or bookDeepResubMs
  //    (20 levels, sent every 5 s) while the socket talks is sent again, unsubscribe then subscribe, at most once per bookResubGapMs
  //    per speed; Hyperliquid answers a subscribe with the whole book.
  // 2. a market a browser is viewing with no book for bookStaleMs, and no socket book taken for bookWsQuietMs (2 s), is read over
  //    REST, at most every bookPollMs, within the 'poll' tier. While socket books flow, REST is not asked at all.
  bookTick(now = Date.now()) {
    const live = this.sockLive(now); const want = []; let resub = 0;
    for (const s of this.subs.values()) {
      if (s.sub.type !== 'l2Book' || !(s.n > 0)) continue;
      const id = this.byCoin.get(s.sub.coin); if (!id) continue; const st = this.bkOf(id); const b = this.books.get(id); const fast = !!s.sub.fast;
      const quiet = fast ? this.bookResubMs : this.bookDeepResubMs; const last = (fast ? st.rawFAt : st.rawDAt) || 0; const prev = fast ? st.resubFAt : st.resubAt;
      if (live && s.at && now - s.at >= quiet && now - last >= quiet && now - prev >= this.bookResubGapMs) {
        if (fast) st.resubFAt = now; else st.resubAt = now; st.resubs++; resub++; this.sock.send(HL.subMsg(s.sub, false)); this.sock.send(HL.subMsg(s.sub)); s.at = now;
      }
      if (fast) continue;
      if (s.v > 0 && (!b || now - b.t >= this.bookStaleMs) && now - (st.wsAt || 0) >= this.bookWsQuietMs && now - st.pollAt >= this.bookPollMs && !st.polling) want.push([s.v, id]);
    }
    if (resub) this.warn('bookResub', `order book subscription quiet for ${Math.round(this.bookResubMs / 1000)} s while the socket is live; subscribed again (${resub})`);
    want.sort((a, b) => b[0] - a[0]); for (const [, id] of want.slice(0, this.bookPollMax)) this.pollBook(id, now);
  }
  async pollBook(id, now = Date.now()) {
    const ins = this.inst.get(id); if (!ins) return; const st = this.bkOf(id); if (st.polling) return; st.polling = true; st.pollAt = now;
    try { const j = HL.parseBook(await this.t.info({ type: 'l2Book', coin: ins.coin }, 'poll')); if (j) this.takeBook(j, Date.now(), 'rest'); }
    catch (e) { if (!e.quiet && e.code !== 'HL_BUDGET') this.warn('bookPoll', 'order book over REST: ' + e.message); }
    finally { st.polling = false; }
  }
  // books per second per watched market since the last report (and where they came from); one log line a minute
  // raw: every socket l2Book frame for the market; wsDropped: socket drops per second by reason; restDropped: REST drops (counts);
  // behind: socket books taken although a REST book held had a later time (behindMaxMs: the largest gap)
  bookRows(now = Date.now(), reset = false) {
    const secs = Math.max(1, (now - this.bookRateFrom) / 1000); const rows = []; const per = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(v / secs).toFixed(2)]));
    for (const s of this.subs.values()) {
      if (s.sub.type !== 'l2Book' || s.sub.fast || !(s.n > 0)) continue; const id = this.byCoin.get(s.sub.coin); if (!id) continue;
      const st = this.bkOf(id); const b = this.books.get(id);
      rows.push({ id, viewers: s.v || 0, watchers: s.n, ws: +(st.ws / secs).toFixed(2), rest: +(st.rest / secs).toFixed(2), rejected: st.rej, older: st.old, bbo: +(st.bbo / secs).toFixed(2), resubs: st.resubs,
        raw: +(st.raw / secs).toFixed(2), rawFast: +(st.rawF / secs).toFixed(2), rawDeep: +(st.rawD / secs).toFixed(2), wsFast: +(st.wsF / secs).toFixed(2), wsDeep: +(st.wsD / secs).toFixed(2), short: st.short,
        fast: this.fastBook && this.subs.has(this.subKey({ type: 'l2Book', coin: s.sub.coin, fast: true })), depth: b ? b.bids.length + '/' + b.asks.length : '0/0', deepAgeMs: b && b.deepAt ? now - b.deepAt : null, wsDropped: per(st.dw), restDropped: { ...st.dr }, depthRest: { ...st.dx }, depthCoolMs: st.depthCoolUntil > now ? st.depthCoolUntil - now : 0, behind: st.behind, behindMaxMs: st.behindMax || null,
        src: b ? b.src : null, bookAgeMs: b ? now - b.t : null, wsAgeMs: st.wsAt ? now - st.wsAt : null, restAgeMs: st.restAt ? now - st.restAt : null });
    }
    rows.sort((a, b) => b.viewers - a.viewers || b.watchers - a.watchers || (a.id < b.id ? -1 : 1));
    const N = this.wsNotes; const notes = { acks: { ...N.acks }, errors: N.errs, lastError: N.err || null, unknown: Object.fromEntries(N.unknown), depth: { ...this.depthWin } };
    if (reset) { for (const st of this.bk.values()) { st.ws = 0; st.rest = 0; st.rej = 0; st.old = 0; st.bbo = 0; st.resubs = 0; st.raw = 0; st.rawF = 0; st.rawD = 0; st.wsF = 0; st.wsD = 0; st.short = 0; st.behind = 0; st.behindMax = 0; st.dw = {}; st.dr = {}; st.dx = Feed.depthZero(); }
      this.wsNotes = { acks: {}, errs: 0, err: '', unknown: new Map() }; this.depthWin = Feed.depthZero(); this.bookRateFrom = now; }
    return { secs, rows, notes };
  }
  bookReport(now = Date.now()) {
    const { secs, rows, notes } = this.bookRows(now, true); this.bookRates = rows; this.bookNotes = notes; this.bookRatesAt = now;
    const A = Object.entries(notes.acks); const ack = A.filter(([k]) => !k.startsWith('un:')).map(([k, n]) => k + ' ' + n).join(', '); const unack = A.filter(([k]) => k.startsWith('un:')).map(([k, n]) => k.slice(3) + ' ' + n).join(', '); const unk = Object.entries(notes.unknown).slice(0, 5).map(([k, n]) => k + ' ' + n).join(', ');
    const tail = [ack ? 'subscribed ' + ack : '', unack ? 'unsubscribed ' + unack : '', notes.errors ? `errors ${notes.errors} (last: ${JSON.stringify(notes.lastError)})` : '', unk ? 'books for coins we do not list: ' + unk : ''].filter(Boolean).join('; ');
    const dAll = Feed.depthText(notes.depth);
    if (!rows.length && !tail && !dAll) return null;
    const f = (x) => (x == null ? '-' : (x / 1000).toFixed(1) + ' s');
    const drops = (o, unit) => { const L = Object.entries(o).filter(([, v]) => v > 0); return L.length ? ', dropped: ' + L.map(([k, v]) => k + ' ' + v + unit).join(', ') : ''; };
    const dRow = (r) => { const s = Feed.depthText(r.depthRest); return s || r.depthCoolMs ? '; ' + (s || 'depth') + (r.depthCoolMs ? ` (cooling ${f(r.depthCoolMs)} more)` : '') : ''; };
    const line = `[trade] order books, last ${Math.round(secs)} s (socket ${this.sockLive(now) ? 'live' : 'down'}): ` + (rows.length ? rows.slice(0, 12).map((r) => `${r.id} ${(r.ws + r.rest).toFixed(1)}/s (ws raw ${r.raw}/s [fast ${r.fast ? r.rawFast + '/s' : 'off'}, deep ${r.rawDeep}/s${r.short ? `, ${r.short} short unmarked` : ''}], taken ${r.ws}/s${drops(r.wsDropped, '/s')}; rest ${r.rest}/s${drops(r.restDropped, '')}${r.bbo ? '; bbo ' + r.bbo + '/s' : ''}${r.behind ? `; ${r.behind} socket books taken behind a REST time (by up to ${f(r.behindMaxMs)})` : ''}${r.resubs ? '; resubscribed' : ''}${dRow(r)}; ${r.viewers} viewing; book ${f(r.bookAgeMs)} old, levels ${r.depth}${r.deepAgeMs != null ? ', deep ' + f(r.deepAgeMs) + ' old' : ''})`).join('; ') + (rows.length > 12 ? `; and ${rows.length - 12} more` : '') : 'no watched books') + (dAll ? ` | all markets: ${dAll} (timeout ${this.bookDepthTimeoutMs} ms, cooldown ${Math.round(this.bookDepthCoolMs / 1000)} s)` : '') + (tail ? ' | socket: ' + tail : '');
    this.log(line); return line;
  }
  // Back Office: the last minute's figures, and the current one so far
  bookStats(now = Date.now()) { const cur = this.bookRows(now, false); return { at: this.bookRatesAt || null, last: this.bookRates, lastNotes: this.bookNotes || null, now: cur.rows, notes: cur.notes, pollMs: this.bookPollMs, wsQuietMs: this.bookWsQuietMs, bbo: this.bbo, fastBook: this.fastBook, depthTimeoutMs: this.bookDepthTimeoutMs, depthCoolMs: this.bookDepthCoolMs }; }

  // someone (a browser, an open order or a position) is subscribed to this market right now
  watched(id) { const ins = this.inst.get(id); if (!ins) return false; for (const s of this.subs.values()) if (s.sub.coin === ins.coin && (s.n > 0 || s.linger)) return true; return false; }

  // ---------- reads ----------
  // mark: Hyperliquid's mark while it is fresh (5 s), else the last good mid, so liquidation and TP/SL never act on an old mark
  quote(id) {
    const q = this.q.get(id); if (!q) return null; const now = Date.now(); const b = this.books.get(id); const fresh = b && now - b.t < 5000;
    const mark = q.mark && now - q.markAt <= this.markMaxAge ? q.mark : q.mid; const pend = this.guard.pending(id, now);
    // bid / ask: the newer of the book's top and bbo (both by Hyperliquid's time), else the mid
    const bo = q.bbo && now - q.bbo.at < 5000 && (!fresh || q.bbo.hlT > (b.hlT || 0)) ? q.bbo : null;
    return { id, mid: q.mid, mark: mark || q.mid, oracle: q.oracle || q.mark || q.mid, funding: q.funding || 0, prevDayPx: q.prevDayPx || null, dayNtlVlm: q.dayNtlVlm || 0, oi: q.oi || 0,
      bid: bo ? bo.bid : fresh ? b.bids[0][0] : q.mid, ask: bo ? bo.ask : fresh ? b.asks[0][0] : q.mid, halted: !!q.halted || q.mid == null || pend, haltWhy: q.mid == null ? 'no price' : q.haltWhy || (pend ? 'price check' : ''), midAt: q.midAt };
  }
  // a book no older than maxAge ms: the live one, else one REST read (also checked by the guard); null when none can be had
  async bookFor(id, maxAge = 3000) {
    const b = this.books.get(id); if (b && Date.now() - b.t <= maxAge) return b;
    const ins = this.inst.get(id); if (!ins) return null;
    try { const j = HL.parseBook(await this.t.info({ type: 'l2Book', coin: ins.coin })); if (j) this.takeBook(j, Date.now(), 'rest'); } catch (e) { if (!e.quiet) console.error('[trade] l2Book', id, e.message); }
    const b2 = this.books.get(id); return b2 && Date.now() - b2.t <= maxAge ? b2 : null;
  }
  book(id) { return this.books.get(id) || null; }
  // a walk of sz on side (buy walks the asks) within bound (null: none) needs more than a fast top's levels: that side is full (5
  // levels, so deeper ones exist), all 5 are within the bound, and together they hold less than sz
  needsDepth(book, side, sz, bound) {
    const L = (side === 'buy' ? book.asks : book.bids) || []; if (L.length < FAST_LEVELS) return false; let held = 0;
    for (let i = 0; i < FAST_LEVELS; i++) { const px = L[i][0]; if (bound != null && (side === 'buy' ? px > bound : px < bound)) return false; held += L[i][1]; }
    return held + 1e-12 < sz;
  }
  // the book for a walk (engine fills, max size at market, liquidation): a fast book whose levels under the top are older than
  // bookDeepStaleMs (6 s), when the walk needs more than the top 5 levels, gets one REST l2Book read first (the normal l2Book tier):
  // newer than the top it becomes the book; older, its levels go under the fast top. Any failure: the book as it was.
  // Bounded so a slow Hyperliquid never stacks waits in one price pass (engine processMarket runs a market's orders one by one):
  //   - the read waits at most bookDepthTimeoutMs (TRADE_BOOK_DEPTH_TIMEOUT_MS, 1.2 s), not hl.js's 8 s
  //   - after a timeout or a failure the market is not read again for bookDepthCoolMs (TRADE_BOOK_DEPTH_COOL_MS, 10 s): walks in
  //     that time take the book held at once (counted 'cooled'); a budget refusal or 429 hold fails at once, so it sets no cooldown
  //   - one read per market at a time: callers that ask while it runs wait for that read (counted 'shared') and each compares the
  //     answer with its own book
  // Never throws. Counters per market (st.dx) and for all markets (depthWin) go into the minute line and bookStats().
  async depthFor(id, book, side, sz, bound) {
    if (!book || !book.fast || !(sz > 0)) return book;
    if (book.deepAt && Date.now() - book.deepAt <= this.bookDeepStaleMs) return book;
    if (!this.needsDepth(book, side, sz, bound)) return book;
    const ins = this.inst.get(id); if (!ins) return book; const st = this.bkOf(id);
    let p = this.depthIn.get(id);
    if (p) this.depthNote(st, 'shared');
    else {
      if (Date.now() < st.depthCoolUntil) { this.depthNote(st, 'cooled'); return book; }
      p = this.readDepth(id, ins, st); this.depthIn.set(id, p);
      p.then(() => { if (this.depthIn.get(id) === p) this.depthIn.delete(id); });
    }
    if (!(await p)) return book;
    const b2 = this.books.get(id); return b2 && b2.t >= book.t ? b2 : book;
  }
  // one REST depth read for a market -> true when an answer was taken (never rejects)
  async readDepth(id, ins, st) {
    const t0 = Date.now(); this.stats.depthReads = (this.stats.depthReads || 0) + 1; this.depthNote(st, 'reads');
    try {
      const j = HL.parseBook(await this.t.info({ type: 'l2Book', coin: ins.coin }, undefined, { timeoutMs: this.bookDepthTimeoutMs }));
      if (j) this.takeBook(j, Date.now(), 'rest');
      const ms = Date.now() - t0; st.dx.maxMs = Math.max(st.dx.maxMs, ms); this.depthWin.maxMs = Math.max(this.depthWin.maxMs, ms);
      st.depthCoolUntil = 0; this.depthNote(st, 'ok'); return true;
    } catch (e) {
      const cool = Math.round(this.bookDepthCoolMs / 1000);
      if (e && e.code === 'HL_TIMEOUT') {
        st.depthCoolUntil = Date.now() + this.bookDepthCoolMs; this.depthNote(st, 'timeouts');
        this.warn('bookDepthTimeout', `order book depth over REST for ${id}: no answer within ${this.bookDepthTimeoutMs} ms; fills use the book held, and that market's depth is not read again for ${cool} s`);
      } else if (e && (e.quiet || e.code === 'HL_BUDGET')) this.depthNote(st, 'busy');
      else {
        st.depthCoolUntil = Date.now() + this.bookDepthCoolMs; this.depthNote(st, 'fails');
        this.warn('bookDepth', `order book depth over REST for ${id}: ${e && e.message}; fills use the book held, and that market's depth is not read again for ${cool} s`);
      }
      return false;
    }
  }
  depthNote(st, k) { st.dx[k]++; this.depthWin[k]++; if (k !== 'reads' && k !== 'ok') { const n = 'depth' + k[0].toUpperCase() + k.slice(1); this.stats[n] = (this.stats[n] || 0) + 1; } }
  // recent prints: from memory (the trades subscription); one REST read, cached 30 s, only for a market someone is watching
  async recentTrades(id) {
    const P = this.prints.get(id) || []; if (P.length >= 20 || !this.watched(id)) return P.slice(-50);
    const ins = this.inst.get(id); if (!ins) return [];
    const R = await this.cached('rt:' + id, 30000, async () => HL.parseTrades(await this.t.info({ type: 'recentTrades', coin: ins.coin })).filter((x) => this.guard.near(id, x.px)).slice(-50)).catch(() => []);
    return R.concat(P).sort((a, b) => a.t - b.t).slice(-50);
  }
  // Candles: always the last BARS bars per market and interval (one cache entry each; callers slice what they need). The newest
  // bar is kept current by the candle subscription (liveBar), so a watched chart is refetched only when its cache is old and has
  // had no live bar for 15 s. prio: hl.js Budget's candle priority, 'chart' for the chart a viewer waits on, 'bulk' for sparklines
  // and the 24 h high / low (none: the ordinary low tier).
  async candles(id, iv, n = Feed.BARS, prio) {
    const ins = this.inst.get(id); if (!ins || !HL.IV_MS[iv]) return [];
    const k = id + '|' + iv; const c = this.bars.get(k); const now = Date.now(); const ttl = iv === '1m' ? 20000 : iv === '5m' ? 60000 : 120000;
    if (c && c.bars && (now - c.at < ttl || now - c.live < 15000)) return c.bars.slice(-n);
    if (c && c.p) return (await c.p).slice(-n);
    const ms = HL.IV_MS[iv]; const req = { coin: ins.coin, interval: iv, startTime: now - ms * Feed.BARS, endTime: now };
    const e = c || {}; e.p = this.t.info({ type: 'candleSnapshot', req }, prio).then((j) => (j || []).map(HL.parseCandle).filter(Boolean)); this.bars.set(k, e);
    try { const bars = await e.p; Object.assign(e, { bars, at: Date.now(), live: e.live || 0 }); if (this.bars.size > 3000) this.bars.clear(); return bars.slice(-n); }
    catch (err) { if (e.bars) return e.bars.slice(-n); this.bars.delete(k); throw err; } finally { e.p = null; }
  }
  liveBar(id, b) {
    const e = this.bars.get(id + '|' + b.iv); if (!e || !e.bars || !e.bars.length) return; const L = e.bars; const last = L[L.length - 1];
    if (b.t === last.t) L[L.length - 1] = b; else if (b.t > last.t) { L.push(b); if (L.length > Feed.BARS) L.shift(); } e.live = Date.now();
  }
  // 24-hour high and low: from the cached hourly bars and the live mid; fetched only for a market someone is watching
  async stats24(id) {
    const q = this.q.get(id) || {}; const e = this.bars.get(id + '|1h'); let L = e && e.bars ? e.bars : null;
    if (!L && this.watched(id)) L = await this.candles(id, '1h', Feed.BARS, 'bulk').catch(() => null);
    const lst = (L || []).filter((x) => x.t > Date.now() - 24 * 3600e3 - 3600e3).slice(-24);
    if (!lst.length) return { high: null, low: null };
    return { high: Math.max(...lst.map((x) => x.h), q.mid || 0), low: Math.min(...lst.map((x) => x.l), q.mid || Infinity) };
  }
  async cached(k, ms, fn) {
    const c = this.cache.get(k); if (c && Date.now() - c.at < ms) return c.p;
    const p = fn(); this.cache.set(k, { at: Date.now(), p }); if (this.cache.size > 2000) this.cache.clear();
    try { return await p; } catch (e) { this.cache.delete(k); throw e; }
  }
}

// The process-wide feed (lazy). TRADE_FEED picks the transport; production defaults to Hyperliquid.
let FEED = null;
function mode() {
  const v = String(process.env.TRADE_FEED || '').toLowerCase(); const prod = process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
  // Made-up prices are never served on the live site: replay is for local copies only.
  if (prod) return 'hyperliquid';
  if (v === 'hyperliquid' || v === 'replay') return v; return 'replay';
}
function get() {
  if (FEED) return FEED;
  const m = mode(); const transport = m === 'hyperliquid' ? HL.live() : require('./replay').create();
  FEED = new Feed({ transport }); console.log('[trade] price feed: ' + m); return FEED;
}
const set = (f) => { FEED = f; };

Feed.BARS = 500;
// depth-read counters (depthFor): reads started, ok answers, timeouts, other failures, budget / 429 refusals, calls skipped in a
// market's cooldown, calls that joined a read already running, and the slowest answer (ms)
Feed.depthZero = () => ({ reads: 0, ok: 0, timeouts: 0, fails: 0, busy: 0, cooled: 0, shared: 0, maxMs: 0 });
Feed.depthText = (d) => (!d || !(d.reads || d.cooled || d.shared) ? '' : `depth reads ${d.reads}${d.reads ? ` (${d.ok} ok${d.maxMs ? ', slowest ' + (d.maxMs / 1000).toFixed(1) + ' s' : ''}${d.timeouts ? ', ' + d.timeouts + ' timed out' : ''}${d.fails ? ', ' + d.fails + ' failed' : ''}${d.busy ? ', ' + d.busy + ' busy' : ''})` : ''}${d.cooled ? `, ${d.cooled} skipped in cooldown` : ''}${d.shared ? `, ${d.shared} shared a read` : ''}`);
// Production starts the feed and engine only when asked: TRADE_ON=1, or TRADE_FEED set on purpose. TRADE_OFF=1 always wins.
// Outside production they run unless TRADE_OFF=1. While off, trade.<base> shows a Coming Soon page and /api/trade answers 503.
function enabled() {
  if (process.env.TRADE_OFF === '1') return false;
  const prod = process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
  return !prod || process.env.TRADE_ON === '1' || String(process.env.TRADE_FEED || '').trim().toLowerCase() === 'hyperliquid';
}

module.exports = { Guard, Feed, get, set, mode, enabled };
