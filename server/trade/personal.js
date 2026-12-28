// FundedSky X: personal risk controls v1 (design docs/company/personal-risk.md; owner decisions Dec 28 2026, DECISIONS.md).
// Accounts on OUR engine only ('fs': Practice, evaluation, funded, competition). Engine (PTE) accounts answer "not available".
//
// Controls (table trade_personal, one row per trade account, made on first use; off by default):
//   Personal Daily Loss Limit (loss_limit, $)   equity <= day start equity - limit -> cancel opening orders, close every position like
//                                               a market order (book walk within maxSlipPct of the mid, after this trader's recently
//                                               taken depth: the same as a stop loss, never at the mark), lock new exposure until 00:00 UTC.
//   Daily Profit Lock (profit_lock, $)          equity - day start equity >= lock -> the same close and lock (owner: "close and lock").
//   Max Trades Per Day (max_trades)             a trade = one order that adds or flips exposure and fills at least partly (counted once,
//                                               from trade_fills: the order's first fill is today, kind 'trade', it opened, added or
//                                               flipped). At the limit: cancel opening orders, lock new exposure. Nothing is closed.
//   Lock Me Out (out_until)                     1 h, 4 h or until 00:00 UTC, starts at once; can be extended, never shortened or
//                                               cancelled by the trader; not cleared by the 00:00 reset. Opening orders are cancelled;
//                                               optional "Also Close My Positions" (out_close) closes them like the loss limit does.
// Day start equity: prop accounts use the firm's own base (trade_accounts.day_start_equity, the higher of balance and equity at
// 00:00 UTC; the check waits until the firm day has rolled). Practice has none, so it is the balance at 00:00 UTC (the balance less
// today's realized P&L, fees and funding in the current epoch, as engine.state shows today's P&L), stored in day_base per epoch.
//
// Common rules
//   - Only stricter: a value is validated against the firm's rules (loss limit below the firm daily loss limit, or below the room
//     to max loss when the plan has no daily limit). Firm checks always run first; a personal setting never changes rules, lines,
//     targets or payouts.
//   - A personal hit is never a breach: no status change, no breach_reason, no trade_events row (the bridge never sees it). Its own
//     state here (lock_until / lock_why / hit). Firm rules still judge the equity the closing fills leave (engine firmAfter).
//   - Tighten at once (and check at once: a tighter loss limit already passed closes positions now); loosen or remove at the next
//     00:00 UTC (pending / pending_at), shown and cancellable. Equal to the current value cancels a pending change of that field.
//   - Locked: cancels, reduce-only, closes and TP/SL always work; nothing that adds or flips exposure is placed (engine placeOrder),
//     modified (modifyOrder) or filled from a resting order (execResting cancels it).
//   - 00:00 UTC: settings persist; the day's hits, staff releases and a close still owed end. Lock Me Out runs to its own end.
//   - A halted market or stale price: the lock starts at once and the close waits (flat = true) until the price is live again
//     (price loop and every later check). Partial liquidity: stays locked, the rest closes on the next prices.
//   - Staff release (Back Office, admin or risk, reason required): only for a platform error. Ends today's lock and suppresses
//     the released control(s) until 00:00 UTC so it does not fire again at once on the same loss.
// Audit (target T<id>, server time UTC): trade.personal.set (changes now and pending), trade.personal.pending_cancelled,
// trade.personal.loosen_applied, trade.personal.hit (control, equity, line, base, closes with prices), trade.personal.flatten (a
// close owed that completed later), trade.personal.lock_me_out, trade.personal.lock_ended, trade.personal.release (staff).
'use strict';

const R = require('../rules');
const { bad, clean } = require('../util');

const FIELDS = ['lossLimit', 'profitLock', 'maxTrades'];
const COL = { lossLimit: 'loss_limit', profitLock: 'profit_lock', maxTrades: 'max_trades' };
const TITLE = { loss: 'Personal Daily Loss Limit', profit: 'Daily Profit Lock', trades: 'Max Trades Per Day', out: 'Lock Me Out' };
const BY = { loss: 'your Personal Daily Loss Limit', profit: 'your Daily Profit Lock', trades: 'your Max Trades Per Day', out: 'Lock Me Out' };
const DUR = { '1h': 3600e3, '4h': 4 * 3600e3, day: null };
const LIVE = ['active', 'paused'];
const MAX_USD = 1e7; const MAX_TRADES = 500;
const r2 = (x) => Math.round(x * 100) / 100;
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const nextMid = (now) => R.utcMidnight(now, 1);
const PROP = (a) => !!a && a.kind !== 'practice';
const notOurs = (a) => !!a && a.engine != null && a.engine !== 'fs';

