#!/usr/bin/env node
// Tests for personal risk controls (server/trade/personal.js, docs/company/personal-risk.md): stricter-only validation, tighten now
// and loosen at the next 00:00 UTC, the loss limit closing like a market order (book walk and slippage, never the mark), the profit
// lock, Lock Me Out, max trades per day, a hit never breaching, the day reset, persistence across an engine restart, staff release
// and the order gates (placeOrder, modifyOrder, resting fills).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_personal.test.js
//
// Runs on a local fs or fs_<lane> database with a fake price feed (nothing reaches Hyperliquid or any outside service). It makes its
// own users, FundedSky accounts and trade accounts and removes them, with their audit rows, at the end.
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

const ENG = require('../../server/trade/engine');
const PS = require('../../server/trade/personal');
const R = require('../../server/rules');
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const DAY = 86400e3;

// ---------- pure ----------
test('pure: values, stricter-only planning, pending loosening and cancelling it', () => {
  assert.equal(PS.valIn(undefined, 'lossLimit'), undefined); assert.equal(PS.valIn(null, 'lossLimit'), null); assert.equal(PS.valIn('', 'profitLock'), null);
  assert.equal(PS.valIn('250.5', 'lossLimit'), 250.5); assert.throws(() => PS.valIn(0.5, 'lossLimit'), /at least \$1/); assert.throws(() => PS.valIn(1.234, 'profitLock'), /two decimals/);
  assert.throws(() => PS.valIn(2.5, 'maxTrades'), /whole number/); assert.throws(() => PS.valIn(0, 'maxTrades'), /whole number/); assert.equal(PS.valIn(3, 'maxTrades'), 3);
  assert.throws(() => PS.valIn([5], 'lossLimit'), /at least/); assert.throws(() => PS.valIn(true, 'maxTrades'), /whole number/);
  const firm = { lossCap: 300, capWhy: 'daily' };
  assert.throws(() => PS.planChange({ pending: {} }, { lossLimit: 300 }, firm), /below this account's daily loss limit of \$300/);
  assert.throws(() => PS.planChange({ pending: {} }, { lossLimit: 450 }, { lossCap: 400, capWhy: 'max' }), /room you have left to the max loss line/);
  assert.throws(() => PS.planChange({ pending: {} }, {}, firm), /Choose a setting/);
  let p = PS.planChange({ pending: {} }, { lossLimit: 200, maxTrades: 5 }, firm);
  assert.deepEqual(p.now, { lossLimit: 200, maxTrades: 5 }); assert.deepEqual(p.pending, {});
  // looser and removed wait; tighter applies now and drops a pending change of the same field
  p = PS.planChange({ loss_limit: 200, max_trades: 5, profit_lock: 400, pending: {} }, { lossLimit: 250, maxTrades: null, profitLock: 300 }, firm);
  assert.deepEqual(p.now, { profitLock: 300 }); assert.deepEqual(p.pending, { lossLimit: 250, maxTrades: null });
  assert.deepEqual(p.changes.map((c) => [c.field, c.when]), [['lossLimit', 'next_day'], ['profitLock', 'now'], ['maxTrades', 'next_day']]);
  p = PS.planChange({ loss_limit: 200, pending: { lossLimit: 250 } }, { lossLimit: 150 }, firm); assert.deepEqual(p.now, { lossLimit: 150 }); assert.deepEqual(p.pending, {});
  p = PS.planChange({ loss_limit: 200, pending: { lossLimit: 250 } }, { lossLimit: 200 }, firm); assert.deepEqual(p.now, {}); assert.deepEqual(p.pending, {}); assert.equal(p.changes[0].when, 'cancelled');
  assert.ok(PS.tighter(null, 5)); assert.ok(PS.tighter(10, 5)); assert.ok(!PS.tighter(5, 10)); assert.ok(!PS.tighter(5, null));
});
test('pure: effective() applies the 00:00 UTC reset, ends locks and applies due loosening; lockOf picks the later lock', () => {
  const now = new Date('2026-12-28T15:00:00Z'); const mid = new Date('2026-12-29T00:00:00Z');
  const row = { day: '2026-12-28', loss_limit: 200, pending: { lossLimit: 250 }, pending_at: mid, lock_until: mid, lock_why: 'loss', hit: { loss: { at: 'x' } }, released: {}, flat: false, out_until: new Date('2026-12-28T16:00:00Z') };
  let e = PS.effective(row, now); assert.equal(e.rolled, false); assert.equal(e.loss_limit, 200); assert.ok(e.hit.loss);
  assert.deepEqual(PS.lockOf(e, now).why, 'loss', 'the day lock ends later than a 1-hour Lock Me Out');
  e = PS.effective(Object.assign({}, row, { out_until: new Date('2026-12-30T00:00:00Z') }), now); assert.equal(PS.lockOf(e, now).why, 'out');
  e = PS.effective(row, new Date('2026-12-29T00:00:05Z'));
  assert.equal(e.rolled, true); assert.equal(e.hit, null); assert.equal(e.lock_until, null); assert.equal(e.out_until, null); assert.equal(e.loss_limit, 250); assert.deepEqual(e.pending, {});
  assert.deepEqual(e.ended.map((x) => x.why).sort(), ['loss', 'out']); assert.equal(PS.lockOf(e, new Date('2026-12-29T00:00:05Z')), null);
  assert.equal(PS.whenText(mid, now), '00:00 UTC'); assert.equal(PS.whenText(new Date('2026-12-28T19:05:00Z'), now), '19:05 UTC'); assert.equal(PS.whenText(new Date('2026-12-30T04:00:00Z'), now), 'Dec 30, 04:00 UTC');
  assert.match(PS.lockMsg({ why: 'loss', until: mid }, now), /^New trades are locked by your Personal Daily Loss Limit until 00:00 UTC\. You can still close positions/);
});

test('Trade 2 adapter: a personal lock reads as Close Only with the lock sentence; canClose stays true; a paused reason wins', async () => {
  const { pathToFileURL } = require('url');
  const A = await import(pathToFileURL(path.join(__dirname, '../../web/trade2/src/engine/live/accounts.js')).href);
  const lock = { why: 'loss', title: 'Personal Daily Loss Limit', until: Date.now() + 3600e3, msg: 'New trades are locked by your Personal Daily Loss Limit until 00:00 UTC. You can still close positions, set take profit and stop loss, and cancel orders.' };
  const st = (o) => ({ acct: Object.assign({ id: 5, kind: 'practice', status: 'active', start: 50000, rules: null, personal: { available: true, locked: true, lock } }, o), sum: { balance: 1, equity: 1, upnl: 0, positions: [] }, orders: [] });
  let a = A.toAccount({ id: 5, kind: 'practice', label: 'Practice' }, st({}));
  assert.equal(a.status, 'close-only'); assert.equal(a.statusReason, lock.msg); assert.equal(a.canOpen, false); assert.equal(a.canClose, true); assert.equal(a.personal.lock.why, 'loss');
  a = A.toAccount({ id: 5, kind: 'practice', label: 'Practice' }, st({ personal: { available: true, locked: false, lock: null } })); assert.equal(a.status, 'active'); assert.equal(a.canOpen, true);
  a = A.toAccount({ id: 5, kind: 'eval', label: 'X' }, st({ kind: 'eval', status: 'paused', reason: 'This account is paused.' })); assert.equal(a.status, 'close-only'); assert.equal(a.statusReason, 'This account is paused.');
});

// ---------- the engine on the database ----------
class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, E, F; const USERS = []; const FSIDS = []; const TIDS = [];
const CFG = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000, execDelayMs: 0, depthWindowMs: 3000 };
// a price with its own book (bids / asks best first); default: one deep level at the price
function px(m, p, o = {}) { const bids = o.bids || [[p, 1e7]]; const asks = o.asks || [[p, 1e7]]; F.set(m, { mid: p, mark: p, oracle: p, bid: bids[0][0], ask: asks[0][0], oi: 1e7, halted: !!o.halted, haltWhy: o.halted ? 'stale' : '' }); F.B.set(m, { bids, asks, t: Date.now() }); }
const cid = () => 'ps' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
const LEV = { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 };
function rulesOf(o = {}) {
  const S = Object.assign({ v: 1, mode: 'perps', kind: 'eval', start: 10000, target: 1000, dll: 300, maxLoss: 400, ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: Object.assign({}, LEV), top10: R.PERPS_TOP10.slice(), oiPct: 100 }, o);
  S.lines = { max: S.maxLoss ? S.start - S.maxLoss : null, target: S.kind === 'eval' && S.target ? S.start + S.target : null };
  return S;
}
async function mkUser() { const tag = crypto.randomBytes(5).toString('hex'); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Personal Test','trader') RETURNING id", ['T-PS' + tag, 'personal-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
async function prop(o = {}) {
  const uid = await mkUser(); const fsId = 'QA-PS-' + crypto.randomBytes(5).toString('hex').toUpperCase(); FSIDS.push(fsId);
  const kind = o.kind || 'eval'; const start = 10000;
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',$3,$4,'active',$5,$5,$5,$5)", [fsId, uid, start, kind === 'eval' ? 'evaluation' : 'funded', start]);
  const a = await db.tx((t) => E.openProp(t, { fsAccount: fsId, userId: uid, kind, start, rules: rulesOf(Object.assign({ kind }, o.rules || {})) }));
  TIDS.push(a.id); return { id: a.id, fsId, uid };
}
async function practice() { const uid = await mkUser(); const a = await E.ensurePractice(uid); TIDS.push(a.id); return { id: a.id, uid }; }
const acct = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
const prow = (id) => db.one('SELECT * FROM trade_personal WHERE acct_id=$1', [id]);
const audits = (id, act) => db.all('SELECT * FROM audit WHERE target=$1 AND action=$2 ORDER BY id', ['T' + id, act]);
const view = async (id) => (await E.state(id)).acct.personal;
const T2 = DB_OK ? test : test.skip;
const reset = () => { E._taken.clear(); px('BTC-PERP', 100); px('ETH-PERP', 50); };

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC', szDec: 3 }); F.add('ETH-PERP', { sym: 'ETH', szDec: 2, hlMaxLev: 25 });
  E = ENG.create({ db, feed: F, cfg: CFG, markets: {}, scope: async () => TIDS, audit: async () => {} });
  reset();
});
test.after(async () => {
  if (!DB_OK) return; E.stop();
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [TIDS.map((i) => 'T' + i)]); await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM trade_accounts WHERE id = ANY($1)', [TIDS]);
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});

