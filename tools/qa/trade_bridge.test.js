#!/usr/bin/env node
// Tests for the SkyX bridge (server/trade/bridge.js; docs/plans/perps-conversion.md "Bridge"): a purchase opens its trade
// account in the same transaction, old platform values are ignored, the accounts/days mirror on fills, breaches, passes and the day
// roll, the outbox delivers once, payout holds and releases are idempotent, quoteFor matches computeQuote and fails closed, resets
// are refused and the nightly reconcile reports drift.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_bridge.test.js
//
// Local database only, with a fake price feed. Test users have *.fundedsky.test addresses (mail.t never sends to them). Everything it
// makes is removed at the end.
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

const ENG = require('../../server/trade/engine');
const R = require('../../server/rules');
const PQ = require('../../server/trade/payquote');

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, core, B, E, F; const USERS = []; const FSIDS = []; const ORDERS = [];
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e7, bookMaxAge: 3000 };
function px(m, p) { F.Q.set(m, { id: m, mid: p, mark: p, oracle: p, bid: p, ask: p, oi: 1e9, funding: 0, halted: false, haltWhy: '' }); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
const cid = () => 'br' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,kyc_status) VALUES($1,$2,'x','Bridge Test','trader',$3,$4) RETURNING id", ['T-BR' + tag, 'bridge-' + tag + '@qa.fundedsky.test', !!o.verified, o.kyc || 'none']);
  USERS.push(u.id); return u.id;
}
// an account bought through core.createAccount (the purchase path), in its own transaction
async function buy(o = {}) {
  const uid = o.uid || await mkUser(o);
  const id = await db.tx((c) => core.createAccount(c, Object.assign({ userId: uid, plan: 'classic', size: 50000, platform: 'Tradovate', addons: [] }, o.acct || {})));
  FSIDS.push(id); const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  return { uid, id, ta };
}
const fsRow = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
const taRow = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge');
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); px('BTC-PERP', 100);
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }); B.use(E);
  const cat = await core.catalog(true); assert.ok(R.isPerps(cat, { plan: 'classic', size: 50000 }), 'the lane catalog sells perps');
});
test.after(async () => {
  if (!DB_OK) return;
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => 'T' + x.id);
  const codes = (await db.all('SELECT code FROM payouts WHERE account_id = ANY($1)', [FSIDS])).map((x) => x.code);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [FSIDS.concat(tids, codes)]);
  await db.q('DELETE FROM payouts WHERE account_id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [FSIDS]); await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM orders WHERE id = ANY($1)', [ORDERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});

T2('purchase: the trade account opens in the same transaction; a rollback leaves neither; an old platform value is ignored', async () => {
  const A = await buy();
  const a = await fsRow(A.id); assert.equal(a.platform, 'FundedSky Trade', 'Tradovate from an old cart is replaced');
  assert.ok(A.ta, 'trade account opened'); assert.equal(A.ta.kind, 'eval'); assert.equal(+A.ta.start_balance, 50000); assert.equal(A.ta.user_id, A.uid);
  assert.equal(A.ta.rules.mode, 'perps'); assert.equal(A.ta.rules.fsAccount, A.id); assert.deepEqual(A.ta.rules.lines, { max: 47000, target: 55000 });
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_events WHERE key=$1", ['opened:' + A.id])).n, 1);
  // rollback: the purchase fails after both rows were written
  const uid = await mkUser(); let made = null;
  await assert.rejects(db.tx(async (c) => { made = await core.createAccount(c, { userId: uid, plan: 'classic', size: 50000, platform: 'NinjaTrader', addons: [] }); throw new Error('payment step failed'); }), /payment step failed/);
  assert.ok(made); assert.equal(await fsRow(made), null, 'no accounts row'); assert.equal(await db.one('SELECT 1 FROM trade_accounts WHERE fs_account=$1', [made]), null, 'no trade account');
  // a competition account opens as 'comp' (never passes)
  const C = await buy({ acct: { comp: 'qa-comp-x' } }); assert.equal(C.ta.kind, 'comp'); assert.equal(C.ta.rules.kind, 'comp');
});

T2('priceCart: a perps plan ignores any platform sent and prices FundedSky Trade', async () => {
  const p = await core.priceCart([{ plan: 'classic', size: 50000, platform: 'Tradovate', qty: 1 }]);
  assert.equal(p.items[0].platform, 'FundedSky Trade'); assert.equal(p.items[0].unit, 399);
  const q = await core.priceCart([{ plan: 'classic', size: 50000, qty: 1 }]); assert.equal(q.items[0].platform, 'FundedSky Trade');
});