// ---------- pure helpers (unit-tested) ----------
// 'HH:MM UTC', with the date in front when it is not today (UTC)
function whenText(d, now = new Date()) {
  const t = new Date(d); const hm = t.toISOString().slice(11, 16) + ' UTC';
  if (R.utcDay(t) === R.utcDay(now)) return hm;
  if (t.getTime() === nextMid(now).getTime()) return '00:00 UTC';
  return t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) + ', ' + hm;
}
// the sentence an order refused (or a resting order cancelled) while locked gets; it names the trader's own control
const lockMsg = (L, now) => `New trades are locked by ${BY[L.why] || 'your risk settings'} until ${whenText(L.until, now)}. You can still close positions, set take profit and stop loss, and cancel orders.`;

// The row as it is at `now` after the 00:00 UTC reset, ended locks and due loosening, without writing anything.
// -> { ...row, rolled (new day), ended: [{ why, until }], applied: { field: value } }
function effective(row, now = new Date()) {
  const e = Object.assign({}, row, { pending: Object.assign({}, obj(row.pending)), released: Object.assign({}, obj(row.released)), hit: row.hit ? Object.assign({}, row.hit) : null, ended: [], applied: null, rolled: false });
  const today = R.utcDay(now);
  if (e.day !== today) { e.rolled = true; e.dropped = !!e.flat; e.day = today; e.hit = null; e.released = {}; e.flat = false; e.day_base = null; e.base_epoch = null; }
  if (e.lock_until && new Date(e.lock_until) <= now) { e.ended.push({ why: e.lock_why, until: new Date(e.lock_until).toISOString() }); e.lock_until = null; e.lock_why = null; }
  if (e.out_until && new Date(e.out_until) <= now) { e.ended.push({ why: 'out', until: new Date(e.out_until).toISOString() }); e.out_until = null; e.out_close = false; }
  if (e.pending_at && new Date(e.pending_at) <= now && Object.keys(e.pending).length) {
    e.applied = {}; for (const f of FIELDS) if (Object.prototype.hasOwnProperty.call(e.pending, f)) { e[COL[f]] = e.pending[f]; e.applied[f] = e.pending[f]; }
    e.pending = {}; e.pending_at = null;
  } else if (e.pending_at && !Object.keys(e.pending).length) e.pending_at = null;
  return e;
}
// the lock in force now (the one that ends last), or null. Lock Me Out wins a tie.
function lockOf(e, now = new Date()) {
  const L = [];
  if (e.out_until && new Date(e.out_until) > now) L.push({ why: 'out', until: new Date(e.out_until) });
  if (e.lock_until && new Date(e.lock_until) > now) L.push({ why: e.lock_why || 'loss', until: new Date(e.lock_until) });
  if (!L.length) return null; L.sort((x, y) => y.until - x.until); return L[0];
}
// a value typed by the trader: undefined = not sent (keep), null or '' = remove, else a number
function valIn(v, f) {
  if (v === undefined) return undefined; if (v === null || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? parseFloat(v) : NaN;
  if (f === 'maxTrades') { if (!Number.isInteger(n) || n < 1 || n > MAX_TRADES) bad(`Enter Max Trades Per Day as a whole number from 1 to ${MAX_TRADES}.`); return n; }
  const name = f === 'lossLimit' ? 'Personal Daily Loss Limit' : 'Daily Profit Lock';
  if (!Number.isFinite(n) || n < 1 || n > MAX_USD) bad(`Enter the ${name} in dollars, at least $1.`);
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) bad(`Use at most two decimals for the ${name}.`);
  return r2(n);
}
// firm: { lossCap (the personal loss limit must be below it), capWhy ('daily' | 'max' | 'balance') }
function checkLoss(v, firm) {
  if (v == null || !firm || firm.lossCap == null) return;
  const cap = firm.lossCap; const usd = (x) => '$' + (+x).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  if (v >= cap - 1e-9) bad(firm.capWhy === 'daily' ? `Your Personal Daily Loss Limit must be below this account's daily loss limit of ${usd(cap)}.`
    : firm.capWhy === 'max' ? `Your Personal Daily Loss Limit must be below the room you have left to the max loss line today (${usd(cap)}).`
      : `Your Personal Daily Loss Limit must be below your balance at the start of the day (${usd(cap)}).`);
}
// stricter: a smaller limit, or a limit where there was none
const tighter = (cur, v) => v != null && (cur == null || v < cur - 1e-9);
// What a change does. input: { lossLimit, profitLock, maxTrades } (undefined keep, null remove, number set).
// -> { now: { field: v }, pending: the row's pending after the change, changes: [{ field, from, to, when: 'now' | 'next_day' | 'cancelled' }] }
function planChange(e, input, firm, now = new Date()) {
  const b = obj(input); const out = { now: {}, pending: Object.assign({}, obj(e.pending)), changes: [] };
  let any = false;
  for (const f of FIELDS) {
    const v = valIn(b[f], f); if (v === undefined) continue; any = true;
    if (f === 'lossLimit') checkLoss(v, firm);
    const cur = e[COL[f]] == null ? null : +e[COL[f]]; const had = Object.prototype.hasOwnProperty.call(out.pending, f);
    if (v === cur || (v != null && cur != null && Math.abs(v - cur) < 1e-9)) { if (had) { out.changes.push({ field: f, from: cur, to: out.pending[f], when: 'cancelled' }); delete out.pending[f]; } continue; }
    if (tighter(cur, v)) { out.now[f] = v; if (had) delete out.pending[f]; out.changes.push({ field: f, from: cur, to: v, when: 'now' }); continue; }
    out.pending[f] = v; out.changes.push({ field: f, from: cur, to: v, when: 'next_day' });
  }
  if (!any) bad('Choose a setting to change.');
  return out;
}
const hasAny = (e) => !!e && (e.loss_limit != null || e.profit_lock != null || e.max_trades != null || !!e.out_until || !!e.lock_until || !!e.flat || Object.keys(obj(e.pending)).length > 0);

