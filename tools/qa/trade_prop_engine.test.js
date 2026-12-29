#!/usr/bin/env node
// Tests for SkyX prop accounts (server/trade/engine.js, policy.js; docs/plans/perps-conversion.md "Rule engine contract"):
// opening, trading under the rules (leverage classes, open-interest cap), breaches at the exact daily and max loss lines, pass only
// when flat, paused accounts, the status check under the row lock, stale prices, the UTC day roll, idempotent adjustments, staff
// changes and the trade_events outbox with its audit rows.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_prop_engine.test.js
//
// Runs on a local fs or fs_<lane> database with a fake price feed (nothing reaches Hyperliquid or any outside service). It makes its
// own users, FundedSky accounts and trade accounts and removes them, with their audit rows, at the end. Without a local database
// only the pure tests run.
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
const POL = require('../../server/trade/policy');
const R = require('../../server/rules');
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- pure: policy ----------
const LEV = { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 };
function rulesOf(o = {}) {
  const S = Object.assign({ v: 1, mode: 'perps', kind: 'eval', start: 10000, target: 1000, dll: 300, maxLoss: 400, ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: Object.assign({}, LEV), top10: R.PERPS_TOP10.slice(), oiPct: 1 }, o);
  S.lines = { max: S.maxLoss ? S.start - S.maxLoss : null, target: S.kind === 'eval' && S.target ? S.start + S.target : null };
  return S;
}
const INSTR = {
  BTC: { id: 'BTC-PERP', sym: 'BTC', cat: 'crypto', maxLev: 20, hlMaxLev: 40, label: 'BTC-USD' },
  SOL: { id: 'SOL-PERP', sym: 'SOL', cat: 'crypto', maxLev: 20, hlMaxLev: 20, label: 'SOL-USD' },
  PEPE: { id: 'KPEPE-PERP', sym: 'kPEPE', cat: 'crypto', maxLev: 10, hlMaxLev: 10, label: 'kPEPE-USD' },
  EUR: { id: 'XYZ-EUR-PERP', sym: 'EUR', cat: 'fx', dex: 'xyz', maxLev: 20, hlMaxLev: 20, label: 'EUR-USD' },
  NVDA: { id: 'XYZ-NVDA-PERP', sym: 'NVDA', cat: 'stocks', dex: 'xyz', maxLev: 10, hlMaxLev: 10, label: 'NVDA-USD' }
};
test('policy: oiPct in the plan is a percent, the kv trade.markets override is a fraction', () => {
  assert.equal(POL.oiFrac({ oiPct: 1 }, 'BTC-PERP', {}), 0.01);
  assert.equal(POL.oiFrac({ oiPct: 0.5 }, 'BTC-PERP', null), 0.005);
  assert.equal(POL.oiFrac({ oiPct: 1 }, 'BTC-PERP', { 'BTC-PERP': { oiPct: 0.02 } }), 0.02, 'override is already a fraction');
  assert.equal(POL.oiFrac({ oiPct: 1 }, 'BTC-PERP', { 'BTC-PERP': { oi: 0.03 } }), 0.03);
  assert.equal(POL.oiFrac({ oiPct: 1 }, 'ETH-PERP', { 'BTC-PERP': { oiPct: 0.02 } }), 0.01, 'another market\'s override does not apply');
  assert.equal(POL.oiFrac({ oiPct: 1 }, 'BTC-PERP', { 'BTC-PERP': { oiPct: 2 } }), 0.01, 'an override above 1 (100%) is not a fraction: ignored');
  assert.equal(POL.oiFrac({}, 'BTC-PERP', {}), null);
});
test('policy: practice unchanged; prop accounts trade with class leverage caps; forex and unknown markets are refused', () => {
  assert.equal(POL.forAccount({ kind: 'practice' }), POL.PRACTICE); assert.equal(POL.PRACTICE.maxLev(INSTR.BTC), null); POL.PRACTICE.preOrder();
  const P = POL.forAccount({ kind: 'eval', rules: rulesOf() });
  assert.equal(P.resettable, false); assert.equal(P.maxLev(INSTR.BTC), 10); assert.equal(P.maxLev(INSTR.SOL), 5); assert.equal(P.maxLev(INSTR.PEPE), 3); assert.equal(P.maxLev(INSTR.NVDA), 4); assert.equal(P.maxLev(INSTR.EUR), 0);
  const ctx = (ins, o) => Object.assign({ ins, quote: { oi: 1e9, mark: 1 }, posSz: 0, sz: 1, dirn: 1, markets: {} }, o);
  const err = (fn) => { try { fn(); return null; } catch (e) { return e; } };
  assert.equal(err(() => P.preOrder({}, { market: 'BTC-PERP' }, ctx(INSTR.BTC))), null);
  const fx = err(() => P.preOrder({}, { market: 'XYZ-EUR-PERP' }, ctx(INSTR.EUR))); assert.equal(fx.status, 403); assert.match(fx.message, /EUR-USD cannot be traded on this account/);
  const unk = { id: 'XYZ-FOO-PERP', sym: 'FOO', dex: 'xyz', maxLev: 10, label: 'FOO-USD' }; assert.equal(P.maxLev(unk), 0); assert.equal(err(() => P.preOrder({}, { market: unk.id }, ctx(unk))).status, 403);
  // a forex position left from older rules can still be made smaller
  assert.equal(err(() => P.preOrder({}, { market: 'XYZ-EUR-PERP' }, ctx(INSTR.EUR, { posSz: 5, sz: 2, dirn: -1 }))), null);
  // ...but not flipped to the other side
  assert.equal(err(() => P.preOrder({}, { market: 'XYZ-EUR-PERP' }, ctx(INSTR.EUR, { posSz: 5, sz: 7, dirn: -1 }))).status, 403);
  // other kinds (unknown) never trade; eval/funded/comp no longer say "cannot trade yet"
  assert.equal(err(() => POL.forAccount({ kind: 'mystery' }).preOrder({}, {}, {})).status, 403);
  for (const k of ['funded', 'comp']) assert.equal(err(() => POL.forAccount({ kind: k, rules: rulesOf({ kind: k }) }).preOrder({}, { market: 'BTC-PERP' }, ctx(INSTR.BTC))), null, k);
  // no perps rules: new exposure refused (fail closed)
  assert.equal(err(() => POL.forAccount({ kind: 'eval', rules: {} }).preOrder({}, { market: 'BTC-PERP' }, ctx(INSTR.BTC))).status, 403);
});

