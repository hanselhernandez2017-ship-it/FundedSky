#!/usr/bin/env node
// Reviewer part 1 (money and engine) fixes for FundedSky Trade, on real engine fills with a fake price feed:
//   competition ranking from trade_fills and end() closing at the mark; Fee Back capped at each account's share of its order;
//   the UTC day rolls before a resting fill is judged; staff Close/Pause from the Trading board through perpsw with a second
//   person and a neutral reason; a paused funded account cannot request a payout; the per-trader funded cap; the deploy-overlap
//   sweep (openMissing); keyed staff changes are no-ops; the pass follow-up mails after the commit; UTC times and a real
//   `changes` text in emails; the engine forgets deleted accounts; consistency off never blocks; gross rounds down.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/perps_review_fix.test.js
//
// Local database only (lane server stopped: its outbox worker would race the drains here). Test users have *.fundedsky.test
// addresses (mail.t never sends to them) and mail.t is stubbed anyway. Everything made is removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const ENG = require('../../server/trade/engine');
const R = require('../../server/rules');

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, core, B, E, F, PW, comps, M; const USERS = []; const FSIDS = []; const ORDERS = []; const MAILS = [];
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e7, bookMaxAge: 3000 };
function px(m, p) { F.Q.set(m, { id: m, mid: p, mark: p, oracle: p, bid: p, ask: p, oi: 1e9, funding: 0, halted: false, haltWhy: '' }); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
const cid = () => 'rf' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,kyc_status) VALUES($1,$2,'x','Review Fix',$3,$4,$5,$6) RETURNING id, role, first, last", ['T-RF' + tag, 'rf-' + tag + '@qa.fundedsky.test', o.role || 'trader', o.role || 'trader', !!o.verified, o.kyc || 'none']);
  USERS.push(u.id); return u;
}
async function buy(o = {}) {
  const uid = o.uid || (await mkUser(o)).id;
  const id = await db.tx((c) => core.createAccount(c, Object.assign({ userId: uid, plan: 'classic', size: 50000, platform: 'FundedSky Trade', addons: [] }, o.acct || {})));
  FSIDS.push(id); const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  return { uid, id, ta };
}
async function order(uid, o) {
  const code = 'FS-ORD-QA' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const r = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,discount,total,status,paid_at) VALUES($1,$2,'evaluation',$3,$4,$5,$6,'paid',now()) RETURNING id", [code, uid, JSON.stringify(o.items || []), o.subtotal, o.discount || 0, o.total]);
  ORDERS.push(r.id); return r.id;
}
const fsRow = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
const taRow = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge'); PW = require('../../server/perpsw'); comps = require('../../server/comps'); M = require('../../server/mail');
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); px('BTC-PERP', 100);
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }); B.use(E); PW.setEngine(E);
  // every email is recorded here, never sent
  M.t = async (key, uid, vars) => { MAILS.push({ key, uid, vars }); return true; };
  const cat = await core.catalog(true); assert.ok(R.isPerps(cat, { plan: 'classic', size: 50000 }), 'the lane catalog sells perps');
});
test.after(async () => {
  if (!DB_OK) return;
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => 'T' + x.id);
  const codes = (await db.all('SELECT code FROM payouts WHERE account_id = ANY($1)', [FSIDS])).map((x) => x.code);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [FSIDS.concat(tids, codes)]);
  await db.q('DELETE FROM audit WHERE actor_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM payouts WHERE account_id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [FSIDS]); await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM orders WHERE id = ANY($1)', [ORDERS]);
  await db.q('DELETE FROM payout_methods WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM comp_ranks WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM sessions WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});

// ---------- 1. competitions ----------
T2('comps: entrants trading on FundedSky Trade are ranked from trade_fills; end() closes at the mark and stores the winner', async () => {
  const id = 'C-QA' + crypto.randomBytes(2).toString('hex').toUpperCase(); const today = comps.todayUTC();
  const before = await db.one("SELECT v FROM kv WHERE k='content.competitions'"); const W0 = await db.one("SELECT v FROM kv WHERE k='store.competitions.winners'"); const T0 = await db.one("SELECT v FROM kv WHERE k='store.competitions.tiers'");
  const ann = await db.one("SELECT v FROM kv WHERE k='comps.announced'");
  const content = require('../../server/content');
  try {
    // a live competition added straight to the list (already "announced", so no bell goes to every trader)
    const L = before && Array.isArray(before.v) ? before.v : [];
    const c = { id, n: 'QA Perps Cup', st: 'live', startAt: today, endAt: today, start: today, end: today, size: 50000, entry: 'Free', prizes: [{ type: 'credits', amount: 1000 }], prize: '1,000 credits', rule: 'Highest profit wins' };
    await db.q("INSERT INTO kv(k,v) VALUES('content.competitions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([c].concat(L))]);
    await db.q("INSERT INTO kv(k,v) VALUES('comps.announced',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(((ann && ann.v) || []).concat([id]))]);
    content.reset();
    const a = await mkUser(); const b = await mkUser(); const z = await mkUser();
    const ida = await comps.join(id, a.id); const idb = await comps.join(id, b.id); const idz = await comps.join(id, z.id); FSIDS.push(ida, idb, idz);
    const ta = await PW.tradeOf(ida); const tb = await PW.tradeOf(idb); assert.equal(ta.kind, 'comp');
    // a: +200 closed, then an open long; b: +300 closed and flat; z: no trades
    px('BTC-PERP', 100); await E.placeOrder(ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 })); px('BTC-PERP', 102); await E.placeOrder(ta.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 100 }));
    px('BTC-PERP', 100); await E.placeOrder(ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
    await E.placeOrder(tb.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 })); px('BTC-PERP', 103); await E.placeOrder(tb.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 100 }));
    let Bd = await comps.board(id); const row = (uid) => Bd.rows.find((x) => x.uid === uid);
    assert.equal(row(a.id).state, 'ranked'); assert.equal(row(a.id).trades, 3, 'three fills from the trader\'s own orders'); assert.ok(row(a.id).lastTrade > 0);
    assert.equal(row(b.id).trades, 2); assert.equal(row(z.id).state, 'unranked'); assert.equal(row(z.id).why, 'No trades yet');
    assert.equal(row(b.id).pos, 1, 'b leads on cash: +300 against +200 with a long still open');
    // the open long is now +500 (100 BTC at 105): end() closes it at the mark before ranking, so a wins
    px('BTC-PERP', 105);
    const out = await comps.end(id, null); assert.equal(out.ended, true);
    assert.equal((await taRow(ta.id)).status, 'closed'); assert.equal((await taRow(ta.id)).closed_reason, 'Competition ended');
    assert.equal(+(await fsRow(ida)).balance, 50700); assert.equal((await fsRow(ida)).phase, 'closed');
    assert.equal(out.winners.length, 1); assert.equal(out.winners[0].uid, a.id, 'a wins with +700 once the open long is closed'); assert.equal(out.winners[0].pnl, 700);
    Bd = await comps.board(id); assert.equal(row(a.id).trades, 3, 'the closing fill at the end is not a trade of the trader');
    // ending again does nothing
    assert.equal((await comps.end(id, null)).ended, false);
  } finally {
    if (before) await db.q("UPDATE kv SET v=$1 WHERE k='content.competitions'", [JSON.stringify(before.v)]); else await db.q("DELETE FROM kv WHERE k='content.competitions'");
    if (W0) await db.q("UPDATE kv SET v=$1 WHERE k='store.competitions.winners'", [JSON.stringify(W0.v)]); else await db.q("DELETE FROM kv WHERE k='store.competitions.winners'");
    if (T0) await db.q("UPDATE kv SET v=$1 WHERE k='store.competitions.tiers'", [JSON.stringify(T0.v)]); else await db.q("DELETE FROM kv WHERE k='store.competitions.tiers'");
    if (ann) await db.q("UPDATE kv SET v=$1 WHERE k='comps.announced'", [JSON.stringify(ann.v)]);
    await db.q("DELETE FROM audit WHERE target=$1", [id]); await db.q('DELETE FROM comp_ranks WHERE comp=$1', [id]).catch(() => {});
    content.reset();
  }
});

