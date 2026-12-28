#!/usr/bin/env node
// Tests for server/pte/payouts.js (payouts on Paper Trading Engine accounts, plan lane 13), against the fake engine
// (tools/dev/pte-fake, started in-process on a free port) and the lane database. The real core.requestPayout / reviewPayout /
// cancelPayout run; server/trade/bridge.js is routed for engine 'pte' rows here the way lane 9 wires it (withFs, holdIn, releaseIn,
// payLockSync -> payouts.*), so this also checks that contract.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_payouts.test.js
//
// The database must be local (localhost, fs or fs_<lane>). Everything made here is removed at the end. Nothing reaches a real engine:
// PTE_BASE points at the in-process fake, with the fake's own test key pair.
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
const PP = require('../../server/pte/payouts');
const ids = require('../../server/pte/ids');
const client = require('../../server/pte/client');

// ---------- pure ----------
test('settleKey names tenant, account and payout id; onEvent ignores other events', async () => {
  assert.equal(PP.settleKey('t1', { ext_acct: 'fs-FS-50K-1', ext_payout_id: 'fs-pay-9' }), 'pte:t1:fs-FS-50K-1:fs-pay-9');
  assert.equal(await PP.onEvent(null, null, { type: 'FILLED', data: {} }), null);
  assert.equal(await PP.onEvent(null, null, null), null);
});

// ---------- the engine, core and the database ----------
class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, core, B, E, F, FAKE, I; const USERS = []; const FSIDS = []; const ORDERS = []; let kvBack = []; const ALERTS = []; const ORIG = {};
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 5, maxPositionNotional: 5e7, bookMaxAge: 3000, execDelayMs: 0 };
function px(m, p) { F.Q.set(m, { id: m, mid: p, mark: p, oracle: p, bid: p, ask: p, oi: 1e9, funding: 0.0001, halted: false, haltWhy: '' }); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,kyc_status,status) VALUES($1,$2,'x','PTE Pay Test',$3,true,'verified','active') RETURNING id", ['T-PP' + tag, 'ptepay-' + tag + '@qa.fundedsky.test', o.role || 'trader']);
  USERS.push(u.id); return u.id;
}
const PLATFORM = { role: 'platform', subject: ids.PLATFORM };
const eng = (m, p, body) => client.call(m, p, { as: PLATFORM, body, read: m === 'GET' });
const fake = (p, body) => fetch(FAKE.url + '/_fake/' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// A funded perps account bought through core.createAccount with 3 profitable days and +$900, then moved to the fake engine (engine
// 'pte', ext_id fs-<id>) with the same balance (50,000 start + 900 profit), payouts on, profitShareRate "1".
async function fundedPte(uid0, o = {}) {
  const uid = uid0 || await mkUser(); const code = 'FS-ORD-PP' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,399,399,'paid',now()) RETURNING id", [code, uid, JSON.stringify([{ plan: 'classic', size: 50000, qty: 1, unit: 399, addons: [] }])]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: uid, plan: 'classic', size: 50000, kind: 'funded', orderId: od.id, addons: [], fees: { price: 399, activation: 0, reset: 0 } })); FSIDS.push(id);
  const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  const day = (n) => R.utcDay(new Date(Date.now() - n * 864e5));
  for (const [i, n] of [3, 2, 1].entries()) await db.q('INSERT INTO trade_days(acct_id,day,start_equity,end_equity) VALUES($1,$2,$3,$4) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=$3, end_equity=$4', [ta.id, day(n), 50000 + i * 300, 50300 + i * 300]);
  await E.withFs(id, (t, x) => E.adjust(t, x, { amount: 900, key: 'qa-seed-' + id, reason: 'QA profit' }));
  await db.q('UPDATE trade_days SET start_equity=50900 WHERE acct_id=$1 AND day=$2', [ta.id, R.utcDay()]);
  await db.q('UPDATE trade_accounts SET day_start_equity=50900 WHERE id=$1', [ta.id]);
  const ext = ids.account(id);
  if (!o.noEngine) {
    await eng('POST', '/v1/accounts', { accountId: ext, traderId: ids.trader(uid), initialBalance: '50000', config: { phase: 'funded', maxLeverage: 5, makerFeeRate: '0.00015', takerFeeRate: '0.00045', payoutsEnabled: true, profitShareRate: '1' } });
    await eng('POST', `/v1/accounts/${ext}/balance-adjustments`, { adjustmentId: 'qa-seed', amount: '900', mode: 'COUNT_AS_PROFIT', reason: 'QA profit' });
  }
  await db.q("UPDATE trade_accounts SET engine='pte', ext_id=$2 WHERE id=$1", [ta.id, ext]);
  const existing = await db.one('SELECT id FROM payout_methods WHERE user_id=$1 LIMIT 1', [uid]);
  const m = existing || await db.one("INSERT INTO payout_methods(user_id,rail,label,unlock_at) VALUES($1,'Rise','Rise · qa',now() - interval '3 days') RETURNING id", [uid]);
  return { uid, id, tid: ta.id, ext, method: m.id };
}
const taRow = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
const ppOf = (code) => db.one('SELECT x.* FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id WHERE p.code=$1', [code]);
const payOf = (code) => db.one('SELECT * FROM payouts WHERE code=$1', [code]);
const acct = async (ext) => (await eng('GET', `/v1/accounts/${ext}`)).data;
const enginePays = async (ext) => (await eng('GET', `/v1/accounts/${ext}/payouts`)).data;
const audits = (target, action) => db.all('SELECT actor_id, meta FROM audit WHERE target=$1 AND action=$2 ORDER BY id', [target, action]);
const notes = (uid, title) => db.all('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [uid, title]);
const refused = (p, re) => p.then(() => assert.fail('expected a refusal'), (e) => { assert.match(String(e.message), re); return e; });
// run the worker on one payout until it stops moving
async function drive(code, max = 6) {
  const x = await ppOf(code); let last = null;
  for (let i = 0; i < max; i++) { last = await PP.syncOne(x.id); if (!['cancelling', 'retry', 'pending'].includes(last.step)) break; await tick(); }
  return last;
}

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'pte', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge'); I = require('../../server/integrations');
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); px('BTC-PERP', 100);
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, scope: async () => [], audit: async () => {} }); B.use(E);
  FAKE = await require('../dev/pte-fake/server').start({ port: 0, delayMs: 0 });
  process.env.PTE_BASE = FAKE.url;
  client.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ retryBaseMs: 5, attempts: 2, log: () => {} });
  // alerts are captured, never sent
  ORIG.alert = I.alert; I.alert = (kind, text, data) => { ALERTS.push({ kind, text, data }); };
  // lane 9's bridge wiring for engine 'pte' trade accounts
  for (const k of ['withFs', 'holdIn', 'releaseIn', 'payLockSync']) ORIG[k] = B[k];
  B.withFs = async (fsId, fn) => { const ta = await B.tradeOf(fsId); return PP.isPte(ta) ? PP.withFs(fsId, fn) : ORIG.withFs(fsId, fn); };
  B.holdIn = (t, ta, p, a) => (PP.isPte(ta) ? PP.hold(t, ta, p, a) : ORIG.holdIn(t, ta, p, a));
  B.releaseIn = (t, ta, p, a) => (PP.isPte(ta) ? PP.release(t, ta, p, a) : ORIG.releaseIn(t, ta, p, a));
  B.payLockSync = (t, ta, o) => (PP.isPte(ta) ? PP.lockSync(t, ta, o) : ORIG.payLockSync(t, ta, o));
  kvBack = await db.all("SELECT k, v FROM kv WHERE k = 'store.payouts.perps'");
  await db.q("INSERT INTO kv(k,v) VALUES('store.payouts.perps', $1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ newDay: false, bestDayPct: 1, daysBetween: 0 })]);
});
test.after(async () => {
  if (!DB_OK) return;
  Object.assign(B, { withFs: ORIG.withFs, holdIn: ORIG.holdIn, releaseIn: ORIG.releaseIn, payLockSync: ORIG.payLockSync }); I.alert = ORIG.alert;
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => 'T' + x.id);
  const codes = (await db.all('SELECT code FROM payouts WHERE user_id = ANY($1)', [USERS])).map((x) => x.code);
  await db.q('DELETE FROM pte_payouts WHERE payout_id IN (SELECT id FROM payouts WHERE user_id = ANY($1))', [USERS]);
  await db.q('DELETE FROM audit WHERE target = ANY($1) OR actor_id = ANY($2)', [FSIDS.concat(tids, codes), USERS]);
  await db.q('DELETE FROM payouts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [FSIDS]); await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM orders WHERE id = ANY($1) OR user_id = ANY($2)', [ORDERS, USERS]);
  await db.q('DELETE FROM payout_methods WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  await db.q("DELETE FROM kv WHERE k='store.payouts.perps' OR k='pte.payouts'");
  for (const r of kvBack) await db.q("INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2", [r.k, JSON.stringify(r.v)]);
  await PP.stop(); if (FAKE) await FAKE.stop(); await db.end();
});