// ---------- bound to one engine ----------
// x: { db, feed, quote, inst, summary, fresh, take, fill, firmAfter, config, locked, scopeIds, labelOf, onChange(acctId) }
function bind(x) {
  const db = x.db;
  const audit = (t, actor, a, action, meta) => t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, action, 'T' + a.id, JSON.stringify(meta)]);
  const goOf = (a) => (a.fs_account ? 'account?acct=' + a.fs_account : 'accounts');
  async function notify(t, a, title, body) { try { await require('../core').notify(t, a.user_id, title, body, goOf(a)); } catch (e) { console.error('[trade] personal notify', e.message); } }
  const SETS = (o) => { const k = Object.keys(o); return { sql: k.map((c, i) => `${c}=$${i + 2}`).join(', '), vals: k.map((c) => (c === 'pending' || c === 'released' || c === 'hit' ? (o[c] == null ? null : JSON.stringify(o[c])) : o[c])) }; };
  async function save(t, a, o) { if (!Object.keys(o).length) return; const s = SETS(o); await t.q(`UPDATE trade_personal SET ${s.sql}, updated_at=now() WHERE acct_id=$1`, [a.id, ...s.vals]); }

  // Practice's day start: the balance at 00:00 UTC in this epoch
  async function practiceBase(q, a, now) {
    const r = await q.one(`SELECT (SELECT COALESCE(sum(realized - fee), 0) FROM trade_fills WHERE acct_id=$1 AND epoch=$2 AND created_at >= $3) AS f,
      (SELECT COALESCE(sum(amount), 0) FROM trade_funding WHERE acct_id=$1 AND epoch=$2 AND created_at >= $3) AS u`, [a.id, a.epoch, R.utcMidnight(now)]);
    return r2(+a.balance - +r.f - +r.u);
  }
  // the day's base for the equity controls (null: not known yet, the check waits)
  function baseOf(a, e, now = new Date()) {
    if (PROP(a)) return a.day_start_equity != null && a.day_start_at && new Date(a.day_start_at) >= R.utcMidnight(now) ? +a.day_start_equity : null;
    return e.day_base != null && e.base_epoch === a.epoch ? +e.day_base : null;
  }
  // trades today (see the header): orders whose first fill is today and opened, added or flipped exposure
  async function countTrades(q, a, now = new Date()) {
    const r = await q.one(`SELECT count(*)::int n FROM (SELECT DISTINCT ON (order_id) order_id, created_at, side, sz, pos_before FROM trade_fills
      WHERE acct_id=$1 AND order_id IN (SELECT order_id FROM trade_fills WHERE acct_id=$1 AND created_at >= $2 AND kind='trade' AND order_id IS NOT NULL) ORDER BY order_id, id) f
      WHERE f.created_at >= $2 AND (f.pos_before IS NULL OR f.pos_before = 0 OR (f.pos_before > 0) = (f.side = 'buy') OR f.sz > abs(f.pos_before))`, [a.id, R.utcMidnight(now)]);
    return r ? r.n : 0;
  }

  // In the account's locked transaction: the row with the reset, ended locks and due loosening written (and audited). null: none.
  async function load(t, a, now = new Date()) {
    const row = await t.one('SELECT * FROM trade_personal WHERE acct_id=$1', [a.id]); if (!row) return null;
    const e = effective(row, now); const o = {};
    if (e.rolled) Object.assign(o, { day: e.day, hit: null, released: {}, flat: false, day_base: null, base_epoch: null });
    for (const L of e.ended) await audit(t, null, a, 'trade.personal.lock_ended', { control: L.why, until: L.until });
    if (e.rolled && e.dropped) await audit(t, null, a, 'trade.personal.lock_ended', { control: row.lock_why || 'flatten', flatDropped: true, note: 'A close still owed when the UTC day ended (market halted or no liquidity) was dropped with the day.' });
    if (row.lock_until && !e.lock_until) Object.assign(o, { lock_until: null, lock_why: null });
    if (row.out_until && !e.out_until) Object.assign(o, { out_until: null, out_close: false });
    if (e.applied) { Object.assign(o, { pending: {}, pending_at: null }); for (const f of Object.keys(e.applied)) o[COL[f]] = e.applied[f]; await audit(t, null, a, 'trade.personal.loosen_applied', { changes: Object.keys(e.applied).map((f) => ({ field: f, from: row[COL[f]] == null ? null : +row[COL[f]], to: e.applied[f] })) }); }
    else if (row.pending_at && !e.pending_at) o.pending_at = null;
    if (!PROP(a) && (e.day_base == null || e.base_epoch !== a.epoch)) { e.day_base = await practiceBase(t, a, now); e.base_epoch = a.epoch; o.day_base = e.day_base; o.base_epoch = a.epoch; }
    await save(t, a, o); return e;
  }
  async function ensure(t, a, now = new Date()) {
    await t.q('INSERT INTO trade_personal(acct_id, day) VALUES($1,$2) ON CONFLICT (acct_id) DO NOTHING', [a.id, R.utcDay(now)]);
    return load(t, a, now);
  }
  // cancel every waiting order that could add exposure (not reduce-only), and the TP / SL still waiting on them
  async function cancelOpening(t, a, O, why) {
    const c = await t.all("UPDATE trade_orders SET status='cancelled', reason=$2, updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting') AND NOT reduce_only RETURNING id", [a.id, why]);
    if (c.length) await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id = ANY($1::bigint[]) AND status='waiting'", [c.map((r) => r.id)]);
    if (O) { const gone = new Set(c.map((r) => String(r.id))); for (let i = O.length - 1; i >= 0; i--) if (gone.has(String(O[i].id)) || (O[i].parent_id != null && gone.has(String(O[i].parent_id)) && O[i].status === 'waiting')) O.splice(i, 1); }
    return c.length;
  }
  // Close every position like a market order: the book walk within maxSlipPct of the mid after this trader's recently taken depth
  // (engine take(), the same as a triggered stop loss), never at the mark. A halted or stale market, or a book that cannot cover
  // the size, leaves the rest open with flat = true (closed on the next live prices). -> [{ market, sz, px, slipBps }]
  // Books: never fetched while the row lock is held. books (Map market -> book) were read before the lock (prefetch, as liquidate
  // does); otherwise only the feed's cached book no older than bookMaxAge. None: that position waits for the next pass.
  async function flattenIn(t, a, e, P, O, books) {
    const c = await x.config(); const closed = [];
    const bookOf = (m) => { const b0 = books && books.get(m); if (b0) return b0; const b = x.feed.book ? x.feed.book(m) : null; return b && Date.now() - b.t <= c.bookMaxAge ? b : null; };
    for (const p of [...P]) {
      const q = x.quote(p.market); if (!q || q.halted || !(+q.mid > 0)) continue;
      const book = bookOf(p.market); if (!book) continue;
      const side = +p.sz > 0 ? 'sell' : 'buy'; const levels = (side === 'buy' ? book.asks : book.bids) || [];
      const bound = q.mid * (1 + (side === 'buy' ? 1 : -1) * c.maxSlipPct);
      const w = x.take(a, p.market, side, levels, Math.abs(+p.sz), bound); if (!(w.filled > 0)) continue;
      try { await x.fill(t, a, P, O, { market: p.market, side, sz: w.filled, px: w.avg, liquidity: 'taker', kind: 'personal', bookPx: w.best }); } catch (err) { w.release(); throw err; }
      closed.push({ market: p.market, sz: side === 'sell' ? w.filled : -w.filled, px: r6(w.avg), best: w.best, slipBps: w.best ? r2(Math.abs(w.avg / w.best - 1) * 1e4) : null });
    }
    // the firm rules judge the equity the closes leave (a gap or slippage past the firm line is a breach, which closes the rest;
    // an evaluation at its target passes)
    if (closed.length) await x.firmAfter(t, a, P, O);
    e.flat = P.length > 0 && LIVE.includes(a.status); await save(t, a, { flat: e.flat });
    return closed;
  }
  // a control fired: lock until 00:00 UTC, cancel opening orders, and for the loss limit and the profit lock close everything
  async function hitIn(t, a, e, P, O, kind, info, now, books) {
    const until = nextMid(now); const keep = e.lock_until && new Date(e.lock_until) > now;
    e.lock_until = keep && new Date(e.lock_until) > until ? e.lock_until : until; e.lock_why = keep ? e.lock_why : kind;
    e.hit = Object.assign({}, e.hit || {}, { [kind]: Object.assign({ at: now.toISOString() }, info) });
    const cancelled = await cancelOpening(t, a, O, `Cancelled: ${TITLE[kind]} reached`);
    await save(t, a, { lock_until: e.lock_until, lock_why: e.lock_why, hit: e.hit });
    let closed = [];
    if (kind === 'loss' || kind === 'profit') { e.flat = true; await save(t, a, { flat: true }); closed = await flattenIn(t, a, e, P, O, books); }
    // the closes' slippage crossed a firm line: the firm breach stands (its own email and bell); no "does not fail" bell here
    const firmBreach = !LIVE.includes(a.status);
    await audit(t, null, a, 'trade.personal.hit', Object.assign({ control: kind }, info, { until: new Date(e.lock_until).toISOString(), cancelled, closed, flatPending: !!e.flat, balance: r6(+a.balance), status: a.status }, firmBreach ? { firmBreach: true } : {}));
    if (firmBreach) return closed;
    const what = kind === 'trades' ? 'New trades are locked until 00:00 UTC. Your open positions stay open.' : e.flat ? 'We started closing your positions; any we could not close yet (a halted market or not enough liquidity) close as soon as prices allow. New trades are locked until 00:00 UTC.' : 'Your positions were closed and new trades are locked until 00:00 UTC.';
    const orders = kind === 'trades' && cancelled > 0 ? ' Orders that would open or add to a position were cancelled.' : '';
    await notify(t, a, `${TITLE[kind]} Reached`, `${TITLE[kind]} on ${x.acctLabel(a)} was reached. ${what}${orders} This is your own setting, not a FundedSky rule, and it does not fail the account.`);
    return closed;
  }

  // The checks, in the account's locked transaction after the firm checks: after fills, funding, a settings change and on prices
  // (enforce). Accounts that cannot hold positions (breached, passed, closed, liquidated) are skipped. -> { hit } | null
  async function check(t, a, P, O, o = {}) {
    if (!LIVE.includes(a.status) || notOurs(a)) return null;
    const now = o.now || new Date(); const e = o.e || await load(t, a, now); if (!e || !hasAny(e)) return null;
    const hits = []; const rel = (k) => !!e.released[k]; const had = (k) => !!(e.hit && e.hit[k]);
    if (e.max_trades != null && !rel('trades') && !had('trades') && LIVE.includes(a.status)) {
      const n = await countTrades(t, a, now); if (n >= e.max_trades) { await hitIn(t, a, e, P, O, 'trades', { trades: n, max: +e.max_trades }, now, o.books); hits.push('trades'); }
    }
    if ((e.loss_limit != null || e.profit_lock != null) && x.fresh(P) && LIVE.includes(a.status)) {
      const base = baseOf(a, e, now);
      if (base != null) {
        const s = x.summary(a, P, O, x.quote, x.inst); const eq = s.equity;
        if (e.loss_limit != null && !rel('loss') && !had('loss') && eq <= base - +e.loss_limit + 1e-9) { await hitIn(t, a, e, P, O, 'loss', { equity: r2(eq), line: r2(base - +e.loss_limit), base: r2(base), limit: +e.loss_limit }, now, o.books); hits.push('loss'); }
        else if (e.profit_lock != null && !rel('profit') && !had('profit') && eq - base >= +e.profit_lock - 1e-9) { await hitIn(t, a, e, P, O, 'profit', { equity: r2(eq), line: r2(base + +e.profit_lock), base: r2(base), lock: +e.profit_lock }, now, o.books); hits.push('profit'); }
      }
    }
    // a close still owed (a halted market, or not enough liquidity within the bound)
    if (e.flat && P.length && !hits.length && LIVE.includes(a.status)) {
      const closed = await flattenIn(t, a, e, P, O, o.books);
      if (closed.length) await audit(t, null, a, 'trade.personal.flatten', { closed, left: P.map((p) => ({ market: p.market, sz: +p.sz })), flatPending: !!e.flat });
    } else if (e.flat && !P.length) await save(t, a, { flat: false });
    return hits.length ? { hit: hits } : null;
  }
  // the order gate (inside the lock): refuses anything that adds or flips exposure while a personal lock is on
  async function gate(t, a) {
    if (notOurs(a)) return; const e = await load(t, a); if (!e) return;
    const now = new Date(); const L = lockOf(e, now); if (L) bad(lockMsg(L, now), 409);
  }
  // a resting order that would add exposure, at fill time: the lock in force (the caller cancels it) or null
  async function blocks(t, a) { const e = await load(t, a); return e ? lockOf(e, new Date()) : null; }

  // ---------- firm limits (validation and the panel's hints) ----------
  function firmOf(a, P, O, e, now = new Date()) {
    const s = x.summary(a, P, O, x.quote, x.inst);
    if (!PROP(a)) { const base = baseOf(a, e || {}, now); return { lossCap: base != null ? base : r2(s.balance), capWhy: 'balance', dll: null, maxRoom: null, base, equity: r2(s.equity) }; }
    const S = obj(a.rules); const dse = a.day_start_equity != null ? +a.day_start_equity : null;
    const dll = +S.dll > 0 ? +S.dll : null; let maxLine = null;
    try { maxLine = R.perpsCheck(S, { equity: s.equity, dayStartEquity: dse, open: P.length > 0, status: 'active' }).lines.max; } catch (err) { maxLine = null; }
    const maxRoom = maxLine != null && dse != null ? r2(dse - maxLine) : null;
    return { lossCap: dll != null ? dll : maxRoom, capWhy: dll != null ? 'daily' : 'max', dll, maxRoom, maxLine, base: baseOf(a, e || {}, now), equity: r2(s.equity), start: +a.start_balance };
  }

  // ---------- what the trader and staff see ----------
  // e: an effective row (or null), a: the account row, s: engine.summary of it; n: trades today (null when not needed)
  function viewOf(a, e, s, firm, n, now = new Date()) {
    if (notOurs(a)) return { available: false, why: 'Risk Settings are not available on this account.' };
    const E = e || { pending: {}, released: {} }; const L = lockOf(E, now);
    const base = e ? baseOf(a, E, now) : (PROP(a) ? baseOf(a, {}, now) : (firm && firm.base) || null);
    const eq = s ? s.equity : null; const today = base != null && eq != null ? r2(eq - base) : null; const num = (v) => (v == null ? null : +v);
    const pend = obj(E.pending);
    return {
      available: true, kind: a.kind,
      lossLimit: num(E.loss_limit), profitLock: num(E.profit_lock), maxTrades: num(E.max_trades),
      pending: Object.keys(pend).length ? pend : null, pendingAt: Object.keys(pend).length && E.pending_at ? new Date(E.pending_at).getTime() : null,
      locked: !!L, lock: L ? { why: L.why, title: TITLE[L.why], until: L.until.getTime(), msg: lockMsg(L, now) } : null,
      out: E.out_until && new Date(E.out_until) > now ? { until: new Date(E.out_until).getTime(), close: !!E.out_close } : null,
      dayLock: E.lock_until && new Date(E.lock_until) > now ? { why: E.lock_why, until: new Date(E.lock_until).getTime() } : null,
      flatPending: !!E.flat, hits: E.hit ? Object.keys(E.hit).map((k) => Object.assign({ control: k, title: TITLE[k] }, E.hit[k])) : [], released: Object.keys(obj(E.released)),
      base, today, trades: n,
      lossLine: E.loss_limit != null && base != null ? r2(base - +E.loss_limit) : null,
      lossLeft: E.loss_limit != null && today != null ? r2(+E.loss_limit + today) : null,
      profitLeft: E.profit_lock != null && today != null ? r2(+E.profit_lock - today) : null,
      firm: firm ? { lossCap: firm.lossCap, capWhy: firm.capWhy, dll: firm.dll, maxRoom: firm.maxRoom } : null,
      resetsAt: nextMid(now).getTime()
    };
  }
  // read only (engine.state, Back Office): no writes; the reset and due changes are applied in memory
  async function view(a, P, O, s) {
    if (notOurs(a)) return viewOf(a, null, null, null, null);
    const now = new Date(); const row = await db.one('SELECT * FROM trade_personal WHERE acct_id=$1', [a.id]); const e = row ? effective(row, now) : null;
    if (e && !PROP(a) && (e.day_base == null || e.base_epoch !== a.epoch)) { e.day_base = await practiceBase(db, a, now); e.base_epoch = a.epoch; }
    const firm = firmOf(a, P, O, e, now); const n = e && (e.max_trades != null || obj(e.pending).maxTrades != null) ? await countTrades(db, a, now) : null;
    return viewOf(a, e, s, firm, n, now);
  }
  // inside a transaction, after a change (the API answers with it)
  async function viewIn(t, a, P, O, e) { const now = new Date(); const s = x.summary(a, P, O, x.quote, x.inst); const firm = firmOf(a, P, O, e, now); const n = e && e.max_trades != null ? await countTrades(t, a, now) : null; return viewOf(a, e, s, firm, n, now); }
  const usable = (a) => { if (notOurs(a)) bad('Risk Settings are not available on this account.', 409); if (!LIVE.includes(a.status)) bad('Risk Settings can only be changed on an account that can trade.', 409); };

  // the books of an account's positions, read BEFORE its row lock (a REST read can be slow); flattenIn uses them
  async function prefetch(acctId) {
    const c = await x.config(); const books = new Map();
    for (const r of await db.all('SELECT market FROM trade_positions WHERE acct_id=$1', [acctId])) { try { const b = await x.feed.bookFor(r.market, c.bookMaxAge); if (b) books.set(r.market, b); } catch (err) { /* that position waits */ } }
    return books;
  }
  // every path that may close positions outside a fill (prices, the reset pass, a settings change, Lock Me Out) runs the firm
  // checks first in the same transaction, so a personal close can never run ahead of a firm breach. check() then skips an account
  // the firm judge has just breached or passed.
  async function firmThenCheck(t, a, P, O, o) { if (LIVE.includes(a.status)) await x.firmAfter(t, a, P, O); return check(t, a, P, O, o); }

  // ---------- trader actions ----------
  async function set(acctId, input, actorId) {
    const books = await prefetch(acctId);
    return x.locked(acctId, async (t, a, P, O) => {
      usable(a); const now = new Date(); const e = await ensure(t, a, now);
      const pl = planChange(e, input, firmOf(a, P, O, e, now), now);
      const o = {}; for (const f of Object.keys(pl.now)) { o[COL[f]] = pl.now[f]; e[COL[f]] = pl.now[f]; }
      // a new loosening waits for the next 00:00 UTC from now; one already waiting keeps its time (also the next 00:00 UTC)
      const pkeys = Object.keys(pl.pending); o.pending = pl.pending;
      o.pending_at = !pkeys.length ? null : pl.changes.some((c) => c.when === 'next_day') || !e.pending_at ? nextMid(now) : e.pending_at;
      e.pending = o.pending; e.pending_at = o.pending_at;
      await save(t, a, o);
      if (pl.changes.length) await audit(t, actorId, a, 'trade.personal.set', { changes: pl.changes, pending: pkeys.length ? pl.pending : null, pendingAt: o.pending_at ? new Date(o.pending_at).toISOString() : null });
      // tightened: checked at once (a loss already past the new line closes positions now)
      const r = Object.keys(pl.now).length ? await firmThenCheck(t, a, P, O, { e, books }) : null;
      return Object.assign({ changes: pl.changes, hit: r ? r.hit : null }, { personal: await viewIn(t, a, P, O, e) });
    });
  }
  async function cancelPending(acctId, field, actorId) {
    const f = field == null || field === '' || field === 'all' ? null : FIELDS.includes(field) ? field : bad('Choose a pending change to cancel.');
    return x.locked(acctId, async (t, a, P, O) => {
      usable(a); const e = await ensure(t, a); const p = Object.assign({}, obj(e.pending)); const gone = {};
      for (const k of Object.keys(p)) if (!f || k === f) { gone[k] = p[k]; delete p[k]; }
      if (!Object.keys(gone).length) bad('There is no pending change to cancel.', 409);
      e.pending = p; e.pending_at = Object.keys(p).length ? e.pending_at : null; await save(t, a, { pending: p, pending_at: e.pending_at });
      await audit(t, actorId, a, 'trade.personal.pending_cancelled', { cancelled: gone });
      return { personal: await viewIn(t, a, P, O, e) };
    });
  }
  async function lockMeOut(acctId, input, actorId) {
    const b = obj(input); if (!Object.prototype.hasOwnProperty.call(DUR, b.duration)) bad('Choose how long to lock: 1 Hour, 4 Hours or Until 00:00 UTC.');
    if (b.confirm !== 'LOCK') bad('Confirm Lock Me Out first.');
    const close = b.closePositions === true; const books = close ? await prefetch(acctId) : null;
    return x.locked(acctId, async (t, a, P, O) => {
      usable(a); const now = new Date(); const e = await ensure(t, a, now);
      const until = DUR[b.duration] ? new Date(now.getTime() + DUR[b.duration]) : nextMid(now);
      const cur = e.out_until && new Date(e.out_until) > now ? new Date(e.out_until) : null;
      if (cur && until <= cur) bad(`You are already locked out until ${whenText(cur, now)}. A lock can be extended, not shortened.`, 409);
      e.out_until = until; e.out_close = !!(e.out_close || close);
      const cancelled = await cancelOpening(t, a, O, 'Cancelled: Lock Me Out');
      await save(t, a, { out_until: until, out_close: e.out_close });
      let closed = [];
      if (close && P.length) { await x.firmAfter(t, a, P, O); if (LIVE.includes(a.status) && P.length) { e.flat = true; await save(t, a, { flat: true }); closed = await flattenIn(t, a, e, P, O, books); } }
      await audit(t, actorId, a, 'trade.personal.lock_me_out', { duration: b.duration, until: until.toISOString(), extended: cur ? cur.toISOString() : null, closePositions: close, cancelled, closed, flatPending: !!e.flat });
      return { personal: await viewIn(t, a, P, O, e) };
    });
  }
  // ---------- staff ----------
  async function release(acctId, o = {}) {
    const reason = clean(o.reason, 300); if (reason.length < 3) bad('Add a reason (at least 3 characters). It is saved in the audit log with your name.');
    return x.locked(acctId, async (t, a, P, O) => {
      if (notOurs(a)) bad('Risk Settings are not available on this account.', 409);
      const now = new Date(); const e = await load(t, a, now); const L = e ? lockOf(e, now) : null;
      if (!e || (!L && !e.flat)) bad('There is no personal lock on this account right now.', 409);
      const was = { lockUntil: e.lock_until ? new Date(e.lock_until).toISOString() : null, lockWhy: e.lock_why || null, outUntil: e.out_until ? new Date(e.out_until).toISOString() : null, flat: !!e.flat, hit: e.hit || null };
      const rel = Object.assign({}, obj(e.released)); for (const k of Object.keys(e.hit || {})) rel[k] = true; if (e.out_until) rel.out = true;
      Object.assign(e, { lock_until: null, lock_why: null, out_until: null, out_close: false, flat: false, released: rel });
      await save(t, a, { lock_until: null, lock_why: null, out_until: null, out_close: false, flat: false, released: rel });
      await audit(t, o.actor, a, 'trade.personal.release', { reason, was, released: Object.keys(rel), until: nextMid(now).toISOString() });
      await notify(t, a, 'Trading Unlocked By FundedSky', `We ended the lock from your risk settings on ${x.acctLabel(a)} because of a platform error. The released controls stay off until the next 00:00 UTC; your settings are unchanged.`);
      return { released: Object.keys(rel), personal: await viewIn(t, a, P, O, e) };
    });
  }

  // ---------- the price loop and the reset pass ----------
  // rows that need the price loop: an equity control or a close owed (acctId -> raw row), refreshed after every committed change
  const cache = new Map(); const busy = new Set();
  const hot = (r) => !!r && (r.loss_limit != null || r.profit_lock != null || !!r.flat);
  async function reload(acctId) { const r = await db.one('SELECT * FROM trade_personal WHERE acct_id=$1', [acctId]); if (hot(r)) cache.set(+acctId, r); else cache.delete(+acctId); }
  async function loadAll() { cache.clear(); const sc = await x.scopeIds(); for (const r of await db.all('SELECT p.* FROM trade_personal p JOIN trade_accounts a ON a.id=p.acct_id AND a.engine=\'fs\' WHERE (p.loss_limit IS NOT NULL OR p.profit_lock IS NOT NULL OR p.flat) AND ($1::bigint[] IS NULL OR p.acct_id = ANY($1::bigint[]))', [sc])) cache.set(+r.acct_id, r); }
  const enforce = async (acctId, books) => { const B = books || await prefetch(acctId); return x.locked(acctId, (t, a, P, O) => firmThenCheck(t, a, P, O, { books: B })); };
  // c: the engine's in-memory { a, P } for an account with positions. Goes to the database (enforce) only when a line looks touched.
  async function fast(acctId, c) {
    const row = cache.get(+acctId); if (!row || !c || !c.P || !c.P.length || !LIVE.includes(c.a.status) || notOurs(c.a) || busy.has(+acctId)) return null;
    const now = new Date(); const e = effective(row, now); let go = e.flat || e.rolled || !!e.ended.length || !!e.applied;
    if (!go && x.fresh(c.P)) {
      const base = baseOf(c.a, e, now);
      if (base == null) go = !PROP(c.a);
      else {
        const eq = x.summary(c.a, c.P, [], x.quote, x.inst).equity; const had = (k) => !!(e.hit && e.hit[k]) || !!e.released[k];
        go = (e.loss_limit != null && !had('loss') && eq <= base - +e.loss_limit + 1e-9) || (e.profit_lock != null && !had('profit') && eq - base >= +e.profit_lock - 1e-9);
      }
    }
    if (!go) return null;
    busy.add(+acctId); try { return await enforce(acctId); } finally { busy.delete(+acctId); }
  }
  // locks that ended, due loosening and the 00:00 UTC reset written (and audited) for rows nobody touched; the trader's page updates
  let rolling = false;
  async function rollDue(now = new Date()) {
    if (rolling) return 0; rolling = true; let n = 0;
    try {
      const sc = await x.scopeIds();
      const ids = await db.all(`SELECT p.acct_id FROM trade_personal p JOIN trade_accounts a ON a.id=p.acct_id AND a.engine='fs' WHERE ($2::bigint[] IS NULL OR p.acct_id = ANY($2::bigint[])) AND (
        (p.day IS DISTINCT FROM $1 AND (p.hit IS NOT NULL OR p.flat OR p.released <> '{}'::jsonb)) OR p.lock_until <= $3 OR p.out_until <= $3 OR p.pending_at <= $3) LIMIT 500`, [R.utcDay(now), sc, now]);
      for (const { acct_id: id } of ids) { try { const books = await prefetch(id); await x.locked(id, async (t, a, P, O) => { const e = await load(t, a, now); if (e) await firmThenCheck(t, a, P, O, { e, now, books }); }); n++; } catch (err) { console.error('[trade] personal roll T' + id, err.message); } }
    } finally { rolling = false; }
    return n;
  }
  let timer = null;
  async function start() { await loadAll(); if (!timer) { timer = setInterval(() => { rollDue().catch((e) => console.error('[trade] personal roll', e.message)); }, 30000); if (timer.unref) timer.unref(); } }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  return { load, ensure, check, gate, blocks, view, set, cancelPending, lockMeOut, release, fast, enforce, reload, loadAll, rollDue, start, stop, countTrades, _cache: cache };
}

module.exports = { bind, effective, lockOf, planChange, valIn, checkLoss, tighter, whenText, lockMsg, hasAny, FIELDS, TITLE, DUR };