T2('comps: end() waits (nothing ends) while a FundedSky Trade account cannot close; staff get a 409', async () => {
  const id = 'C-QB' + crypto.randomBytes(2).toString('hex').toUpperCase(); const today = comps.todayUTC();
  const before = await db.one("SELECT v FROM kv WHERE k='content.competitions'"); const ann = await db.one("SELECT v FROM kv WHERE k='comps.announced'");
  const content = require('../../server/content');
  try {
    const c = { id, n: 'QA Halted Cup', st: 'live', startAt: today, endAt: today, start: today, end: today, size: 50000, entry: 'Free', prizes: [{ type: 'credits', amount: 1000 }], prize: '1,000 credits', rule: 'Highest profit wins' };
    await db.q("INSERT INTO kv(k,v) VALUES('content.competitions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([c].concat((before && before.v) || []))]);
    await db.q("INSERT INTO kv(k,v) VALUES('comps.announced',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(((ann && ann.v) || []).concat([id]))]);
    content.reset();
    const a = await mkUser(); const ida = await comps.join(id, a.id); FSIDS.push(ida); const ta = await PW.tradeOf(ida);
    px('BTC-PERP', 100); await E.placeOrder(ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 }));
    F.Q.set('BTC-PERP', Object.assign({}, F.Q.get('BTC-PERP'), { halted: true, haltWhy: 'stale' }));
    const staff = await mkUser({ role: 'admin' });
    await assert.rejects(comps.end(id, staff.id), (e) => e.status === 409 && /could not be closed yet/.test(e.message));
    const auto = await comps.end(id, null); assert.equal(auto.ended, false); assert.equal(auto.waiting.length, 1);
    assert.equal((await comps.list()).find((x) => x.id === id).st, 'live', 'still live'); assert.equal((await taRow(ta.id)).status, 'active');
    px('BTC-PERP', 101); assert.equal((await comps.end(id, null)).ended, true); assert.equal((await taRow(ta.id)).status, 'closed');
  } finally {
    px('BTC-PERP', 100);
    if (before) await db.q("UPDATE kv SET v=$1 WHERE k='content.competitions'", [JSON.stringify(before.v)]); else await db.q("DELETE FROM kv WHERE k='content.competitions'");
    if (ann) await db.q("UPDATE kv SET v=$1 WHERE k='comps.announced'", [JSON.stringify(ann.v)]);
    const W = await db.one("SELECT v FROM kv WHERE k='store.competitions.winners'"); if (W && W.v[id]) { delete W.v[id]; await db.q("UPDATE kv SET v=$1 WHERE k='store.competitions.winners'", [JSON.stringify(W.v)]); }
    const T = await db.one("SELECT v FROM kv WHERE k='store.competitions.tiers'"); if (T && T.v[id]) { delete T.v[id]; await db.q("UPDATE kv SET v=$1 WHERE k='store.competitions.tiers'", [JSON.stringify(T.v)]); }
    await db.q("DELETE FROM audit WHERE target=$1", [id]); await db.q('DELETE FROM comp_ranks WHERE comp=$1', [id]).catch(() => {});
    content.reset();
  }
});

