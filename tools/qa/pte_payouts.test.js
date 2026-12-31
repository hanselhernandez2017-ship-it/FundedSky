#!/usr/bin/env node
// Tests for server/pte/payouts.js (payouts on Paper Trading Engine accounts taken by a COUNT_AS_PROFIT balance adjustment, owner Dec 31
// 2026), against the fake engine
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
// 'pte', ext_id fs-<id>) with the same balance (50,000 start + 900 profit): CLOSED_BALANCE_TRAILING 6% (floor 47,000), daily loss 3%,
// engine payouts off (server/pte/config.js funded). o.cfg: config overrides.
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
    await eng('POST', '/v1/accounts', { accountId: ext, traderId: ids.trader(uid), initialBalance: '50000', config: Object.assign({ phase: 'funded', maxLeverage: 5, makerFeeRate: '0.00015', takerFeeRate: '0.00045', drawdownType: 'CLOSED_BALANCE_TRAILING', maxDrawdownRate: '0.06', dailyLossRate: '0.03', payoutsEnabled: false }, o.cfg || {}) });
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
const journal = async (ext) => (await eng('GET', `/v1/accounts/${ext}/events?afterSeq=0&limit=1000`)).data;
const adjEvents = async (ext, id) => (await journal(ext)).filter((e) => e.type === 'BALANCE_ADJUSTED' && e.data.adjustmentId === id);
const audits = (target, action) => db.all('SELECT actor_id, meta FROM audit WHERE target=$1 AND action=$2 ORDER BY id', [target, action]);
const notes = (uid, title) => db.all('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [uid, title]);
const refused = (p, re) => p.then(() => assert.fail('expected a refusal'), (e) => { assert.match(String(e.message), re); return e; });
// run the worker on one payout until it stops moving
async function drive(code, max = 6) {
  const x = await ppOf(code); let last = null;
  for (let i = 0; i < max; i++) { last = await PP.syncOne(x.id); if (!['cancelling', 'retry', 'pending'].includes(last.step)) break; PP._backoff.delete(x.id); await tick(); }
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
  // adjust.js records (target = the adjustment id, meta.account = the FundedSky account) and the ingester's rows
  await db.q("DELETE FROM audit WHERE action LIKE 'pte.adjust.%' AND meta->>'account' = ANY($1)", [FSIDS]);
  await db.q('DELETE FROM trade_events WHERE fs_account = ANY($1)', [FSIDS]);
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

// the account's engine state that a payout must leave alone (or put back): floor, starting balance, limit base, daily line
const engineLines = async (ext) => { const a = await acct(ext); return { balance: Number(a.balance), initial: Number(a.initialBalance), base: Number(a.limitBase), floor: Number(a.risk.maxLossLevel), daily: Number(a.risk.dailyLossLevel), dailyRoom: Number(a.equity) - Number(a.risk.dailyLossLevel) }; };
const ING = require('../../server/pte/ingest');
// the ingester applying the engine journal to our mirror (trade_accounts, accounts, trade_days), as in production
async function ingest(A) { ING._lead(true); try { await ING.catchUp(A.ext); } finally { ING._lead(false); } return taRow(A.tid); }

T2('request -> debit (COUNT_AS_PROFIT) first -> CLOSE_ONLY -> approve -> told -> paid -> OPEN; one debit; floor, start and daily line kept; pay_lock until OPEN', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const L0 = await engineLines(A.ext); assert.deepEqual([L0.balance, L0.initial, L0.floor], [50900, 50000, 47000]);
  // a resting order on the engine: cancelled before the debit is sent
  await eng('POST', `/v1/accounts/${A.ext}/orders`, { clientOrderId: 'qa' + crypto.randomBytes(6).toString('hex'), instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'LIMIT', qty: '0.001', limitPrice: '1000' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  const p = await payOf(r.code); let x = await ppOf(r.code); const g = Number(p.gross);
  // queued in the request's transaction, nothing sent yet; balance_after is the balance once the debit lands; locked at once
  assert.equal(x.status, 'sending'); assert.deepEqual(x.body, { adjustmentId: ids.payout(p.id), amount: (-g).toFixed(2), mode: 'COUNT_AS_PROFIT', reason: `Payout ${r.code} requested` });
  assert.equal(Number(x.amount), g); assert.equal(x.ext_acct, A.ext);
  assert.equal(Number(p.balance_after), Math.round((50900 - g) * 100) / 100);
  assert.equal((await taRow(A.tid)).pay_lock, r.code);
  assert.match(await PP.sendGate(null, p), /has not confirmed taking this payout off the account/);
  // the worker: cancels the order first, then debits, then pauses trading
  assert.equal((await PP.syncOne(x.id)).step, 'cancelling');
  assert.equal((await audits(r.code, 'pte.payout.orders_cancelled'))[0].meta.cancelled, 1);
  assert.equal((await adjEvents(A.ext, ids.payout(p.id))).length, 0, 'nothing debited while orders are open');
  await tick();
  assert.equal((await drive(r.code)).step, 'held');
  x = await ppOf(r.code); assert.equal(x.status, 'approved'); assert.ok(Number(x.ext_seq) > 0);
  const J = await journal(A.ext); const deb = J.find((e) => e.type === 'BALANCE_ADJUSTED' && e.data.adjustmentId === ids.payout(p.id)); const co = J.find((e) => e.type === 'TRADING_MODE_SET' && /^Payout /.test(e.data.reason || ''));
  assert.ok(deb && co && deb.sequence < co.sequence, 'debit first, then the pause');
  assert.equal(Number(x.ext_seq), deb.sequence); assert.equal(deb.data.mode, 'COUNT_AS_PROFIT'); assert.equal(Number(deb.data.amount), -g);
  let L = await engineLines(A.ext);
  assert.deepEqual([L.balance, L.initial, L.base, L.floor], [50900 - g, 50000, 50000, 47000], 'the line, start and base did not move');
  assert.equal(L.dailyRoom, L0.dailyRoom, 'not a daily loss');
  const ea = await acct(A.ext); assert.equal(ea.tradingMode.platform, 'CLOSE_ONLY'); assert.equal(ea.status, 'ACTIVE', 'no engine payout review');
  assert.equal((await enginePays(A.ext)).length, 0, 'the engine\'s own payouts are not used');
  const tk = await audits(r.code, 'pte.payout.taken'); assert.equal(tk.length, 1); assert.match(tk[0].meta.settleKey, new RegExp(`^pte:.+:${A.ext}:${ids.payout(p.id)}$`));
  // the debit is final for adjust.js too: applied, never sent again
  assert.equal((await db.all("SELECT 1 FROM audit WHERE target=$1 AND action='pte.adjust.applied'", [ids.payout(p.id)])).length, 1);
  // the gate opens on the debit; the trader hears "approved" only after staff approve
  assert.equal(await PP.sendGate(null, p), '');
  assert.equal((await notes(A.uid, `Payout ${r.code} approved`)).length, 0);
  await core.reviewPayout(staff, r.code, 'approve', '');
  assert.equal((await drive(r.code)).step, 'locked');
  assert.equal((await notes(A.uid, `Payout ${r.code} approved`)).length, 1);
  assert.equal(await core.canSend(r.code, staff), true);
  // the ingester mirrors the debit: our balance, the same line, the day's start moved with it; no "balance adjusted" bell
  const ta = await ingest(A);
  assert.equal(Number(ta.balance), 50900 - g); assert.equal(Number(ta.rules.lines.max), 47000); assert.equal(ta.rules.pte.type, 'CLOSED_BALANCE_TRAILING');
  assert.equal((await db.all("SELECT 1 FROM trade_events WHERE acct_id=$1 AND kind='adjusted' AND data->>'payout' = $2", [A.tid, String(p.id)])).length, 1);
  // Mark Sent: paid; the engine is still CLOSE_ONLY for it, so pay_lock stays and the trader is not told "resumed" yet
  await core.reviewPayout(staff, r.code, 'pay', '', null, { tx: 'qa-' + r.code });
  assert.equal((await taRow(A.tid)).pay_lock, r.code, 'held while the engine is close-only');
  assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 0);
  const op = await PP.sweep(); assert.ok(op.results.some((y) => y.id === x.id && y.step === 'open'), JSON.stringify(op));
  assert.equal((await acct(A.ext)).tradingMode.platform, 'OPEN');
  L = await engineLines(A.ext); assert.deepEqual([L.balance, L.initial, L.floor], [50900 - g, 50000, 47000], 'paid: one debit, the line where it was');
  assert.equal((await adjEvents(A.ext, ids.payout(p.id))).length, 1);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  const ua = await audits('T' + A.tid, 'trade.pay_unlock'); assert.equal(ua.length, 1); assert.deepEqual([ua[0].meta.status, ua[0].meta.by], ['paid', 'engine_open']);
  assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 1);
  assert.equal((await PP.syncOne(x.id)).step, 'done');
  assert.ok(!(await PP.sweep()).results.some((y) => y.id === x.id));
});

T2('denied after the debit: reversed once (reverses), balance, start, floor and daily line restored; trading reopens; the trader is told only once the money is back', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const L0 = await engineLines(A.ext);
  // our mirror caught up with the engine before the request (the seed profit), so what follows is the payout's alone
  await ingest(A);
  const day0 = await db.one('SELECT start_equity FROM trade_days WHERE acct_id=$1 AND day=$2', [A.tid, R.utcDay()]);
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code);
  assert.equal((await drive(r.code)).step, 'held');
  await core.reviewPayout(staff, r.code, 'deny', 'QA');
  assert.equal((await taRow(A.tid)).pay_lock, r.code, 'the money is not back yet: still held');
  assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 0);
  assert.equal((await drive(r.code)).step, 'open');
  const back = await adjEvents(A.ext, ids.payout(p.id) + ':back'); assert.equal(back.length, 1); assert.equal(back[0].data.reverses, ids.payout(p.id));
  const L = await engineLines(A.ext); assert.deepEqual(L, L0, 'everything as before the request');
  assert.equal((await acct(A.ext)).tradingMode.platform, 'OPEN');
  assert.equal((await audits(r.code, 'pte.payout.returned')).length, 1);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  assert.deepEqual((await notes(A.uid, `Trading resumed on ${A.id}`)).map((y) => y.body), [`Payout ${r.code} was not approved, so you can trade on this account again.`]);
  // our mirror: back to 50,900, the line never moved, today's start back where it was
  const ta = await ingest(A);
  assert.equal(Number(ta.balance), 50900); assert.equal(Number(ta.rules.lines.max), 47000);
  const day1 = await db.one('SELECT start_equity FROM trade_days WHERE acct_id=$1 AND day=$2', [A.tid, R.utcDay()]);
  assert.equal(Number(day1.start_equity), Number(day0.start_equity), 'debit and reversal cancel out in today\'s start: no daily gain or loss');
  // once only, even if the step runs again
  await db.q("DELETE FROM audit WHERE target=$1 AND action IN ('pte.payout.returned','pte.payout.open')", [r.code]);
  await drive(r.code);
  assert.equal((await adjEvents(A.ext, ids.payout(p.id) + ':back')).length, 1, 'never reversed twice');
  assert.equal((await engineLines(A.ext)).balance, 50900);
  assert.equal((await audits(r.code, 'pte.payout.returned'))[0].meta.already, true);
});