T2('request -> engine review -> approve -> CLOSE_ONLY -> paid -> OPEN; one deduction; pay_lock held until OPEN', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  // a resting order on the engine: cancelled before the request is sent
  await eng('POST', `/v1/accounts/${A.ext}/orders`, { clientOrderId: 'qa' + crypto.randomBytes(6).toString('hex'), instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'LIMIT', qty: '0.001', limitPrice: '1000' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  const p = await payOf(r.code); let x = await ppOf(r.code);
  // queued in the request's transaction, nothing deducted yet; balance_after is the balance once approved; locked
  assert.equal(x.status, 'sending'); assert.deepEqual(x.body, { payoutId: ids.payout(p.id), amount: Number(p.gross).toFixed(2) });
  assert.equal(Number(x.amount), Number(p.gross)); assert.equal(x.ext_acct, A.ext);
  assert.equal(Number(p.balance_after), Math.round((50900 - Number(p.gross)) * 100) / 100);
  assert.equal((await taRow(A.tid)).pay_lock, r.code); assert.equal(Number((await taRow(A.tid)).balance), 50900, 'our mirror is not touched');
  assert.match(await PP.sendGate(null, p), /has not confirmed the approval/);
  // the worker: cancels the order, then sends; the account is in review on the engine
  assert.equal((await PP.syncOne(x.id)).step, 'cancelling');
  assert.equal((await audits(r.code, 'pte.payout.orders_cancelled'))[0].meta.cancelled, 1);
  assert.equal((await notes(A.uid, `Orders cancelled on ${A.id}`)).length, 1);
  await tick();
  assert.equal((await drive(r.code)).step, 'waiting');
  x = await ppOf(r.code); assert.equal(x.status, 'review');
  let ea = await acct(A.ext); assert.equal(ea.status, 'PAYOUT_REVIEW'); assert.equal(Number(ea.balance), 50900);
  let ep = await enginePays(A.ext); assert.equal(ep.length, 1); assert.equal(Number(ep[0].profit), Number(p.gross)); assert.equal(Number(ep[0].amount), Number(p.gross), 'profitShareRate 1: the engine amount is the gross');
  // repeated runs while we wait: nothing new on the engine
  assert.equal((await PP.syncOne(x.id)).step, 'waiting'); assert.equal((await enginePays(A.ext)).length, 1);
  // approve: reviewer token staff:<id>; PAYOUT_APPROVED -> approved -> CLOSE_ONLY; the gate opens
  await core.reviewPayout(staff, r.code, 'approve', '');
  // approved here but not yet on the engine: core.sendCheck refuses Mark Sent, a Record Hand-Sent Payout, batches and Rise (canSend)
  await assert.rejects(core.reviewPayout(staff, r.code, 'pay', '', null, { tx: 'qa-early-' + r.code }), (e) => e.status === 409 && /not confirmed the approval/.test(e.message));
  await assert.rejects(core.reviewPayout(staff, r.code, 'pay', '', null, { closedOk: true, handSent: { reason: 'Sent by hand from the treasury wallet, QA' } }), (e) => e.status === 409 && /not confirmed the approval/.test(e.message));
  await assert.rejects(core.canSend(r.code, staff), (e) => e.status === 409 && /not confirmed the approval/.test(e.message));
  assert.equal((await payOf(r.code)).status, 'approved', 'nothing recorded as sent');
  assert.equal((await drive(r.code)).step, 'locked');
  assert.equal(await core.canSend(r.code, staff), true, 'the gate opens once the engine approved');
  x = await ppOf(r.code); assert.equal(x.status, 'approved'); assert.equal(x.reviewer_id, staff); assert.ok(x.ext_seq > 0); assert.ok(x.decided_at);
  ea = await acct(A.ext); assert.equal(ea.status, 'ACTIVE'); assert.equal(ea.tradingMode.platform, 'CLOSE_ONLY'); assert.equal(Number(ea.balance), 50900 - Number(p.gross));
  ep = await enginePays(A.ext); assert.equal(ep[0].status, 'APPROVED'); assert.equal(ep[0].reviewer, ids.staff(staff));
  assert.equal(await PP.sendGate(null, p), '');
  const ap = await audits(r.code, 'pte.payout.approved'); assert.equal(ap.length, 1); assert.match(ap[0].meta.settleKey, new RegExp(`^pte:.+:${A.ext}:${ids.payout(p.id)}$`));
  // a repeated approval (answer lost: the row looks like it is still in review): reconciled by id, no second deduction
  await db.q("UPDATE pte_payouts SET status='review' WHERE id=$1", [x.id]);
  assert.equal((await drive(r.code)).step, 'locked');
  assert.equal((await ppOf(r.code)).status, 'approved'); assert.equal(Number((await acct(A.ext)).balance), 50900 - Number(p.gross));
  assert.equal((await audits(r.code, 'pte.payout.approved')).length, 2, 'the reconcile is audited too');
  // Mark Sent: paid; the engine is still CLOSE_ONLY for it, so pay_lock stays and the trader is not told "resumed" yet
  await core.reviewPayout(staff, r.code, 'pay', '', null, { tx: 'qa-' + r.code });
  assert.equal((await taRow(A.tid)).pay_lock, r.code, 'held while the engine is close-only');
  assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 0);
  // the worker reopens, then clears the lock and tells the trader
  const op = await PP.sweep(); assert.ok(op.results.some((y) => y.id === x.id && y.step === 'open'), JSON.stringify(op));
  ea = await acct(A.ext); assert.equal(ea.tradingMode.platform, 'OPEN'); assert.equal(Number(ea.balance), 50900 - Number(p.gross), 'one deduction only');
  assert.equal((await taRow(A.tid)).pay_lock, null);
  const ua = await audits('T' + A.tid, 'trade.pay_unlock'); assert.equal(ua.length, 1); assert.deepEqual([ua[0].meta.status, ua[0].meta.by], ['paid', 'engine_open']);
  assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 1);
  // nothing left to do
  assert.equal((await PP.syncOne(x.id)).step, 'done');
  assert.ok(!(await PP.sweep()).results.some((y) => y.id === x.id));
});