T2('stricter only: the loss limit must be below the firm daily limit (or the room to max loss, or the Practice balance)', async () => {
  reset(); const A = await prop();
  await assert.rejects(E.personal.set(A.id, { lossLimit: 300 }, A.uid), /below this account's daily loss limit of \$300/);
  await assert.rejects(E.personal.set(A.id, { lossLimit: 0 }, A.uid), /at least \$1/);
  const r = await E.personal.set(A.id, { lossLimit: 270, profitLock: 500, maxTrades: 10 }, A.uid);
  assert.deepEqual(r.changes.map((c) => c.when), ['now', 'now', 'now']); assert.equal(r.personal.lossLimit, 270); assert.equal(r.personal.lossLine, 9730); assert.equal(r.personal.firm.lossCap, 300);
  const B = await prop({ rules: { dll: 0 } });
  await assert.rejects(E.personal.set(B.id, { lossLimit: 400 }, B.uid), /room you have left to the max loss line today \(\$400\)/);
  assert.equal((await E.personal.set(B.id, { lossLimit: 399 }, B.uid)).personal.lossLimit, 399);
  const P = await practice(); await assert.rejects(E.personal.set(P.id, { lossLimit: 10000 }, P.uid), /below your balance at the start of the day/);
  const au = await audits(A.id, 'trade.personal.set'); assert.equal(au.length, 1); assert.equal(au[0].actor_id, A.uid); assert.equal(au[0].meta.changes.length, 3);
  // a breached or closed account cannot change them; an engine (PTE) account never can
  await db.q("UPDATE trade_accounts SET status='breached' WHERE id=$1", [B.id]); await assert.rejects(E.personal.set(B.id, { lossLimit: 100 }, B.uid), /account that can trade/);
});

T2('tighten now, loosen or remove at the next 00:00 UTC; pending shown and cancellable; applied by the reset pass', async () => {
  reset(); const A = await prop();
  await E.personal.set(A.id, { lossLimit: 200, maxTrades: 5 }, A.uid);
  let r = await E.personal.set(A.id, { lossLimit: 250, maxTrades: null }, A.uid);
  assert.deepEqual(r.changes.map((c) => c.when), ['next_day', 'next_day']); assert.equal(r.personal.lossLimit, 200, 'looser waits'); assert.equal(r.personal.maxTrades, 5);
  assert.deepEqual(r.personal.pending, { lossLimit: 250, maxTrades: null }); assert.equal(r.personal.pendingAt, R.utcMidnight(new Date(), 1).getTime());
  r = await E.personal.cancelPending(A.id, 'maxTrades', A.uid); assert.deepEqual(r.personal.pending, { lossLimit: 250 });
  await assert.rejects(E.personal.cancelPending(A.id, 'profitLock', A.uid), /no pending change/);
  r = await E.personal.set(A.id, { lossLimit: 150 }, A.uid); assert.equal(r.personal.lossLimit, 150); assert.equal(r.personal.pending, null, 'a tighter value drops the pending one');
  await E.personal.set(A.id, { lossLimit: 280 }, A.uid);
  // the next UTC day: the reset pass applies it (and audits it)
  await E.personal.rollDue(new Date(Date.now() + DAY));
  const row = await prow(A.id); assert.equal(+row.loss_limit, 280); assert.deepEqual(row.pending, {}); assert.equal(row.pending_at, null);
  const ap = await audits(A.id, 'trade.personal.loosen_applied'); assert.equal(ap.length, 1); assert.deepEqual(ap[0].meta.changes, [{ field: 'lossLimit', from: 150, to: 280 }]);
});

T2('loss limit: closes like a market order (book walk, slippage), not at the mark; locks until 00:00 UTC; never a breach', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 }));
  await E.personal.set(A.id, { lossLimit: 50 }, A.uid);
  // a resting buy limit (opening) and a stop loss (protective) before the hit
  await E.placeOrder(A.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', px: 80, sz: 1 });
  await E.setPositionTpSl(A.id, 'BTC-PERP', { sl: 85 });
  px('BTC-PERP', 95.5); await E.processMarket('BTC-PERP'); assert.equal((await prow(A.id)).lock_until, null, '$45 down: above the line');
  // mark 94: $60 down. The bids are thin: 4 @ 94, 3 @ 93, then 92
  px('BTC-PERP', 94, { bids: [[94, 4], [93, 3], [92, 100]], asks: [[94.1, 100]] }); await E.processMarket('BTC-PERP');
  const fills = await db.all("SELECT * FROM trade_fills WHERE acct_id=$1 AND kind='personal'", [A.id]);
  assert.equal(fills.length, 1); near(+fills[0].sz, 10); near(+fills[0].px, (4 * 94 + 3 * 93 + 3 * 92) / 10); assert.ok(+fills[0].px < 94, 'worse than the mark: the book was walked');
  assert.equal(+fills[0].book_px, 94); assert.ok(+fills[0].slip_bps > 0);
  const a = await acct(A.id); assert.equal(a.status, 'active'); assert.equal(a.closed_reason, null); near(+a.balance, 10000 - 69);
  assert.equal((await db.all("SELECT * FROM trade_events WHERE acct_id=$1 AND kind IN ('breached','paused','closed')", [A.id])).length, 0, 'no breach, pause or close event');
  assert.equal((await db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id])).length, 0);
  assert.equal((await db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting')", [A.id])).length, 0, 'the opening limit cancelled; the stop went with the position');
  const v = await view(A.id); assert.equal(v.locked, true); assert.equal(v.lock.why, 'loss'); assert.equal(v.lock.until, R.utcMidnight(new Date(), 1).getTime()); assert.equal(v.flatPending, false);
  const hit = await audits(A.id, 'trade.personal.hit'); assert.equal(hit.length, 1); assert.equal(hit[0].meta.control, 'loss'); assert.equal(hit[0].meta.line, 9950); assert.equal(hit[0].meta.closed[0].market, 'BTC-PERP');
  const n = await db.one('SELECT * FROM notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 1', [A.uid]); assert.match(n.title, /Personal Daily Loss Limit Reached/); assert.match(n.body, /does not fail the account/);
  // locked: new exposure refused with the trader's own control named; the state still says active
  px('BTC-PERP', 94);
  const err = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })).catch((e) => e); assert.equal(err.status, 409); assert.match(err.message, /^New trades are locked by your Personal Daily Loss Limit until 00:00 UTC/);
  await assert.rejects(E.placeOrder(A.id, { cid: cid(), market: 'ETH-PERP', side: 'sell', type: 'limit', px: 60, sz: 1 }), /locked by your Personal Daily Loss Limit/);
  assert.equal((await E.state(A.id)).acct.status, 'active');
});

