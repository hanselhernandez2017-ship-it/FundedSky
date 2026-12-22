#!/usr/bin/env node
// Payout lock (owner, Dec 22 2026): "When a trader requests a payout, the account is blocked: no more trading until the review is
// completed." A request on a funded FundedSky Trade account needs no open positions (payquote), cancels its waiting orders and sets
// trade_accounts.pay_lock (bridge.payLockSync, inside core.payRun). While it is set: new orders and leverage changes are refused
// (engine.gateIn, api.gate), cancels work, rule checks and the day roll never breach the flat account. It clears when the payout is
// paid, denied or cancelled; approved, failed and a Rise send that is held (core.RISE_HELD) keep it.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/payout_lock.test.js
//
// The database must be local (localhost, fs or fs_<lane>). Everything made here is removed at the end (audit rows included).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const R = require('../../server/rules');
const ENG = require('../../server/trade/engine');
const API = require('../../server/trade/api');

// ---------- pure: the API gate and the reason ----------
test('api: an active account with pay_lock is refused new exposure, can cancel and reduce, and says why', () => {
  const a = { status: 'active', pay_lock: 'PO-77' };
  assert.throws(() => API.gate(a, 'open'), (e) => e.status === 409 && /Trading is paused while your payout PO-77 is reviewed/.test(e.message));
  assert.doesNotThrow(() => API.gate(a, 'cancel')); assert.doesNotThrow(() => API.gate(a, 'reduce'));
  assert.match(API.reasonOf(a), /^Trading is paused while your payout PO-77 is reviewed\./);
  assert.equal(API.reasonOf({ status: 'active', pay_lock: null }), null);
  assert.doesNotThrow(() => API.gate({ status: 'active' }, 'open'));
  // a staff pause or a breach says so first (the payout lock is only the reason on an otherwise active account)
  assert.match(API.reasonOf({ status: 'paused', pay_lock: 'PO-77', closed_reason: 'Under review' }), /^This account is paused/);
  assert.match(API.reasonOf({ status: 'breached', pay_lock: 'PO-77' }), /broke a rule/);
});