T2('cancelled by the trader before the debit was sent: dropped, nothing sent; after the debit: reversed', async () => {
  const A = await fundedPte();
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code);
  await core.cancelPayout(A.uid, r.code);
  assert.equal((await taRow(A.tid)).pay_lock, r.code, 'held until the worker has dropped it');
  assert.equal((await drive(r.code)).step, 'unlocked');
  assert.equal((await audits(r.code, 'pte.payout.dropped')).length, 1);
  assert.equal((await ppOf(r.code)).status, 'rejected');
  assert.equal((await adjEvents(A.ext, ids.payout(p.id))).length, 0);
  assert.deepEqual((await notes(A.uid, `Trading resumed on ${A.id}`)).map((y) => y.body), [`Payout ${r.code} was cancelled, so you can trade on this account again.`]);
  assert.match(await PP.sendGate(null, await payOf(r.code)), /closed before it was taken off the trading account/);
  const B2 = await fundedPte(); const L0 = await engineLines(B2.ext);
  const r2 = await core.requestPayout(B2.uid, B2.id, 100, B2.method);
  assert.equal((await drive(r2.code)).step, 'held');
  await core.cancelPayout(B2.uid, r2.code);
  assert.equal((await drive(r2.code)).step, 'open');
  assert.deepEqual(await engineLines(B2.ext), L0);
  assert.equal((await taRow(B2.tid)).pay_lock, null);
});