T2('loss limit: a thin book closes what it can within the bound; the rest stays owed and closes on the next prices', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'sell', sz: 20 }));
  await E.personal.set(A.id, { lossLimit: 100 }, A.uid);
  // mid 56: short 20 is $120 down; only 5 within 5% of the mid (58.8 bound) on the ask side
  px('ETH-PERP', 56, { bids: [[55.9, 100]], asks: [[56.1, 5], [60, 100]] }); await E.processMarket('ETH-PERP');
  let pos = await db.one('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id]); near(+pos.sz, -15);
  let row = await prow(A.id); assert.equal(row.flat, true); assert.equal(row.lock_why, 'loss');
  const h = await audits(A.id, 'trade.personal.hit'); assert.equal(h[0].meta.flatPending, true);
  // a reduce-only close by the trader works while locked
  px('ETH-PERP', 56, { bids: [[55.9, 100]], asks: [[56.1, 2], [60, 100]] }); E._taken.clear();
  await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 2, reduceOnly: true })); pos = await db.one('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id]); near(+pos.sz, -13);
  // deeper book: the rest closes on the next pass
  E._taken.clear(); px('ETH-PERP', 55, { bids: [[54.9, 100]], asks: [[55.1, 100]] }); await E.processMarket('ETH-PERP');
  assert.equal(await db.one('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id]), null); row = await prow(A.id); assert.equal(row.flat, false);
  const fl = await audits(A.id, 'trade.personal.flatten'); assert.equal(fl.length, 1); assert.equal(fl[0].meta.closed[0].market, 'ETH-PERP');
  assert.equal((await acct(A.id)).status, 'active');
});

T2('profit lock: equity up by the lock closes everything and locks; the evaluation keeps trading status', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 5 }));
  await E.personal.set(A.id, { profitLock: 100 }, A.uid);
  px('BTC-PERP', 119); await E.processMarket('BTC-PERP'); assert.equal((await prow(A.id)).lock_until, null, '$95 up');
  px('BTC-PERP', 121); await E.processMarket('BTC-PERP');
  const v = await view(A.id); assert.equal(v.locked, true); assert.equal(v.lock.why, 'profit');
  assert.equal(await db.one('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id]), null); near(+(await acct(A.id)).balance, 10105);
  assert.equal((await acct(A.id)).status, 'active');
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1 })), /locked by your Daily Profit Lock/);
});