// ---------- the engine and core on the database ----------
class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, core, B, E, F; const USERS = []; const FSIDS = []; const TIDS = []; const ORDERS = []; let kvBack = [];
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 5, maxPositionNotional: 5e7, bookMaxAge: 3000, execDelayMs: 0 };
function px(m, p) { F.Q.set(m, { id: m, mid: p, mark: p, oracle: p, bid: p, ask: p, oi: 1e9, funding: 0.0001, halted: false, haltWhy: '' }); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
const cid = () => 'pl' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
const lim = (o) => Object.assign({ cid: cid(), type: 'limit' }, o);
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,kyc_status,status) VALUES($1,$2,'x','Lock Test',$3,true,'verified','active') RETURNING id", ['T-PL' + tag, 'paylock-' + tag + '@qa.fundedsky.test', o.role || 'trader']);
  USERS.push(u.id); return u.id;
}
// a funded perps account bought through core.createAccount, with 3 profitable days and +$900 (as biz_rules.test.js fundedReady)
async function fundedReady(uid0) {
  const uid = uid0 || await mkUser(); const code = 'FS-ORD-PL' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,399,399,'paid',now()) RETURNING id", [code, uid, JSON.stringify([{ plan: 'classic', size: 50000, qty: 1, unit: 399, addons: [] }])]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: uid, plan: 'classic', size: 50000, kind: 'funded', orderId: od.id, addons: [], fees: { price: 399, activation: 0, reset: 0 } })); FSIDS.push(id);
  const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]); TIDS.push(ta.id);
  const day = (n) => R.utcDay(new Date(Date.now() - n * 864e5));
  for (const [i, n] of [3, 2, 1].entries()) await db.q('INSERT INTO trade_days(acct_id,day,start_equity,end_equity) VALUES($1,$2,$3,$4) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=$3, end_equity=$4', [ta.id, day(n), 50000 + i * 300, 50300 + i * 300]);
  await E.withFs(id, (t, x) => E.adjust(t, x, { amount: 900, key: 'qa-seed-' + id, reason: 'QA profit' }));
  await db.q('UPDATE trade_days SET start_equity=50900 WHERE acct_id=$1 AND day=$2', [ta.id, R.utcDay()]);
  await db.q('UPDATE trade_accounts SET day_start_equity=50900 WHERE id=$1', [ta.id]);
  const existing = await db.one('SELECT id FROM payout_methods WHERE user_id=$1 LIMIT 1', [uid]);
  const m = existing || await db.one("INSERT INTO payout_methods(user_id,rail,label,unlock_at) VALUES($1,'Rise','Rise · qa',now() - interval '3 days') RETURNING id", [uid]);
  return { uid, id, tid: ta.id, method: m.id };
}
const taRow = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
const openOrders = (id) => db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') ORDER BY id", [id]);
const audits = (target, action) => db.all('SELECT actor_id, meta FROM audit WHERE target=$1 AND action=$2 ORDER BY id', [target, action]);
const refused = (p, re) => p.then(() => assert.fail('expected a refusal'), (e) => { assert.match(String(e.message), re); return e; });
const LOCKED = /Trading is paused while your payout PO-\d+ is reviewed/;

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge');
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); px('BTC-PERP', 100);
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, scope: async () => TIDS, audit: async () => {} }); B.use(E);
  kvBack = await db.all("SELECT k, v FROM kv WHERE k = 'store.payouts.perps'");
  // only the lock is looked at here: the new-day and best-day rules off so the same account can ask again (their tests are elsewhere)
  await db.q("INSERT INTO kv(k,v) VALUES('store.payouts.perps', $1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ newDay: false, bestDayPct: 1, daysBetween: 0 })]);
});
test.after(async () => {
  if (!DB_OK) return;
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => 'T' + x.id);
  const codes = (await db.all('SELECT code FROM payouts WHERE user_id = ANY($1)', [USERS])).map((x) => x.code);
  await db.q('DELETE FROM audit WHERE target = ANY($1) OR actor_id = ANY($2)', [FSIDS.concat(tids, codes), USERS]);
  await db.q('DELETE FROM payouts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [FSIDS]); await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM orders WHERE id = ANY($1) OR user_id = ANY($2)', [ORDERS, USERS]);
  await db.q('DELETE FROM payout_methods WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  await db.q("DELETE FROM kv WHERE k='store.payouts.perps'");
  for (const r of kvBack) await db.q("INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2", [r.k, JSON.stringify(r.v)]);
  await db.end();
});