T2('deny in review: rejected on the engine, nothing deducted, lock clears once the engine accepts (no close-only was set)', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  assert.equal((await drive(r.code)).step, 'waiting');
  await core.reviewPayout(staff, r.code, 'deny', 'QA');
  // the engine still has it in PAYOUT_REVIEW: the lock stays and the trader is not told trading resumed yet
  assert.equal((await taRow(A.tid)).pay_lock, r.code);
  assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 0);
  assert.equal((await drive(r.code)).step, 'unlocked');
  assert.equal((await taRow(A.tid)).pay_lock, null);
  assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 1);
  assert.equal((await drive(r.code)).step, 'done');
  assert.equal((await ppOf(r.code)).status, 'rejected');
  const ea = await acct(A.ext); assert.deepEqual([ea.status, Number(ea.balance), ea.tradingMode.platform], ['ACTIVE', 50900, 'OPEN']);
  const ep = await enginePays(A.ext); assert.equal(ep[0].status, 'REJECTED'); assert.equal(ep[0].reviewer, ids.staff(staff));
  assert.match(await PP.sendGate(null, await payOf(r.code)), /rejected this payout/);
});

T2('cancelled before it reached the engine: dropped, nothing sent', async () => {
  const A = await fundedPte();
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  await core.cancelPayout(A.uid, r.code);
  assert.equal((await taRow(A.tid)).pay_lock, r.code, 'held until the worker has dropped it');
  assert.equal((await drive(r.code)).step, 'unlocked');
  assert.equal((await audits(r.code, 'pte.payout.dropped')).length, 1);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  assert.deepEqual((await notes(A.uid, `Trading resumed on ${A.id}`)).map((y) => y.body), [`Payout ${r.code} was cancelled, so you can trade on this account again.`]);
  assert.equal((await ppOf(r.code)).status, 'rejected');
  assert.equal((await enginePays(A.ext)).length, 0);
});

T2('approved on the engine, send failed, then denied: the gross is credited back once and trading reopens', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code);
  await drive(r.code); await core.reviewPayout(staff, r.code, 'approve', ''); assert.equal((await drive(r.code)).step, 'locked');
  await core.reviewPayout(staff, r.code, 'fail', 'QA bounce'); assert.equal((await drive(r.code)).step, 'locked');
  assert.equal((await taRow(A.tid)).pay_lock, r.code);
  await core.reviewPayout(staff, r.code, 'deny', 'QA');
  assert.equal((await taRow(A.tid)).pay_lock, r.code, 'still close-only on the engine: the lock is held');
  assert.equal((await drive(r.code)).step, 'open');
  const ea = await acct(A.ext); assert.equal(Number(ea.balance), 50900); assert.equal(ea.tradingMode.platform, 'OPEN');
  assert.equal(Number(ea.initialBalance), 50000, 'returned as profit: the baseline did not move');
  const ra = await audits(r.code, 'pte.payout.returned'); assert.equal(ra.length, 1); assert.equal(ra[0].meta.adjustmentId, ids.payout(p.id) + ':back');
  assert.equal((await taRow(A.tid)).pay_lock, null);
  // once only, even if the step runs again
  await db.q("DELETE FROM audit WHERE target=$1 AND action IN ('pte.payout.returned','pte.payout.open')", [r.code]);
  await drive(r.code);
  assert.equal(Number((await acct(A.ext)).balance), 50900, 'the same adjustment id is not applied twice');
  assert.equal((await audits(r.code, 'pte.payout.returned'))[0].meta.already, true);
});