// ---------- the engine on the database ----------
class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  setBook(id, bids, asks) { this.B.set(id, { bids, asks, t: Date.now() }); const q = this.Q.get(id) || {}; this.set(id, { bid: bids[0][0], ask: asks[0][0], mid: q.mid || (bids[0][0] + asks[0][0]) / 2 }); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, E, EF, F; const MK = {}; const USERS = []; const FSIDS = []; const TIDS = [];
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000 };
const CFGF = Object.assign({}, CFG0, { takerBps: 5, makerBps: 2 });
// a price: mark, mid, oracle and a deep one-level book at exactly that price (so fills land on it)
function px(m, p, extra) { F.set(m, Object.assign({ mid: p, mark: p, oracle: p, halted: false, haltWhy: '' }, extra || {})); F.setBook(m, [[p, 1e7]], [[p, 1e7]]); F.set(m, { mid: p }); }
function prices() { px('BTC-PERP', 100, { oi: 1e7, funding: 0 }); px('ETH-PERP', 50, { oi: 1000 }); px('SOL-PERP', 20, { oi: 1e7 }); px('XYZ-EUR-PERP', 1.1, { oi: 1e9 }); }
const cid = () => 'pe' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
async function mkUser() { const tag = crypto.randomBytes(5).toString('hex'); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Prop Test','trader') RETURNING id", ['T-PE' + tag, 'prop-eng-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
// a prop trade account (and its FundedSky account row) opened through openProp in its own transaction
async function prop(o = {}) {
  const uid = await mkUser(); const fsId = 'QA-PE-' + crypto.randomBytes(5).toString('hex').toUpperCase(); FSIDS.push(fsId);
  const kind = o.kind || 'eval'; const start = o.start || 10000;
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',$3,$4,'active',$5,$5,$5,$5)", [fsId, uid, start, kind === 'eval' ? 'evaluation' : 'funded', start]);
  const a = await db.tx((t) => (o.engine || E).openProp(t, { fsAccount: fsId, userId: uid, kind, start, rules: rulesOf(Object.assign({ kind, start }, o.rules || {})) }));
  TIDS.push(a.id); return { id: a.id, fsId, uid, row: a };
}
const acct = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
const events = (id) => db.all('SELECT * FROM trade_events WHERE acct_id=$1 ORDER BY id', [id]);
const T2 = DB_OK ? test : test.skip;

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new FakeFeed();
  F.add('BTC-PERP', { sym: 'BTC', szDec: 3, hlMaxLev: 40, maxLev: 20 }); F.add('ETH-PERP', { sym: 'ETH', szDec: 2, hlMaxLev: 25, maxLev: 20 });
  F.add('SOL-PERP', { sym: 'SOL', szDec: 2, hlMaxLev: 20, maxLev: 20 }); F.add('XYZ-EUR-PERP', { sym: 'EUR', cat: 'fx', dex: 'xyz', szDec: 1, hlMaxLev: 20, maxLev: 20, label: 'EUR-USD' });
  prices();
  // scope: funding, day rolls and start only ever touch this test's own trade accounts (never the seeded ones in a shared database)
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: MK, scope: async () => TIDS, audit: async () => {} });
  EF = ENG.create({ db, feed: F, cfg: CFGF, markets: MK, scope: async () => TIDS, audit: async () => {} });
});
test.after(async () => {
  if (!DB_OK) return;
  await db.q("DELETE FROM audit WHERE target = ANY($1)", [TIDS.map((i) => 'T' + i)]);
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});