T2('a tighter loss limit already passed closes positions at once (set answers hit)', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 97);
  await E.personal.set(A.id, { lossLimit: 200 }, A.uid);
  const r = await E.personal.set(A.id, { lossLimit: 25 }, A.uid); assert.deepEqual(r.hit, ['loss']); assert.equal(r.personal.locked, true);
  assert.equal(await db.one('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id]), null);
});

T2('Lock Me Out: opening orders cancelled, TP/SL and closes still work, cannot be shortened, can be extended, ends on time', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 2 })); await E.setPositionTpSl(A.id, 'BTC-PERP', { sl: 90 });
  await E.placeOrder(A.id, { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'limit', px: 40, sz: 1 });
  await assert.rejects(E.personal.lockMeOut(A.id, { duration: '4h' }, A.uid), /Confirm Lock Me Out/);
  await assert.rejects(E.personal.lockMeOut(A.id, { duration: '2d', confirm: 'LOCK' }, A.uid), /Choose how long/);
  const r = await E.personal.lockMeOut(A.id, { duration: '4h', confirm: 'LOCK' }, A.uid); assert.equal(r.personal.lock.why, 'out'); assert.ok(Math.abs(r.personal.out.until - (Date.now() + 4 * 3600e3)) < 5000);
  const open = await db.all("SELECT type, reduce_only FROM trade_orders WHERE acct_id=$1 AND status='open'", [A.id]); assert.deepEqual(open.map((o) => o.type), ['sl'], 'the limit went, the stop stayed');
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), /locked by Lock Me Out until/);
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 3 })), /locked by Lock Me Out/, 'a flip adds exposure');
  await E.setPositionTpSl(A.id, 'BTC-PERP', { sl: 92, tp: 120 });
  await assert.rejects(E.personal.lockMeOut(A.id, { duration: '1h', confirm: 'LOCK' }, A.uid), /A lock can be extended, not shortened/);
  // after 20:00 UTC the 4h lock already runs past midnight, so "until 00:00" would shorten it: extend by 4h again instead
  const longer = R.utcMidnight(new Date(), 1).getTime() > r.personal.out.until ? 'day' : '4h';
  const r2 = await E.personal.lockMeOut(A.id, { duration: longer, confirm: 'LOCK' }, A.uid);
  assert.ok(r2.personal.out.until >= r.personal.out.until || r2.personal.out.until === R.utcMidnight(new Date(), 1).getTime());
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1 })); assert.equal(+(await db.one('SELECT sz FROM trade_positions WHERE acct_id=$1', [A.id])).sz, 1, 'reducing works');
  await E.closePosition(A.id, 'BTC-PERP', cid()); assert.equal(await db.one('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id]), null);
  // ended: the reset pass writes it and audits it
  await db.q("UPDATE trade_personal SET out_until=now() - interval '1 second' WHERE acct_id=$1", [A.id]); await E.personal.rollDue();
  assert.equal((await prow(A.id)).out_until, null); assert.equal((await audits(A.id, 'trade.personal.lock_ended')).length, 1);
  assert.equal((await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }))).order.status, 'filled');
  assert.equal((await audits(A.id, 'trade.personal.lock_me_out')).length, 2);
});