T2('mirror: fills copy balance and today\'s P&L; a breach fails the account with the rule as reason; outbox delivers once', async () => {
  px('BTC-PERP', 100); const A = await buy();
  await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  px('BTC-PERP', 105); await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 100 }));
  let a = await fsRow(A.id); const t = await taRow(A.ta.id);
  assert.equal(a.days_traded, 1, 'today counts from the first fill');
  assert.equal(+a.balance, 50500); assert.equal(+t.balance, 50500); assert.equal(+a.today_pnl, 500); assert.ok(a.last_trade_at); assert.equal(a.phase, 'active');
  // daily loss line: day start 50,000 - 1,500 = 48,500. Long 500 BTC from 100 on a 50,500 balance: at 96 equity is 48,500 (touch)
  px('BTC-PERP', 100); await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 500 }));
  px('BTC-PERP', 96.5); await E.checkLiq(A.ta.id); assert.equal((await fsRow(A.id)).phase, 'active', 'above the line: still active');
  px('BTC-PERP', 96); await E.checkLiq(A.ta.id);
  a = await fsRow(A.id); assert.equal(a.phase, 'breached'); assert.match(a.breach_reason, /^Daily loss limit/); assert.ok(a.breached_at);
  assert.equal(a.days_traded, 1, 'the breach day counts as a trading day (no day roll on a breached account)');
  assert.equal(+a.balance, +(await taRow(A.ta.id)).balance, 'balance after the breach close is mirrored');
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action='rule.breach' AND target=$1", [A.id])).n, 1);
  // outbox: the breach bell once, however often it runs (and two runs at once)
  await Promise.all([B.drain(), B.drain()]); await B.drain();
  const ev = await db.all('SELECT kind, done_at, tries FROM trade_events WHERE fs_account=$1 ORDER BY id', [A.id]);
  assert.ok(ev.every((e) => e.done_at), 'every row done'); assert.ok(ev.every((e) => e.tries === 1), 'each delivered on its first try');
  assert.equal((await db.one('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `${A.id} breached`])).n, 1);
});

T2('outbox: a missing email template is logged and the row still done; a failing row retries with backoff', async () => {
  const M = require('../../server/mail'); const was = M.tplOf; M.tplOf = () => null;
  // the bridge drains the outbox by itself when the engine reports a new row ('outbox' -> kick): while this part delivers by hand,
  // that background drain is held (after any drain still running from an earlier test has finished), so the two never race
  await B.drain(); const kicks = E.listeners('outbox'); E.removeAllListeners('outbox');
  try {
    const A = await buy(); await E.pause(A.ta.id, { reason: 'Payment review' });
    const id = (await db.one("SELECT id FROM trade_events WHERE fs_account=$1 AND kind='paused'", [A.id])).id;
    assert.equal(await B.deliverOne(id), true); assert.ok((await db.one('SELECT done_at FROM trade_events WHERE id=$1', [id])).done_at);
    assert.equal(await B.deliverOne(id), false, 'a done row is never delivered again');
    assert.equal((await db.one('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `${A.id} paused`])).n, 1);
  } finally { M.tplOf = was; for (const l of kicks) E.on('outbox', l); }
  const C = core.notify; core.notify = async () => { throw new Error('bell down'); };
  try {
    const A = await buy(); await E.pause(A.ta.id, { reason: 'x' }); const id = (await db.one("SELECT id FROM trade_events WHERE fs_account=$1 AND kind='paused'", [A.id])).id;
    await B.drain(); await B.deliverOne(id); await B.drain();
    const r = await db.one('SELECT done_at, tries, last_error FROM trade_events WHERE id=$1', [id]);
    assert.equal(r.done_at, null); assert.ok(r.tries >= 1); assert.match(r.last_error, /bell down/);
    await B.drain(); await B.drain(); assert.equal((await db.one('SELECT tries FROM trade_events WHERE id=$1', [id])).tries, r.tries, 'waits for its backoff');
    core.notify = C; assert.equal(await B.deliverOne(id), true);
  } finally { core.notify = C; }
});

T2('mirror: a pass moves the evaluation to passed; the outbox runs the pass follow-up once', async () => {
  px('BTC-PERP', 100); const A = await buy();
  await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1000 }));
  px('BTC-PERP', 105); await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1000 }));
  const a = await fsRow(A.id); assert.equal((await taRow(A.ta.id)).status, 'passed'); assert.equal(a.phase, 'passed'); assert.ok(a.steps.passed); assert.equal(+a.balance, 55000);
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action='rule.pass' AND target=$1", [A.id])).n, 1);
  await B.drain(); await B.drain();
  assert.equal((await db.one('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `You passed ${A.id}!`])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int n FROM points_log WHERE user_id=$1 AND label=$2", [A.uid, 'Passed ' + A.id])).n, 1);
  // funded: the agreement opens the funded account and its trade account in one transaction
  const out = await core.signAgreement(A.uid, A.id); assert.ok(out.funded); FSIDS.push(out.funded);
  const ft = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [out.funded]); assert.equal(ft.kind, 'funded'); assert.equal(ft.rules.kind, 'funded'); assert.equal(+ft.start_balance, 50000);
  assert.equal((await fsRow(out.funded)).platform, 'FundedSky Trade');
});