T2('open position on the engine: the request is refused up front with our sentence; nothing is held or locked', async () => {
  const A = await fundedPte();
  await eng('POST', `/v1/accounts/${A.ext}/orders`, { clientOrderId: 'qa' + crypto.randomBytes(6).toString('hex'), instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.001' });
  await tick();
  assert.equal(await PP.openPositions(A.id), 1);
  await refused(core.requestPayout(A.uid, A.id, 100, A.method), /^Close all open positions before you request a payout\.$/);
  assert.equal((await db.all('SELECT 1 FROM payouts WHERE account_id=$1', [A.id])).length, 0);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  assert.equal((await enginePays(A.ext)).length, 0);
});

T2('engine refusal after the request (position opened meanwhile): failed, cancelled with the trader told, lock lifted; a refused payout cannot be approved or sent', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  assert.equal((await taRow(A.tid)).pay_lock, r.code);
  // a position opened on the engine between our request and the worker's POST (pay lock races, or a fill already in flight)
  await eng('POST', `/v1/accounts/${A.ext}/orders`, { clientOrderId: 'qa' + crypto.randomBytes(6).toString('hex'), instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.001' });
  await tick();
  ALERTS.length = 0;
  const s1 = await drive(r.code); assert.deepEqual([s1.step, s1.cancelled], ['refused', true]);
  const x = await ppOf(r.code); assert.equal(x.status, 'failed'); assert.match(x.last_error, /^OPEN_POSITIONS/);
  await tick(); assert.ok(ALERTS.some((a) => a.kind === 'payout' && /refused by the trading engine \(OPEN_POSITIONS.*cancelled and the trader was told/.test(a.text)), JSON.stringify(ALERTS));
  assert.equal((await audits(r.code, 'pte.payout.refused')).length, 1);
  const p = await payOf(r.code); assert.equal(p.status, 'cancelled'); assert.match(p.note, /Refused by the trading engine \(OPEN_POSITIONS\)/);
  assert.equal((await audits(r.code, 'payout.engine_refused')).length, 1);
  const n = await notes(A.uid, `Payout ${r.code} could not be requested`); assert.equal(n.length, 1); assert.match(n[0].body, /Close all open positions, then request it again\. Nothing was taken from your balance\./);
  assert.equal((await taRow(A.tid)).pay_lock, null, 'the pause is lifted');
  assert.equal((await notes(A.uid, `Payout ${r.code} approved`)).length, 0);
  await refused(core.reviewPayout(staff, r.code, 'approve', ''), /Only requested payouts can be approved/);
  // a refused payout still in requested (the cancel did not run): approval is refused with the engine's reason, sending too
  const B2 = await fundedPte();
  const q2 = await core.requestPayout(B2.uid, B2.id, 100, B2.method);
  await db.q("UPDATE pte_payouts SET status='failed', last_error='OPEN_POSITIONS: open positions' WHERE payout_id=(SELECT id FROM payouts WHERE code=$1)", [q2.code]);
  await assert.rejects(core.reviewPayout(staff, q2.code, 'approve', ''), (e) => e.status === 409 && /refused this payout \(OPEN_POSITIONS.*cannot be approved\. Deny it instead\./.test(e.message));
  assert.equal((await payOf(q2.code)).status, 'requested');
  assert.match(await PP.sendGate(null, await payOf(q2.code)), /refused this payout \(OPEN_POSITIONS/);
  await core.reviewPayout(staff, q2.code, 'deny', 'QA');
  assert.equal((await taRow(B2.tid)).pay_lock, null);
});

T2('PTE approval: the trader hears "approved" only once the engine approved it (bell once, email after the commit)', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  assert.equal((await drive(r.code)).step, 'waiting');
  await core.reviewPayout(staff, r.code, 'approve', '');
  assert.equal((await payOf(r.code)).status, 'approved', 'staff approval recorded');
  assert.equal((await notes(A.uid, `Payout ${r.code} approved`)).length, 0, 'not told before the engine approved');
  assert.equal((await audits(r.code, 'payout.approve')).length, 1);
  assert.equal((await drive(r.code)).step, 'locked');
  assert.equal((await ppOf(r.code)).status, 'approved');
  assert.equal((await notes(A.uid, `Payout ${r.code} approved`)).length, 1, 'told once the engine approved');
  assert.equal((await audits(r.code, 'pte.payout.told')).length, 1);
  // repeated runs never tell twice
  await db.q("DELETE FROM audit WHERE target=$1 AND action='pte.payout.close_only'", [r.code]);
  await drive(r.code);
  assert.equal((await notes(A.uid, `Payout ${r.code} approved`)).length, 1);
});

T2('payout window on a PTE account: the gross is added back only once our mirror shows the engine deduction (QA1 finding 4)', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' }); const cat = await core.catalog();
  const win = async () => { const a = await db.one('SELECT * FROM accounts WHERE id=$1', [A.id]); await B.preload([a]); return R.payoutQuote(cat, a, {}).cycleProfit; };
  assert.equal(await win(), 900);
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code);
  assert.equal(await win(), 900, 'requested: nothing deducted, nothing added back');
  await drive(r.code); await core.reviewPayout(staff, r.code, 'approve', ''); await drive(r.code);
  const x = await ppOf(r.code); assert.equal(x.status, 'approved'); assert.ok(Number(x.ext_seq) > 0);
  assert.equal(await win(), 900, 'engine approved, our mirror not caught up: still the real profit');
  // the ingester applies PAYOUT_APPROVED: balance down by the gross and the cursor past the approval
  await db.q('UPDATE trade_accounts SET balance=balance-$2, ext_seq=$3 WHERE id=$1', [A.tid, Number(p.gross), Number(x.ext_seq)]);
  assert.equal(await win(), 900, 'deducted and added back: still the real profit');
});

T2('uncertain request (500 after the engine acted) and a 202 review: reconciled by id, never a second payout', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code);
  await fake('next', { status: 500, method: 'POST', path: `/v1/accounts/${A.ext}/payouts` });
  const x = await ppOf(r.code);
  const s1 = await PP.syncOne(x.id); assert.deepEqual([s1.step, s1.code], ['retry', 'INTERNAL']);
  assert.equal((await ppOf(r.code)).status, 'sending');
  assert.equal((await PP.syncOne(x.id)).step, 'waiting');
  assert.equal((await ppOf(r.code)).status, 'review'); assert.equal((await enginePays(A.ext)).length, 1);
  assert.equal((await audits(r.code, 'pte.payout.sent'))[0].meta.via, 'reconcile');
  // the approval answer is 202 (the engine ran it): next run finds it decided and adopts it
  await core.reviewPayout(staff, r.code, 'approve', '');
  await fake('next', { status: 202, method: 'POST', path: `/v1/accounts/${A.ext}/payouts/${ids.payout(p.id)}/review` });
  assert.equal((await PP.syncOne(x.id)).step, 'pending');
  assert.equal((await drive(r.code)).step, 'locked');
  assert.equal((await ppOf(r.code)).status, 'approved'); assert.equal(Number((await acct(A.ext)).balance), 50900 - Number(p.gross));
});

T2('422 PAYOUT_PENDING for our id with another amount: reconciled by id and the amount difference is alerted', async () => {
  const A = await fundedPte();
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code);
  // an earlier, different request with the same id already on the engine
  await eng('POST', `/v1/accounts/${A.ext}/payouts`, { payoutId: ids.payout(p.id), amount: (Number(p.gross) - 1).toFixed(2) });
  ALERTS.length = 0;
  assert.equal((await drive(r.code)).step, 'waiting');
  assert.equal((await ppOf(r.code)).status, 'review');
  await tick(); assert.ok(ALERTS.some((a) => /the trading engine has \$/.test(a.text)), JSON.stringify(ALERTS));
  assert.equal((await enginePays(A.ext)).length, 1);
});

