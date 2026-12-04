// FundedSky Trade: the simulated execution engine. Server-side and authoritative: every fill, fee, funding payment and
// liquidation happens here, on prices from server/trade/feed.js, and is written to Postgres (server/trade/schema.sql).
//
// Orders      market: walks our copy of the Hyperliquid book from the best price for the full size (that walk is the slippage);
//                     levels more than maxSlipPct (5%) from the mid are not used and any rest is cancelled (immediate or cancel).
//             limit:  a price that crosses the book fills at once as a taker (walking the book, never past the limit price),
//                     the rest waits and fills in full at its price, as a maker, once the best price on the other side reaches it.
//             tp/sl:  reduce-only triggers on the mark price; they then close like a market order. Placed with an entry order,
//                     they wait until it fills. A position that goes flat cancels its reduce-only orders.
//             cid:    the browser's id for the order; the same cid twice on one account returns the first order (no double fill).
// Margin      cross margin for v1 (one pool per account; isolated can come later): equity = balance + unrealized P&L;
//             initial margin = |size| x mark / leverage; maintenance = |size| x mark / (2 x Hyperliquid's max leverage), the
//             same rule Hyperliquid uses. Open limit orders reserve their margin. An order is refused when
//             equity - margin in use - reserved < its margin + fee.
// Leverage    per market, 1 to min(Hyperliquid max, TRADE_LEV_CAP 20), chosen with setLeverage (default 10 or the max if lower).
// Fees        taker / maker basis points on notional (kv trade.cfg; defaults 4.5 / 1.5).
// Funding     on the hour, every position opened before that hour pays or gets size x oracle x hourly rate (trade_funding,
//             one row per account, market and hour, so a second run of the same hour does nothing).
// Liquidation equity below maintenance: every order is cancelled and every position closed at market; the account is flagged
//             'liquidated' and the trader resets it. A negative balance is set to 0 (practice money). Never while one of its
//             markets is halted (stale prices); it is tried again as soon as prices are fresh.
// Concurrency every change to an account runs in one transaction that first locks its trade_accounts row (locked()).
'use strict';

const EventEmitter = require('events');
const INS = require('./instruments');
const POL = require('./policy');
const { bad } = require('../util');

const DEF = { startBalance: 50000, takerBps: 4.5, makerBps: 1.5, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000 };
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const r10 = (x) => Math.round(x * 1e10) / 1e10;
const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const mmrOf = (ins) => 1 / (2 * Math.max(1, (ins && ins.hlMaxLev) || 1));

// ---------- pure helpers (unit-tested) ----------
// Walks book levels ([[px, sz], ...] best first) for sz. stopPx: never past this price (limit price or the slippage bound).
// fillRest: anything the book cannot cover fills at the last level used (liquidation and triggers must close).
function walk(levels, sz, side, stopPx, fillRest) {
  let left = sz, ntl = 0, filled = 0, last = null; const best = levels.length ? levels[0][0] : null;
  for (const [px, q] of levels) {
    if (left <= 1e-12) break;
    if (stopPx != null && (side === 'buy' ? px > stopPx + 1e-12 : px < stopPx - 1e-12)) break;
    const take = Math.min(left, q); ntl += take * px; filled += take; left -= take; last = px;
  }
  if (fillRest && left > 1e-12) { const px = last != null ? last : best; if (px != null) { ntl += left * px; filled += left; left = 0; } }
  return { filled: r10(filled), avg: filled > 0 ? ntl / filled : null, best, worst: last, rest: r10(Math.max(0, left)) };
}
// New position after a fill. pos: { sz (signed), entry } or null. -> { sz, entry, realized, flipped, opened }
function applyFill(pos, side, sz, px) {
  const old = pos ? pos.sz : 0; const e = pos ? pos.entry : 0; const d = side === 'buy' ? sz : -sz;
  if (!old || sgn(old) === sgn(d)) { const n = old + d; return { sz: r10(n), entry: (Math.abs(old) * e + sz * px) / Math.abs(n), realized: 0, flipped: false, opened: !old }; }
  const close = Math.min(Math.abs(old), sz); const realized = close * (px - e) * sgn(old); const rest = sz - close;
  if (rest > 1e-12) return { sz: r10(sgn(d) * rest), entry: px, realized, flipped: true, opened: true };
  const n = r10(old + d); return { sz: n, entry: n ? e : 0, realized, flipped: false, opened: false };
}
// Account summary from its rows and current prices. P: position rows; O: open order rows; quote(id) and inst(id) from the feed.
function summary(acct, P, O, quote, inst) {
  const bal = +acct.balance; let upnl = 0, used = 0, maint = 0, ntl = 0; const pos = [];
  for (const p of P) {
    const q = quote(p.market) || {}; const ins = inst(p.market); const mark = q.mark || +p.entry_px; const sz = +p.sz;
    const u = sz * (mark - +p.entry_px); const n = Math.abs(sz) * mark; upnl += u; ntl += n; used += n / p.lev; maint += n * mmrOf(ins);
    pos.push({ market: p.market, sz, entry: +p.entry_px, mark, lev: p.lev, upnl: r6(u), margin: r6(n / p.lev), notional: r6(n), realized: +p.realized, funding: +p.funding, openedAt: p.opened_at, halted: !!q.halted, roe: n ? r6(u / (n / p.lev)) : 0 });
  }
  let reserved = 0; for (const o of O || []) if (o.type === 'limit' && o.status === 'open' && !o.reduce_only) reserved += (+o.sz - +o.filled_sz) * +o.px / (o.lev || 1);
  const equity = bal + upnl; const free = equity - used - reserved;
  for (const p of pos) {
    const others = equity - maint; const mmr = mmrOf(inst(p.market)); const s = p.sz; let liq = null;
    if (s > 0) liq = p.mark - others / (s * (1 - mmr)); else if (s < 0) liq = p.mark + others / (-s * (1 + mmr));
    p.liqPx = liq != null && liq > 0 && Number.isFinite(liq) ? liq : null;
  }
  const health = equity > 0 ? Math.max(0, Math.min(1, 1 - maint / equity)) : 0;
  return { balance: r6(bal), upnl: r6(upnl), equity: r6(equity), used: r6(used), reserved: r6(reserved), maint: r6(maint), free: r6(free), notional: r6(ntl), lev: equity > 0 ? r6(ntl / equity) : 0, health: r6(health), positions: pos };
}