T2('open: one trade account per FundedSky account, with its day row, an opened event and its audit row; a repeat is a no-op', async () => {
  const A = await prop(); const a = await acct(A.id);
  assert.equal(a.kind, 'eval'); assert.equal(a.status, 'active'); assert.equal(+a.balance, 10000); assert.equal(+a.day_start_equity, 10000); assert.equal(+a.high_water, 10000);
  assert.equal(new Date(a.day_start_at).getTime(), R.utcMidnight().getTime()); assert.equal(A.row.created, true);
  const d = await db.one('SELECT * FROM trade_days WHERE acct_id=$1', [A.id]); assert.equal(R.dayOf(d.day), R.utcDay()); assert.equal(+d.start_equity, 10000);
  const ev = await events(A.id); assert.deepEqual(ev.map((e) => [e.kind, e.key]), [['opened', 'opened:' + A.fsId]]); assert.equal(ev[0].fs_account, A.fsId); assert.equal(ev[0].data.start, 10000);
  const au = await db.all("SELECT * FROM audit WHERE target=$1 AND action='trade.opened'", ['T' + A.id]); assert.equal(au.length, 1); assert.equal(au[0].meta.key, 'opened:' + A.fsId);
  // a retried purchase: the same row, nothing new
  const again = await db.tx((t) => E.openProp(t, { fsAccount: A.fsId, userId: A.uid, kind: 'eval', start: 10000, rules: rulesOf() }));
  assert.equal(again.id, A.id); assert.equal(again.created, false); assert.equal((await events(A.id)).length, 1);
  // someone else's FundedSky account id, futures rules and bad kinds are refused
  const other = await mkUser();
  await assert.rejects(db.tx((t) => E.openProp(t, { fsAccount: A.fsId, userId: other, kind: 'eval', start: 10000, rules: rulesOf() })), /another trader/);
  await assert.rejects(db.tx((t) => E.openProp(t, { fsAccount: 'QA-PE-NOPE', userId: other, kind: 'eval', start: 10000, rules: { maxLoss: 400 } })), /perps rules snapshot/);
  await assert.rejects(db.tx((t) => E.openProp(t, { fsAccount: 'QA-PE-NOPE', userId: other, kind: 'practice', start: 10000, rules: rulesOf() })), /eval, funded or comp/);
  assert.equal((await E.byFs(A.fsId)).id, A.id); assert.equal(await E.byFs('QA-PE-NONE'), null);
  // state keeps acct.id/kind/status and adds the prop fields
  const st = await E.state(A.id); assert.equal(st.acct.id, A.id); assert.equal(st.acct.kind, 'eval'); assert.equal(st.acct.status, 'active'); assert.equal(st.acct.dayStartEquity, 10000); assert.equal(st.acct.fsAccount, A.fsId);
  assert.deepEqual(st.acct.lines, { max: 9600, daily: 9700, target: 11000 });
});

T2('fills: prop accounts trade; leverage capped by class; forex refused; day totals add up', async () => {
  prices(); const A = await prop({ engine: EF });
  const seen = []; const on = (id) => seen.push(id); EF.on('acct', on);
  const r = await EF.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); assert.equal(r.order.status, 'filled'); assert.equal(r.order.lev, 10, 'default 10x is within the BTC/ETH class');
  EF.removeListener('acct', on); assert.ok(seen.includes(A.id), 'acct event carries the id');
  await assert.rejects(EF.setLeverage(A.id, 'BTC-PERP', 11), /1× to 10× on this account/); await EF.setLeverage(A.id, 'BTC-PERP', 10);
  await assert.rejects(EF.setLeverage(A.id, 'SOL-PERP', 6), /1× to 5× on this account/);
  const s = await EF.placeOrder(A.id, mkt({ market: 'SOL-PERP', side: 'buy', sz: 5 })); assert.equal(s.order.lev, 5, 'top-10 coin: the default is capped at 5x');
  const fx = await EF.placeOrder(A.id, mkt({ market: 'XYZ-EUR-PERP', side: 'buy', sz: 100 })).catch((e) => e); assert.ok([403, 409].includes(fx.status), 'refused: not offered (409) or class not allowed (403)'); assert.match(fx.message, /cannot be traded on this account|no longer offered/);
  await assert.rejects(EF.setLeverage(A.id, 'XYZ-EUR-PERP', 1), /cannot be traded on this account/);
  px('BTC-PERP', 102, { oi: 1e7 }); await EF.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 10 }));
  const d = await db.one('SELECT * FROM trade_days WHERE acct_id=$1 AND day=$2', [A.id, R.utcDay()]);
  const fees = (10 * 100 + 5 * 20 + 10 * 102) * 5 / 1e4;
  assert.equal(d.trades, 3); near(+d.realized, 20); near(+d.fees, fees); near(+d.volume, 1000 + 100 + 1020); near(+d.start_equity, 10000);
  assert.equal((await acct(A.id)).status, 'active');
});

T2('open-interest cap: plan 1% of the market\'s open interest; a kv fraction overrides it; reducing is always allowed', async () => {
  prices(); const A = await prop();
  // ETH open interest 1,000 coins: 1% = 10 ETH
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 10.5 })), /at most 10 .*1% of its open interest/);
  assert.equal((await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 10 }))).order.status, 'filled');
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 0.5 })), /open interest/, 'adding to the position counts the whole position');
  assert.equal((await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'sell', sz: 4, reduceOnly: true }))).order.status, 'filled');
  MK['ETH-PERP'] = { oiPct: 0.02 };
  try {
    assert.equal((await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 14 }))).order.status, 'filled', '20 ETH allowed at 2%');
    await assert.rejects(E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 0.5 })), /at most 20 .*2% of its open interest/);
  } finally { delete MK['ETH-PERP']; }
  // no open interest known: new exposure waits, closing still works
  F.set('ETH-PERP', { oi: 0 });
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 1 })), /Open interest for ETH-USD is not available/);
  assert.equal((await E.closePosition(A.id, 'ETH-PERP', cid())).order.status, 'filled');
});