T2('Lock Me Out with Also Close My Positions: a halted market is closed when its price returns; a timed lock outlives 00:00 UTC', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 2 }));
  px('ETH-PERP', 50, { halted: true });
  const r = await E.personal.lockMeOut(A.id, { duration: '4h', confirm: 'LOCK', closePositions: true }, A.uid); assert.equal(r.personal.flatPending, true);
  let P = await db.all('SELECT market FROM trade_positions WHERE acct_id=$1', [A.id]); assert.deepEqual(P.map((p) => p.market), ['ETH-PERP']);
  px('ETH-PERP', 51); await E.processMarket('ETH-PERP');
  P = await db.all('SELECT market FROM trade_positions WHERE acct_id=$1', [A.id]); assert.equal(P.length, 0); assert.equal((await prow(A.id)).flat, false);
  // the next day: the day reset does not end a timed lock that runs past it
  await db.q("UPDATE trade_personal SET out_until=now() + interval '2 days' WHERE acct_id=$1", [A.id]);
  await E.personal.rollDue(new Date(Date.now() + DAY)); assert.ok((await prow(A.id)).out_until);
});

T2('max trades per day: opening fills count once per order, closes do not; at the limit resting opening orders are cancelled', async () => {
  reset(); const A = await prop();
  await E.personal.set(A.id, { maxTrades: 3 }, A.uid);
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1, reduceOnly: true }));
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 0.5 }));
  assert.equal((await view(A.id)).trades, 2, 'two opening orders; a reduce-only close and a plain reduce do not count');
  // a resting limit filling in two parts counts once
  E._taken.clear(); await E.placeOrder(A.id, { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'limit', px: 49, sz: 4 });
  await E.placeOrder(A.id, { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'limit', px: 45, sz: 1 });
  px('ETH-PERP', 49, { bids: [[48.9, 100]], asks: [[49, 2], [49.5, 100]] }); await E.processMarket('ETH-PERP');
  const v = await view(A.id); assert.equal(v.trades, 3); assert.equal(v.locked, true); assert.equal(v.lock.why, 'trades');
  const left = await db.all("SELECT px, status, reason FROM trade_orders WHERE acct_id=$1 AND market='ETH-PERP' AND type='limit' ORDER BY id", [A.id]);
  assert.deepEqual(left.map((o) => o.status), ['cancelled', 'cancelled'], 'the rest of the counted order and the other resting order'); assert.match(left[0].reason, /Max Trades Per Day reached/);
  assert.equal((await db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id])).length, 2, 'nothing closed');
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), /locked by your Max Trades Per Day/);
  await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'sell', sz: 2, reduceOnly: true }));
});