T2('request: refused with an open position (nothing cancelled, no lock); flat with waiting orders: orders cancelled, account locked', async () => {
  px('BTC-PERP', 100); const A = await fundedReady();
  await E.placeOrder(A.tid, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  await E.placeOrder(A.tid, lim({ market: 'BTC-PERP', side: 'buy', sz: 1, px: 90 }));
  assert.equal((await openOrders(A.tid)).length, 1);
  await refused(core.requestPayout(A.uid, A.id, 100, A.method), /Close all open positions before you request a payout/);
  assert.equal((await openOrders(A.tid)).length, 1, 'a refused request cancels nothing'); assert.equal((await taRow(A.tid)).pay_lock, null);
  assert.equal((await db.all('SELECT 1 FROM payouts WHERE account_id=$1', [A.id])).length, 0);
  // flat, with two resting limits (one with its TP and SL waiting): the request goes through, the four are cancelled with the
  // reason, the account is locked
  await E.closePosition(A.tid, 'BTC-PERP', cid());
  await E.placeOrder(A.tid, lim({ market: 'BTC-PERP', side: 'buy', sz: 1, px: 85, tp: 120, sl: 80 }));
  assert.equal((await openOrders(A.tid)).length, 4);
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  assert.deepEqual([r.tradePaused, r.ordersCancelled], [true, 4]);
  const ta = await taRow(A.tid); assert.deepEqual([ta.status, ta.pay_lock], ['active', r.code]);
  assert.equal((await openOrders(A.tid)).length, 0);
  const why = await db.all("SELECT DISTINCT reason FROM trade_orders WHERE acct_id=$1 AND status='cancelled'", [A.tid]);
  assert.deepEqual(why.map((x) => x.reason), [B.LOCK_CANCEL]);
  // audited on the trade account and on the payout; the trader's bell says why
  const la = await audits('T' + A.tid, 'trade.pay_lock'); assert.equal(la.length, 1); assert.deepEqual([la[0].actor_id, la[0].meta.payout, la[0].meta.cancelled], [A.uid, r.code, 4]);
  const pa = await audits(r.code, 'payout.request'); assert.deepEqual([pa[0].meta.tradePaused, pa[0].meta.ordersCancelled], [true, 4]);
  const n = await db.one('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `Payout ${r.code} requested`]);
  assert.match(n.body, new RegExp(`Trading on ${A.id} is paused until the payout is sent or not approved, or you cancel the request; 4 waiting orders were cancelled\\.`));
  // locked: market, limit and leverage refused with the reason; cancels still answer; the account state says so
  await refused(E.placeOrder(A.tid, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), LOCKED);
  await refused(E.placeOrder(A.tid, lim({ market: 'BTC-PERP', side: 'sell', sz: 1, px: 130 })), LOCKED);
  await refused(E.setLeverage(A.tid, 'BTC-PERP', 2), LOCKED);
  assert.deepEqual(await E.cancelAll(A.tid, null), { cancelled: 0 });
  await refused(E.placeOrder(A.tid, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1, reduceOnly: true })), /reduce-only order can only make an open position smaller/);
  const st = await E.state(A.tid); assert.equal(st.acct.payLock, r.code);
  assert.equal((await db.all("SELECT 1 FROM trade_orders WHERE acct_id=$1 AND status='open'", [A.tid])).length, 0, 'nothing was placed');
  // the trader cancels: unlocked, audited, told; trading works again
  await core.cancelPayout(A.uid, r.code);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  const ua = await audits('T' + A.tid, 'trade.pay_unlock'); assert.equal(ua.length, 1); assert.deepEqual([ua[0].meta.payout, ua[0].meta.status], [r.code, 'cancelled']);
  assert.ok(await db.one('SELECT 1 FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `Trading resumed on ${A.id}`]));
  const o = await E.placeOrder(A.tid, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); assert.equal(o.order.status, 'filled');
  await E.closePosition(A.tid, 'BTC-PERP', cid());
  // a cancelled request gives the monthly limit back
  assert.equal((await db.tx((c) => core.monthPay(c, A.uid))).paid, 0);
});

T2('two accounts: only the one with the payout is locked', async () => {
  px('BTC-PERP', 100); const uid = await mkUser(); const A = await fundedReady(uid); const C = await fundedReady(uid);
  const r = await core.requestPayout(uid, A.id, 100, A.method);
  assert.equal((await taRow(A.tid)).pay_lock, r.code); assert.equal((await taRow(C.tid)).pay_lock, null);
  await refused(E.placeOrder(A.tid, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), LOCKED);
  const o = await E.placeOrder(C.tid, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); assert.equal(o.order.status, 'filled');
  await E.closePosition(C.tid, 'BTC-PERP', cid());
  const staff = await mkUser({ role: 'admin' }); await core.reviewPayout(staff, r.code, 'deny', 'QA');
  assert.equal((await taRow(A.tid)).pay_lock, null);
});

T2('locked and flat: the day roll, rule checks and funding never breach it; the daily loss base is right after the unlock', async () => {
  px('BTC-PERP', 100); const A = await fundedReady();
  const before = await taRow(A.tid); const dse0 = +before.day_start_equity; const bal0 = +before.balance;
  const r = await core.requestPayout(A.uid, A.id, 400, A.method); const p = await db.one('SELECT * FROM payouts WHERE code=$1', [r.code]);
  let ta = await taRow(A.tid); assert.equal(+ta.balance, Math.round((bal0 - +p.gross) * 1e6) / 1e6); assert.equal(+ta.day_start_equity, Math.round((dse0 - +p.gross) * 1e6) / 1e6, 'the hold moves the day base, so it is not a daily loss');
  // judged now, and over the next two UTC days: still active, never breached
  const j = await E.enforce(A.tid); assert.equal(j.status, 'active'); assert.ok(!j.breach);
  for (const d of [1, 2]) { const out = await E.rollDue(new Date(Date.now() + d * 864e5), { ids: [A.tid] }); assert.equal(out.breached, 0); }
  ta = await taRow(A.tid); assert.deepEqual([ta.status, ta.pay_lock], ['active', r.code]);
  assert.equal(+ta.day_start_equity, +ta.balance, 'a new day on a flat account starts at the balance');
  assert.equal(await E.fundingRun(Math.floor(Date.now() / 3600e3) * 3600e3), 0, 'no positions, so no funding');
  // denied: the gross comes back and the day base moves with it, so the daily loss limit has its full room
  const staff = await mkUser({ role: 'admin' }); await core.reviewPayout(staff, r.code, 'deny', 'QA');
  ta = await taRow(A.tid); assert.equal(ta.pay_lock, null); assert.equal(+ta.balance, bal0); assert.equal(+ta.day_start_equity, bal0);
  const k = R.perpsCheck(ta.rules, { equity: +ta.balance, dayStartEquity: +ta.day_start_equity, open: false, status: 'active' });
  assert.equal(k.breach, null); assert.equal(k.left.daily, ta.rules.dll, 'the full daily loss limit is left');
});

T2('staff: approved and failed keep the lock, a held Rise send keeps it (deny refused), Not Sent keeps it, Mark Sent unlocks', async () => {
  px('BTC-PERP', 100); const A = await fundedReady(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  await core.reviewPayout(staff, r.code, 'approve', ''); assert.equal((await taRow(A.tid)).pay_lock, r.code, 'approved, not sent: still locked');
  await refused(E.placeOrder(A.tid, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), LOCKED);
  await core.reviewPayout(staff, r.code, 'fail', 'QA bounce'); assert.equal((await taRow(A.tid)).pay_lock, r.code, 'failed: still locked');
  await core.reviewPayout(staff, r.code, 'retry', ''); assert.equal((await taRow(A.tid)).pay_lock, r.code);
  // a Rise send whose result is unknown: nothing can deny it, the lock stays; Finance records Not Sent: still approved, still locked
  await db.q("UPDATE payouts SET send_state='unknown', send_at=now() WHERE code=$1", [r.code]);
  await refused(core.reviewPayout(staff, r.code, 'deny', 'QA'), /may already be with Rise/);
  assert.equal((await taRow(A.tid)).pay_lock, r.code);
  await core.riseResolve(staff, r.code, 'not_sent', null, 'QA');
  assert.equal((await taRow(A.tid)).pay_lock, r.code, 'Not Sent leaves it approved, so still locked');
  // Mark Sent: paid, unlocked, audited with the status
  await core.reviewPayout(staff, r.code, 'pay', '', null, { tx: 'qa-' + r.code });
  assert.equal((await taRow(A.tid)).pay_lock, null);
  const ua = await audits('T' + A.tid, 'trade.pay_unlock'); assert.deepEqual([ua.length, ua[0].actor_id, ua[0].meta.status], [1, staff, 'paid']);
  const o = await E.placeOrder(A.tid, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); assert.equal(o.order.status, 'filled');
  await E.closePosition(A.tid, 'BTC-PERP', cid());
  // Rise answered Sent on a held send: recorded as paid, which unlocks (a new profitable day first: the next payout needs one)
  await E.withFs(A.id, (t, x) => E.adjust(t, x, { amount: 600, key: 'qa-day2-' + A.id, reason: 'QA profit' }));
  await db.q('UPDATE accounts SET ovr=$2 WHERE id=$1', [A.id, JSON.stringify({ k: 'funded', v: { consistency: 0 } })]);
  const r2 = await core.requestPayout(A.uid, A.id, 100, A.method); await core.reviewPayout(staff, r2.code, 'approve', '');
  await db.q("UPDATE payouts SET send_state='unknown', send_at=now() WHERE code=$1", [r2.code]);
  await core.riseResolve(staff, r2.code, 'sent', 'RISE-QA-' + r2.code, 'QA');
  assert.equal((await db.one('SELECT status FROM payouts WHERE code=$1', [r2.code])).status, 'paid'); assert.equal((await taRow(A.tid)).pay_lock, null);
});

T2('a resting order that slipped past the lock is cancelled when it would fill; the sweep resyncs the lock from the payouts', async () => {
  px('BTC-PERP', 100); const A = await fundedReady();
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  // a limit order written straight into the table (as if placed before the lock): it never fills while locked
  const ta0 = await taRow(A.tid);
  await db.q("INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,px,sz,lev,reduce_only) VALUES($1,$2,$3,'BTC-PERP','buy','limit',100,1,2,false)", [A.tid, ta0.epoch, cid()]);
  await E.refresh(A.tid); px('BTC-PERP', 99); await E.processMarket('BTC-PERP');
  const o = await db.one("SELECT status, reason FROM trade_orders WHERE acct_id=$1 ORDER BY id DESC LIMIT 1", [A.tid]);
  assert.deepEqual([o.status, o.reason], ['cancelled', 'Cancelled: trading is paused while your payout is reviewed']);
  assert.equal((await db.all('SELECT 1 FROM trade_positions WHERE acct_id=$1', [A.tid])).length, 0);
  // drift: the lock cleared by hand while the payout is open -> the sweep sets it again; a stray lock with no open payout is cleared
  await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [A.tid]);
  let s = await B.payLockSweep({ ids: [A.tid] }); assert.deepEqual(s.fixed, [{ trade: 'T' + A.tid, from: null, to: r.code }]);
  assert.equal((await taRow(A.tid)).pay_lock, r.code);
  const staff = await mkUser({ role: 'admin' }); await core.reviewPayout(staff, r.code, 'deny', 'QA');
  await db.q("UPDATE trade_accounts SET pay_lock='PO-0' WHERE id=$1", [A.tid]);
  s = await B.payLockSweep({ ids: [A.tid] }); assert.deepEqual(s.fixed, [{ trade: 'T' + A.tid, from: 'PO-0', to: null }]);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  assert.deepEqual((await B.payLockSweep({ ids: [A.tid] })).fixed, [], 'nothing to do the second time');
});

// ---------- final fixes (Dec 22 2026): denial text, the sweep's bell, a risk hold stops sending ----------
// The paydeny email and the bell say the held profit is back in the balance only when the account stays open: a refund, chargeback
// or ban closing it (opt.closing), or an account already closed, gets no balance line.
T2('deny: the balance line only when the account stays open (not on a refund, chargeback or ban close, not on a closed account)', async () => {
  px('BTC-PERP', 100); const mail = require('../../server/mail'); const t0 = mail.t; const sent = [];
  mail.t = (key, uid, vars) => { if (key === 'paydeny') sent.push(vars); return Promise.resolve(); };
  try {
    const staff = await mkUser({ role: 'admin' });
    const bell = async (uid, code) => (await db.one('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [uid, `Payout ${code} was not approved`])).body;
    const A = await fundedReady(); const ra = await core.requestPayout(A.uid, A.id, 100, A.method);
    await core.reviewPayout(staff, ra.code, 'deny', 'QA open account');
    assert.match(await bell(A.uid, ra.code), /^QA open account \$[\d,.]+ is back in your balance\.$/); assert.match(sent.pop().returned, /^\$[\d,.]+$/);
    const C = await fundedReady(); const rc = await core.requestPayout(C.uid, C.id, 100, C.method);
    await core.reviewPayout(staff, rc.code, 'deny', 'Not paid: order FS-ORD-QA was refunded and the account is closed', null, { closing: true });
    assert.equal(await bell(C.uid, rc.code), 'Not paid: order FS-ORD-QA was refunded and the account is closed'); assert.equal(sent.pop().returned, '');
    const D = await fundedReady(); const rd = await core.requestPayout(D.uid, D.id, 100, D.method);
    await db.q("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason='Chargeback' WHERE id=$1", [D.id]);
    await core.reviewPayout(staff, rd.code, 'deny', 'Not paid: the payment for order FS-ORD-QA was charged back');
    assert.doesNotMatch(await bell(D.uid, rd.code), /back in your balance/); assert.equal(sent.pop().returned, '');
    // the template's preview line no longer depends on the returned amount
    assert.doesNotMatch(require('../../server/emaildefs.json').E.paydeny.p, /returned/);
  } finally { mail.t = t0; }
});

T2('sweep: a lock the request did not set (payout from before the lock) tells the trader, as a request does', async () => {
  px('BTC-PERP', 100); const A = await fundedReady(); const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [A.tid]); await db.q('DELETE FROM notifications WHERE user_id=$1', [A.uid]);
  const s = await B.payLockSweep({ ids: [A.tid] }); assert.deepEqual(s.fixed, [{ trade: 'T' + A.tid, from: null, to: r.code }]);
  const n = await db.one('SELECT body, go FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `Trading paused on ${A.id}`]);
  assert.ok(n, 'the trader gets a bell'); assert.match(n.body, new RegExp(`Payout ${r.code} is being reviewed\\. Trading on ${A.id} is paused`)); assert.equal(n.go, 'payouts');
  // a second sweep changes nothing and sends nothing more
  await B.payLockSweep({ ids: [A.tid] }); assert.equal((await db.all('SELECT 1 FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `Trading paused on ${A.id}`])).length, 1);
});

T2('send: an open risk alert that holds payouts stops a batch, Rise and Mark Sent after approval; Record Hand-Sent passes it; a release lets it go', async () => {
  px('BTC-PERP', 100); const A = await fundedReady(); const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  const risk = await mkUser({ role: 'risk' }); const fin = await mkUser({ role: 'finance' });
  await core.reviewPayout(risk, r.code, 'approve', 'QA');
  const key = 'qa-final-' + crypto.randomBytes(4).toString('hex');
  await db.q("INSERT INTO kv(k,v) VALUES('risk.auto', jsonb_build_object($1::text, $2::jsonb)) ON CONFLICT (k) DO UPDATE SET v = kv.v || jsonb_build_object($1::text, $2::jsonb)", [key, JSON.stringify({ key, ids: ['RA-QA9'], type: 'hedge', open: true, block: true, uids: [A.uid], held: [], released: [] })]);
  try {
    await refused(core.canSend(r.code, fin), /Risk alert RA-QA9 is open on this trader/);
    const e = await refused(core.reviewPayout(fin, r.code, 'pay', 'QA', null, { closedOk: true }), /Risk alert RA-QA9/);
    assert.ok(Array.isArray(e.handSent) && e.handSent.includes('risk_hold'), 'Mark Sent offers Record Hand-Sent Payout');
    await require('../../server/riskscan').staffReleased(A.uid, r.code);
    assert.equal(await core.canSend(r.code, fin), true, 'released: it can be sent');
  } finally { await db.q('UPDATE kv SET v = v - $1::text WHERE k=$2', [key, 'risk.auto']); }
});