T2('breach: max loss at the exact line (touching breaks it), closes everything at the mark, cancels orders, status breached', async () => {
  prices(); const A = await prop({ rules: { dll: null } });
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  const lim = await E.placeOrder(A.id, { cid: cid(), market: 'SOL-PERP', side: 'buy', type: 'limit', sz: 1, px: 10 });
  px('BTC-PERP', 96.01, { oi: 1e7 }); await E.processMarket('BTC-PERP'); assert.equal((await acct(A.id)).status, 'active', 'a dollar above the line');
  assert.equal(await E.checkLiq(A.id), false);
  px('BTC-PERP', 96, { oi: 1e7 }); await E.processMarket('BTC-PERP');
  const a = await acct(A.id); assert.equal(a.status, 'breached'); assert.ok(a.breached_at); assert.match(a.closed_reason, /^Max loss: equity fell to \$9,600, reaching the max loss line of \$9,600/);
  near(+a.balance, 9600); assert.equal((await db.all('SELECT 1 FROM trade_positions WHERE acct_id=$1', [A.id])).length, 0);
  const f = await db.one("SELECT * FROM trade_fills WHERE acct_id=$1 AND kind='breach'", [A.id]); near(+f.px, 96); assert.equal(f.side, 'sell');
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [lim.order.id])).status, 'cancelled');
  const ev = (await events(A.id)).filter((e) => e.kind === 'breached'); assert.equal(ev.length, 1); assert.equal(ev[0].data.rule, 'maxLoss'); assert.equal(ev[0].data.line, 9600);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE target=$1 AND action='trade.breached'", ['T' + A.id]));
  assert.notEqual(a.status, 'liquidated'); assert.equal(a.liquidated_at, null);
  // no more orders (the engine's own check), cancel still answers
  const o = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })).catch((e) => e); assert.equal(o.status, 409); assert.match(o.message, /broke a rule/);
  await E.cancelAll(A.id);
  // checking again changes nothing (no second event)
  await E.enforce(A.id); assert.equal((await events(A.id)).filter((e) => e.kind === 'breached').length, 1);
});

T2('breach: daily loss at the exact line from the day\'s starting equity; a dollar above is fine', async () => {
  prices(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  px('BTC-PERP', 97.01, { oi: 1e7 }); await E.processMarket('BTC-PERP'); assert.equal((await acct(A.id)).status, 'active');
  px('BTC-PERP', 97, { oi: 1e7 }); await E.processMarket('BTC-PERP');
  const a = await acct(A.id); assert.equal(a.status, 'breached'); assert.match(a.closed_reason, /^Daily loss limit: equity fell to \$9,700, reaching today's line of \$9,700/);
  assert.equal((await events(A.id)).find((e) => e.kind === 'breached').data.rule, 'dll');
  // the line moves with day_start_equity: from 10,200 it is 9,900
  prices(); const B = await prop(); await db.q('UPDATE trade_accounts SET day_start_equity=10200 WHERE id=$1', [B.id]);
  await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  px('BTC-PERP', 99.01, { oi: 1e7 }); await E.processMarket('BTC-PERP'); assert.equal((await acct(B.id)).status, 'active');
  px('BTC-PERP', 99, { oi: 1e7 }); await E.processMarket('BTC-PERP'); assert.equal((await acct(B.id)).status, 'breached');
});

T2('breach after a fill and after funding', async () => {
  // a fill whose fee takes equity onto the line
  prices(); const A = await prop({ engine: EF, rules: { dll: 5, maxLoss: 400 } });
  await EF.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  const a = await acct(A.id); assert.equal(a.status, 'breached', 'the $5 fee touched a $5 daily line'); assert.match(a.closed_reason, /Daily loss limit/);
  // funding that pushes equity under the daily line
  prices(); const B = await prop();
  await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  const hour = Math.floor(Date.now() / 3600e3) * 3600e3; await db.q('UPDATE trade_positions SET opened_at=$2 WHERE acct_id=$1', [B.id, new Date(hour - 60000)]);
  px('BTC-PERP', 97.01, { oi: 1e7, funding: 0.0002 }); await E.fundingRun(hour);
  const b = await acct(B.id); assert.equal(b.status, 'breached'); near(+b.balance, 10000 - 299 - 100 * 97.01 * 0.0002, 1e-4);
  const d = await db.one('SELECT funding FROM trade_days WHERE acct_id=$1 AND day=$2', [B.id, R.utcDay()]); near(+d.funding, -1.9402);
  px('BTC-PERP', 100, { oi: 1e7, funding: 0 });
});

T2('pass: only when flat and at or above the target', async () => {
  prices(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  const lim = await E.placeOrder(A.id, { cid: cid(), market: 'SOL-PERP', side: 'buy', type: 'limit', sz: 1, px: 10 });
  px('BTC-PERP', 111, { oi: 1e7 }); await E.processMarket('BTC-PERP'); const r = await E.enforce(A.id);
  assert.equal(r.status, 'active', 'above the target but still open'); assert.equal(r.pass, undefined); assert.equal(r.check.left.target, 0);
  await E.closePosition(A.id, 'BTC-PERP', cid());
  const a = await acct(A.id); assert.equal(a.status, 'passed'); assert.ok(a.passed_at); near(+a.balance, 11100);
  assert.equal((await db.one('SELECT status, reason FROM trade_orders WHERE id=$1', [lim.order.id])).status, 'cancelled');
  const ev = (await events(A.id)).filter((e) => e.kind === 'passed'); assert.equal(ev.length, 1); assert.equal(ev[0].data.target, 11000);
  const o = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })).catch((e) => e); assert.equal(o.status, 409); assert.match(o.message, /passed/);
  // flat but short of the target: nothing; funded accounts never pass
  prices(); const B = await prop(); await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 })); px('BTC-PERP', 109.99, { oi: 1e7 }); await E.closePosition(B.id, 'BTC-PERP', cid());
  assert.equal((await acct(B.id)).status, 'active');
  prices(); const C = await prop({ kind: 'funded' }); await E.placeOrder(C.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 })); px('BTC-PERP', 120, { oi: 1e7 }); await E.closePosition(C.id, 'BTC-PERP', cid());
  assert.equal((await acct(C.id)).status, 'active');
});

