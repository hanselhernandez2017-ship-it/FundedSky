#!/usr/bin/env node
// FundedSky Trade (Trade 2 engine calls): setPositionTpSl (set, move, keep, remove a position's TP / SL; side checks against the
// mark; paused and payout-locked accounts may protect but not grow), modifyOrder (a resting limit or TP / SL changed in place, same
// checks as placing), equityHistory ([[ms, equity, balance]]) and the state() fields Trade 2 reads (rules, tradingDays, minDays,
// dayStartEquity for Practice, per-position maintenance, minNotional).
// Local database only, with a fake feed (nothing reaches Hyperliquid):
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_tpsl.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const ENG = require('../../server/trade/engine');
const R = require('../../server/rules');
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 20, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  setBook(id, bids, asks) { this.B.set(id, { bids, asks, t: Date.now() }); const q = this.Q.get(id) || {}; this.set(id, { bid: bids[0][0], ask: asks[0][0], mid: q.mid || (bids[0][0] + asks[0][0]) / 2 }); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
const ladder = (px, step, sz, n, dir) => Array.from({ length: n }, (_, i) => [+(px + dir * i * step).toFixed(6), sz]);
let db, E, F; const USERS = [];
const CFG = { startBalance: 10000, takerBps: 5, makerBps: 2, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000, execDelayMs: 0 };
const MINE = async () => (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1::bigint[])', [USERS])).map((r) => r.id);
async function mkUser() { const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','TPSL Test','trader') RETURNING id", ['T-TS' + tag, 'trade-tpsl-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
const practice = async () => (await E.ensurePractice(await mkUser())).id;
function rulesOf(o = {}) {
  const S = Object.assign({ v: 1, mode: 'perps', kind: 'eval', start: 10000, target: 1000, dll: 300, maxLoss: 400, ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 }, top10: R.PERPS_TOP10.slice(), oiPct: 1 }, o);
  S.lines = { max: S.maxLoss ? S.start - S.maxLoss : null, target: S.kind === 'eval' && S.target ? S.start + S.target : null };
  return S;
}
async function prop(kind, rules) { const uid = await mkUser(); const fsId = 'QA-TS-' + Math.random().toString(36).slice(2, 10).toUpperCase(); return (await db.tx((t) => E.openProp(t, { fsAccount: fsId, userId: uid, kind, start: 10000, rules: rulesOf(Object.assign({ kind }, rules || {})) }))).id; }
const cid = () => 'c' + Math.random().toString(36).slice(2, 12) + 'x';
const market = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
const limit = (o) => Object.assign({ cid: cid(), type: 'limit' }, o);
function prices(mid = 100) { F.set('BTC-PERP', { mid, mark: mid, oracle: mid, halted: false, haltWhy: '', funding: 0, oi: 1e7 }); F.setBook('BTC-PERP', ladder(mid - 0.1, 0.1, 5, 30, -1), ladder(mid + 0.1, 0.1, 5, 30, 1)); F.set('BTC-PERP', { mid }); }
const openRows = (A, type) => db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND type=$2 AND status='open' ORDER BY id", [A, type]);
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const T2 = DB_OK ? test : test.skip;
test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC', szDec: 3, hlMaxLev: 20, maxLev: 20 }); prices();
  E = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
});
test.after(async () => { if (DB_OK) { await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end(); } });