T2('a resting opening order is cancelled at fill time while locked; a modify that grows exposure is refused', async () => {
  reset(); const A = await prop();
  const o = await E.placeOrder(A.id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', px: 95, sz: 1 });
  await E.personal.set(A.id, { maxTrades: 5 }, A.uid);
  // a lock written straight to the row (as if another server set it), so the order is still resting
  await db.q("UPDATE trade_personal SET lock_until=$2, lock_why='loss' WHERE acct_id=$1", [A.id, R.utcMidnight(new Date(), 1)]); await E.personal.reload(A.id);
  await assert.rejects(E.modifyOrder(A.id, o.order.id, { sz: 2 }), /locked by your Personal Daily Loss Limit/);
  px('BTC-PERP', 95); await E.processMarket('BTC-PERP');
  const r = await db.one('SELECT status, reason FROM trade_orders WHERE id=$1', [o.order.id]); assert.equal(r.status, 'cancelled'); assert.match(r.reason, /locked by your risk settings/);
  assert.equal(await db.one('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id]), null);
});

T2('day reset: the hit, its lock and the trade count end at 00:00 UTC; settings stay', async () => {
  reset(); const A = await prop();
  await E.personal.set(A.id, { maxTrades: 1, lossLimit: 100 }, A.uid);
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); assert.equal((await view(A.id)).lock.why, 'trades');
  await E.personal.rollDue(new Date(Date.now() + DAY));
  const row = await prow(A.id); assert.equal(row.lock_until, null); assert.equal(row.hit, null); assert.equal(+row.max_trades, 1); assert.equal(+row.loss_limit, 100);
  assert.equal(row.day, R.utcDay(new Date(Date.now() + DAY)));
  assert.ok((await audits(A.id, 'trade.personal.lock_ended')).some((x) => x.meta.control === 'trades'));
});

T2('restart: a fresh engine reads the lock and settings from the database', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); await E.personal.set(A.id, { lossLimit: 40 }, A.uid);
  const E2 = ENG.create({ db, feed: F, cfg: CFG, markets: {}, scope: async () => TIDS, audit: async () => {} });
  try {
    await E2.start(); assert.ok(E2.personal._cache.has(A.id), 'the price loop knows the loss limit after a restart');
    px('BTC-PERP', 95.9); await E2.processMarket('BTC-PERP'); assert.equal((await view(A.id)).lock.why, 'loss');
    await assert.rejects(E2.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), /locked by your Personal Daily Loss Limit/);
  } finally { E2.stop(); }
});