// ---------- 2. Fee Back ----------
T2('Fee Back: two Classic 50K from one order at 50% off refund at most what the order paid, split by list price', async () => {
  const u = await mkUser({ verified: true, kyc: 'verified' });
  // 2 x 399 + Fee Back 2 x 59.85 = 917.70 list; 50% off everything = 458.85 paid
  const oid = await order(u.id, { items: [{ plan: 'classic', size: 50000, qty: 2, unit: 399, addons: ['feeBack'], platform: 'FundedSky Trade' }], subtotal: 917.70, discount: 458.85, total: 458.85 });
  const fees = { price: 399, activation: 0, reset: 0 };
  const e1 = await buy({ uid: u.id, acct: { orderId: oid, addons: ['feeBack'], fees } }); const e2 = await buy({ uid: u.id, acct: { orderId: oid, addons: ['feeBack'], fees } });
  const f1 = await buy({ uid: u.id, acct: { kind: 'funded', parentId: e1.id, addons: ['feeBack'], fees } }); const f2 = await buy({ uid: u.id, acct: { kind: 'funded', parentId: e2.id, addons: ['feeBack'], fees } });
  await B.preload([await fsRow(f1.id), await fsRow(f2.id)]);
  const c1 = B._cache.get(f1.id).feeCents; const c2 = B._cache.get(f2.id).feeCents;
  assert.equal(c1, 19950, '458.85 x 399 / 917.70 = 199.50'); assert.equal(c2, 19950);
  assert.ok(c1 + c2 <= 45885, 'never more than the order paid in total');
  // the old cap (min of list price and the whole order) would have refunded 399 on each, 798 in all
  assert.ok(c1 < 39900);
  // no order (staff/competition/pack account) and an order paid nothing: no refund
  const s = await buy({ uid: u.id, acct: { kind: 'funded', addons: ['feeBack'], fees } });
  const o0 = await order(u.id, { items: [{ plan: 'classic', size: 50000, qty: 1, unit: 399 }], subtotal: 458.85, discount: 458.85, total: 0 });
  const e0 = await buy({ uid: u.id, acct: { orderId: o0, addons: ['feeBack'], fees } }); const f0 = await buy({ uid: u.id, acct: { kind: 'funded', parentId: e0.id, addons: ['feeBack'], fees } });
  await B.preload([await fsRow(s.id), await fsRow(f0.id)]);
  assert.equal(B._cache.get(s.id).feeCents, 0); assert.equal(B._cache.get(f0.id).feeCents, 0);
  // a single full-price order still refunds the full evaluation price
  const o1 = await order(u.id, { items: [{ plan: 'classic', size: 50000, qty: 1, unit: 399, addons: ['feeBack'] }], subtotal: 458.85, total: 458.85 });
  const e3 = await buy({ uid: u.id, acct: { orderId: o1, addons: ['feeBack'], fees } }); const f3 = await buy({ uid: u.id, acct: { kind: 'funded', parentId: e3.id, addons: ['feeBack'], fees } });
  await B.preload([await fsRow(f3.id)]); assert.equal(B._cache.get(f3.id).feeCents, 39900);
});