T2('mirror: the UTC day roll writes a closed days row with start and end equity', async () => {
  px('BTC-PERP', 100); const A = await buy();
  await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 50 })); px('BTC-PERP', 104); await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 50 }));
  const today = R.utcDay(); const tomorrow = new Date(R.utcMidnight(new Date(), 1).getTime() + 3600e3);
  const r = await E.enforce(A.ta.id, { now: tomorrow }); assert.equal(r.roll.rolled, true);
  const d = await db.one('SELECT * FROM days WHERE account_id=$1 AND day=$2', [A.id, today]);
  assert.ok(d, 'days row'); assert.equal(+d.start_equity, 50000); assert.equal(+d.end_equity, 50200); assert.equal(+d.pnl, 200); assert.equal(d.n_trades, 2); assert.equal(d.closed, true); assert.equal(+d.floor, 47000);
  const a = await fsRow(A.id); assert.equal(a.days_traded, 1); assert.equal(+a.best_day, 200); assert.equal(R.dayOf(a.today_date), R.utcDay(tomorrow)); assert.equal(+a.today_pnl, 0);
});

// a funded perps account with three profitable past days of +300 and a balance of 50,900, flat (first payout: 720 max at 80%)
async function fundedReady(o = {}) {
  // bought funded with its own paid order (Fee Back refunds the price, capped at this account's share of what the order paid)
  const ou = await mkUser({ verified: true, kyc: 'verified' }); const code = 'FS-ORD-QA' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,458.85,458.85,'paid',now()) RETURNING id", [code, ou, JSON.stringify([{ plan: 'classic', size: 50000, qty: 1, unit: 399, addons: o.addons || [] }])]); ORDERS.push(od.id);
  const A = await buy({ uid: ou, acct: Object.assign({ kind: 'funded', orderId: od.id, addons: o.addons || [], fees: { price: 399, activation: 0, reset: 0 } }, o.acct || {}) });
  assert.equal(A.ta.kind, 'funded');
  const day = (n) => R.utcDay(new Date(Date.now() - n * 864e5));
  for (const [i, n] of [3, 2, 1].entries()) await db.q('INSERT INTO trade_days(acct_id,day,start_equity,end_equity) VALUES($1,$2,$3,$4) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=$3, end_equity=$4', [A.ta.id, day(n), 50000 + i * 300, 50300 + i * 300]);
  await E.withFs(A.id, (t, ta) => E.adjust(t, ta, { amount: 900, key: 'qa-seed-' + A.id, reason: 'QA profit' }));
  await db.q('UPDATE trade_days SET start_equity=50900 WHERE acct_id=$1 AND day=$2', [A.ta.id, R.utcDay()]);
  await db.q('UPDATE trade_accounts SET day_start_equity=50900 WHERE id=$1', [A.ta.id]);
  const m = await db.one("INSERT INTO payout_methods(user_id,rail,label,unlock_at) VALUES($1,'Rise','Rise · qa',now() - interval '3 days') RETURNING id", [A.uid]);
  return Object.assign(A, { method: m.id });
}