T2('staff release: reason required, lock ended, the released control stays off until 00:00 UTC, audited with the staff id', async () => {
  reset(); const A = await prop(); const staff = await mkUser();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); await E.personal.set(A.id, { lossLimit: 40 }, A.uid);
  await assert.rejects(E.personal.release(A.id, { reason: 'x', actor: staff }), /Add a reason/);
  await assert.rejects(E.personal.release(A.id, { reason: 'Bad tick from the feed', actor: staff }), /no personal lock/);
  px('BTC-PERP', 95); await E.processMarket('BTC-PERP'); assert.equal((await view(A.id)).locked, true);
  const r = await E.personal.release(A.id, { reason: 'Bad tick from the feed', actor: staff }); assert.deepEqual(r.released, ['loss']); assert.equal(r.personal.locked, false);
  // the balance is still below the line, yet the released control does not fire again today
  assert.equal((await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }))).order.status, 'filled');
  px('BTC-PERP', 90); await E.processMarket('BTC-PERP'); assert.equal((await view(A.id)).locked, false);
  const au = await audits(A.id, 'trade.personal.release'); assert.equal(au.length, 1); assert.equal(au[0].actor_id, staff); assert.equal(au[0].meta.reason, 'Bad tick from the feed'); assert.equal(au[0].meta.was.lockWhy, 'loss');
});

T2('practice: the loss limit uses the balance at 00:00 UTC; a practice reset does not clear the lock', async () => {
  reset(); const P = await practice();
  await E.placeOrder(P.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 }));
  await E.personal.set(P.id, { lossLimit: 100 }, P.uid); assert.equal((await prow(P.id)).day_base, 10000);
  px('BTC-PERP', 89.9); await E.processMarket('BTC-PERP'); assert.equal((await view(P.id)).lock.why, 'loss');
  assert.equal((await acct(P.id)).status, 'active');
  await E.reset(P.id, P.uid); assert.equal((await view(P.id)).locked, true);
  await assert.rejects(E.placeOrder(P.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), /locked by your Personal Daily Loss Limit/);
});