T2('paused: new exposure refused, reduce-only, close and TP/SL go through; adding orders are cancelled; unpause', async () => {
  prices(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 20, sl: 97 }));
  const lim = await E.placeOrder(A.id, { cid: cid(), market: 'SOL-PERP', side: 'buy', type: 'limit', sz: 1, px: 10 });
  const p = await E.pause(A.id, { reason: 'Payment dispute under review', actor: USERS[0] }); assert.equal(p.status, 'paused'); assert.equal(p.cancelled, 1);
  const a = await acct(A.id); assert.equal(a.status, 'paused'); assert.equal(a.closed_reason, 'Payment dispute under review'); assert.ok(a.paused_at);
  assert.equal((await db.one('SELECT status, reason FROM trade_orders WHERE id=$1', [lim.order.id])).reason, 'Account paused');
  assert.equal((await db.one("SELECT status FROM trade_orders WHERE acct_id=$1 AND type='sl'", [A.id])).status, 'open', 'stop loss stays');
  const n = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })).catch((e) => e); assert.equal(n.status, 409); assert.match(n.message, /paused \(Payment dispute under review\)/);
  const nl = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1 })).catch((e) => e); assert.equal(nl.status, 409, 'an order that is not reduce-only is refused even if it would reduce');
  await assert.rejects(E.setLeverage(A.id, 'BTC-PERP', 2), /paused/);
  assert.equal((await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 5, reduceOnly: true }))).order.status, 'filled');
  assert.equal((await E.closePosition(A.id, 'BTC-PERP', cid())).order.status, 'filled');
  assert.equal((await E.pause(A.id)).already, true);
  // a stop loss fires while paused
  await E.unpause(A.id, { reason: 'Resolved' }); assert.equal((await acct(A.id)).status, 'active');
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10, sl: 99 })); await E.pause(A.id, { reason: 'Review' });
  px('BTC-PERP', 98.5, { oi: 1e7 }); await E.processMarket('BTC-PERP');
  assert.equal((await db.all('SELECT 1 FROM trade_positions WHERE acct_id=$1', [A.id])).length, 0, 'TP/SL still close a paused account');
  // a paused account is still checked for breaches
  prices(); await E.unpause(A.id); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 })); await E.pause(A.id, { reason: 'Review' });
  px('BTC-PERP', 96.9, { oi: 1e7 }); await E.processMarket('BTC-PERP'); assert.equal((await acct(A.id)).status, 'breached');
  const kinds = (await events(A.id)).map((e) => e.kind); assert.deepEqual(kinds.filter((k) => /paused/.test(k)), ['paused', 'unpaused', 'paused', 'unpaused', 'paused']);
  await assert.rejects(E.unpause(A.id), /Only a paused account/);
});

T2('status is checked again under the row lock: a change committed while an order waits for the lock wins', async () => {
  prices(); const A = await prop(); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 2 }));
  const hold = async (status, order) => db.tx(async (t) => {
    await t.one('SELECT id FROM trade_accounts WHERE id=$1 FOR UPDATE', [A.id]);
    const pending = E.placeOrder(A.id, order).then((r) => ({ r }), (e) => ({ e }));
    await sleep(150); await t.q('UPDATE trade_accounts SET status=$2, closed_reason=$3 WHERE id=$1', [A.id, status, status === 'paused' ? 'Review' : 'Max loss']);
    return { pending }; // wrapped: the commit must not wait for the order (it waits for this lock)
  }).then((h) => h.pending);
  let out = await hold('paused', mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  assert.ok(out.e, 'refused'); assert.equal(out.e.status, 409); assert.match(out.e.message, /paused/);
  out = await hold('paused', mkt({ market: 'BTC-PERP', side: 'sell', sz: 1, reduceOnly: true })); assert.ok(out.r, out.e && out.e.message); assert.equal(out.r.order.status, 'filled');
  out = await hold('breached', mkt({ market: 'BTC-PERP', side: 'sell', sz: 1, reduceOnly: true })); assert.equal(out.e.status, 409); assert.match(out.e.message, /broke a rule/);
  assert.equal((await db.all('SELECT 1 FROM trade_orders WHERE acct_id=$1', [A.id])).length, 2, 'nothing written for the refused orders');
});