T2('engine refuses the debit (INVALID_ADJUSTMENT: equity would not stay above its line; TRADING_HALTED): failed, cancelled with the trader told, nothing taken; never approvable or sendable', async () => {
  const staff = await mkUser({ role: 'admin' });
  // the engine's balance is $50 above its line (49,900) while our mirror still says 50,900: the debit would not leave equity above it
  const A = await fundedPte(null, { cfg: { maxDrawdownAmount: '100', maxDrawdownRate: undefined } });
  await eng('POST', `/v1/accounts/${A.ext}/balance-adjustments`, { adjustmentId: 'qa-down', amount: '-950', mode: 'COUNT_AS_PROFIT', reason: 'QA' });
  const L0 = await engineLines(A.ext); assert.deepEqual([L0.balance, L0.floor], [49950, 49900]);
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  ALERTS.length = 0;
  const s1 = await drive(r.code); assert.deepEqual([s1.step, s1.cancelled], ['refused', true]);
  const x = await ppOf(r.code); assert.equal(x.status, 'failed'); assert.match(x.last_error, /^INVALID_ADJUSTMENT/);
  await tick(); assert.ok(ALERTS.some((a) => a.kind === 'payout' && /refused to take .* \(INVALID_ADJUSTMENT.*cancelled and the trader was told/.test(a.text)), JSON.stringify(ALERTS));
  const p = await payOf(r.code); assert.equal(p.status, 'cancelled'); assert.match(p.note, /Refused by the trading engine \(INVALID_ADJUSTMENT\)/);
  const n = await notes(A.uid, `Payout ${r.code} could not be requested`); assert.equal(n.length, 1); assert.match(n[0].body, /at or below the max loss line\. Nothing was taken from your balance\./);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  assert.equal((await engineLines(A.ext)).floor, L0.floor);
  await refused(core.reviewPayout(staff, r.code, 'approve', ''), /Only requested payouts can be approved/);
  // a platform halt at the moment of the debit
  const C = await fundedPte();
  const r2 = await core.requestPayout(C.uid, C.id, 100, C.method);
  await fake('halt', { mode: 'HALT', reason: 'QA' });
  try { assert.equal((await drive(r2.code)).step, 'refused'); } finally { await fake('halt', { mode: 'OPEN' }); }
  assert.equal((await payOf(r2.code)).status, 'cancelled');
  assert.match((await notes(C.uid, `Payout ${r2.code} could not be requested`))[0].body, /trading was halted on the platform at that moment\. Request it again once trading is open\. Nothing was taken/);
  assert.equal((await engineLines(C.ext)).balance, 50900);
  // a refused payout still in requested (the cancel did not run): approval refused with the engine's reason, sending too
  const D = await fundedPte(); const q2 = await core.requestPayout(D.uid, D.id, 100, D.method);
  await db.q("UPDATE pte_payouts SET status='failed', last_error='INVALID_ADJUSTMENT: invalid adjustment' WHERE payout_id=(SELECT id FROM payouts WHERE code=$1)", [q2.code]);
  await assert.rejects(core.reviewPayout(staff, q2.code, 'approve', ''), (e) => e.status === 409 && /refused this payout \(INVALID_ADJUSTMENT.*cannot be approved\. Deny it instead\./.test(e.message));
  assert.match(await PP.sendGate(null, await payOf(q2.code)), /refused to take this payout off the account \(INVALID_ADJUSTMENT/);
  await core.reviewPayout(staff, q2.code, 'deny', 'QA');
  assert.equal((await taRow(D.tid)).pay_lock, null);
});

T2('uncertain debit (500 after the engine applied it), a 202, and DUPLICATE_ADJUSTMENT_ID: settled by reading BALANCE_ADJUSTED, never a second debit; a different amount is a conflict for staff', async () => {
  const A = await fundedPte();
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code); const x = await ppOf(r.code);
  await fake('next', { status: 500, method: 'POST', path: `/v1/accounts/${A.ext}/balance-adjustments` });
  const s1 = await PP.syncOne(x.id); assert.equal(s1.step, 'held', JSON.stringify(s1));
  assert.equal((await adjEvents(A.ext, ids.payout(p.id))).length, 1);
  const ap = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='pte.adjust.applied'", [ids.payout(p.id)]); assert.equal(ap.meta.lookedUp, true);
  // a 202: the lookup finds it
  const B2 = await fundedPte(); const r2 = await core.requestPayout(B2.uid, B2.id, 100, B2.method); const p2 = await payOf(r2.code);
  await fake('next', { status: 202, method: 'POST', path: `/v1/accounts/${B2.ext}/balance-adjustments` });
  assert.equal((await drive(r2.code)).step, 'held'); assert.equal((await adjEvents(B2.ext, ids.payout(p2.id))).length, 1);
  // our id already on the engine with the same body (an earlier try whose answer was lost): DUPLICATE_ADJUSTMENT_ID -> applied (already)
  const C = await fundedPte(); const r3 = await core.requestPayout(C.uid, C.id, 100, C.method); const p3 = await payOf(r3.code);
  await eng('POST', `/v1/accounts/${C.ext}/balance-adjustments`, { adjustmentId: ids.payout(p3.id), amount: (-Number(p3.gross)).toFixed(2), mode: 'COUNT_AS_PROFIT', reason: 'earlier try' });
  assert.equal((await drive(r3.code)).step, 'held');
  assert.equal((await adjEvents(C.ext, ids.payout(p3.id))).length, 1, 'one debit');
  assert.equal((await db.one("SELECT meta FROM audit WHERE target=$1 AND action='pte.adjust.applied'", [ids.payout(p3.id)])).meta.already, true);
  // our id on the engine with another amount: conflict, alerted, the row stays unsent for staff
  const D = await fundedPte(); const r4 = await core.requestPayout(D.uid, D.id, 100, D.method); const p4 = await payOf(r4.code);
  await eng('POST', `/v1/accounts/${D.ext}/balance-adjustments`, { adjustmentId: ids.payout(p4.id), amount: '-1.00', mode: 'COUNT_AS_PROFIT', reason: 'someone else' });
  ALERTS.length = 0;
  assert.equal((await drive(r4.code)).step, 'mismatch');
  assert.equal((await ppOf(r4.code)).status, 'sending');
  await tick(); assert.ok(ALERTS.some((a) => /different adjustment with id/.test(a.text) || /not what FundedSky sent/.test(a.text)), JSON.stringify(ALERTS));
  assert.match(await PP.sendGate(null, p4), /has not confirmed/);
});

T2('reversal refused by the engine: audited and alerted once, listed for staff, lock held; goes through once the engine accepts', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); await drive(r.code);
  await core.reviewPayout(staff, r.code, 'deny', 'QA');
  const x = await ppOf(r.code);
  const call0 = client.call; let n = 0;
  client.call = (m, pth, o) => { if (m === 'POST' && /balance-adjustments$/.test(pth) && o.body && o.body.reverses) { n++; const e = new Error('account closed'); Object.assign(e, { name: 'HttpError', status: 422, code: 'ACCOUNT_CLOSED' }); return Promise.reject(e); } return call0(m, pth, o); };
  try {
    ALERTS.length = 0;
    for (let i = 0; i < 3; i++) { PP._backoff.delete(x.id); assert.equal((await PP.syncOne(x.id)).step, 'return_refused'); }
    assert.equal(n, 3, 'a refused reversal is a new intent each try (the id was not used)');
    await tick();
    assert.equal(ALERTS.filter((a) => a.data && a.data.payout === r.code).length, 1, 'one staff alert');
    assert.equal((await audits(r.code, 'pte.payout.return_refused')).length, 1);
    assert.ok((await PP.stuckRejections()).some((y) => y.code === r.code && y.status === 'denied' && /^ACCOUNT_CLOSED/.test(y.err)), 'listed for staff (Finance)');
    assert.equal((await taRow(A.tid)).pay_lock, r.code); assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 0);
    PP._backoff.delete(x.id); const s1 = await PP.sweep(); assert.ok(s1.results.some((y) => y.id === x.id && y.step === 'return_refused'));
    assert.ok(PP._backoff.get(x.id).at > Date.now(), 'backed off');
  } finally { client.call = call0; }
  PP._backoff.delete(x.id);
  assert.equal((await drive(r.code)).step, 'open');
  assert.equal((await engineLines(A.ext)).balance, 50900);
  assert.ok(!(await PP.stuckRejections()).some((y) => y.code === r.code));
  assert.equal((await taRow(A.tid)).pay_lock, null); assert.equal((await notes(A.uid, `Trading resumed on ${A.id}`)).length, 1);
});

