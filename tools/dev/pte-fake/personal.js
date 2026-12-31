'use strict';
/* Personal limits of the fake engine (v1 guide "Personal limits"): GET / POST /v1/accounts/{id}/personal-limits and their
   enforcement. Stricter values apply at once; looser ones (and removals) wait for the next day roll (/_fake/roll).
   Assumed, the guide publishes no list: pauseReason PERSONAL_DAILY_LOSS | PERSONAL_DAILY_PROFIT | PERSONAL_LOCK. */
const KEYS = ['dailyLossAmount', 'dailyProfitAmount', 'maxTradesPerDay', 'lockUntilUs', 'confirmOrderAmount'];
const nowUs = () => Date.now() * 1000;
const midnightUs = () => (Math.floor(Date.now() / 86400000) + 1) * 86400000 * 1000;
/* a smaller amount or count, or a later lock, is stricter; adding a limit is stricter */
const stricter = (k, cur, v) => v != null && (cur == null || (k === 'lockUntilUs' ? v > cur : Number(v) < Number(cur)));
const same = (a, b) => (a == null && b == null) || (a != null && b != null && Number(a) === Number(b));

module.exports = function personal(State, Fail) {
  const P = State.prototype;
  P.personalOf = function (a) {
    if (!a.personal) a.personal = { version: 1, current: {}, pending: null, effectiveUs: null, trades: 0, counted: new Set(), pauseReason: '', pausedUntilUs: null, requests: new Map() };
    return a.personal;
  };
  P.personalSnapshot = function (a) {
    const p = this.personalOf(a);
    const s = { version: p.version, current: { ...p.current }, tradesToday: p.trades };
    if (p.pending) { s.pending = { ...p.pending }; s.effectiveUs = p.effectiveUs; }
    if (p.actor) { s.actor = p.actor; s.requestId = p.requestId; }
    if (p.pausedUntilUs > nowUs()) { s.pauseReason = p.pauseReason; s.pausedUntilUs = p.pausedUntilUs; }
    return s;
  };
  P.setPersonal = function (a, body, actor) {
    const bad = (m) => new Fail(400, 'BAD_REQUEST', m);
    const b = body || {};
    for (const k of Object.keys(b)) if (!['requestId', 'expectedVersion', 'limits'].includes(k)) throw bad('unknown field ' + k);
    if (!/^[A-Za-z0-9._:-]{1,64}$/.test(b.requestId || '') || !Number.isInteger(b.expectedVersion) || !b.limits) throw bad('requestId, expectedVersion and limits are required');
    const want = {};
    for (const [k, v] of Object.entries(b.limits)) {
      if (!KEYS.includes(k)) throw bad('unknown field limits.' + k);
      if (v == null) continue;
      if (k === 'maxTradesPerDay' ? !(Number.isInteger(v) && v >= 1) : k === 'lockUntilUs' ? !Number.isSafeInteger(v) : !(typeof v === 'string' && /^\d+(\.\d{1,8})?$/.test(v) && Number(v) > 0)) throw bad('invalid limits.' + k);
      want[k] = v;
    }
    const p = this.personalOf(a);
    const sig = JSON.stringify(b);
    const seen = p.requests.get(b.requestId);
    if (seen) {
      if (seen.sig !== sig) throw new Fail(409, 'PERSONAL_REQUEST_CONFLICT', 'request id reused');
      return this.platformEvent('PERSONAL_LIMITS_REPLAYED', { requestId: b.requestId, state: seen.state }, a.accountId);
    }
    if (b.expectedVersion !== p.version) {
      const ev = this.push(a, 'PERSONAL_LIMITS_REJECTED', { requestId: b.requestId, actor, code: 'PERSONAL_VERSION_CONFLICT', state: this.personalSnapshot(a) });
      throw new Fail(409, 'PERSONAL_VERSION_CONFLICT', 'version conflict', ev);
    }
    const current = {};
    for (const k of KEYS) {
      const cur = p.current[k], v = want[k];
      const next = same(cur, v) || stricter(k, cur, v) ? v : cur;
      if (next != null) current[k] = next;
    }
    p.current = current;
    p.pending = KEYS.every((k) => same(current[k], want[k])) ? null : want;
    p.effectiveUs = p.pending ? midnightUs() : null;
    p.version += 1;
    p.actor = actor;
    p.requestId = b.requestId;
    if (current.lockUntilUs > nowUs()) { p.pauseReason = 'PERSONAL_LOCK'; p.pausedUntilUs = current.lockUntilUs; }
    const state = this.personalSnapshot(a);
    p.requests.set(b.requestId, { sig, state });
    const ev = this.push(a, 'PERSONAL_LIMITS_CHANGED', { requestId: b.requestId, actor, state });
    this.checkPersonal(a);
    return ev;
  };
  /* thresholds against today's P&L: equity less equity at the last roll */
  P.checkPersonal = function (a) {
    if (!a.personal || a.status !== 'ACTIVE') return;
    const p = a.personal, c = p.current;
    if (p.pausedUntilUs > nowUs() && p.pauseReason !== 'PERSONAL_LOCK') return;
    const pnl = this.equity(a) - (a.sodEquity ?? a.initialBalance);
    const why = c.dailyLossAmount && pnl <= -Number(c.dailyLossAmount) ? 'PERSONAL_DAILY_LOSS'
      : c.dailyProfitAmount && pnl >= Number(c.dailyProfitAmount) ? 'PERSONAL_DAILY_PROFIT' : null;
    if (!why) return;
    p.pauseReason = why;
    p.pausedUntilUs = midnightUs();
    this.push(a, 'PERSONAL_LIMITS_UPDATED', { state: this.personalSnapshot(a) });
    this.flatten(a, 'personal_limit');
  };
  P.personalGate = function (a, reducing, cid) {
    if (!a.personal || reducing) return;
    const p = a.personal;
    if (p.pausedUntilUs > nowUs()) this.reject(a, 'ORDER_REJECTED', 'PERSONAL_PAUSED', { clientOrderId: cid });
    if (p.current.maxTradesPerDay && p.trades >= p.current.maxTradesPerDay) this.reject(a, 'ORDER_REJECTED', 'PERSONAL_TRADE_LIMIT', { clientOrderId: cid });
  };
  /* an entry, increase or reversal counts once per order */
  P.personalFill = function (a, o, before, after) {
    const p = this.personalOf(a);
    const adds = Math.abs(after) > Math.abs(before) || (after !== 0 && before !== 0 && Math.sign(after) !== Math.sign(before));
    if (!adds || p.counted.has(o.orderId)) return;
    p.counted.add(o.orderId);
    p.trades += 1;
  };
  P.personalRoll = function (a) {
    a.sodEquity = this.equity(a);
    if (!a.personal) return;
    const p = a.personal;
    const changed = p.version > 1 && !!(p.trades || p.pausedUntilUs || p.pending);
    p.trades = 0;
    p.counted.clear();
    if (!(p.current.lockUntilUs > nowUs())) { p.pauseReason = ''; p.pausedUntilUs = null; }
    if (p.pending) { p.current = p.pending; p.pending = null; p.effectiveUs = null; }
    if (changed) this.push(a, 'PERSONAL_LIMITS_UPDATED', { state: this.personalSnapshot(a) });
  };
};