T2('stale prices postpone the check and the day roll; nothing is decided on them', async () => {
  prices(); const A = await prop();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  px('BTC-PERP', 90, { oi: 1e7, halted: true, haltWhy: 'stale' });
  await E.processMarket('BTC-PERP'); assert.equal(await E.checkLiq(A.id), false);
  let r = await E.enforce(A.id); assert.equal(r.stale, true); assert.equal((await acct(A.id)).status, 'active');
  const y = R.utcMidnight(new Date(), -1); await db.q('UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1', [A.id, y]);
  const out = await E.rollDue(new Date(), { ids: [A.id] }); assert.ok(out.stale >= 1);
  let a = await acct(A.id); assert.equal(new Date(a.day_start_at).getTime(), y.getTime(), 'not rolled'); assert.equal((await events(A.id)).filter((e) => e.kind === 'day_closed').length, 0);
  const st = await E.state(A.id); assert.equal(st.acct.stale, true);
  // prices back (still under the daily line from the old day: rolled first, then judged on the new day's base)
  px('BTC-PERP', 99, { oi: 1e7 });
  r = await E.enforce(A.id); assert.equal(r.roll.rolled, true); a = await acct(A.id); assert.equal(a.status, 'active');
  assert.equal(+a.day_start_equity, 10000, 'balance 10,000 is higher than equity 9,900'); assert.equal(new Date(a.day_start_at).getTime(), R.utcMidnight().getTime());
  const dc = (await events(A.id)).filter((e) => e.kind === 'day_closed'); assert.equal(dc.length, 1); assert.equal(dc[0].key, `day_closed:${A.id}:${R.utcDay(y)}`); assert.equal(dc[0].data.endEquity, 9900);
});

T2('day roll at 00:00 UTC: closes the day row, starts the next at the higher of balance and equity, once', async () => {
  prices(); const A = await prop(); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 }));
  px('BTC-PERP', 110, { oi: 1e7 }); // +100 unrealized: equity 10,100 > balance 10,000
  const today = R.utcMidnight(); const tomorrow = R.utcMidnight(new Date(), 1);
  let r = await E.enforce(A.id, { now: new Date(tomorrow.getTime() - 1) }); assert.equal(r.roll, null, '23:59:59.999 is still today');
  r = await E.enforce(A.id, { now: tomorrow }); assert.equal(r.roll.rolled, true); assert.equal(r.roll.closed, R.utcDay(today)); assert.equal(r.roll.day, R.utcDay(tomorrow));
  const a = await acct(A.id); assert.equal(+a.day_start_equity, 10100); assert.equal(new Date(a.day_start_at).getTime(), tomorrow.getTime());
  const D = await db.all('SELECT * FROM trade_days WHERE acct_id=$1 ORDER BY day', [A.id]); assert.equal(D.length, 2);
  assert.equal(R.dayOf(D[0].day), R.utcDay(today)); assert.equal(+D[0].start_equity, 10000); assert.equal(+D[0].end_equity, 10100); assert.equal(D[0].trades, 1);
  assert.equal(R.dayOf(D[1].day), R.utcDay(tomorrow)); assert.equal(+D[1].start_equity, 10100); assert.equal(D[1].end_equity, null);
  r = await E.enforce(A.id, { now: tomorrow }); assert.equal(r.roll, null);
  const dc = (await events(A.id)).filter((e) => e.kind === 'day_closed'); assert.equal(dc.length, 1); assert.deepEqual(dc[0].data.next, { day: R.utcDay(tomorrow), startEquity: 10100 });
  assert.ok(await db.one("SELECT 1 FROM audit WHERE target=$1 AND action='trade.day_closed'", ['T' + A.id]));
  // the new daily line is 10,100 - 300 = 9,800
  assert.deepEqual((await E.state(A.id)).acct.lines, { max: 9600, daily: 9800, target: 11000 });
  // an account with a loss at the roll keeps the balance as its base; rollDue picks up a day that is over
  prices(); const B = await prop(); await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 95, { oi: 1e7 });
  await db.q('UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1', [B.id, R.utcMidnight(new Date(), -1)]);
  const out = await E.rollDue(new Date(), { ids: [B.id] }); assert.ok(out.rolled >= 1); const b = await acct(B.id); assert.equal(+b.day_start_equity, 10000); assert.equal(new Date(b.day_start_at).getTime(), today.getTime());
  // an order placed after midnight rolls the day first
  prices(); await db.q('UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1', [B.id, R.utcMidnight(new Date(), -1)]);
  await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1, reduceOnly: true })); assert.equal(new Date((await acct(B.id)).day_start_at).getTime(), today.getTime());
});