T2('setPositionTpSl: set, keep on the same price, move, remove; wrong side of the mark and no position are refused', async () => {
  prices(); const A = await practice();
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { tp: 110 }), /no open position/);
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  const r1 = await E.setPositionTpSl(A, 'BTC-PERP', { tp: 110, sl: 90 });
  assert.equal(r1.tp.trig, 110); assert.equal(r1.sl.trig, 90); assert.equal(r1.tp.side, 'sell'); assert.equal(r1.tp.sz, null); assert.equal(r1.cancelled, 0);
  const tp0 = (await openRows(A, 'tp'))[0]; assert.equal(tp0.trigger_dir, 'above'); assert.equal((await openRows(A, 'sl'))[0].trigger_dir, 'below');
  // the same price again keeps the row (a repeated request changes nothing)
  const r2 = await E.setPositionTpSl(A, 'BTC-PERP', { tp: 110 }); assert.equal(r2.cancelled, 0); assert.equal(r2.tp.id, tp0.id);
  const r3 = await E.setPositionTpSl(A, 'BTC-PERP', { tp: 115 }); assert.equal(r3.cancelled, 1); assert.notEqual(r3.tp.id, tp0.id); assert.equal(r3.tp.trig, 115); assert.equal(r3.sl.trig, 90, 'sl left out: kept');
  assert.equal((await db.one('SELECT reason FROM trade_orders WHERE id=$1', [tp0.id])).reason, 'Replaced by a new take profit');
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { tp: 99 }), /^Take profit must be above the mark price for a long\.$/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { sl: 101 }), /^Stop loss must be below the mark price for a long\.$/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { tp: 'abc' }), /valid take profit price/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', {}), /Enter a take profit or stop loss/);
  const r4 = await E.setPositionTpSl(A, 'BTC-PERP', { sl: '' }); assert.equal(r4.sl, null); assert.equal(r4.tp.trig, 115); assert.equal((await openRows(A, 'sl')).length, 0);
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action='trade.order.tpsl' AND target=$1", ['T' + A])).n, 4, 'each change is in the audit log (refusals roll back)');
  // a short: TP below, SL above the mark; a TP placed with the entry order is replaced, not doubled
  const B = await practice(); await E.placeOrder(B, market({ market: 'BTC-PERP', side: 'sell', sz: 1, tp: 90 }));
  assert.equal((await openRows(B, 'tp')).length, 1);
  await rejects(E.setPositionTpSl(B, 'BTC-PERP', { tp: 105 }), /below the mark price for a short/);
  const rb = await E.setPositionTpSl(B, 'BTC-PERP', { tp: 85, sl: 110 }); assert.equal(rb.cancelled, 1); assert.equal((await openRows(B, 'tp')).length, 1); assert.equal(rb.tp.side, 'buy');
  // the new TP triggers on the mark and closes the whole position
  prices(84); await E.processMarket('BTC-PERP');
  assert.equal((await E.state(B)).sum.positions.length, 0); assert.equal((await openRows(B, 'sl')).length, 0, 'flat: the SL is cancelled');
});

T2('setPositionTpSl: paused and payout-locked accounts can set TP / SL but not grow; a halted market refuses setting, allows removing', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  await db.q("UPDATE trade_accounts SET pay_lock='PAY-TEST' WHERE id=$1", [A]);
  await rejects(E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 0.5 })), /./);
  const r = await E.setPositionTpSl(A, 'BTC-PERP', { tp: 120, sl: 80 }); assert.equal(r.tp.trig, 120);
  await db.q("UPDATE trade_accounts SET pay_lock=NULL, status='paused' WHERE id=$1", [A]);
  await E.setPositionTpSl(A, 'BTC-PERP', { sl: 85 }); assert.equal((await openRows(A, 'sl'))[0].trigger_px, 85);
  await db.q("UPDATE trade_accounts SET status='breached' WHERE id=$1", [A]);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { sl: 86 }), /./);
  await db.q("UPDATE trade_accounts SET status='active' WHERE id=$1", [A]);
  F.set('BTC-PERP', { halted: true, haltWhy: 'test' });
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { tp: 125 }), /paused because its price feed is not live/);
  const rm = await E.setPositionTpSl(A, 'BTC-PERP', { tp: null }); assert.equal(rm.tp, null);
  prices();
});