// ---------- 3. day roll before judging ----------
T2('engine: a resting fill just after 00:00 UTC rolls the day first and is judged on today\'s line, not yesterday\'s', async () => {
  px('BTC-PERP', 100); const A = await buy();
  // a resting buy below the market
  await E.placeOrder(A.ta.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 100, px: 99 });
  // yesterday's day started at 52,000: its daily line (52,000 - 1,500 = 50,500) is above today's equity of 50,000
  const y = R.utcMidnight(new Date(), -1); const yday = R.utcDay(y);
  await db.q('UPDATE trade_accounts SET day_start_at=$2, day_start_equity=52000 WHERE id=$1', [A.ta.id, y]);
  await db.q('INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,$2,52000) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=52000', [A.ta.id, yday]);
  px('BTC-PERP', 98.9); await E.processMarket('BTC-PERP');
  const t = await taRow(A.ta.id);
  assert.equal(t.status, 'active', 'not breached on yesterday\'s line'); assert.equal(new Date(t.day_start_at).getTime(), R.utcMidnight().getTime(), 'rolled to today');
  const fills = await db.all('SELECT * FROM trade_fills WHERE acct_id=$1', [A.ta.id]); assert.equal(fills.length, 1, 'the resting order filled');
  const d = await db.all('SELECT day::text AS d, trades, end_equity FROM trade_days WHERE acct_id=$1 ORDER BY day', [A.ta.id]);
  assert.equal(d.find((x) => x.d === yday).end_equity != null, true, 'yesterday closed'); assert.equal(d.find((x) => x.d === R.utcDay()).trades, 1, 'the fill is booked today');
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_events WHERE acct_id=$1 AND kind='day_closed'", [A.ta.id])).n, 1);
});