T2('adjust: once per key, shifts the day when asked, is judged after; withAccount locks trade_accounts then accounts', async () => {
  prices(); const A = await prop({ kind: 'funded', rules: { maxLoss: 400, dll: 300 } });
  const key = `payout:${A.id}:hold`;
  const run = () => E.withAccount(A.id, (t, a, fsRow) => { assert.equal(fsRow.id, A.fsId); return E.adjust(t, a, { amount: -250, key, reason: 'Payout request', shiftDay: true, actor: USERS[0] }); });
  const [r1, r2] = await Promise.all([run(), run()]); const R2 = [r1, r2];
  assert.equal(R2.filter((x) => x.dup).length, 1, 'the same key at once applies once'); assert.equal(R2.find((x) => !x.dup).balance, 9750);
  const r3 = await run(); assert.equal(r3.dup, true);
  let a = await acct(A.id); near(+a.balance, 9750); near(+a.day_start_equity, 9750, 1e-9);
  assert.equal(+(await db.one('SELECT start_equity FROM trade_days WHERE acct_id=$1 AND day=$2', [A.id, R.utcDay()])).start_equity, 9750);
  const ev = (await events(A.id)).filter((e) => e.kind === 'adjusted'); assert.equal(ev.length, 1); assert.equal(ev[0].key, 'adjusted:' + key); assert.equal(ev[0].data.balanceAfter, 9750); assert.equal(ev[0].data.amount, -250);
  const au = await db.all("SELECT * FROM audit WHERE target=$1 AND action='trade.adjusted'", ['T' + A.id]); assert.equal(au.length, 1); assert.equal(au[0].actor_id, USERS[0]);
  // release by a different key; then a staff take that touches the static max loss line breaches
  await E.withFs(A.fsId, (t, a2) => E.adjust(t, a2, { amount: 250, key: `payout:${A.id}:release`, shiftDay: true }));
  near(+(await acct(A.id)).balance, 10000);
  const br = await E.withAccount(A.id, (t, a2) => E.adjust(t, a2, { amount: -400, key: 'qa-take-' + A.id, reason: 'Correction', shiftDay: true }));
  assert.equal(br.breach.rule, 'maxLoss'); a = await acct(A.id); assert.equal(a.status, 'breached'); near(+a.balance, 9600);
  await assert.rejects(E.withAccount(A.id, (t, a2) => E.adjust(t, a2, { amount: 0, key: 'x' })), /other than zero/);
  await assert.rejects(E.withAccount(A.id, (t, a2) => E.adjust(t, a2, { amount: 5 })), /needs a key/);
  // lock order: inside withAccount both rows are held (another connection cannot take either)
  await E.withAccount(A.id, async () => {
    await assert.rejects(db.q('SELECT 1 FROM trade_accounts WHERE id=$1 FOR UPDATE NOWAIT', [A.id]), /could not obtain lock/);
    await assert.rejects(db.q('SELECT 1 FROM accounts WHERE id=$1 FOR UPDATE NOWAIT', [A.fsId]), /could not obtain lock/);
  });
  // practice accounts cannot be adjusted
  const pu = await mkUser(); const pr = await E.ensurePractice(pu); TIDS.push(pr.id);
  await assert.rejects(E.withAccount(pr.id, (t, a2) => E.adjust(t, a2, { amount: 5, key: 'qa-prac-' + pr.id })), /Only evaluation, funded and competition/);
});

T2('staff: setRules is judged at once, reinstate refuses an instant re-breach, close flattens; every outbox row has a unique key and an audit row', async () => {
  prices(); const A = await prop(); const got = []; const on = (e) => { if (e.acctId === A.id) got.push(e.kind); }; E.on('event', on);
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 })); px('BTC-PERP', 98, { oi: 1e7 }); // equity 9,800
  let r = await E.setRules(A.id, rulesOf({ maxLoss: 500, dll: 400 }), { actor: USERS[0], reason: 'Plan correction' }); assert.equal(r.status, 'active');
  await assert.rejects(E.setRules(A.id, { maxLoss: 1 }), /perps rules snapshot/);
  r = await E.setRules(A.id, rulesOf({ maxLoss: 150, dll: 400 }), { reason: 'Tighter' }); assert.equal(r.status, 'breached'); assert.equal(r.breach.rule, 'maxLoss');
  let a = await acct(A.id); near(+a.balance, 9800);
  // equity 9,800 is under the 9,850 max loss line: reinstating as it is would breach again
  await assert.rejects(E.reinstate(A.id, { reason: 'Wrong rules' }), /break a rule again right away/);
  await E.setRules(A.id, rulesOf({ maxLoss: 400, dll: 300 }), { reason: 'Back to plan' });
  const ri = await E.reinstate(A.id, { reason: 'Wrong rules', actor: USERS[0] }); assert.equal(ri.status, 'active'); assert.equal(ri.was, 'breached'); assert.equal(ri.dayStartEquity, 9800);
  a = await acct(A.id); assert.equal(a.status, 'active'); assert.equal(a.closed_reason, null);
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 }));
  const c = await E.close(A.id, { reason: 'Refunded', actor: USERS[0] }); assert.equal(c.status, 'closed'); assert.equal(c.closed.length, 1);
  a = await acct(A.id); assert.equal(a.status, 'closed'); assert.equal(a.closed_reason, 'Refunded'); assert.ok(a.closed_at);
  assert.equal((await db.all('SELECT 1 FROM trade_positions WHERE acct_id=$1', [A.id])).length, 0); assert.ok(await db.one("SELECT 1 FROM trade_fills WHERE acct_id=$1 AND kind='close'", [A.id]));
  assert.equal((await E.close(A.id)).already, true);
  // closing needs live prices for what it holds
  prices(); const B = await prop(); await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); F.set('BTC-PERP', { halted: true });
  await assert.rejects(E.close(B.id, { reason: 'x' }), /no live price/); assert.equal((await acct(B.id)).status, 'active'); prices();
  E.removeListener('event', on);
  const ev = await events(A.id);
  assert.deepEqual(ev.map((e) => e.kind), ['opened', 'rules_changed', 'rules_changed', 'breached', 'rules_changed', 'reinstated', 'closed']);
  assert.deepEqual(got, ['rules_changed', 'rules_changed', 'breached', 'rules_changed', 'reinstated', 'closed'], 'emitted after each commit');
  assert.equal(new Set(ev.map((e) => e.key)).size, ev.length); assert.ok(ev.every((e) => e.key && e.fs_account === A.fsId));
  const au = await db.all("SELECT action, meta FROM audit WHERE target=$1 AND action LIKE 'trade.%' ORDER BY id", ['T' + A.id]);
  for (const e of ev) assert.equal(au.filter((x) => x.meta.key === e.key && x.action === 'trade.' + e.kind).length, 1, e.key);
  assert.equal(ev.find((e) => e.kind === 'rules_changed').data.before.maxLoss, 400);
  // every kind of the contract is written somewhere by these tests
  const kinds = (await db.all('SELECT DISTINCT kind FROM trade_events WHERE acct_id = ANY($1)', [TIDS])).map((x) => x.kind).sort();
  assert.deepEqual(kinds, ['adjusted', 'breached', 'closed', 'day_closed', 'opened', 'passed', 'paused', 'reinstated', 'rules_changed', 'unpaused']);
});