T2('journal events: forward only, unknown payout ids alerted, a late REQUESTED never takes a row back', async () => {
  const A = await fundedPte();
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code);
  await drive(r.code);
  const ta = await taRow(A.tid);
  const a1 = await db.tx((t) => PP.onEvent(t, ta, { type: 'PAYOUT_APPROVED', accountId: A.ext, sequence: 99, data: { payoutId: ids.payout(p.id), reviewer: 'staff:1' } }));
  assert.deepEqual([a1.status, a1.moved], ['approved', true]);
  const a2 = await db.tx((t) => PP.onEvent(t, ta, { type: 'PAYOUT_REQUESTED', accountId: A.ext, sequence: 5, data: { payoutId: ids.payout(p.id) } }));
  assert.deepEqual([a2.status, a2.moved], ['approved', false]);
  assert.equal(Number((await ppOf(r.code)).ext_seq), 99);
  // approved on the engine while still requested here: flagged once for staff, our payout is not changed
  ALERTS.length = 0;
  assert.equal((await drive(r.code)).step, 'mismatch'); assert.equal((await payOf(r.code)).status, 'requested');
  assert.equal((await drive(r.code)).step, 'waiting');
  const u = await db.tx((t) => PP.onEvent(t, ta, { type: 'PAYOUT_APPROVED', accountId: A.ext, sequence: 100, data: { payoutId: 'someone-else-1' } }));
  assert.equal(u.unknown, true); assert.equal((await audits('T' + A.tid, 'pte.payout.unknown')).length, 1);
  await tick(); assert.ok(ALERTS.some((a) => /did not request/.test(a.text)));
});

T2('engine not reachable: the request is refused before anything is held (positions unknown); an account not ready on the engine is refused', async () => {
  const A = await fundedPte(null, { noEngine: true });
  await refused(core.requestPayout(A.uid, A.id, 100, A.method), /could not check your open positions on the trading platform\. Nothing was requested/);
  assert.equal((await db.all('SELECT 1 FROM payouts WHERE account_id=$1', [A.id])).length, 0);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  const C = await fundedPte(null, { noEngine: true });
  // the quote passes (the mirror says active) but the engine id is missing: hold() refuses, the whole request rolls back
  await db.q('UPDATE trade_accounts SET ext_id=NULL WHERE id=$1', [C.tid]);
  await refused(core.requestPayout(C.uid, C.id, 100, C.method), /not ready on the trading engine yet\. Nothing was requested/);
  assert.equal((await taRow(C.tid)).pay_lock, null);
  assert.equal((await db.all('SELECT 1 FROM payouts WHERE account_id=$1', [C.id])).length, 0, 'rolled back');
});

T2('engine fs accounts: unchanged path (no pte_payouts row, sendGate empty)', async () => {
  const A = await fundedPte(); await db.q("UPDATE trade_accounts SET engine='fs', ext_id=NULL WHERE id=$1", [A.tid]);
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  assert.equal(await ppOf(r.code), null);
  assert.equal(await PP.sendGate(null, await payOf(r.code)), '');
  const ta = await taRow(A.tid); assert.equal(ta.pay_lock, r.code); assert.ok(Number(ta.balance) < 50900, 'the FundedSky Trade hold took the gross');
});

// ---------- Max Loss Room while an engine payout is open (trader.acctView held / onHold, bridge.heldOf) ----------
// held: the gross that is off the balance but still the trader's (the room adds it back); onHold: every open payout's gross (the text)
async function viewOf(A) {
  const cat = await core.catalog(); const a = await db.one('SELECT * FROM accounts WHERE id=$1', [A.id]); await B.preload([a]);
  const pays = await db.all('SELECT * FROM payouts WHERE account_id=$1 ORDER BY requested_at DESC', [A.id]);
  return require('../../server/trader').acctView(cat, a, { pays, ordById: {}, cbOrders: [], accts: [a], compsAll: [], today: require('../../server/util').tradeDate(), dd: [], trs: [] });
}
// what the ingester does on PAYOUT_APPROVED / BALANCE_ADJUSTED: our mirror (trade account and FundedSky account) moves, the cursor passes it
async function mirrorTo(A, bal, seq) { await db.q('UPDATE trade_accounts SET balance=$2, ext_seq=GREATEST(ext_seq, $3) WHERE id=$1', [A.tid, bal, seq]); await db.q('UPDATE accounts SET balance=$2 WHERE id=$1', [A.id, bal]); }