T2('firm rules first: a gap past both lines is a firm breach, and the personal control does not add to it', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); await E.personal.set(A.id, { lossLimit: 100 }, A.uid);
  px('BTC-PERP', 60); await E.processMarket('BTC-PERP');
  const a = await acct(A.id); assert.equal(a.status, 'breached');
  assert.equal((await audits(A.id, 'trade.personal.hit')).length, 0, 'the firm breach closed everything; no personal hit on a breached account');
});

T2('firm first on every path: the price loop, a settings change and the reset pass judge the firm rules before any personal close', async () => {
  // the price loop: a move past both lines found by the personal check first (as if prices moved after the firm pass)
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); await E.personal.set(A.id, { lossLimit: 100 }, A.uid);
  px('BTC-PERP', 60); await E.personal.enforce(A.id);
  assert.equal((await acct(A.id)).status, 'breached'); assert.equal((await audits(A.id, 'trade.personal.hit')).length, 0);
  assert.equal((await db.all("SELECT * FROM trade_fills WHERE acct_id=$1 AND kind='personal'", [A.id])).length, 0, 'closed by the firm breach, not by the personal control');
  // a tighter setting saved after such a move
  reset(); const B = await prop();
  await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 60);
  await E.personal.set(B.id, { lossLimit: 50 }, B.uid);
  assert.equal((await acct(B.id)).status, 'breached'); assert.equal((await audits(B.id, 'trade.personal.hit')).length, 0);
  // the reset pass
  reset(); const C = await prop();
  await E.placeOrder(C.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); await E.personal.set(C.id, { lossLimit: 100, maxTrades: 5 }, C.uid);
  await db.q("UPDATE trade_personal SET pending='{\"maxTrades\": 6}', pending_at=now() - interval '1 second' WHERE acct_id=$1", [C.id]);
  px('BTC-PERP', 60); await E.personal.rollDue();
  assert.equal((await acct(C.id)).status, 'breached'); assert.equal((await audits(C.id, 'trade.personal.hit')).length, 0);
});

T2('slippage on a personal close that crosses the firm line: the firm breach stands, no "does not fail" bell, the hit is marked firmBreach', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 })); await E.personal.set(A.id, { lossLimit: 250 }, A.uid);
  // mark 97.4: $260 down (above the firm daily line at $300); the bids are thin, so the close walks to 95 (avg 95.48: $452 down)
  px('BTC-PERP', 97.4, { bids: [[97.4, 20], [95, 1000]], asks: [[97.5, 1000]] }); await E.processMarket('BTC-PERP');
  const a = await acct(A.id); assert.equal(a.status, 'breached');
  const hit = await audits(A.id, 'trade.personal.hit'); assert.equal(hit.length, 1); assert.equal(hit[0].meta.firmBreach, true); assert.equal(hit[0].meta.status, 'breached');
  const f = await db.all("SELECT px FROM trade_fills WHERE acct_id=$1 AND kind='personal'", [A.id]); assert.equal(f.length, 1); near(+f[0].px, (20 * 97.4 + 80 * 95) / 100);
  const bells = await db.all('SELECT body FROM notifications WHERE user_id=$1', [A.uid]); assert.ok(!bells.some((n) => /does not fail the account/.test(n.body)), 'no personal bell next to the breach');
  assert.equal((await prow(A.id)).flat, false);
});

T2('no book is read from the network under the row lock: a personal close inside a fill uses only a fresh cached book', async () => {
  reset(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 10 }));
  await E.personal.set(A.id, { lossLimit: 20 }, A.uid);
  // ETH's cached book is stale; bookFor would answer (a REST read), but must not be called inside the lock
  F.B.get('ETH-PERP').t = Date.now() - 60000; let calls = 0; const orig = F.bookFor; F.bookFor = async (id) => { calls++; return orig.call(F, id); };
  try {
    px('BTC-PERP', 79); F.B.get('ETH-PERP').t = Date.now() - 60000; calls = 0;
    await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 0.5, reduceOnly: true })).catch(() => {});
    const P = await db.all('SELECT market FROM trade_positions WHERE acct_id=$1', [A.id]); assert.deepEqual(P.map((p) => p.market), ['ETH-PERP'], 'BTC (fresh book) closed, ETH (stale) waits');
    assert.equal((await prow(A.id)).flat, true);
  } finally { F.bookFor = orig; }
  // the price loop reads the book before the lock and finishes the close
  px('ETH-PERP', 50); await E.processMarket('ETH-PERP');
  assert.equal((await db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id])).length, 0);
});