T2('modifyOrder: a resting limit keeps its id; crossing, too small, below filled, no margin and finished orders are refused', async () => {
  prices(); const A = await practice();
  const o = (await E.placeOrder(A, limit({ market: 'BTC-PERP', side: 'buy', sz: 1, px: 95, tp: 105, sl: 90 }))).order;
  const m1 = await E.modifyOrder(A, String(o.id), { px: 96 }); assert.equal(m1.order.id, o.id); assert.equal(+m1.order.px, 96); assert.equal(m1.order.status, 'open');
  const m2 = await E.modifyOrder(A, String(o.id), { sz: 2 }); assert.equal(+m2.order.sz, 2); assert.equal(+m2.order.px, 96);
  near((await E.state(A)).sum.reserved, 2 * 96 / 10);
  await rejects(E.modifyOrder(A, o.id, { price: 100.2 }), /would fill at once \(the best ask is 100\.1\)/);
  await rejects(E.modifyOrder(A, o.id, { price: 89 }), /^Stop loss must be below the entry price for a long\.$/);
  await rejects(E.modifyOrder(A, o.id, { size: 0.05 }), /smallest order is \$10/);
  await rejects(E.modifyOrder(A, o.id, { size: 5000 }), /Not enough margin/);
  await rejects(E.modifyOrder(A, o.id, { trigger: 99 }), /no trigger price/);
  await rejects(E.modifyOrder(A, o.id, {}), /new price or size/);
  // its waiting TP: checked against the entry's price
  const tp = await db.one("SELECT id FROM trade_orders WHERE parent_id=$1 AND type='tp'", [o.id]);
  await rejects(E.modifyOrder(A, tp.id, { trigger: 95 }), /^Take profit must be above the entry price for a long\.$/);
  assert.equal(+(await E.modifyOrder(A, String(tp.id), { trigger: 108 })).order.trig, 108);
  await rejects(E.modifyOrder(A, tp.id, { price: 108 }), /Only the trigger price/);
  // size below what filled is refused; equal ends the order as filled
  await db.q('UPDATE trade_orders SET filled_sz=0.5 WHERE id=$1', [o.id]);
  await rejects(E.modifyOrder(A, o.id, { size: 0.4 }), /less than the 0\.5 already filled/);
  const m3 = await E.modifyOrder(A, o.id, { size: 0.5 }); assert.equal(m3.order.status, 'filled');
  await rejects(E.modifyOrder(A, o.id, { price: 94 }), /already filled/);
  await rejects(E.modifyOrder(A, 999999999999, { price: 94 }), /not found/);
  const other = await practice(); const o2 = (await E.placeOrder(other, limit({ market: 'BTC-PERP', side: 'buy', sz: 1, px: 95 }))).order;
  await rejects(E.modifyOrder(A, o2.id, { price: 94 }), /not found/);
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action='trade.order.modify' AND target=$1", ['T' + A])).n, 4);
});

T2('modifyOrder: a reduce-only limit stays reduce-only and at most the position; a position TP is moved against the mark; paused accounts', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  const ro = (await E.placeOrder(A, limit({ market: 'BTC-PERP', side: 'sell', sz: 0.5, px: 110, reduceOnly: true }))).order;
  const m = await E.modifyOrder(A, ro.id, { size: 3, price: 112 }); assert.equal(m.order.reduceOnly, true); assert.equal(+m.order.sz, 1, 'capped at the position'); assert.equal(+m.order.px, 112);
  await rejects(E.modifyOrder(A, ro.id, { price: 99.8 }), /would fill at once/);
  const s = await E.setPositionTpSl(A, 'BTC-PERP', { sl: 90 });
  await rejects(E.modifyOrder(A, s.sl.id, { trigger: 100.5 }), /below the mark price for a long/);
  assert.equal(+(await E.modifyOrder(A, s.sl.id, { trigger: 92 })).order.trig, 92);
  const lim = (await E.placeOrder(A, limit({ market: 'BTC-PERP', side: 'buy', sz: 1, px: 90 }))).order;
  await db.q("UPDATE trade_accounts SET status='paused' WHERE id=$1", [A]);
  await rejects(E.modifyOrder(A, lim.id, { price: 91 }), /./);
  assert.equal(+(await E.modifyOrder(A, ro.id, { price: 113 })).order.px, 113, 'paused: a reduce-only order can still be changed');
  assert.equal(+(await E.modifyOrder(A, s.sl.id, { trigger: 93 })).order.trig, 93);
  await db.q("UPDATE trade_accounts SET status='active' WHERE id=$1", [A]);
});