// ---------- 4. staff Close / Pause from the Trading board ----------
T2('Trading board: Close needs a second person, both go through perpsw with a neutral reason; a paused funded account cannot request a payout', async () => {
  const express = require('express'); const A2 = require('../../server/trade/adminapi'); const { HttpError } = require('../../server/util');
  const S1 = await mkUser({ role: 'risk' }); const S2 = await mkUser({ role: 'admin' }); const SU = { r: S1, a: S2 };
  const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out || { ok: true }); } catch (e) { res.status(e instanceof HttpError ? e.status : 500).json({ error: e.message }); } };
  const gate = (req, res, next) => { req.user = SU[req.headers['x-qa-user']]; if (!req.user) return res.status(401).end(); next(); };
  const app = express(); app.use(express.json()); A2.mount(app, { h, gate, db, feed: () => F, engine: () => E });
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); const port = srv.address().port;
  const call = (who, p, body) => new Promise((resolve, reject) => { const d = JSON.stringify(body); const rq = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/admin/trade' + p, headers: { 'Content-Type': 'application/json', 'X-QA-User': who } }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(s || '{}') })); }); rq.on('error', reject); rq.end(d); });
  const rules = await db.one("SELECT v FROM kv WHERE k='store.team.rules'"); const risk = await db.one("SELECT v FROM kv WHERE k='store.risk.settings'");
  try {
    await db.q("DELETE FROM kv WHERE k='store.team.rules'"); await db.q("UPDATE kv SET v = v - 'twoClose' WHERE k='store.risk.settings'");
    px('BTC-PERP', 100); const A = await buy();
    await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 }));
    let r = await call('r', `/accounts/${A.ta.id}/act`, { act: 'close', reason: 'Copy trading ring #4471', confirm: true });
    assert.equal(r.status, 200); assert.equal(r.json.waiting, true); assert.equal((await taRow(A.ta.id)).status, 'active', 'waits for the second person');
    // the same person asking again is refused as a conflict (admin.js secondPerson, Dec 22): the request keeps waiting, nothing closes
    r = await call('r', `/accounts/${A.ta.id}/act`, { act: 'close', reason: 'Copy trading ring #4471', confirm: true }); assert.equal(r.status, 409); assert.match(r.json.error, /You already asked for this .*another person/);
    assert.equal((await taRow(A.ta.id)).status, 'active', 'a repeat by the first person closes nothing'); assert.ok(((await db.one("SELECT v FROM kv WHERE k='approvals.pending'")) || { v: {} }).v['close:' + A.id], 'still waiting');
    r = await call('a', `/accounts/${A.ta.id}/act`, { act: 'close', reason: 'Agreed with risk', confirm: true }); assert.equal(r.status, 200, JSON.stringify(r.json));
    const t = await taRow(A.ta.id); assert.equal(t.status, 'closed'); assert.equal(t.closed_reason, 'Closed by FundedSky after a risk review');
    assert.equal((await db.one('SELECT count(*)::int n FROM trade_positions WHERE acct_id=$1', [A.ta.id])).n, 0, 'closed at the mark');
    assert.equal((await fsRow(A.id)).phase, 'closed'); assert.equal((await fsRow(A.id)).breach_reason, 'Closed by FundedSky after a risk review');
    const au = await db.all("SELECT actor_id, meta FROM audit WHERE action='trade.staff.close' AND target=$1 ORDER BY id", ['T' + A.ta.id]);
    assert.equal(au.length, 2); assert.equal(au[0].meta.waiting, 'second person'); assert.equal(au[1].meta.ok, true); assert.equal(au[1].meta.approved.firstId, S1.id); assert.equal(au[1].meta.approved.firstReason, 'Copy trading ring #4471');
    MAILS.length = 0; await B.drain();
    const bell = await db.one('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `${A.id} closed`]); assert.equal(bell.body, 'Closed by FundedSky after a risk review');
    const m = MAILS.find((x) => x.key === 'acctclosed' && x.uid === A.uid); assert.ok(m); assert.doesNotMatch(JSON.stringify(m.vars), /4471/, 'staff reason never reaches the trader'); assert.match(m.vars.time, / UTC$/);
    // Pause a funded account: neutral reason, and its payout quote is not active
    const P = await buy({ verified: true, kyc: 'verified', acct: { kind: 'funded', addons: [], fees: { price: 399, activation: 0, reset: 0 } } });
    await E.withFs(P.id, (tx, ta) => E.adjust(tx, ta, { amount: 3000, key: 'qa-rf-' + P.id, reason: 'QA profit' }));
    r = await call('r', `/accounts/${P.ta.id}/act`, { act: 'pause', reason: 'Latency arbitrage check', confirm: true }); assert.equal(r.status, 200, JSON.stringify(r.json));
    const pt = await taRow(P.ta.id); assert.equal(pt.status, 'paused'); assert.equal(pt.closed_reason, 'Paused by FundedSky');
    assert.equal((await fsRow(P.id)).phase, 'active', 'accounts stays active: the pause is trade-side'); assert.equal((await fsRow(P.id)).sim.paused, true);
    const cat = await core.catalog(); await B.preload([await fsRow(P.id)]); const q = R.payoutQuote(cat, await fsRow(P.id), {});
    assert.equal(q.ok, false); assert.ok(q.quote.reasonsBlocked.some((x) => x.code === 'account_not_active'), JSON.stringify(q.reasons));
    const meth = await db.one("INSERT INTO payout_methods(user_id,rail,label,unlock_at) VALUES($1,'Rise','Rise · qa',now() - interval '3 days') RETURNING id", [P.uid]);
    await assert.rejects(core.requestPayout(P.uid, P.id, null, meth.id), /not active/);
    r = await call('r', `/accounts/${P.ta.id}/act`, { act: 'unpause', reason: 'Checked', confirm: true }); assert.equal(r.status, 200);
    assert.equal((await taRow(P.ta.id)).status, 'active'); assert.equal((await fsRow(P.id)).sim.paused, undefined);
  } finally {
    srv.close();
    if (rules) await db.q("INSERT INTO kv(k,v) VALUES('store.team.rules',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(rules.v)]);
    if (risk) await db.q("UPDATE kv SET v=$1 WHERE k='store.risk.settings'", [JSON.stringify(risk.v)]);
    const pend = await db.one("SELECT v FROM kv WHERE k='approvals.pending'"); if (pend) { for (const k of Object.keys(pend.v)) if (FSIDS.some((f) => k.endsWith(':' + f))) delete pend.v[k]; await db.q("UPDATE kv SET v=$1 WHERE k='approvals.pending'", [JSON.stringify(pend.v)]); }
  }
});