T2('onTx: the bridge hook runs inside every prop change and can veto it; practice changes skip it', async () => {
  prices(); const A = await prop(); const seen = [];
  const off = E.onTx(async (t, a, info) => { seen.push([a.id, a.status, info.events.map((e) => e.kind)]); const r = await t.one('SELECT status FROM trade_accounts WHERE id=$1', [a.id]); assert.equal(r.status, a.status); if (a.__veto) throw new Error('mirror failed'); });
  try {
    await E.pause(A.id, { reason: 'x' }); assert.deepEqual(seen.pop(), [A.id, 'paused', ['paused']]);
    await assert.rejects(E.withAccount(A.id, async (t, a) => { a.__veto = true; await t.q("UPDATE trade_accounts SET closed_reason='changed' WHERE id=$1", [a.id]); }), /mirror failed/);
    assert.equal((await acct(A.id)).closed_reason, 'x', 'the hook\'s failure rolled the change back');
    const pu = await mkUser(); const pr = await E.ensurePractice(pu); TIDS.push(pr.id); const n = seen.length;
    await E.placeOrder(pr.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); assert.equal(seen.length, n);
  } finally { off(); }
  assert.equal((await acct(A.id)).status, 'paused');
});

T2('day base: an account made without one gets it from rollDue quietly (no acct event); a real roll is announced', async () => {
  prices(); const A = await prop(); await db.q('UPDATE trade_accounts SET day_start_at=NULL, day_start_equity=NULL WHERE id=$1', [A.id]);
  const seen = []; const on = (id) => { if (id === A.id) seen.push(id); }; E.on('acct', on);
  try {
    await E.rollDue(new Date(), { ids: [A.id] }); let a = await acct(A.id); assert.equal(+a.day_start_equity, 10000); assert.equal(new Date(a.day_start_at).getTime(), R.utcMidnight().getTime());
    assert.equal(seen.length, 0); assert.equal((await events(A.id)).filter((e) => e.kind === 'day_closed').length, 0);
    await db.q('UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1', [A.id, R.utcMidnight(new Date(), -1)]);
    await E.rollDue(new Date(), { ids: [A.id] }); a = await acct(A.id); assert.equal(seen.length, 1); assert.equal((await events(A.id)).filter((e) => e.kind === 'day_closed').length, 1);
  } finally { E.removeListener('acct', on); }
});

T2('scope: a test engine funds, rolls, starts and breaches only its own accounts; lastTick reports the loop and the day roll', async () => {
  prices(); const EO = ENG.create({ db, feed: F, cfg: CFG0, markets: MK, audit: async () => {} });
  // an account outside the scope (as a seeded account in a shared database is): opened and traded by another engine
  const O = await prop({ engine: EO }); TIDS.splice(TIDS.indexOf(O.id), 1);
  try {
    await EO.placeOrder(O.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 50 }));
    const hour = Math.floor(Date.now() / 3600e3) * 3600e3; await db.q('UPDATE trade_positions SET opened_at=$2 WHERE acct_id=$1', [O.id, new Date(hour - 60000)]);
    await db.q('UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1', [O.id, R.utcMidnight(new Date(), -1)]);
    const t0 = E.lastTick(); px('BTC-PERP', 100, { oi: 1e7, funding: 0.001 });
    await E.fundingRun(hour); assert.equal((await db.all('SELECT 1 FROM trade_funding WHERE acct_id=$1', [O.id])).length, 0, 'not funded');
    const rd = await E.rollDue(); assert.ok(!rd.busy); assert.equal(new Date((await acct(O.id)).day_start_at).getTime(), R.utcMidnight(new Date(), -1).getTime(), 'not rolled');
    const ES = ENG.create({ db, feed: F, cfg: CFG0, markets: MK, scope: async () => TIDS, audit: async () => {} }); await ES.start(); ES.stop();
    const slot = ES._index.get('BTC-PERP'); assert.ok(!slot || !slot.accts.has(O.id), 'not loaded by start');
    // a price that would break it: the scoped engines never look at it
    px('BTC-PERP', 1, { oi: 1e7, funding: 0 }); await E.processMarket('BTC-PERP'); await ES.processMarket('BTC-PERP'); await E.sweep();
    assert.equal((await acct(O.id)).status, 'active');
    const t1 = E.lastTick(); assert.ok(t1.price && t1.roll && t1.at); assert.ok(!t0.at || t1.at >= t0.at); assert.equal(t1.at.getTime(), Math.max(t1.price.getTime(), t1.roll.getTime()));
    assert.equal(ENG.create({ db, feed: F, cfg: CFG0, markets: MK, audit: async () => {} }).lastTick().at, null, 'a new engine has not ticked');
  } finally {
    prices(); await db.q('DELETE FROM audit WHERE target=$1', ['T' + O.id]);
  }
});