T2('Max Loss Room on an engine payout: nothing added back until the engine deduction is mirrored, then until it is paid or returned', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [A.id]);
  const v0 = await viewOf(A); const room0 = v0.bal + v0.held - v0.floor;
  assert.equal(v0.held, 0);
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code); const g = Number(p.gross);
  let v = await viewOf(A);
  assert.deepEqual([v.bal, v.held, v.onHold], [50900, 0, g], 'requested: the engine took nothing, the room is unchanged');
  assert.equal(v.bal + v.held - v.floor, room0);
  await drive(r.code); v = await viewOf(A); assert.equal(v.held, 0, 'in review on the engine');
  await core.reviewPayout(staff, r.code, 'approve', ''); v = await viewOf(A); assert.equal(v.held, 0, 'staff approved, engine not yet');
  await drive(r.code); const x = await ppOf(r.code); assert.equal(x.status, 'approved');
  v = await viewOf(A); assert.equal(v.held, 0, 'engine approved, the deduction is not in our mirror yet');
  await mirrorTo(A, 50900 - g, Number(x.ext_seq));
  v = await viewOf(A); assert.deepEqual([v.bal, v.held], [50900 - g, g], 'deducted and mirrored: added back while it is unpaid');
  assert.equal(v.bal + v.held - v.floor, room0, 'room unchanged in every state before it is sent');
  assert.notEqual(v.status, 'Careful');
  await core.reviewPayout(staff, r.code, 'pay', '', null, { tx: 'qa-room-' + r.code });
  v = await viewOf(A); assert.deepEqual([v.held, v.onHold], [0, 0], 'sent: the money is gone');

  // denied after the engine approved: still off the balance until the credit back is mirrored
  const C = await fundedPte(); await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [C.id]);
  const r2 = await core.requestPayout(C.uid, C.id, 100, C.method); const g2 = Number((await payOf(r2.code)).gross);
  await drive(r2.code); await core.reviewPayout(staff, r2.code, 'approve', ''); await drive(r2.code);
  const x2 = await ppOf(r2.code); await mirrorTo(C, 50900 - g2, Number(x2.ext_seq));
  await core.reviewPayout(staff, r2.code, 'fail', 'QA bounce'); await core.reviewPayout(staff, r2.code, 'deny', 'QA');
  v = await viewOf(C); assert.deepEqual([v.held, v.onHold], [g2, 0], 'denied, credit back not mirrored: still counts');
  await drive(r2.code); assert.equal((await audits(r2.code, 'pte.payout.returned')).length, 1);
  await db.q("INSERT INTO trade_events(acct_id,fs_account,kind,key,data) VALUES($1,$2,'adjusted',$3,'{}')", [C.tid, C.id, `adjusted:pte:${C.tid}:${x2.ext_payout_id}:back`]);
  await mirrorTo(C, 50900, Number(x2.ext_seq) + 1);
  v = await viewOf(C); assert.deepEqual([v.bal, v.held], [50900, 0], 'returned and mirrored');
  await db.q('DELETE FROM trade_events WHERE acct_id=$1', [C.tid]);

  // our own engine: the gross leaves the balance at request, so it is added back at once (unchanged)
  const D = await fundedPte(); await db.q("UPDATE trade_accounts SET engine='fs', ext_id=NULL WHERE id=$1", [D.tid]);
  const r3 = await core.requestPayout(D.uid, D.id, 100, D.method); const g3 = Number((await payOf(r3.code)).gross);
  v = await viewOf(D); assert.deepEqual([v.held, v.onHold], [g3, g3]);
});

T2('Mark Failed and Retry on an engine payout wait for the engine approval, like Mark Sent; the trader is told nothing before', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); await drive(r.code);
  await core.reviewPayout(staff, r.code, 'approve', '');
  await assert.rejects(core.reviewPayout(staff, r.code, 'fail', 'QA'), (e) => e.status === 409 && /not confirmed the approval/.test(e.message));
  assert.equal((await payOf(r.code)).status, 'approved');
  assert.equal((await notes(A.uid, `Payout ${r.code} could not be sent`)).length, 0);
  const p = await payOf(r.code);
  assert.deepEqual((await PP.gateStates([p.id]))[p.id], { ok: false, st: 'waiting', err: null });
  await drive(r.code);
  assert.equal((await PP.gateStates([p.id]))[p.id].ok, true);
  await core.reviewPayout(staff, r.code, 'fail', 'QA');
  assert.equal((await notes(A.uid, `Payout ${r.code} could not be sent`)).length, 1);
  // a failed payout the engine no longer shows as approved (a mismatch): Retry is refused too
  await db.q("UPDATE pte_payouts SET status='review' WHERE payout_id=$1", [p.id]);
  await assert.rejects(core.reviewPayout(staff, r.code, 'retry', ''), (e) => e.status === 409 && /not confirmed the approval/.test(e.message));
  assert.equal((await notes(A.uid, `Payout ${r.code} is being sent again`)).length, 0);
  await db.q("UPDATE pte_payouts SET status='approved' WHERE payout_id=$1", [p.id]);
  await core.reviewPayout(staff, r.code, 'retry', '');
  assert.equal((await payOf(r.code)).status, 'approved');
  // our own engine: no gate (no pte_payouts row)
  const D = await fundedPte(); await db.q("UPDATE trade_accounts SET engine='fs', ext_id=NULL WHERE id=$1", [D.tid]);
  const r3 = await core.requestPayout(D.uid, D.id, 100, D.method); await core.reviewPayout(staff, r3.code, 'approve', '');
  await core.reviewPayout(staff, r3.code, 'fail', 'QA'); assert.equal((await payOf(r3.code)).status, 'failed');
  assert.deepEqual(await PP.gateStates([(await payOf(r3.code)).id]), {});
});