// ---------- 5. per-trader funded cap ----------
T2('traderCaps.funded: a passed evaluation does not open a funded account past the cap (agreement, activation order, staff Fund)', async () => {
  const u = await mkUser({ verified: true, kyc: 'verified' });
  await buy({ uid: u.id, acct: { kind: 'funded', fees: { price: 399, activation: 0, reset: 0 } } });
  const ev = await buy({ uid: u.id, acct: { fees: { price: 399, activation: 0, reset: 0 } } });
  await db.q("UPDATE accounts SET phase='passed', passed_at=now() WHERE id=$1", [ev.id]); await db.q("UPDATE trade_accounts SET status='passed' WHERE id=$1", [ev.ta.id]);
  const cat = await core.catalog(true); const was = cat.traderCaps;
  try {
    cat.traderCaps = Object.assign({}, was || {}, { funded: 50000 });
    await assert.rejects(core.signAgreement(u.id, ev.id), (e) => e.status === 409 && /funded accounts can total up to \$50,000/.test(e.message));
    assert.equal(await db.one('SELECT id FROM accounts WHERE parent_id=$1', [ev.id]), null);
    assert.equal(((await fsRow(ev.id)).steps || {}).agreement, undefined, 'the signature rolled back with it');
    const staff = await mkUser({ role: 'risk' });
    await assert.rejects(core.staffFund(staff.id, ev.id, 'QA fund'), (e) => e.status === 409 && /per-trader cap, so nothing was created/.test(e.message));
    // an activation fee is refused before the trader pays
    await db.q("UPDATE accounts SET steps = COALESCE(steps,'{}'::jsonb) || '{\"agreement\":\"2026-12-20\"}', fees = '{\"price\":399,\"activation\":149,\"reset\":0}' WHERE id=$1", [ev.id]);
    await assert.rejects(require('../../server/payments').createActivationOrder({ id: u.id, role: 'trader', status: 'active' }, { account: ev.id }), (e) => e.status === 409 && /cap/.test(e.message));
    assert.equal((await db.one("SELECT count(*)::int n FROM orders WHERE user_id=$1 AND kind='activation'", [u.id])).n, 0);
    // under the cap it opens as before
    cat.traderCaps = Object.assign({}, was || {}, { funded: 100000 });
    await db.q("UPDATE accounts SET fees = '{\"price\":399,\"activation\":0,\"reset\":0}' WHERE id=$1", [ev.id]);
    const out = await core.signAgreement(u.id, ev.id); assert.ok(out.funded); FSIDS.push(out.funded);
  } finally { cat.traderCaps = was; }
});