T2('journal events: the debit moves the row forward with its sequence; a wrong amount is a mismatch; engine payouts and other ids are alerted; other adjustments ignored', async () => {
  const A = await fundedPte();
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code); const g = Number(p.gross);
  const ta = await taRow(A.tid);
  const e1 = await db.tx((t) => PP.onEvent(t, ta, { type: 'BALANCE_ADJUSTED', accountId: A.ext, sequence: 77, data: { adjustmentId: ids.payout(p.id), amount: (-g).toFixed(2), mode: 'COUNT_AS_PROFIT', balanceAfter: String(50900 - g) } }));
  assert.deepEqual([e1.status, e1.moved], ['approved', true]);
  const x = await ppOf(r.code); assert.equal(Number(x.ext_seq), 77);
  assert.equal((await audits(r.code, 'pte.payout.taken'))[0].meta.via, 'journal');
  const e2 = await db.tx((t) => PP.onEvent(t, ta, { type: 'BALANCE_ADJUSTED', accountId: A.ext, sequence: 78, data: { adjustmentId: ids.payout(p.id) + ':back', amount: g.toFixed(2), reverses: ids.payout(p.id) } }));
  assert.equal(e2.back, true); assert.equal((await ppOf(r.code)).status, 'approved', 'the reversal never moves the row');
  ALERTS.length = 0;
  const B2 = await fundedPte(); const r2 = await core.requestPayout(B2.uid, B2.id, 100, B2.method); const p2 = await payOf(r2.code); const tb = await taRow(B2.tid);
  const e3 = await db.tx((t) => PP.onEvent(t, tb, { type: 'BALANCE_ADJUSTED', accountId: B2.ext, sequence: 9, data: { adjustmentId: ids.payout(p2.id), amount: '-1.00', mode: 'KEEP_LIMITS' } }));
  assert.equal(e3.mismatch, true); assert.equal((await ppOf(r2.code)).status, 'sending');
  const u = await db.tx((t) => PP.onEvent(t, tb, { type: 'PAYOUT_APPROVED', accountId: B2.ext, sequence: 10, data: { payoutId: 'pay-x' } }));
  assert.equal(u.unknown, true);
  const u2 = await db.tx((t) => PP.onEvent(t, tb, { type: 'BALANCE_ADJUSTED', accountId: B2.ext, sequence: 11, data: { adjustmentId: ids.payout(p.id), amount: '-1.00' } }));
  assert.equal(u2.unknown, true, 'another account\'s payout id');
  assert.equal(await db.tx((t) => PP.onEvent(t, tb, { type: 'BALANCE_ADJUSTED', accountId: B2.ext, sequence: 12, data: { adjustmentId: 'fs-card-5', amount: '500' } })), null);
  await tick(); assert.ok(ALERTS.filter((a) => /did not request/.test(a.text)).length >= 2); assert.ok(ALERTS.some((a) => /FundedSky sent/.test(a.text)));
});