T2('engine refuses our review (409 ACCOUNT_LOCKED): one alert and audit row, backoff in the sweep, a clear state; it goes through once the engine accepts', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); await drive(r.code);
  await core.reviewPayout(staff, r.code, 'approve', '');
  const p = await payOf(r.code); const x = await ppOf(r.code);
  // trader cancelling now: told in the words the dashboard shows (In Review), not "already approved"
  await assert.rejects(core.cancelPayout(A.uid, r.code), (e) => e.status === 409 && /^Our team is already reviewing this payout, so it can no longer be cancelled\./.test(e.message));
  const call0 = client.call; let n = 0;
  client.call = (m, pth, o) => { if (m === 'POST' && /\/review$/.test(pth)) { n++; const e = new Error('The account is locked.'); Object.assign(e, { name: 'HttpError', status: 409, code: 'ACCOUNT_LOCKED' }); return Promise.reject(e); } return call0(m, pth, o); };
  try {
    ALERTS.length = 0;
    for (let i = 0; i < 3; i++) assert.equal((await PP.syncOne(x.id)).step, 'review_refused');
    await tick();
    assert.equal(ALERTS.filter((a) => a.data && a.data.payout === r.code).length, 1, 'one staff alert per payout');
    assert.equal((await audits(r.code, 'pte.payout.review_refused')).length, 1);
    assert.match(await PP.sendGate(null, p), /^The trading engine refused the approval \(ACCOUNT_LOCKED: The account is locked\.\)/);
    assert.deepEqual((await PP.gateStates([p.id]))[p.id], { ok: false, st: 'refused', err: 'ACCOUNT_LOCKED: The account is locked.' });
    await assert.rejects(core.reviewPayout(staff, r.code, 'fail', 'QA'), (e) => e.status === 409 && /refused the approval/.test(e.message));
    // the sweep backs off: tried once, then skipped until the delay passes
    PP._backoff.delete(x.id); const n0 = n;
    const s1 = await PP.sweep(); assert.ok(s1.results.some((y) => y.id === x.id && y.step === 'review_refused'), JSON.stringify(s1));
    const b1 = PP._backoff.get(x.id); assert.ok(b1 && b1.at > Date.now(), 'backed off');
    const s2 = await PP.sweep(); assert.ok(!s2.results.some((y) => y.id === x.id), 'skipped while backing off'); assert.equal(n, n0 + 1);
    // the delay doubles and stops at 5 minutes
    PP._backoff.set(x.id, { n: 20, at: 0 }); const t0 = Date.now(); await PP.sweep();
    const b2 = PP._backoff.get(x.id); assert.ok(b2.at - t0 <= 300000 + 1000 && b2.at - t0 >= 299000, String(b2.at - t0));
    await tick(); assert.equal(ALERTS.filter((a) => a.data && a.data.payout === r.code).length, 1, 'still one alert');
  } finally { client.call = call0; }
  PP._backoff.delete(x.id);
  assert.equal((await drive(r.code)).step, 'locked');
  assert.equal((await ppOf(r.code)).status, 'approved');
  assert.equal((await PP.gateStates([p.id]))[p.id].ok, true);
  assert.equal(await PP.sendGate(null, p), '');
});

T2('engine refuses the approval, staff deny, the engine refuses the rejection too: a second audit row and alert, listed for staff until it goes through', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); await drive(r.code);
  await core.reviewPayout(staff, r.code, 'approve', '');
  const x = await ppOf(r.code);
  const call0 = client.call; const seen = [];
  client.call = (m, pth, o) => { if (m === 'POST' && /\/review$/.test(pth)) { seen.push(o.body.approve); const e = new Error('The account is locked.'); Object.assign(e, { name: 'HttpError', status: 409, code: 'ACCOUNT_LOCKED' }); return Promise.reject(e); } return call0(m, pth, o); };
  try {
    ALERTS.length = 0;
    assert.equal((await PP.syncOne(x.id)).step, 'review_refused');
    await core.reviewPayout(staff, r.code, 'deny', 'QA');
    for (let i = 0; i < 2; i++) assert.equal((await PP.syncOne(x.id)).step, 'review_refused');
    assert.deepEqual(seen, [true, false, false]);
    await tick();
    const mine = ALERTS.filter((a) => a.data && a.data.payout === r.code);
    assert.equal(mine.length, 2, 'one alert for the approval, one for the rejection');
    assert.match(mine[1].text, new RegExp(`^:warning: Payout ${r.code} is denied here, but the trading engine refused the rejection \\(ACCOUNT_LOCKED: The account is locked\\.\\), so the engine still has the payout open`));
    const rows = await audits(r.code, 'pte.payout.review_refused');
    assert.deepEqual(rows.map((y) => [y.meta.code, y.meta.approve]), [['ACCOUNT_LOCKED', true], ['ACCOUNT_LOCKED', false]]);
    assert.ok((await PP.stuckRejections()).some((y) => y.code === r.code && y.status === 'denied' && y.err === 'ACCOUNT_LOCKED: The account is locked.'), 'listed for staff (Finance)');
    assert.equal((await enginePays(A.ext))[0].status, 'REQUESTED');
    // the engine account is still PAYOUT_REVIEW: our lock stays and nothing about trading is said (sweeps included)
    assert.equal((await taRow(A.tid)).pay_lock, r.code);
    PP._backoff.delete(x.id); await PP.sweep();
    assert.equal((await taRow(A.tid)).pay_lock, r.code);
    assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 0);
    assert.equal((await audits('T' + A.tid, 'trade.pay_unlock')).length, 0);
  } finally { client.call = call0; }
  PP._backoff.delete(x.id);
  assert.equal((await drive(r.code)).step, 'unlocked');
  assert.equal((await ppOf(r.code)).status, 'rejected'); assert.equal((await enginePays(A.ext))[0].status, 'REJECTED');
  assert.ok(!(await PP.stuckRejections()).some((y) => y.code === r.code), 'off the list once the engine accepts');
  // now the lock clears and the trader is told once
  assert.equal((await taRow(A.tid)).pay_lock, null);
  assert.deepEqual((await notes(A.uid, `Trading resumed on ${A.id}`)).map((y) => y.body), [`Payout ${r.code} was not approved, so you can trade on this account again.`]);
  const ua = await audits('T' + A.tid, 'trade.pay_unlock'); assert.equal(ua.length, 1); assert.deepEqual([ua[0].meta.status, ua[0].meta.by], ['denied', 'engine_rejected']);
  await drive(r.code); await PP.sweep();
  assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 1, 'once');
});