T2('equityHistory: [[ms, equity, balance]] from fills and funding, ends at the live equity, capped and windowed', async () => {
  prices(); const A = await practice(); const t0 = Date.now();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  prices(105); await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 0.5 }));
  await db.q("INSERT INTO trade_funding(acct_id,epoch,market,hour,rate,oracle_px,sz,amount) SELECT id, epoch, 'BTC-PERP', date_trunc('hour', now()), 0.0001, 105, 0.5, -0.25 FROM trade_accounts WHERE id=$1", [A]);
  await db.q("UPDATE trade_accounts SET balance=balance-0.25 WHERE id=$1", [A]);
  const st = await E.state(A); const h = await E.equityHistory(A);
  assert.ok(h.length >= 4 && h.length <= 2000, 'start, two fills, funding, now'); assert.deepEqual(h[0].slice(1), [10000, 10000]);
  for (let i = 1; i < h.length; i++) assert.ok(h[i][0] >= h[i - 1][0], 'oldest first');
  const last = h[h.length - 1]; near(last[1], Math.round(st.sum.equity * 100) / 100, 0.011); near(last[2], Math.round(st.sum.balance * 100) / 100, 0.011);
  const fills = await db.all('SELECT * FROM trade_fills WHERE acct_id=$1 ORDER BY id', [A]);
  const p1 = h.find((p) => p[2] === Math.round(+fills[0].balance_after * 100) / 100); assert.ok(p1, 'a point at the first fill');
  near(p1[1], Math.round((+fills[0].balance_after + 1 * (+fills[0].mark_px - +fills[0].px)) * 100) / 100, 0.011);
  const w = await E.equityHistory(A, { from: Date.now() - 1, to: Date.now() + 5000 }); assert.ok(w.length >= 1 && w.length <= 2); assert.ok(w[0][0] >= Date.now() - 2000);
  const big = await E.equityHistory(A, { from: t0 - 3600e3, step: 3600e3 }); assert.ok(big.length <= 2, 'one point per hour bucket');
  assert.deepEqual(await E.equityHistory(999999999999), []);
  prices();
});

T2('state(): Practice dayStartEquity, tradingDays, rules null, per-position maintenance rate, minNotional', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  const st = await E.state(A);
  assert.equal(st.minNotional, 10); assert.equal(st.acct.rules, null); assert.equal(st.acct.tradingDays, 1); assert.equal(st.acct.minDays, null);
  assert.equal(st.acct.dayStartEquity, 10000, 'balance at 00:00 UTC (the fee today is taken back off)');
  const p = st.sum.positions[0]; near(p.mmr, 1 / 40); near(p.maint, p.notional / 40);
});

T2('state(): prop rules shape (daily loss, max loss static / trailing with the stored floor, profit target, null daily loss)', async () => {
  prices(); const A = await prop('eval');
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  const st = await E.state(A); const r = st.acct.rules;
  assert.equal(r.dailyLoss.limit, 300); assert.equal(r.dailyLoss.action, 'breach'); assert.equal(r.dailyLoss.floor, st.acct.lines.daily); assert.equal(r.dailyLoss.left, st.acct.left.daily);
  assert.equal(r.dailyLoss.resetsAt, R.utcMidnight(new Date(), 1).getTime()); assert.equal(r.dailyLoss.base, st.acct.dayStartEquity);
  assert.equal(r.maxLoss.type, 'static'); assert.equal(r.maxLoss.limit, 400); assert.equal(r.maxLoss.floor, 9600); near(r.maxLoss.used, Math.max(0, 400 - st.acct.left.max), 0.011);
  assert.equal(r.profitTarget.target, 1000); assert.equal(r.profitTarget.line, 11000); assert.equal(r.profitTarget.progress, 0);
  assert.equal(st.acct.tradingDays, 1); assert.equal(st.acct.minDays, null);
  const B = await prop('funded', { ddType: R.TRAIL, maxLossType: R.TRAIL, lockAt: 0, trail: { high: 10000, lock: 10000, locked: null }, dll: null, target: null });
  await db.q("UPDATE trade_accounts SET rules = jsonb_set(jsonb_set(rules, '{lines,max}', '9800'), '{trail,high}', '10200') WHERE id=$1", [B]);
  const sb = (await E.state(B)).acct.rules;
  assert.equal(sb.dailyLoss, null); assert.equal(sb.maxLoss.type, 'trailing'); assert.equal(sb.maxLoss.floor, 9800, 'the stored (trailed) line'); assert.equal(sb.maxLoss.high, 10200); assert.equal(sb.profitTarget, null);
  assert.equal((await E.state(B)).acct.tradingDays, 0);
});