T2('engine not reachable: the request is refused before anything is held (positions unknown); an account not ready on the engine is refused', async () => {
  const A = await fundedPte(null, { noEngine: true });
  await refused(core.requestPayout(A.uid, A.id, 100, A.method), /could not check your open positions on the trading platform\. Nothing was requested/);
  assert.equal((await db.all('SELECT 1 FROM payouts WHERE account_id=$1', [A.id])).length, 0);
  assert.equal((await taRow(A.tid)).pay_lock, null);
  const C = await fundedPte(null, { noEngine: true });
  await db.q('UPDATE trade_accounts SET ext_id=NULL WHERE id=$1', [C.tid]);
  await refused(core.requestPayout(C.uid, C.id, 100, C.method), /not ready on the trading engine yet\. Nothing was requested/);
  assert.equal((await taRow(C.tid)).pay_lock, null);
  assert.equal((await db.all('SELECT 1 FROM payouts WHERE account_id=$1', [C.id])).length, 0, 'rolled back');
});

T2('open position on the engine: refused up front with our sentence; nothing is held or locked', async () => {
  const A = await fundedPte();
  await eng('POST', `/v1/accounts/${A.ext}/orders`, { clientOrderId: 'qa' + crypto.randomBytes(6).toString('hex'), instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.001' });
  await tick();
  assert.equal(await PP.openPositions(A.id), 1);
  await refused(core.requestPayout(A.uid, A.id, 100, A.method), /^Close all open positions before you request a payout\.$/);
  assert.equal((await db.all('SELECT 1 FROM payouts WHERE account_id=$1', [A.id])).length, 0);
  assert.equal((await taRow(A.tid)).pay_lock, null);
});

T2('engine fs accounts: unchanged path (no pte_payouts row, sendGate empty)', async () => {
  const A = await fundedPte(); await db.q("UPDATE trade_accounts SET engine='fs', ext_id=NULL WHERE id=$1", [A.tid]);
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  assert.equal(await ppOf(r.code), null);
  assert.equal(await PP.sendGate(null, await payOf(r.code)), '');
  const ta = await taRow(A.tid); assert.equal(ta.pay_lock, r.code); assert.ok(Number(ta.balance) < 50900, 'the SkyX hold took the gross');
});

T2('a row from the old engine-payout flow (review): one mismatch alert, never sent', async () => {
  const A = await fundedPte();
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const p = await payOf(r.code);
  await db.q("UPDATE pte_payouts SET status='review' WHERE payout_id=$1", [p.id]);
  assert.equal((await drive(r.code)).step, 'mismatch'); assert.equal((await drive(r.code)).step, 'waiting');
  assert.match(await PP.sendGate(null, p), /own payout flow, which FundedSky no longer uses/);
  assert.equal((await PP.gateStates([p.id]))[p.id].st, 'refused');
});

// ---------- Max Loss Room and the payout window while an engine payout is open ----------
async function viewOf(A) {
  const cat = await core.catalog(); const a = await db.one('SELECT * FROM accounts WHERE id=$1', [A.id]); await B.preload([a]);
  const pays = await db.all('SELECT * FROM payouts WHERE account_id=$1 ORDER BY requested_at DESC', [A.id]);
  return require('../../server/trader').acctView(cat, a, { pays, ordById: {}, cbOrders: [], accts: [a], compsAll: [], today: require('../../server/util').tradeDate(), dd: [], trs: [] });
}

T2('Max Loss Room and payout window: the debit counts as still in the account until paid; denied, it counts until the reversal is mirrored', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' }); const cat = await core.catalog();
  await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [A.id]);
  // our mirror caught up with the engine first (its line: closed-balance trailing, the seed profit is not a close)
  await ingest(A); await db.q('UPDATE accounts SET balance=(SELECT balance FROM trade_accounts WHERE id=$2) WHERE id=$1', [A.id, A.tid]);
  const win = async () => { const a = await db.one('SELECT * FROM accounts WHERE id=$1', [A.id]); await B.preload([a]); return R.payoutQuote(cat, a, {}).cycleProfit; };
  const v0 = await viewOf(A); const room0 = v0.bal + v0.held - v0.floor; assert.equal(v0.held, 0);
  const r = await core.requestPayout(A.uid, A.id, 100, A.method); const g = Number((await payOf(r.code)).gross);
  let v = await viewOf(A); assert.deepEqual([v.bal, v.held, v.onHold], [50900, 0, g], 'requested: nothing taken yet');
  await drive(r.code);
  v = await viewOf(A); assert.equal(v.held, 0, 'taken on the engine, not in our mirror yet'); assert.equal(await win(), 900);
  await ingest(A); await db.q('UPDATE accounts SET balance=(SELECT balance FROM trade_accounts WHERE id=$2) WHERE id=$1', [A.id, A.tid]);
  v = await viewOf(A); assert.deepEqual([v.bal, v.held], [50900 - g, g], 'mirrored: added back while unpaid');
  assert.equal(v.bal + v.held - v.floor, room0, 'room unchanged before it is sent');
  assert.equal(await win(), 900, 'the payout window still sees the real profit');
  await core.reviewPayout(staff, r.code, 'approve', ''); await core.reviewPayout(staff, r.code, 'pay', '', null, { tx: 'qa-room-' + r.code });
  v = await viewOf(A); assert.deepEqual([v.held, v.onHold], [0, 0], 'sent: the money is gone');
  // denied after the debit: held until the reversal is mirrored
  const C = await fundedPte(); await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [C.id]);
  const r2 = await core.requestPayout(C.uid, C.id, 100, C.method); const g2 = Number((await payOf(r2.code)).gross);
  await drive(r2.code); await ingest(C);
  await core.reviewPayout(staff, r2.code, 'deny', 'QA');
  v = await viewOf(C); assert.deepEqual([v.held, v.onHold], [g2, 0], 'denied, not given back yet: still counts');
  await drive(r2.code); await ingest(C); await db.q('UPDATE accounts SET balance=(SELECT balance FROM trade_accounts WHERE id=$2) WHERE id=$1', [C.id, C.tid]);
  v = await viewOf(C); assert.deepEqual([v.bal, v.held], [50900, 0], 'returned and mirrored');
});