T2('Back Office deny of an engine payout held by the engine (Waiting and Refused): finance can deny, audited, and the trader hears about trading only once the engine lets go', async () => {
  const fin = await mkUser({ role: 'finance' });
  // Refused: the engine refuses our approval
  const A = await fundedPte(); const staff = await mkUser({ role: 'risk' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); await drive(r.code);
  await core.reviewPayout(staff, r.code, 'approve', '');
  const p = await payOf(r.code); const x = await ppOf(r.code);
  const call0 = client.call; let lockedOut = true;
  client.call = (m, pth, o) => { if (lockedOut && m === 'POST' && /\/review$/.test(pth)) { const e = new Error('The account is locked.'); Object.assign(e, { name: 'HttpError', status: 409, code: 'ACCOUNT_LOCKED' }); return Promise.reject(e); } return call0(m, pth, o); };
  try {
    assert.equal((await PP.syncOne(x.id)).step, 'review_refused');
    assert.equal((await PP.gateStates([p.id]))[p.id].st, 'refused');
    await core.reviewPayout(fin, r.code, 'deny', 'Engine refused the approval, QA');
    const pd = await payOf(r.code); assert.equal(pd.status, 'denied'); assert.equal(pd.reviewed_by, fin);
    const da = await audits(r.code, 'payout.deny'); assert.equal(da.length, 1); assert.equal(da[0].actor_id, fin); assert.equal(da[0].meta.note, 'Engine refused the approval, QA');
    assert.equal((await notes(A.uid, `Payout ${r.code} was not approved`)).length, 1);
    assert.equal((await taRow(A.tid)).pay_lock, r.code, 'the engine still has it open');
    PP._backoff.delete(x.id); assert.equal((await PP.syncOne(x.id)).step, 'review_refused');
    assert.equal((await taRow(A.tid)).pay_lock, r.code);
    assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 0);
    // a second deny is refused (already final)
    await refused(core.reviewPayout(fin, r.code, 'deny', 'again'), /can no longer be denied/);
    lockedOut = false; PP._backoff.delete(x.id);
    assert.equal((await drive(r.code)).step, 'unlocked');
    assert.equal((await taRow(A.tid)).pay_lock, null);
    assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 1);
    assert.equal(Number((await acct(A.ext)).balance), 50900, 'nothing was deducted on the engine');
  } finally { client.call = call0; }
  // Waiting: approved here, the engine has not answered yet (the worker has not run): denied before it does
  const B2 = await fundedPte(); const r2 = await core.requestPayout(B2.uid, B2.id, 100, B2.method); await drive(r2.code);
  await core.reviewPayout(staff, r2.code, 'approve', '');
  const p2 = await payOf(r2.code); assert.equal((await PP.gateStates([p2.id]))[p2.id].st, 'waiting');
  await core.reviewPayout(fin, r2.code, 'deny', 'QA waiting');
  assert.equal((await taRow(B2.tid)).pay_lock, r2.code);
  assert.equal((await drive(r2.code)).step, 'unlocked');
  assert.equal((await ppOf(r2.code)).status, 'rejected'); assert.equal((await enginePays(B2.ext))[0].status, 'REJECTED');
  assert.equal((await taRow(B2.tid)).pay_lock, null);
  assert.equal((await notes(B2.uid, `Trading resumed on ${B2.id}`)).length, 1);
  const ea = await acct(B2.ext); assert.deepEqual([ea.status, Number(ea.balance)], ['ACTIVE', 50900]);
});

test('mail.t: database out of connections is tried again (until an outbox row exists); other errors are not', () => {
  const M = require('../../server/mail');
  assert.equal(M._dbDown(Object.assign(new Error('sorry, too many clients already'), { code: '53300' })), true);
  assert.equal(M._dbDown(new Error('Connection terminated unexpectedly')), true);
  assert.equal(M._dbDown(new Error('timeout exceeded when trying to connect')), true);
  assert.equal(M._dbDown(Object.assign(new Error('syntax error'), { code: '42601' })), false);
  assert.equal(M._dbDown(null), false);
});

T2('mail.t: a "too many clients" refusal does not lose the email: it is queued on the next try, once', async () => {
  const M = require('../../server/mail'); const tag = crypto.randomBytes(4).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,kyc_status,status) VALUES($1,$2,'x','PTE Mail Test','trader',true,'verified','active') RETURNING id", ['T-PM' + tag, 'ptemail-' + tag + '@example.invalid']);
  USERS.push(u.id);
  const one0 = db.one; let fails = 2; const keep = M._tRetryMs.slice(); M._tRetryMs.splice(0, M._tRetryMs.length, 20, 20, 20);
  db.one = function (sql, args) { if (fails > 0 && /FROM users WHERE id=\$1/.test(sql) && args && args[0] === u.id) { fails--; return Promise.reject(Object.assign(new Error('sorry, too many clients already'), { code: '53300' })); } return one0.apply(this, arguments); };
  try {
    M.t('paydeny', u.id, { amount: '$90.00', reason: 'QA', url: 'http://app.fundedsky.localhost/app#payouts', payout: 'PO-QA' + tag });
    for (let i = 0; i < 50 && !(await db.one('SELECT 1 FROM outbox WHERE user_id=$1', [u.id])); i++) await tick(30);
  } finally { db.one = one0; M._tRetryMs.splice(0, M._tRetryMs.length, ...keep); }
  await tick(100);
  const rows = await db.all('SELECT template, status FROM outbox WHERE user_id=$1', [u.id]);
  assert.equal(fails, 0); assert.equal(rows.length, 1, JSON.stringify(rows)); assert.equal(rows[0].template, 'paydeny');
  await db.q('DELETE FROM outbox WHERE user_id=$1', [u.id]);
});