T2('quoteFor: preload then rules.payoutQuote equals computeQuote on the same inputs; no data fails closed', async () => {
  const A = await fundedReady({ addons: ['feeBack'] }); const cat = await core.catalog(); const a = await fsRow(A.id);
  B._cache.delete(String(A.id));
  const closed = R.payoutQuote(cat, a, {}); assert.equal(closed.ok, false); assert.equal(closed.closed, true, 'no preload: closed');
  await B.preload([a]); const q = R.payoutQuote(cat, a, {});
  const direct = PQ.computeQuote(B.inputsFor(R.rulesFor(cat, a), a, B._cache.get(String(A.id))));
  assert.deepEqual(q.quote, direct); assert.equal(q.ok, true, JSON.stringify(q.reasons)); assert.equal(q.max, 720); assert.equal(q.number, 1); assert.equal(q.split, 80);
  assert.equal(q.feeRefund, 399, 'Fee Back: the evaluation fee on the first payout'); assert.equal(q.quote.profitableDays, 3);
  // stale data fails closed too
  B._cache.get(String(A.id)).at -= 60000; assert.equal(R.payoutQuote(cat, a, {}).closed, true);
});

T2('payouts: request holds through the engine (balance_after, quote.day, fee_refund); cancel and deny release once; hold/release keys are idempotent', async () => {
  const A = await fundedReady({ addons: ['feeBack'] });
  const r = await core.requestPayout(A.uid, A.id, 500, A.method); assert.equal(r.net, 500); assert.equal(r.gross, 625);
  let p = await db.one('SELECT * FROM payouts WHERE code=$1', [r.code]);
  assert.equal(+p.balance_after, 50275); assert.equal(p.quote.day, R.utcDay()); assert.equal(+p.fee_refund, 399); assert.equal(p.number, 1);
  assert.equal(+(await taRow(A.ta.id)).balance, 50275); assert.equal(+(await fsRow(A.id)).balance, 50275, 'mirrored');
  assert.equal(+(await taRow(A.ta.id)).day_start_equity, 50275, 'the hold moved the day start (not a daily loss)');
  // the same hold key again: nothing
  const dup = await E.withFs(A.id, (t, ta) => B.holdIn(t, ta, p)); assert.equal(dup.dup, true); assert.equal(+(await taRow(A.ta.id)).balance, 50275);
  // a second request is blocked while one is in review
  await assert.rejects(core.requestPayout(A.uid, A.id, 50, A.method), /already in review/);
  await core.cancelPayout(A.uid, r.code);
  assert.equal(+(await taRow(A.ta.id)).balance, 50900); assert.equal(+(await fsRow(A.id)).balance, 50900);
  const rel = await E.withFs(A.id, (t, ta) => B.releaseIn(t, ta, p)); assert.equal(rel.dup, true, 'released once');
  assert.equal(+(await taRow(A.ta.id)).balance, 50900);
  // request again (a cancelled one is ignored: still payout 1 with the refund), staff deny returns it once
  const r2 = await core.requestPayout(A.uid, A.id, null, A.method); assert.equal(r2.net, 720);
  p = await db.one('SELECT * FROM payouts WHERE code=$1', [r2.code]); assert.equal(+p.fee_refund, 399); assert.equal(+(await taRow(A.ta.id)).balance, 50000);
  const staff = await mkUser();
  await core.reviewPayout(staff, r2.code, 'deny', 'QA deny');
  assert.equal(+(await taRow(A.ta.id)).balance, 50900); assert.equal(+(await fsRow(A.id)).balance, 50900);
  await assert.rejects(core.reviewPayout(staff, r2.code, 'deny', 'again'), /can no longer be denied/);
  assert.equal(+(await taRow(A.ta.id)).balance, 50900);
  // a release with no hold recorded does nothing
  const none = await E.withFs(A.id, (t, ta) => B.releaseIn(t, ta, { id: 99999999, code: 'PO-QA', gross: 10 })); assert.equal(none.none, true);
  const keys = (await db.all("SELECT key FROM trade_events WHERE fs_account=$1 AND kind='adjusted' ORDER BY id", [A.id])).map((x) => x.key).filter((k) => /payout/.test(k));
  assert.equal(keys.length, 4, keys.join(', '));
});