T2('Mark Failed and Retry wait for the debit, like Mark Sent; the trader is told nothing before', async () => {
  const A = await fundedPte(); const staff = await mkUser({ role: 'admin' });
  const r = await core.requestPayout(A.uid, A.id, 100, A.method);
  await core.reviewPayout(staff, r.code, 'approve', '');
  await assert.rejects(core.reviewPayout(staff, r.code, 'fail', 'QA'), (e) => e.status === 409 && /not confirmed taking this payout off/.test(e.message));
  await assert.rejects(core.canSend(r.code, staff), (e) => e.status === 409 && /not confirmed taking/.test(e.message));
  const p = await payOf(r.code);
  assert.deepEqual((await PP.gateStates([p.id]))[p.id], { ok: false, st: 'waiting', err: null });
  assert.equal((await notes(A.uid, `Payout ${r.code} approved`)).length, 0);
  await drive(r.code);
  assert.equal((await PP.gateStates([p.id]))[p.id].ok, true);
  assert.equal((await notes(A.uid, `Payout ${r.code} approved`)).length, 1, 'told once both are there');
  await core.reviewPayout(staff, r.code, 'fail', 'QA');
  assert.equal((await notes(A.uid, `Payout ${r.code} could not be sent`)).length, 1);
  assert.equal((await drive(r.code)).step, 'locked', 'failed: still paused on the engine');
  await core.reviewPayout(staff, r.code, 'retry', '');
  assert.equal((await payOf(r.code)).status, 'approved');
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