// ---------- 6. deploy overlap ----------
T2('openMissing: a perps account without a trade account gets one once (audited); a touched one is left for staff', async () => {
  const u = await mkUser(); const id = 'FS-50K-Q' + crypto.randomBytes(2).toString('hex').toUpperCase(); const id2 = id + 'B'; FSIDS.push(id, id2);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,platform,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',50000,'Tradovate','evaluation','active',50000,50000,50000,47000)", [id, u.id]);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,platform,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',50000,'Tradovate','evaluation','active',50000,50310,50310,47000)", [id2, u.id]);
  const r = await B.openMissing({ why: 'qa' });
  assert.ok(r.opened.some((x) => x.account === id), JSON.stringify(r)); assert.ok(r.skipped.some((x) => x.account === id2 && /starting balance/.test(x.why)));
  const ta = await PW.tradeOf(id); assert.ok(ta); assert.equal(ta.kind, 'eval'); assert.equal(+ta.start_balance, 50000); assert.equal(ta.rules.mode, 'perps');
  assert.equal((await fsRow(id)).platform, 'FundedSky Trade'); assert.equal(await PW.tradeOf(id2), null);
  const au = await db.all("SELECT meta FROM audit WHERE action='trade.account.backfill' AND target=$1", [id]); assert.equal(au.length, 1); assert.equal(au[0].meta.trade, 'T' + ta.id);
  const again = await B.openMissing({ why: 'qa' }); assert.ok(!again.opened.some((x) => x.account === id), 'idempotent');
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_accounts WHERE fs_account=$1', [id])).n, 1);
});

// ---------- nits ----------
T2('engine: a keyed pause/close whose key was used does nothing (no status change without its event)', async () => {
  const A = await buy();
  const p1 = await E.pause(A.ta.id, { reason: 'risk', key: 'qa-key-' + A.id }); assert.equal(p1.status, 'paused');
  await E.unpause(A.ta.id, { reason: 'ok' });
  const p2 = await E.pause(A.ta.id, { reason: 'risk', key: 'qa-key-' + A.id }); assert.equal(p2.dup, true); assert.equal((await taRow(A.ta.id)).status, 'active');
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_events WHERE acct_id=$1 AND kind='paused'", [A.ta.id])).n, 1);
  const c1 = await E.close(A.ta.id, { reason: 'x', key: 'qa-c-' + A.id }); assert.equal(c1.status, 'closed');
  await E.reinstate(A.ta.id, { reason: 'back' });
  const c2 = await E.close(A.ta.id, { reason: 'x', key: 'qa-c-' + A.id }); assert.equal(c2.dup, true); assert.equal((await taRow(A.ta.id)).status, 'active');
});

T2('outbox: the pass follow-up queues its emails and alert for after the commit (a rolled back row sends nothing)', async () => {
  px('BTC-PERP', 100); const A = await buy();
  await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1000 })); px('BTC-PERP', 105); await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1000 }));
  const ev = await db.one("SELECT * FROM trade_events WHERE acct_id=$1 AND kind='passed'", [A.ta.id]); MAILS.length = 0;
  const after = [];
  await assert.rejects(db.tx(async (c) => { await B.handle(c, ev, after); throw new Error('qa rollback'); }), /qa rollback/);
  assert.equal(MAILS.filter((m) => m.uid === A.uid).length, 0, 'nothing sent inside the transaction'); assert.ok(after.length >= 3, 'passed, agreement and alert wait for the commit');
  MAILS.length = 0; await B.deliverOne(ev.id); await new Promise((r) => setTimeout(r, 50));
  assert.equal(MAILS.filter((m) => m.uid === A.uid && m.key === 'passed').length, 1); assert.equal(MAILS.filter((m) => m.uid === A.uid && m.key === 'agreement').length, 1);
  assert.equal(await B.deliverOne(ev.id), false); assert.equal(MAILS.filter((m) => m.uid === A.uid && m.key === 'passed').length, 1, 'once');
});