T2('bell: an adjustment that is a payout hold or return (data.payout) says nothing; another adjustment does', async () => {
  const A = await buy();
  const send = async (key, data) => {
    const r = await db.one("INSERT INTO trade_events(acct_id,fs_account,kind,key,data) VALUES($1,$2,'adjusted',$3,$4) RETURNING id", [A.ta.id, A.id, 'adjusted:qa:' + A.id + ':' + key, JSON.stringify(data)]);
    await B.deliverOne(r.id); await B.drain();
    return (await db.one('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `Balance adjusted on ${A.id}`])).n;
  };
  assert.equal(await send('hold', { amount: -100, reason: 'Payout', key: 'fs-pay-1', payout: '1' }), 0);
  assert.equal(await send('fix', { amount: 5, reason: 'Correction', key: 'adj-1' }), 1);
});

T2('reset: refused on a perps account (every path goes through core.resetAccount)', async () => {
  const A = await buy();
  await assert.rejects(db.tx((c) => core.resetAccount(c, A.id, A.uid, 0)), /cannot be reset/);
});

T2('reconcile: drift is reported (balance, status, missing trade account), nothing is fixed', async () => {
  const A = await buy(); const C = await buy();
  await db.q('UPDATE accounts SET balance=balance+12.34 WHERE id=$1', [A.id]);
  await db.q("UPDATE accounts SET phase='breached' WHERE id=$1", [C.id]);
  const uid = await mkUser(); const lost = 'FS-QA-' + crypto.randomBytes(3).toString('hex').toUpperCase(); FSIDS.push(lost);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',50000,'evaluation','active',50000,50000,50000,47000)", [lost, uid]);
  // the stored report keeps 200 rows; rep.all has every row, so this test finds its own accounts whatever other drift the database has.
  // The report it overwrites is put back afterwards (it would name this test's accounts, which are deleted at the end).
  const prev = await db.one("SELECT v FROM kv WHERE k='trade.reconcile.report'");
  let rep, saved;
  try { rep = await B.reconcile(); saved = (await db.one("SELECT v FROM kv WHERE k='trade.reconcile.report'")).v; }
  finally { if (prev) await db.q("UPDATE kv SET v=$1 WHERE k='trade.reconcile.report'", [JSON.stringify(prev.v)]); else await db.q("DELETE FROM kv WHERE k='trade.reconcile.report'"); }
  assert.equal(saved.n, rep.n); assert.equal(saved.drift.length, rep.drift.length);
  assert.ok(Array.isArray(rep.all) && rep.all.length === rep.n && rep.drift.length === Math.min(200, rep.n));
  const mine = rep.all.filter((x) => [A.id, C.id, lost].includes(x.account));
  assert.ok(mine.some((x) => x.account === A.id && x.what === 'balance'), JSON.stringify(mine));
  assert.ok(mine.some((x) => x.account === C.id && x.what === 'status' && x.trade_value === 'active'));
  assert.ok(mine.some((x) => x.account === lost && x.what === 'no trade account'));
  assert.equal(+(await fsRow(A.id)).balance, 50012.34, 'not fixed');
});

T2('sim: trade-linked accounts are skipped by the feed and the rollover', async () => {
  const A = await buy(); const sim = require('../../server/sim');
  await db.q("UPDATE accounts SET today_date='2000-01-01' WHERE id=$1", [A.id]);
  await sim.rollover(); assert.equal(R.dayOf((await fsRow(A.id)).today_date), '2000-01-01', 'rollover leaves it to the bridge');
  const out = await db.tx(async (c) => sim.ingestTrade(c, await fsRow(A.id), { ts: new Date(), instrument: 'NQ', side: 'Long', qty: 1, pnl: 100, hold_min: 1, tag: '' }, R.utcDay()));
  assert.equal(+out.balance, 50000); assert.equal((await db.one('SELECT count(*)::int n FROM trades WHERE account_id=$1', [A.id])).n, 0);
  await assert.rejects(sim.fastForward(A.id, 2), /SkyX/);
});

test('fills.loginVars: SkyX gives trade_url, trade_cta and no login', async () => {
  if (!DB_OK) return;
  const v = await require('../../server/fills').loginVars('FundedSky Trade');
  assert.equal(v.trade_cta, 'Open SkyX'); assert.match(v.trade_url, /^https?:\/\/trade\./); assert.equal(v.trade_acct, ''); assert.equal(v.login, ''); assert.equal(v.platform_live, true);
  const A = await buy(); const w = await require('../../server/fills').loginVars('FundedSky Trade', A.id); assert.equal(w.trade_acct, A.id); assert.ok(w.trade_url.endsWith('/?acct=T' + A.ta.id)); assert.match(w.login_note, new RegExp('pick account ' + A.id + ' '));
});