// ---------- engine ----------
function create(o) {
  const db = o.db; const feed = o.feed; const audit = o.audit || (async () => {}); const E = new EventEmitter(); E.setMaxListeners(0);
  let cfg = Object.assign({}, DEF, o.cfg || {}); let cfgAt = 0;
  async function config() {
    if (o.cfg || Date.now() - cfgAt < 30000) return cfg;
    try { const r = await db.one("SELECT v FROM kv WHERE k='trade.cfg'"); const v = (r && r.v) || {}; const c = Object.assign({}, DEF); for (const k of Object.keys(DEF)) if (Number.isFinite(+v[k]) && +v[k] >= 0) c[k] = +v[k]; cfg = c; } catch (e) { /* keep the last */ }
    cfgAt = Date.now(); return cfg;
  }
  const inst = (id) => feed.instrument(id); const quote = (id) => feed.quote(id);
  const levOf = (a, m) => { const ins = inst(m); const L = (a.lev || {})[m]; const max = ins ? ins.maxLev : 1; return Math.max(1, Math.min(max, parseInt(L, 10) || Math.min(cfg.defaultLev, max))); };

  // in-memory index of what the price loop has to look at: open orders and positions by market
  const byMarket = new Map(); // market -> { orders: Map(id -> row), accts: Set(acctId) }
  const acctMarkets = new Map(); // acctId -> Set(market) it appears in
  const acctCache = new Map(); // acctId -> { a: account row, P: position rows }, refreshed after every committed change (hot-path liquidation checks)
  const watched = new Set();
  const slot = (m) => { let s = byMarket.get(m); if (!s) { s = { orders: new Map(), accts: new Set() }; byMarket.set(m, s); } return s; };
  async function refresh(acctId) {
    for (const m of acctMarkets.get(acctId) || []) { const s = byMarket.get(m); if (!s) continue; s.accts.delete(acctId); for (const [id, r] of s.orders) if (r.acct_id === acctId) s.orders.delete(id); }
    const ms = new Set();
    const [a, P, O] = await Promise.all([db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]), db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [acctId]), db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status='open'", [acctId])]);
    if (a && P.length) acctCache.set(acctId, { a, P }); else acctCache.delete(acctId);
    for (const p of P) { slot(p.market).accts.add(acctId); ms.add(p.market); }
    for (const r of O) { slot(r.market).orders.set(r.id, r); ms.add(r.market); }
    acctMarkets.set(acctId, ms); syncWatch();
  }
  function syncWatch() {
    const need = new Set(); for (const [m, s] of byMarket) if (s.orders.size || s.accts.size) need.add(m); else byMarket.delete(m);
    // a market the feed does not know yet (cold start before its market list loaded) is tried again on the next 'markets' event
    for (const m of need) if (!watched.has(m) && feed.watch && feed.watch(m, 'book')) { feed.watch(m, 'ctx'); watched.add(m); }
    for (const m of [...watched]) if (!need.has(m)) { if (feed.unwatch) { feed.unwatch(m, 'book'); feed.unwatch(m, 'ctx'); } watched.delete(m); }
  }
  const changed = async (acctId, userId) => { await refresh(acctId).catch((e) => console.error('[trade] refresh', e.message)); E.emit('acct', acctId, userId); };

  // one transaction holding the account's row lock; fn(t, acct, positions, openOrders)
  async function locked(acctId, fn) {
    const out = await db.tx(async (t) => {
      const a = await t.one('SELECT * FROM trade_accounts WHERE id=$1 FOR UPDATE', [acctId]); if (!a) bad('That trading account was not found.', 404);
      const P = await t.all('SELECT * FROM trade_positions WHERE acct_id=$1 ORDER BY market', [acctId]);
      const O = await t.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') ORDER BY id", [acctId]);
      const r = await fn(t, a, P, O); await t.q('UPDATE trade_accounts SET balance=$2, updated_at=now() WHERE id=$1', [a.id, r6(+a.balance)]); return { r, a };
    });
    await changed(acctId, out.a.user_id); return out.r;
  }

  // a fill inside locked(): position, balance, the fill row and the order's progress
  async function fill(t, a, P, O, f) {
    const c = await config(); const bps = f.liquidity === 'maker' ? c.makerBps : c.takerBps;
    const fee = r6(f.sz * f.px * bps / 1e4); const i = P.findIndex((p) => p.market === f.market); const pos = i >= 0 ? P[i] : null;
    const n = applyFill(pos ? { sz: +pos.sz, entry: +pos.entry_px } : null, f.side, f.sz, f.px);
    a.balance = r6(+a.balance + n.realized - fee);
    const lev = levOf(a, f.market);
    if (!n.sz) { await t.q('DELETE FROM trade_positions WHERE acct_id=$1 AND market=$2', [a.id, f.market]); if (i >= 0) P.splice(i, 1); }
    else {
      const row = await t.one(`INSERT INTO trade_positions(acct_id,market,sz,entry_px,lev,realized,opened_at) VALUES($1,$2,$3,$4,$5,$6,now())
        ON CONFLICT (acct_id,market) DO UPDATE SET sz=$3, entry_px=$4, lev=$5, realized=trade_positions.realized+$6, opened_at=CASE WHEN $7 THEN now() ELSE trade_positions.opened_at END, updated_at=now() RETURNING *`, [a.id, f.market, n.sz, r10(n.entry), lev, r6(n.realized), n.opened]);
      if (i >= 0) P[i] = row; else P.push(row);
    }
    const slip = f.bookPx ? r6(Math.abs(f.px / f.bookPx - 1) * 1e4) : null; const q = quote(f.market) || {};
    const fr = await t.one('INSERT INTO trade_fills(acct_id,epoch,order_id,market,side,px,sz,fee,liquidity,kind,realized,mark_px,book_px,slip_bps,balance_after) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *',
      [a.id, a.epoch, f.orderId || null, f.market, f.side, f.px, f.sz, fee, f.liquidity || 'taker', f.kind || 'trade', r6(n.realized), q.mark || null, f.bookPx || null, slip, a.balance]);
    if (f.orderId) {
      await t.q('UPDATE trade_orders SET filled_sz=filled_sz+$2, avg_px=CASE WHEN filled_sz+$2 > 0 THEN (COALESCE(avg_px,0)*filled_sz + $3*$2)/(filled_sz+$2) END, updated_at=now() WHERE id=$1', [f.orderId, f.sz, f.px]);
      await t.q("UPDATE trade_orders SET status='open', updated_at=now() WHERE parent_id=$1 AND status='waiting'", [f.orderId]);
    }
    if (!n.sz) await t.q("UPDATE trade_orders SET status='cancelled', reason='Position closed', updated_at=now() WHERE acct_id=$1 AND market=$2 AND reduce_only AND status IN ('open','waiting') AND id <> COALESCE($3, 0)", [a.id, f.market, f.orderId || null]);
    return fr;
  }

  // ---------- accounts ----------
  async function ensurePractice(userId) {
    const c = await config();
    let a = await db.one("SELECT * FROM trade_accounts WHERE user_id=$1 AND kind='practice'", [userId]);
    if (a) return a;
    a = await db.one("INSERT INTO trade_accounts(user_id,kind,start_balance,balance) VALUES($1,'practice',$2,$2) ON CONFLICT (user_id) WHERE kind='practice' DO NOTHING RETURNING *", [userId, c.startBalance]);
    if (a) { await audit(userId, 'trade.account.open', 'T' + a.id, { kind: 'practice', balance: c.startBalance }); return a; }
    return db.one("SELECT * FROM trade_accounts WHERE user_id=$1 AND kind='practice'", [userId]);
  }
  async function state(acctId) {
    const a = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]); if (!a) return null;
    const [P, O] = await Promise.all([db.all('SELECT * FROM trade_positions WHERE acct_id=$1 ORDER BY market', [acctId]), db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') ORDER BY id DESC", [acctId])]);
    const c = await config(); const s = summary(a, P, O, quote, inst);
    return { acct: { id: a.id, kind: a.kind, status: a.status, start: +a.start_balance, epoch: a.epoch, resets: a.resets, liquidatedAt: a.liquidated_at, lev: a.lev || {} }, sum: s, orders: O.map(orderOut), fees: { taker: c.takerBps, maker: c.makerBps }, defaultLev: c.defaultLev };
  }
  const orderOut = (r) => ({ id: r.id, cid: r.cid, market: r.market, side: r.side, type: r.type, px: r.px, trig: r.trigger_px, sz: r.sz, filled: +r.filled_sz, avg: r.avg_px, reduceOnly: r.reduce_only, parent: r.parent_id, status: r.status, reason: r.reason, lev: r.lev, at: r.created_at, upd: r.updated_at });
  async function history(acctId, kind) {
    const a = await db.one('SELECT epoch FROM trade_accounts WHERE id=$1', [acctId]); if (!a) return [];
    if (kind === 'fills') return (await db.all('SELECT * FROM trade_fills WHERE acct_id=$1 AND epoch=$2 ORDER BY id DESC LIMIT 200', [acctId, a.epoch])).map((f) => ({ id: f.id, order: f.order_id, market: f.market, side: f.side, px: +f.px, sz: +f.sz, fee: +f.fee, liquidity: f.liquidity, kind: f.kind, realized: +f.realized, slipBps: f.slip_bps, at: f.created_at }));
    if (kind === 'funding') return (await db.all('SELECT * FROM trade_funding WHERE acct_id=$1 AND epoch=$2 ORDER BY id DESC LIMIT 200', [acctId, a.epoch])).map((f) => ({ market: f.market, hour: f.hour, rate: +f.rate, oracle: +f.oracle_px, sz: +f.sz, amount: +f.amount }));
    return (await db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND epoch=$2 AND status NOT IN ('open','waiting') ORDER BY updated_at DESC, id DESC LIMIT 200", [acctId, a.epoch])).map(orderOut);
  }

  // ---------- orders ----------
  const CID = /^[A-Za-z0-9_-]{8,64}$/;
  function parse(input) {
    const b = input || {}; const m = String(b.market || ''); const ins = INS.ID_RE.test(m) ? inst(m) : null;
    if (!ins) bad('That market is not available.');
    if (!CID.test(String(b.cid || ''))) bad('The order is missing its id. Refresh the page and try again.');
    const side = b.side === 'buy' || b.side === 'sell' ? b.side : bad('Choose Buy / Long or Sell / Short.');
    const type = b.type === 'market' || b.type === 'limit' ? b.type : bad('Choose Market or Limit.');
    const sz0 = +b.sz; if (!(sz0 > 0) || !Number.isFinite(sz0)) bad('Enter a size above zero.');
    const sz = INS.roundSz(sz0, ins.szDec); if (!(sz > 0)) bad(`The smallest size for ${ins.label} is ${10 ** -ins.szDec}.`);
    let px = null; if (type === 'limit') { const p = +b.px; if (!(p > 0) || !Number.isFinite(p)) bad('Enter a limit price.'); px = INS.roundPx(p, ins.szDec); }
    const opt = (k) => (b[k] == null || b[k] === '' ? null : +b[k] > 0 && Number.isFinite(+b[k]) ? INS.roundPx(+b[k], ins.szDec) : bad(`Enter a valid ${k === 'tp' ? 'take profit' : 'stop loss'} price.`));
    return { ins, market: m, cid: String(b.cid), side, type, sz, px, reduceOnly: b.reduceOnly === true, tp: opt('tp'), sl: opt('sl') };
  }
  const halted = (ins) => { const q = quote(ins.id); if (!q || q.halted) bad(`Trading in ${ins.label} is paused because its price feed is not live${q && q.haltWhy ? ' (' + q.haltWhy + ')' : ''}. Try again in a moment.`, 409); return q; };
  const active = (a) => { if (a.status === 'liquidated') bad('This practice account was liquidated. Reset it to trade again.', 409); if (a.status !== 'active') bad('This account cannot trade right now.', 409); };

  async function placeOrder(acctId, input) {
    const c = await config(); const o = parse(input); const { ins } = o;
    // an order already made with this cid is returned as it is, before any price checks
    const dup = await db.one('SELECT * FROM trade_orders WHERE acct_id=$1 AND cid=$2', [acctId, o.cid]); if (dup) return { order: orderOut(dup), dup: true };
    halted(ins);
    const book = await feed.bookFor(o.market, c.bookMaxAge);
    if (o.type === 'market' && !book) bad(`There is no live order book for ${ins.label} right now. Try again in a moment.`, 409);
    return locked(acctId, async (t, a, P, O) => {
      const again = await t.one('SELECT * FROM trade_orders WHERE acct_id=$1 AND cid=$2', [a.id, o.cid]); if (again) return { order: orderOut(again), dup: true };
      active(a); POL.forAccount(a).preOrder(a, o);
      const q = halted(ins); const lev = levOf(a, o.market);
      if (O.filter((x) => x.status === 'open').length >= c.maxOpenOrders) bad(`You can have at most ${c.maxOpenOrders} open orders.`);
      const pos = P.find((p) => p.market === o.market); const psz = pos ? +pos.sz : 0; const dirn = o.side === 'buy' ? 1 : -1;
      let sz = o.sz;
      if (o.reduceOnly) { if (!psz || sgn(psz) === dirn) bad('A reduce-only order can only make an open position smaller.'); sz = Math.min(sz, Math.abs(psz)); }
      // the price this order is likely to get, for the margin check: the book walk for market orders, the limit price otherwise
      const levels = book ? (o.side === 'buy' ? book.asks : book.bids) : [];
      const bound = q.mid * (1 + dirn * c.maxSlipPct);
      const est = o.type === 'market' ? walk(levels, sz, o.side, bound, false) : null;
      if (o.type === 'market' && !(est.filled > 0)) bad(`Not enough liquidity for ${ins.label} within ${c.maxSlipPct * 100}% of the price.`, 409);
      const refPx = o.type === 'market' ? est.avg : o.px;
      const ntl = sz * refPx; if (!o.reduceOnly && ntl < c.minNotional) bad(`The smallest order is $${c.minNotional} of value.`);
      const inc = !psz || sgn(psz) === dirn ? sz : Math.max(0, sz - Math.abs(psz));
      if (inc > 0 && (Math.abs(psz) + inc) * refPx > c.maxPositionNotional && (!psz || sgn(psz) === dirn)) bad(`A position can be at most $${c.maxPositionNotional.toLocaleString('en-US')} of value.`);
      const s = summary(a, P, O, quote, inst);
      const need = inc * refPx / lev + ntl * c.takerBps / 1e4;
      if (inc > 0 && s.free < need) bad(`Not enough margin. This order needs $${need.toFixed(2)} and you have $${Math.max(0, s.free).toFixed(2)} available.`);
      // TP / SL must be on the right side of the price this order opens at
      const isLong = dirn > 0;
      if (o.tp != null && (isLong ? o.tp <= refPx : o.tp >= refPx)) bad(`Take profit must be ${isLong ? 'above' : 'below'} the entry price for a ${isLong ? 'long' : 'short'}.`);
      if (o.sl != null && (isLong ? o.sl >= refPx : o.sl <= refPx)) bad(`Stop loss must be ${isLong ? 'below' : 'above'} the entry price for a ${isLong ? 'long' : 'short'}.`);
      const ord = await t.one('INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,px,sz,lev,reduce_only) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *', [a.id, a.epoch, o.cid, o.market, o.side, o.type, o.px, sz, lev, o.reduceOnly]);
      for (const [k, px] of [['tp', o.tp], ['sl', o.sl]]) if (px != null) {
        const dir = (k === 'tp') === isLong ? 'above' : 'below';
        await t.q("INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,trigger_px,trigger_dir,sz,lev,reduce_only,parent_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,true,$10,'waiting')", [a.id, a.epoch, o.cid + '~' + k, o.market, isLong ? 'sell' : 'buy', k, px, dir, lev, ord.id]);
      }
      const fills = [];
      const take = o.type === 'market' || (book && (isLong ? o.px >= book.asks[0][0] : o.px <= book.bids[0][0]));
      if (take && book) {
        const w = walk(levels, sz, o.side, o.type === 'market' ? bound : o.px, false);
        if (w.filled > 0) fills.push(await fill(t, a, P, O, { orderId: ord.id, market: o.market, side: o.side, sz: w.filled, px: w.avg, liquidity: 'taker', kind: o.reduceOnly ? 'close' : 'trade', bookPx: w.best }));
        const left = r10(sz - w.filled);
        if (o.type === 'market') await t.q("UPDATE trade_orders SET status=$2, reason=$3, updated_at=now() WHERE id=$1", [ord.id, left > 0 ? 'cancelled' : 'filled', left > 0 ? `Filled ${w.filled} of ${sz}; the rest was cancelled (not enough liquidity within ${c.maxSlipPct * 100}%).` : '']);
        else if (left <= 0) await t.q("UPDATE trade_orders SET status='filled', updated_at=now() WHERE id=$1", [ord.id]);
      }
      if (fills.length) await afterFill(t, a, P, O);
      return { order: orderOut(await t.one('SELECT * FROM trade_orders WHERE id=$1', [ord.id])), fills: fills.map((f) => ({ px: +f.px, sz: +f.sz, fee: +f.fee, slipBps: f.slip_bps })) };
    });
  }
  async function afterFill(t, a, P, O) { const s = summary(a, P, O, quote, inst); const r = POL.forAccount(a).afterFill(t, a, s); return r; }

  async function cancel(acctId, orderId) {
    if (!/^\d{1,18}$/.test(String(orderId))) bad('That order was not found.', 404);
    return locked(acctId, async (t, a) => {
      const r = await t.one("UPDATE trade_orders SET status='cancelled', reason='Cancelled by you', updated_at=now() WHERE id=$1 AND acct_id=$2 AND status IN ('open','waiting') RETURNING *", [orderId, a.id]);
      if (!r) { const x = await t.one('SELECT status FROM trade_orders WHERE id=$1 AND acct_id=$2', [orderId, a.id]); bad(x ? `That order is already ${x.status}.` : 'That order was not found.', x ? 409 : 404); }
      await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id=$1 AND status='waiting'", [r.id]);
      return { order: orderOut(r) };
    });
  }
  async function cancelAll(acctId, market) {
    return locked(acctId, async (t, a) => { const r = await t.q("UPDATE trade_orders SET status='cancelled', reason='Cancelled by you', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting') AND ($2::text IS NULL OR market=$2)", [a.id, market || null]); return { cancelled: r.rowCount }; });
  }
  async function closePosition(acctId, market, cid) {
    const p = await db.one('SELECT sz FROM trade_positions WHERE acct_id=$1 AND market=$2', [acctId, String(market || '')]); if (!p) bad('There is no open position in that market.', 404);
    return placeOrder(acctId, { market, cid, side: +p.sz > 0 ? 'sell' : 'buy', type: 'market', sz: Math.abs(+p.sz), reduceOnly: true });
  }
  async function setLeverage(acctId, market, lev) {
    const ins = INS.ID_RE.test(String(market || '')) ? inst(market) : null; if (!ins) bad('That market is not available.');
    const L = parseInt(lev, 10); if (!(L >= 1 && L <= ins.maxLev)) bad(`Leverage for ${ins.label} can be 1× to ${ins.maxLev}×.`);
    return locked(acctId, async (t, a, P, O) => {
      active(a); const pos = P.find((p) => p.market === market);
      if (pos) { const before = summary(a, P, O, quote, inst); const n = Math.abs(+pos.sz) * (quote(market) || {}).mark; const extra = n / L - n / pos.lev;
        if (extra > 0 && before.free < extra) bad(`Not enough margin to lower leverage to ${L}×: it needs $${extra.toFixed(2)} more and you have $${Math.max(0, before.free).toFixed(2)} available.`);
        await t.q('UPDATE trade_positions SET lev=$3, updated_at=now() WHERE acct_id=$1 AND market=$2', [a.id, market, L]); }
      const nl = Object.assign({}, a.lev || {}, { [market]: L }); await t.q('UPDATE trade_accounts SET lev=$2 WHERE id=$1', [a.id, JSON.stringify(nl)]); a.lev = nl;
      return { market, lev: L };
    });
  }
  async function reset(acctId, actorId) {
    const c = await config();
    const out = await locked(acctId, async (t, a) => {
      if (!POL.forAccount(a).resettable) bad('This account cannot be reset.', 403);
      const n = await t.q("UPDATE trade_orders SET status='cancelled', reason='Account reset', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [a.id]);
      const p = await t.all('DELETE FROM trade_positions WHERE acct_id=$1 RETURNING market, sz', [a.id]);
      const was = { balance: +a.balance, status: a.status, epoch: a.epoch, positions: p.length, orders: n.rowCount };
      a.balance = c.startBalance;
      await t.q("UPDATE trade_accounts SET status='active', start_balance=$2, epoch=epoch+1, resets=resets+1, liquidated_at=NULL, lev='{}' WHERE id=$1", [a.id, c.startBalance]);
      return was;
    });
    await audit(actorId, 'trade.account.reset', 'T' + acctId, out); return { ok: true };
  }

  // ---------- the price loop: resting limits, triggers, liquidation ----------
  const pending = new Map(); // market -> timer
  const busy = new Set();
  function onTick(m) { if (pending.has(m) || !byMarket.has(m)) return; const h = setTimeout(() => { pending.delete(m); bg(() => processMarket(m)); }, 200); if (h.unref) h.unref(); pending.set(m, h); }
  const bg = (fn) => Promise.resolve().then(() => (db.job ? db.job(fn) : fn())).catch((e) => console.error('[trade] engine', e && e.message));
  function crosses(r, q) {
    if (r.type === 'limit') return r.side === 'buy' ? q.ask <= +r.px : q.bid >= +r.px;
    if (r.type === 'tp' || r.type === 'sl') return r.trigger_dir === 'above' ? q.mark >= +r.trigger_px : q.mark <= +r.trigger_px;
    return false;
  }
  async function processMarket(m) {
    if (busy.has(m)) return; busy.add(m);
    try {
      const s = byMarket.get(m); const q = quote(m); if (!s || !q || q.halted) return;
      for (const r of [...s.orders.values()]) if (crosses(r, q)) await execResting(r.id, r.acct_id).catch((e) => console.error('[trade] order ' + r.id, e.message));
      for (const id of [...s.accts]) await checkLiqFast(id).catch((e) => console.error('[trade] liquidation check ' + id, e.message));
    } finally { busy.delete(m); }
  }
  async function execResting(orderId, acctId) {
    const r0 = await db.one("SELECT market, type FROM trade_orders WHERE id=$1 AND status='open'", [orderId]); if (!r0) return null;
    const book = r0.type === 'limit' ? null : await feed.bookFor(r0.market, cfg.bookMaxAge);
    // a trigger needs a book to close against; without one it waits for the next price (no lock taken)
    if (r0.type !== 'limit' && !book) return null;
    return locked(acctId, async (t, a, P, O) => {
      const r = await t.one("SELECT * FROM trade_orders WHERE id=$1 AND status='open' FOR UPDATE", [orderId]); if (!r) return null;
      const q = quote(r.market); if (!q || q.halted || !crosses(r, q) || a.status !== 'active') return null;
      if (r.type === 'limit') {
        const pos = P.find((p) => p.market === r.market); let sz = r10(+r.sz - +r.filled_sz);
        if (r.reduce_only) { const ps = pos ? +pos.sz : 0; if (!ps || (ps > 0) === (r.side === 'buy')) { await t.q("UPDATE trade_orders SET status='cancelled', reason='No position to reduce', updated_at=now() WHERE id=$1", [r.id]); return null; } sz = Math.min(sz, Math.abs(ps)); }
        const f = await fill(t, a, P, O, { orderId: r.id, market: r.market, side: r.side, sz, px: +r.px, liquidity: 'maker', kind: r.reduce_only ? 'close' : 'trade', bookPx: r.side === 'buy' ? q.ask : q.bid });
        await t.q("UPDATE trade_orders SET status='filled', updated_at=now() WHERE id=$1", [r.id]); await afterFill(t, a, P, O); return f;
      }
      // tp / sl: close at market (the whole position when sz is empty)
      const pos = P.find((p) => p.market === r.market); const ps = pos ? +pos.sz : 0;
      if (!ps || (ps > 0) === (r.side === 'buy')) { await t.q("UPDATE trade_orders SET status='cancelled', reason='No position to close', updated_at=now() WHERE id=$1", [r.id]); return null; }
      const sz = r.sz != null ? Math.min(+r.sz, Math.abs(ps)) : Math.abs(ps);
      const w = walk(r.side === 'buy' ? book.asks : book.bids, sz, r.side, null, true);
      const f = await fill(t, a, P, O, { orderId: r.id, market: r.market, side: r.side, sz: w.filled, px: w.avg, liquidity: 'taker', kind: r.type, bookPx: w.best });
      await t.q("UPDATE trade_orders SET status='filled', reason=$2, updated_at=now() WHERE id=$1", [r.id, (r.type === 'tp' ? 'Take profit' : 'Stop loss') + ' triggered at mark ' + q.mark]);
      await afterFill(t, a, P, O); return f;
    });
  }
  // liquidation: equity below maintenance (checked with fresh prices only; a halted market postpones it).
  // The price loop checks from memory (acctCache) and goes to the database only for an account that looks liquidatable;
  // liquidate() checks again under the row lock before closing anything.
  async function checkLiqFast(acctId) {
    const c = acctCache.get(acctId); if (!c || c.a.status !== 'active' || !c.P.length) return false;
    if (c.P.some((p) => { const q = quote(p.market); return !q || q.halted; })) return false;
    const s = summary(c.a, c.P, [], quote, inst); const pol = POL.forAccount(c.a).onEquity(c.a, s);
    if (s.equity >= s.maint && !pol) return false;
    return liquidate(acctId, pol ? pol.breach : null);
  }
  async function checkLiq(acctId) {
    const a = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]); if (!a || a.status !== 'active') return false;
    const P = await db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [acctId]); if (!P.length) return false;
    if (P.some((p) => { const q = quote(p.market); return !q || q.halted; })) return false;
    const s = summary(a, P, [], quote, inst); const pol = POL.forAccount(a).onEquity(a, s);
    if (s.equity >= s.maint && !pol) return false;
    return liquidate(acctId, pol ? pol.breach : null);
  }
  async function liquidate(acctId, why) {
    const P0 = await db.all('SELECT market FROM trade_positions WHERE acct_id=$1', [acctId]); const books = {};
    for (const p of P0) { books[p.market] = await feed.bookFor(p.market, cfg.bookMaxAge); if (!books[p.market]) return false; }
    let info = null;
    await locked(acctId, async (t, a, P, O) => {
      if (a.status !== 'active' || !P.length) return;
      const s = summary(a, P, O, quote, inst); if (!why && s.equity >= s.maint) return;
      if (P.some((p) => !books[p.market] || (quote(p.market) || {}).halted)) return;
      await t.q("UPDATE trade_orders SET status='cancelled', reason='Liquidation', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [a.id]);
      const closed = [];
      for (const p of [...P]) { const side = +p.sz > 0 ? 'sell' : 'buy'; const b = books[p.market]; const w = walk(side === 'buy' ? b.asks : b.bids, Math.abs(+p.sz), side, null, true);
        await fill(t, a, P, O, { market: p.market, side, sz: w.filled, px: w.avg, liquidity: 'taker', kind: 'liquidation', bookPx: w.best }); closed.push({ market: p.market, sz: +p.sz, px: r6(w.avg) }); }
      const shortfall = +a.balance < 0 ? r6(-a.balance) : 0; if (shortfall) a.balance = 0;
      await t.q("UPDATE trade_accounts SET status='liquidated', liquidated_at=now() WHERE id=$1", [a.id]);
      info = { user: a.user_id, equity: s.equity, maint: s.maint, closed, shortfall, balance: +a.balance, reason: why || 'Equity fell below maintenance margin' };
    });
    if (info) { await audit(null, 'trade.liquidated', 'T' + acctId, info); E.emit('liquidated', acctId, info.user); console.log(`[trade] account T${acctId} liquidated (equity ${info.equity}, maintenance ${info.maint})`); }
    return !!info;
  }

  // ---------- funding (hourly) ----------
  const HOUR = 3600e3;
  async function fundingRun(hourMs = Math.floor(Date.now() / HOUR) * HOUR) {
    const hour = new Date(hourMs); let paid = 0;
    const accts = await db.all('SELECT DISTINCT acct_id FROM trade_positions WHERE opened_at < $1', [hour]);
    for (const { acct_id: id } of accts) {
      try {
        await locked(id, async (t, a, P) => {
          if (a.status !== 'active') return;
          for (const p of P) {
            if (!(new Date(p.opened_at) < hour)) continue; const q = quote(p.market); if (!q || q.halted || !(q.oracle > 0) || !Number.isFinite(q.funding)) continue;
            const amt = r6(-(+p.sz) * q.oracle * q.funding);
            const ins = await t.one('INSERT INTO trade_funding(acct_id,epoch,market,hour,rate,oracle_px,sz,amount) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (acct_id,market,hour) DO NOTHING RETURNING id', [a.id, a.epoch, p.market, hour, q.funding, q.oracle, p.sz, amt]);
            if (!ins) continue; a.balance = r6(+a.balance + amt); paid++;
            await t.q('UPDATE trade_positions SET funding=funding+$3, updated_at=now() WHERE acct_id=$1 AND market=$2', [a.id, p.market, amt]);
          }
        });
      } catch (e) { console.error('[trade] funding T' + id, e.message); }
    }
    return paid;
  }
  // Each hour once in this process. No cross-server lock is needed: every payment runs under its account's row lock and the
  // UNIQUE (acct_id, market, hour) key, so a second server (or a rerun) running the same hour pays nothing twice.
  let lastHour = 0; let fundingBusy = false;
  async function fundingTick(now = Date.now()) {
    const h = Math.floor(now / HOUR) * HOUR; if (h <= lastHour || fundingBusy) return 0; fundingBusy = true;
    try { const n = await fundingRun(h); lastHour = h; if (n) console.log(`[trade] funding for ${new Date(h).toISOString()}: ${n} payments`); return n; }
    finally { fundingBusy = false; }
  }

  // ---------- start / stop ----------
  const timers = []; let listening = false;
  async function sweep() {
    for (const m of [...byMarket.keys()]) await processMarket(m);
  }
  async function start() {
    const ids = await db.all("SELECT DISTINCT acct_id FROM trade_positions UNION SELECT DISTINCT acct_id FROM trade_orders WHERE status='open'");
    for (const r of ids) await refresh(r.acct_id);
    if (!listening) { listening = true; feed.on('tick', onTick); feed.on('book', onTick); feed.on('ctx', onTick); feed.on('markets', syncWatch); }
    const every = (ms, fn) => { const h = setInterval(() => bg(fn), ms); if (h.unref) h.unref(); timers.push(h); };
    every(5000, sweep); every(60000, () => fundingTick()); setTimeout(() => bg(() => fundingTick()), 20000).unref();
  }
  function stop() { for (const h of timers) clearInterval(h); timers.length = 0; for (const h of pending.values()) clearTimeout(h); pending.clear(); if (listening) { feed.removeListener('tick', onTick); feed.removeListener('book', onTick); feed.removeListener('ctx', onTick); feed.removeListener('markets', syncWatch); listening = false; } }

  return Object.assign(E, { config, ensurePractice, state, history, placeOrder, cancel, cancelAll, closePosition, setLeverage, reset, processMarket, execResting, checkLiq, liquidate, fundingRun, fundingTick, sweep, start, stop, refresh, levOf, _index: byMarket });
}

let ENGINE = null;
function get() {
  if (ENGINE) return ENGINE;
  const db = require('../db'); const feed = require('./feed').get();
  ENGINE = create({ db, feed, audit: (actor, action, target, meta) => require('../core').audit(actor, action, target, meta).catch((e) => console.error('[trade] audit', e.message)) });
  return ENGINE;
}

module.exports = { create, get, walk, applyFill, summary, mmrOf, DEF };