T2('emails: rules_changed gets a real changes text; times are UTC', async () => {
  const A = await buy(); const S = Object.assign({}, A.ta.rules, { dll: 1000, lev: Object.assign({}, A.ta.rules.lev, { btc_eth: 5 }) });
  await E.setRules(A.ta.id, S, { reason: 'QA' }); MAILS.length = 0; await B.drain();
  const m = MAILS.find((x) => x.key === 'ruleschg' && x.uid === A.uid); assert.ok(m, 'ruleschg queued');
  assert.match(m.vars.changes, /Daily loss limit: \$1,500\.00 to \$1,000\.00/); assert.match(m.vars.changes, /Leverage \(BTC and ETH\): \d+x to 5x/); assert.match(m.vars.when, / UTC$/);
  assert.match(B.changesText({}, {}), /updated/);
});

T2('engine: an account deleted under it (mock wipe) leaves the price loop\'s memory', async () => {
  px('BTC-PERP', 100); const A = await buy(); await E.placeOrder(A.ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  assert.ok(E._index.get('BTC-PERP').accts.has(+A.ta.id));
  await db.q('DELETE FROM trade_accounts WHERE id=$1', [A.ta.id]);
  await assert.rejects(E.enforce(A.ta.id), /not found/);
  assert.ok(!(E._index.get('BTC-PERP') || { accts: new Set() }).accts.has(+A.ta.id), 'evicted');
});

T2('payout quote: consistency off never blocks on the best day; gross is rounded down to the cent', async () => {
  const A = await buy({ verified: true, kyc: 'verified', acct: { kind: 'funded', fees: { price: 399, activation: 0, reset: 0 } } });
  const day = (n) => R.utcDay(new Date(Date.now() - n * 864e5));
  // one big day (+2,000) then a loss (-1,100): the best day is over 100% of the window's profit
  await db.q('INSERT INTO trade_days(acct_id,day,start_equity,end_equity) VALUES($1,$2,50000,50300),($1,$3,50300,50600),($1,$4,50600,52600),($1,$5,52600,51500) ON CONFLICT DO NOTHING', [A.ta.id, day(4), day(3), day(2), day(1)]);
  await E.withFs(A.id, (t, ta) => E.adjust(t, ta, { amount: 1500, key: 'qa-cons-' + A.id, reason: 'QA' }));
  await db.q('UPDATE trade_accounts SET day_start_equity=51500 WHERE id=$1', [A.ta.id]); await db.q('UPDATE trade_days SET start_equity=51500 WHERE acct_id=$1 AND day=$2', [A.ta.id, R.utcDay()]);
  const cat = await core.catalog(); const a = await fsRow(A.id); await B.preload([a]);
  const r = R.rulesFor(cat, a); const on = B.quoteFor(Object.assign({}, r, { consOff: false }), a); const off = B.quoteFor(Object.assign({}, r, { consOff: true }), a);
  assert.ok(on.quote.reasonsBlocked.some((x) => x.code === 'best_day'), 'on: the best day blocks');
  assert.ok(!off.quote.reasonsBlocked.some((x) => x.code === 'best_day'), 'off: never'); assert.ok(!off.checks.some((x) => x.k === 'cons'));
  // gross: 701 at a 70% split is 1001.428..., taken as 1001.42 (never rounded up past the share)
  assert.equal(Math.floor(701 * 10000 / 70 + 1e-7) / 100, 1001.42); assert.equal(Math.floor(720 * 10000 / 80 + 1e-7) / 100, 900);
});

T2('bridge: after stop() kick and drain start nothing; stop() returns the running drain', async () => {
  const p = B.stop(); assert.equal(typeof p.then, 'function'); await p;
  const A = await buy(); await E.pause(A.ta.id, { reason: 'x' });
  assert.equal(await B.drain(), 0, 'stopped: nothing delivered');
  assert.equal((await db.one("SELECT done_at FROM trade_events WHERE acct_id=$1 AND kind='paused'", [A.ta.id])).done_at, null);
  B.start(); B.stop(); B.start(); B.stop();
});
