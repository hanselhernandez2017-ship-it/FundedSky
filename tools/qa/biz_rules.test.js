#!/usr/bin/env node
// Readiness-audit rules (owner, Dec 22 2026; lane biz-rules):
//   1. Funded max loss trails the highest CLOSED balance and locks at the starting balance (rules.js trailLines, engine finish()):
//      it rises with each new high, never falls, stops at the start, and a breach happens at the trailing line. Evaluations and
//      accounts sold before keep their static line (purchase snapshot).
//   2. Reward codes and pack cards never take a plan line below its floor price nor the order past maxDiscountPct (core.priceCart).
//   3. Payouts: 7 days between requests on an account, $20,000 per trader per UTC month (core.requestPayout, payquote), and a payout
//      never takes the balance down to the max loss line.
//
//   node --test tools/qa/biz_rules.test.js                                                  (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/biz_rules.test.js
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
const C = require('../../server/catalog');
const LT = require('../../server/lineuptrail');
const ENG = require('../../server/trade/engine');

// ---------- pure: rules ----------
const CAT = JSON.parse(JSON.stringify(C.DEFAULT_CATALOG));
test('catalog: every perps funded block (1-Step and 2-Step) trails and locks; evaluations stay static', () => {
  for (const [pid, by] of Object.entries(CAT.planRules)) for (const [z, o] of Object.entries(by)) {
    if (!o || !o.funded || o.funded.mode !== 'perps') continue;
    assert.equal(o.funded.maxLossType, 'trailing_lock', pid + ' ' + z);
    const f = R.rulesFor(CAT, { plan: pid, size: Number(z), kind: 'funded', payout_count: 0, addons: [] });
    assert.deepEqual([f.ddType, f.maxLossType, f.lockAt], ['trailing_lock', 'trailing_lock', 0], pid + ' ' + z);
    const e = R.rulesFor(CAT, { plan: pid, size: Number(z), kind: 'evaluation', payout_count: 0 });
    assert.equal(e.ddType, 'static', pid + ' ' + z + ' evaluation');
  }
});
test('snapshot: a funded trade snapshot carries the trail; one sold before (no maxLossType) stays static', () => {
  const a = { id: 'FS-T', plan: 'classic', size: 50000, kind: 'funded', start_bal: 50000, rs: R.snapshot(CAT, 'classic', 50000), addons: [] };
  const S = R.snapshotForTrade(CAT, a);
  assert.deepEqual([S.ddType, S.maxLoss, S.lines.max, S.trail.high, S.trail.lock, S.trail.locked], ['trailing_lock', 3000, 47000, 50000, 50000, null]);
  assert.equal(R.mlLabel(S), 'Max Loss (Trailing, locks at starting balance)');
  const old = JSON.parse(JSON.stringify(a.rs)); delete old.o.funded.maxLossType;
  const S0 = R.snapshotForTrade(CAT, Object.assign({}, a, { rs: old }));
  assert.deepEqual([S0.ddType, S0.trail, R.mlLabel(S0)], ['static', undefined, 'Max Loss (Static)']);
  assert.equal(R.trailLines(S0, 60000), null, 'a static snapshot never moves');
  // the evaluation of the same purchase is static; its funded account (fundedOf) trails
  assert.equal(R.snapshotForTrade(CAT, Object.assign({}, a, { kind: 'evaluation' })).ddType, 'static');
  assert.equal(R.fundedOf(CAT, Object.assign({}, a, { kind: 'evaluation' })).ddType, 'trailing_lock');
  // 2-Step: the funded account after Phase 2 trails too, with the 1-Step loss amounts
  const two = { plan: 'classic2', size: 50000, kind: 'funded', start_bal: 50000, rs: R.phase2Snap(R.snapshot(CAT, 'classic2', 50000)), addons: [] };
  const S2 = R.snapshotForTrade(CAT, two); assert.deepEqual([S2.ddType, S2.maxLoss, S2.lines.max], ['trailing_lock', 3000, 47000]);
});
test('trailLines: rises with each new closed high, never falls, locks at the start; the breach is at the trailing line', () => {
  const a = { id: 'FS-T', plan: 'classic', size: 50000, kind: 'funded', start_bal: 50000, rs: R.snapshot(CAT, 'classic', 50000), addons: [] };
  let S = R.snapshotForTrade(CAT, a);
  S = R.trailLines(S, 51000); assert.deepEqual([S.lines.max, S.trail.high, S.trail.locked], [48000, 51000, null]);
  assert.equal(R.trailLines(S, 50500), null, 'a lower balance changes nothing'); assert.equal(R.trailLines(S, 51000), null, 'the same high changes nothing');
  S = R.trailLines(S, 52500.55); assert.equal(S.lines.max, 49500.55);
  // touching the trailing line is a breach, a cent above is not
  assert.equal(R.perpsCheck(S, { equity: 49500.56, dayStartEquity: null }).breach, null);
  const b = R.perpsCheck(S, { equity: 49500.55, dayStartEquity: null }).breach;
  assert.equal(b.rule, 'maxLoss'); assert.match(b.msg, /reaching the trailing max loss line of \$49,500\.55 \(\$3,000 max loss, trailing the highest balance of \$52,500\.55\)/);
  // the lock: a high of start + max loss puts the line at the start, and it stays there
  S = R.trailLines(S, 53000); assert.equal(S.lines.max, 50000); assert.ok(S.trail.locked);
  const lockedAt = S.trail.locked; S = R.trailLines(S, 60000); assert.deepEqual([S.lines.max, S.trail.high, S.trail.locked], [50000, 60000, lockedAt]);
  assert.match(R.perpsCheck(S, { equity: 50000, dayStartEquity: null }).breach.msg, /locked at the starting balance/);
  // perpsLines reads the moved line, so every reader (dashboard, Discord, bridge) shows it
  assert.equal(R.perpsLines(S, 60000).max, 50000);
});
test('keepTrail: a staff rule change keeps the highest balance; a new max loss moves the line from it', () => {
  const a = { id: 'FS-T', plan: 'classic', size: 50000, kind: 'funded', start_bal: 50000, rs: R.snapshot(CAT, 'classic', 50000), addons: [] };
  const S = R.trailLines(R.snapshotForTrade(CAT, a), 51000);
  const fresh = R.snapshotForTrade(CAT, a); const kept = R.keepTrail(S, fresh);
  assert.deepEqual([kept.trail.high, kept.lines.max], [51000, 48000]);
  const wider = Object.assign({}, fresh, { maxLoss: 4000 }); assert.equal(R.keepTrail(S, wider).lines.max, 47000);
  const stat = R.snapshotForTrade(CAT, Object.assign({}, a, { kind: 'evaluation' })); assert.equal(R.keepTrail(S, stat), stat, 'a static new snapshot is used as it is');
});
test('lineuptrail: saved perps funded blocks get the type once; a staff-set type is kept and listed; futures untouched', () => {
  const old = JSON.parse(JSON.stringify(CAT)); for (const by of Object.values(old.planRules)) for (const o of Object.values(by)) if (o && o.funded) delete o.funded.maxLossType;
  old.planRules.wide['5000'].funded.maxLossType = 'static';
  const b = LT.buildCatalog(old);
  assert.ok(b.did.includes('classic:50000') && b.did.includes('classic2:200000')); assert.ok(!b.did.includes('wide:5000'));
  assert.deepEqual(b.notes, [{ what: 'max loss type kept (set by staff)', plan: 'wide', size: 5000, type: 'static' }]);
  assert.equal(b.cat.planRules.classic['50000'].funded.maxLossType, 'trailing_lock'); assert.equal(b.cat.version, (old.version || 1) + 1);
  assert.equal(LT.buildCatalog(b.cat), null, 'a second run changes nothing');
});
test('rule table and words: funded max loss trails, payout gap and monthly limit shown', () => {
  const RT = require('../../server/ruletable'); const t = RT.planTable(CAT, 'classic');
  const rows = Object.fromEntries(t.rows.filter((r) => r.length > 1).map((r, i) => [r[0] + '#' + i, r[1]]));
  const ml = Object.entries(rows).filter(([k]) => k.startsWith('Max Loss Limit')).map(([, v]) => v);
  assert.match(ml[0], /static from your starting balance/); assert.match(ml[1], /trails your highest balance, locks at your starting balance/);
  assert.ok(Object.entries(rows).some(([k, v]) => k.startsWith('Between Payouts') && v === 'At least 7 days apart, and one new profitable day'));
  assert.ok(Object.entries(rows).some(([k, v]) => k.startsWith('Monthly Payout Limit') && v === 'At most $20,000 requested per calendar month (UTC), all accounts'));
  const body = require('../../server/rulespage').body(CAT, { daysBetween: 7, monthCap: 20000 });
  assert.match(body, /Max loss trails until it locks/); assert.match(body, /\$20,000 per trader per calendar month/);
});

// ---------- the engine on the database: trailing line on real fills ----------
class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, core, B, E, F; const USERS = []; const FSIDS = []; const TIDS = []; const ORDERS = []; let kvBack = [];
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e7, bookMaxAge: 3000 };
function px(m, p) { F.Q.set(m, { id: m, mid: p, mark: p, oracle: p, bid: p, ask: p, oi: 1e9, funding: 0, halted: false, haltWhy: '' }); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
const cid = () => 'bz' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,kyc_status,status) VALUES($1,$2,'x','Biz Test','trader',$3,$4,'active') RETURNING id", ['T-BZ' + tag, 'biz-' + tag + '@qa.fundedsky.test', o.verified !== false, o.kyc || 'verified']);
  USERS.push(u.id); return u.id;
}
// a funded trade account opened straight through openProp with the catalog's funded snapshot (trailing: 10K start, 6% = $600)
async function propFunded(o = {}) {
  const uid = await mkUser(); const fsId = 'QA-BZ-' + crypto.randomBytes(5).toString('hex').toUpperCase(); FSIDS.push(fsId);
  const rs = R.snapshot(CAT, 'classic', 10000); if (o.static) delete rs.o.funded.maxLossType;
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform,rs) VALUES($1,$2,'classic',10000,'funded','active',10000,10000,10000,9400,'FundedSky Trade',$3)", [fsId, uid, JSON.stringify(rs)]);
  const S = R.snapshotForTrade(CAT, { id: fsId, plan: 'classic', size: 10000, kind: 'funded', start_bal: 10000, rs, addons: [] });
  // the daily loss limit off, so these cases only meet the max loss line
  if (o.noDll) S.dll = null;
  const a = await db.tx((t) => E.openProp(t, { fsAccount: fsId, userId: uid, kind: 'funded', start: 10000, rules: S }));
  TIDS.push(a.id); return { id: a.id, fsId, uid };
}
const taRow = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
const fsRow = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge');
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); px('BTC-PERP', 100);
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, scope: async () => TIDS, audit: async () => {} }); B.use(E);
  kvBack = await db.all("SELECT k, v FROM kv WHERE k = 'store.payouts.perps'");
  await db.q("DELETE FROM kv WHERE k='store.payouts.perps'");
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
  await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM payout_methods WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  for (const r of kvBack) await db.q("INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2", [r.k, JSON.stringify(r.v)]);
  await db.end();
});

T2('engine: a closed profit raises the line, a loss never lowers it, the lock is audited once, the breach is at the trailing line', async () => {
  px('BTC-PERP', 100); const A = await propFunded({ noDll: true });
  let a = await taRow(A.id); assert.deepEqual([a.rules.ddType, a.rules.lines.max, a.rules.trail.high], ['trailing_lock', 9400, 10000]);
  // +$200 closed: high 10,200, line 9,600 (and mirrored to accounts.floor / peak_eod)
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 120); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 10 }));
  a = await taRow(A.id); assert.deepEqual([+a.balance, a.rules.lines.max, a.rules.trail.high], [10200, 9600, 10200]);
  const f = await fsRow(A.fsId); assert.deepEqual([+f.floor, +f.peak_eod], [9600, 10200]);
  // open profit given back does not move it (the basis is the closed balance): +$300 open, then closed at +$50
  px('BTC-PERP', 100); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 130); await E.processMarket('BTC-PERP');
  assert.equal((await taRow(A.id)).rules.lines.max, 9600, 'open profit never moves the line');
  px('BTC-PERP', 105); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 10 }));
  a = await taRow(A.id); assert.deepEqual([+a.balance, a.rules.lines.max], [10250, 9650]);
  // a closed loss: the line stays
  px('BTC-PERP', 100); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 90); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 10 }));
  a = await taRow(A.id); assert.deepEqual([+a.balance, a.rules.lines.max, a.rules.trail.high], [10150, 9650, 10250]);
  // breach at the trailing line: 50 BTC at 100, equity 10,150 -> line 9,650 at a 10-dollar drop
  px('BTC-PERP', 100); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 50 }));
  px('BTC-PERP', 90.02); await E.processMarket('BTC-PERP'); assert.equal((await taRow(A.id)).status, 'active', 'a dollar above the trailing line');
  px('BTC-PERP', 90); await E.processMarket('BTC-PERP');
  a = await taRow(A.id); assert.equal(a.status, 'breached'); assert.match(a.closed_reason, /reaching the trailing max loss line of \$9,650 \(\$600 max loss, trailing the highest balance of \$10,250\)/);
  const ev = await db.one("SELECT data FROM trade_events WHERE acct_id=$1 AND kind='breached'", [A.id]); assert.equal(ev.data.line, 9650);
  assert.equal((await db.all("SELECT 1 FROM audit WHERE target=$1 AND action='trade.max_line_locked'", ['T' + A.id])).length, 0, 'never locked');

  // a second account reaches the lock: +$700 closed puts the line at the start and keeps it there
  px('BTC-PERP', 100); const L = await propFunded({ noDll: true });
  await E.placeOrder(L.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 170); await E.placeOrder(L.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 10 }));
  let l = await taRow(L.id); assert.deepEqual([+l.balance, l.rules.lines.max, !!l.rules.trail.locked], [10700, 10000, true]);
  px('BTC-PERP', 100); await E.placeOrder(L.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 150); await E.placeOrder(L.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 10 }));
  l = await taRow(L.id); assert.deepEqual([+l.balance, l.rules.lines.max, l.rules.trail.high], [11200, 10000, 11200]);
  const au = await db.all("SELECT meta FROM audit WHERE target=$1 AND action='trade.max_line_locked'", ['T' + L.id]);
  assert.equal(au.length, 1, 'the lock is audited once'); assert.deepEqual([au[0].meta.line, au[0].meta.high], [10000, 10700]);
  // a staff rule change keeps the high-water mark
  const S = R.snapshotForTrade(CAT, { id: L.fsId, plan: 'classic', size: 10000, kind: 'funded', start_bal: 10000, rs: R.snapshot(CAT, 'classic', 10000), addons: [] });
  await E.setRules(L.id, S, { reason: 'QA', key: 'qa-' + L.id });
  l = await taRow(L.id); assert.deepEqual([l.rules.lines.max, l.rules.trail.high], [10000, 11200]);
});

T2('engine: a funded account sold before (static snapshot) never trails', async () => {
  px('BTC-PERP', 100); const A = await propFunded({ static: true });
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 })); px('BTC-PERP', 150); await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 10 }));
  const a = await taRow(A.id); assert.deepEqual([a.rules.ddType, +a.balance, a.rules.lines.max, a.rules.trail], ['static', 10500, 9400, undefined]);
});

// ---------- payouts through core.requestPayout ----------
// a funded perps account bought through core.createAccount (the lane catalog's funded snapshot), with 3 profitable days and +$900
async function fundedReady(uid0) {
  const uid = uid0 || await mkUser(); const code = 'FS-ORD-QB' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,399,399,'paid',now()) RETURNING id", [code, uid, JSON.stringify([{ plan: 'classic', size: 50000, qty: 1, unit: 399, addons: [] }])]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: uid, plan: 'classic', size: 50000, kind: 'funded', orderId: od.id, addons: [], fees: { price: 399, activation: 0, reset: 0 } })); FSIDS.push(id);
  const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  const day = (n) => R.utcDay(new Date(Date.now() - n * 864e5));
  for (const [i, n] of [3, 2, 1].entries()) await db.q('INSERT INTO trade_days(acct_id,day,start_equity,end_equity) VALUES($1,$2,$3,$4) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=$3, end_equity=$4', [ta.id, day(n), 50000 + i * 300, 50300 + i * 300]);
  await E.withFs(id, (t, x) => E.adjust(t, x, { amount: 900, key: 'qa-seed-' + id, reason: 'QA profit' }));
  await db.q('UPDATE trade_days SET start_equity=50900 WHERE acct_id=$1 AND day=$2', [ta.id, R.utcDay()]);
  await db.q('UPDATE trade_accounts SET day_start_equity=50900 WHERE id=$1', [ta.id]);
  const m = await db.one("INSERT INTO payout_methods(user_id,rail,label,unlock_at) VALUES($1,'Rise','Rise · qa',now() - interval '3 days') RETURNING id", [uid]);
  return { uid, id, ta, method: m.id };
}

T2('payouts: 7 days between requests on an account; a denied one does not count; the reason is in the quote the Back Office shows', async () => {
  const A = await fundedReady(); const cat = await core.catalog();
  // only the gap is looked at here: the new-day and best-day rules off (their own tests are in trade_payquote.test.js)
  await db.q("INSERT INTO kv(k,v) VALUES('store.payouts.perps', $1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ newDay: false, bestDayPct: 1 })]);
  try {
  const r1 = await core.requestPayout(A.uid, A.id, 100, A.method);
  const staff = await mkUser(); await core.reviewPayout(staff, r1.code, 'approve', ''); await core.reviewPayout(staff, r1.code, 'pay', '', null, { tx: 'qa' });
  // one new profitable day after the payout (so only the gap is left)
  await db.q('UPDATE trade_days SET start_equity=start_equity WHERE acct_id=$1', [A.ta.id]);
  await E.withFs(A.id, (t, x) => E.adjust(t, x, { amount: 600, key: 'qa-day2-' + A.id, reason: 'QA profit' }));
  // the best-day rule is the account's own rule (snapshot): switched off for this account by a Risk override, so only the gap is left
  await db.q("UPDATE accounts SET ovr=$2 WHERE id=$1", [A.id, JSON.stringify({ k: 'funded', v: { consistency: 0 } })]);
  const err = await core.requestPayout(A.uid, A.id, 100, A.method).catch((e) => e);
  assert.match(String(err && err.message), /Payouts on an account are at least 7 days apart\. Your last payout on this account was requested on \d{4}-\d{2}-\d{2}, so the next one can be requested from \d{4}-\d{2}-\d{2}\./);
  const a = await fsRow(A.id); await B.preload([a]); const q = R.payoutQuote(cat, a, {});
  const gap = q.checks.find((x) => x.k === 'gap'); assert.equal(gap.ok, false); assert.equal(gap.need, 7);
  assert.ok(q.reasons.some((x) => /at least 7 days apart/.test(x)));
  // a denied request does not start the wait: deny a fresh one and the gap still counts from the paid one
  // the paid request moved back 8 days: allowed
  await db.q("UPDATE payouts SET requested_at = requested_at - interval '8 days', quote = jsonb_set(quote, '{day}', to_jsonb($2::text)) WHERE code=$1", [r1.code, R.utcDay(new Date(Date.now() - 8 * 864e5))]);
  const r2 = await core.requestPayout(A.uid, A.id, 100, A.method); assert.ok(r2.code);
  await core.reviewPayout(staff, r2.code, 'deny', 'QA');
  const r3 = await core.requestPayout(A.uid, A.id, 100, A.method); assert.ok(r3.code, 'the denied one does not count');
  } finally { await db.q("DELETE FROM kv WHERE k='store.payouts.perps'"); }
});

T2('payouts: at most $20,000 per trader per UTC month across accounts; what is left is the most; denied gives it back', async () => {
  const uid = await mkUser(); const A = await fundedReady(uid); const B2 = await fundedReady(uid);
  // $19,500 already requested this month on the trader's other account (a counted status), so $500 is left
  const big = await db.one("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,method,rail,status,requested_at,approved_at) VALUES($1,$2,$3,1,24375,80,19500,'Rise · qa','Rise','approved',now(),now()) RETURNING id, code", ['PO-QA' + crypto.randomBytes(3).toString('hex'), B2.id, uid]);
  const mp = await db.tx((c) => core.monthPay(c, uid)); assert.deepEqual([mp.cap, mp.paid, mp.left], [20000, 19500, 500]);
  const cat = await core.catalog(); const a = await fsRow(A.id); await B.preload([a]); const q = R.payoutQuote(cat, a, {});
  assert.equal(q.max, 500, 'the quote is cut to what is left this month'); assert.equal(q.quote.limitBy, 'month');
  const over = await core.requestPayout(uid, A.id, 600, A.method).catch((e) => e); assert.match(String(over.message), /The most you can request right now is \$500/);
  const ok = await core.requestPayout(uid, A.id, 500, A.method); assert.equal(ok.net, 500);
  const au = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='payout.request'", [ok.code]); assert.deepEqual([au.meta.monthPaid, au.meta.monthCap], [19500, 20000]);
  // limit reached: refused on any account with the reason and the date it opens again
  await core.cancelPayout(uid, ok.code);
  await db.q("UPDATE payouts SET amount=20000 WHERE id=$1", [big.id]);
  const full = await core.requestPayout(uid, A.id, 100, A.method).catch((e) => e);
  assert.match(String(full.message), /You have reached the limit of \$20,000\.00 requested per calendar month \(UTC, all your accounts\)\. Your next payout can be requested from \d{4}-\d{2}-01\./);
  // denied: the amount no longer counts
  await db.q("UPDATE payouts SET status='denied' WHERE id=$1", [big.id]);
  assert.equal((await db.tx((c) => core.monthPay(c, uid))).paid, 0);
});

// ---------- the monthly limit counts the person, not the login (risk review, Dec 23 2026) ----------
// two sign-ups share an identity when the identity check read the same legal name and date of birth (identity.keysOf). The name is
// random letters and the date of birth random, so nothing else in the local database matches them.
const letters = (n) => Array.from(crypto.randomBytes(n), (b) => String.fromCharCode(97 + (b % 26))).join('');
const kycOf = (o = {}) => ({ name: o.name || ('Qa' + letters(8) + ' Cap' + letters(8)), dob: o.dob || `19${10 + (crypto.randomBytes(1)[0] % 80)}-0${1 + (crypto.randomBytes(1)[0] % 9)}-1${crypto.randomBytes(1)[0] % 10}`, country: 'US' });
async function setKyc(uid, kyc, status = 'verified') { await db.q('UPDATE users SET kyc=$2, kyc_status=$3 WHERE id=$1', [uid, JSON.stringify(kyc), status]); }
const tidOf = async (uid) => (await db.one('SELECT tid FROM users WHERE id=$1', [uid])).tid;
async function bigPayout(uid, acct, amount, status = 'approved', at = 'now()') {
  return db.one(`INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,method,rail,status,requested_at,approved_at) VALUES($1,$2,$3,1,$4,80,$5,'Rise · qa','Rise',$6,${at},now()) RETURNING id, code`, ['PO-QA' + crypto.randomBytes(3).toString('hex'), acct, uid, Math.ceil(amount / 0.8), amount, status]);
}

T2('monthly limit: two linked logins hit it together; the trader is not told about the other login; staff see it in the audit', async () => {
  const k = kycOf(); const L1 = await mkUser(); const L2 = await mkUser(); await setKyc(L1, k); await setKyc(L2, Object.assign({}, k, { name: k.name.split(' ').reverse().join(' ').toUpperCase() }));
  const A = await fundedReady(L1); const A2 = await fundedReady(L2); const t2 = await tidOf(L2);
  // $19,500 requested this month on the OTHER login: only $500 is left for the person
  const big = await bigPayout(L2, A2.id, 19500);
  const mp = await db.tx((c) => core.monthPay(c, L1)); assert.deepEqual([mp.cap, mp.paid, mp.own, mp.linked, mp.left], [20000, 19500, 0, 19500, 500]);
  assert.deepEqual(mp.links, [{ id: L2, amount: 19500 }]);
  const cat = await core.catalog(); const a = await fsRow(A.id); await B.preload([a]); const q = R.payoutQuote(cat, a, {});
  assert.equal(q.max, 500, 'the perps quote counts the linked login too'); assert.equal(q.quote.limitBy, 'month');
  const over = await core.requestPayout(L1, A.id, 600, A.method).catch((e) => e);
  assert.match(String(over.message), /The most you can request right now is \$500/); assert.ok(!String(over.message).includes(t2), 'the other login is never named');
  const au0 = await db.one("SELECT meta FROM audit WHERE action='payout.month_cap' AND actor_id=$1 ORDER BY id DESC LIMIT 1", [L1]);
  assert.ok(au0, 'a refusal caused with a linked login counted is audited'); assert.deepEqual([au0.meta.linked, au0.meta.own, au0.meta.amount, au0.meta.links[0].id], [19500, 0, 600, L2]);
  const ok = await core.requestPayout(L1, A.id, 500, A.method); assert.equal(ok.net, 500);
  const au = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='payout.request'", [ok.code]); assert.deepEqual([au.meta.monthPaid, au.meta.monthLinked], [19500, 19500]);
  // seen from the other login it is the same person: this login's $500 counts there too
  const mp2 = await db.tx((c) => core.monthPay(c, L2)); assert.deepEqual([mp2.paid, mp2.own, mp2.linked, mp2.left], [20000, 19500, 500, 0]);
  await core.cancelPayout(L1, ok.code);
  // the limit reached on the other login alone: refused with the usual words and the date it opens again
  await db.q('UPDATE payouts SET amount=20000 WHERE id=$1', [big.id]);
  const full = await core.requestPayout(L1, A.id, 100, A.method).catch((e) => e);
  assert.match(String(full.message), /You have reached the limit of \$20,000\.00 requested per calendar month \(UTC, all your accounts\)\. Your next payout can be requested from \d{4}-\d{2}-01\./);
  assert.ok(!String(full.message).includes(t2));
  // a rejected identity check links nobody: the other login no longer counts
  await setKyc(L2, k, 'rejected'); assert.equal((await db.tx((c) => core.monthPay(c, L1))).paid, 0);
});

T2('monthly limit: the trader API never shows another login\'s payouts (own figure only, or just what is left)', async () => {
  const k = kycOf(); const L1 = await mkUser(); const L2 = await mkUser(); await setKyc(L1, k); await setKyc(L2, k);
  const A = await fundedReady(L1); const A2 = await fundedReady(L2); const t2 = await tidOf(L2);
  await bigPayout(L2, A2.id, 19437);
  const trader = require('../../server/trader'); const bootOf = async (uid) => trader.boot(await db.one('SELECT * FROM users WHERE id=$1', [uid]), 'qa-' + uid, 'app.fundedsky.localhost');
  const seen = (d) => JSON.stringify(d);
  let d = await bootOf(L1); let x = d.ACC.find((y) => y.id === A.id);
  assert.ok(x && x.quote && x.perps && x.perps.quote, 'the funded perps account is on the dashboard');
  // the limit still applies (the person's total), but only what is left is shown
  assert.equal(x.perps.quote.monthPaid, null); assert.equal(x.perps.quote.monthLeft, 563); assert.equal(x.quote.max, 563);
  const ck = x.quote.checks.find((c) => c.k === 'month'); assert.deepEqual([ck.have, ck.left, ck.need], [null, 563, 20000]);
  assert.equal(x.quote.quote.monthPaid, null);
  for (const v of ['19437', '19,437', t2]) assert.ok(!seen(d).includes(v), 'the dashboard data never carries ' + v);
  // a payout requested on it keeps the same quote (payouts.quote): nothing of the other login's in it either
  const r = await core.requestPayout(L1, A.id, 100, A.method); const pq = await db.one('SELECT quote FROM payouts WHERE code=$1', [r.code]);
  assert.equal(pq.quote.monthPaid, null); assert.ok(!seen(pq.quote).includes('19437'));
  await core.cancelPayout(L1, r.code);
  // reached with the other login's payouts: the refusal reason carries no amount
  await db.q('UPDATE payouts SET amount=20000 WHERE user_id=$1', [L2]);
  d = await bootOf(L1); x = d.ACC.find((y) => y.id === A.id);
  const why = x.quote.quote.reasonsBlocked.find((y) => y.code === 'monthly_cap'); assert.ok(why); assert.equal(why.paid, undefined);
  assert.ok(!seen(d).includes('"monthPaid":20000') && !seen(d).includes(t2));
  // the other login sees its own figure, as before (nobody else's payouts count there but L1's cancelled one, which does not)
  d = await bootOf(L2); x = d.ACC.find((y) => y.id === A2.id); assert.equal(x.perps.quote.monthPaid, 20000);
  // a login with no linked sign-up sees its own total
  const U = await mkUser(); const B3 = await fundedReady(U); await bigPayout(U, (await fundedReady(U)).id, 1200);
  d = await bootOf(U); x = d.ACC.find((y) => y.id === B3.id); assert.deepEqual([x.perps.quote.monthPaid, x.perps.quote.monthLeft], [1200, 18800]);
  assert.equal(x.quote.checks.find((c) => c.k === 'month').have, 1200);
});

T2('monthly limit: unlinked logins are counted on their own (same date of birth, different name)', async () => {
  const k = kycOf(); const U1 = await mkUser(); const U2 = await mkUser(); await setKyc(U1, k); await setKyc(U2, kycOf({ dob: k.dob }));
  const A = await fundedReady(U1); const A2 = await fundedReady(U2);
  await bigPayout(U2, A2.id, 20000);
  const mp = await db.tx((c) => core.monthPay(c, U1)); assert.deepEqual([mp.paid, mp.linked, mp.left], [0, 0, 20000]);
  assert.equal((await db.tx((c) => core.monthPay(c, U2))).paid, 20000);
  const r = await core.requestPayout(U1, A.id, 100, A.method); assert.equal(r.net, 100);
  assert.equal((await db.all("SELECT 1 FROM audit WHERE action='payout.month_cap' AND actor_id = ANY($1)", [[U1, U2]])).length, 0);
});

T2('monthly limit: a denied or cancelled payout on a linked login gives it back', async () => {
  const k = kycOf(); const L1 = await mkUser(); const L2 = await mkUser(); await setKyc(L1, k); await setKyc(L2, k);
  const A = await fundedReady(L1); const A2 = await fundedReady(L2);
  const d = await bigPayout(L2, A2.id, 20000, 'denied'); const c2 = await bigPayout(L2, A2.id, 20000, 'cancelled');
  const mp = await db.tx((c) => core.monthPay(c, L1)); assert.deepEqual([mp.paid, mp.linked, mp.links.length], [0, 0, 0]);
  const r = await core.requestPayout(L1, A.id, 100, A.method); assert.equal(r.net, 100);
  // the same rows in a counted status do count
  await db.q("UPDATE payouts SET status='paid' WHERE id=$1", [d.id]); assert.equal((await db.tx((c) => core.monthPay(c, L1))).linked, 20000);
  assert.ok(c2.id);
});

T2('monthly limit: approval and send refuse a payout over it with the linked logins counted, earliest first; staff are told why', async () => {
  const k = kycOf(); const L1 = await mkUser(); const L2 = await mkUser(); await setKyc(L1, k); await setKyc(L2, k);
  const A = await fundedReady(L1); const A2 = await fundedReady(L2); const staff = await mkUser(); const t2 = await tidOf(L2);
  // made before the limit counted per person: $15,000 on each login, the other login's first
  const first = await bigPayout(L2, A2.id, 15000, 'approved', "now() - interval '1 minute'");
  const second = await db.one("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,method,rail,status,requested_at) VALUES($1,$2,$3,1,18750,80,15000,'Rise · qa','Rise','requested',now()) RETURNING id, code", ['PO-QA' + crypto.randomBytes(3).toString('hex'), A.id, L1]);
  const ms = await core.monthStop(db, await db.one('SELECT * FROM payouts WHERE id=$1', [second.id]));
  assert.equal(ms.k, 'month_cap'); assert.equal(ms.linked, true); assert.ok(ms.msg.includes(t2), 'staff see which login counted');
  const no = await core.reviewPayout(staff, second.code, 'approve', '').catch((e) => e);
  assert.match(String(no.message), /goes over the monthly payout limit of \$20,000 per trader: \$15,000\.00 was already requested in .+ \(UTC\) before it, \$15,000\.00 of it on linked sign-ups/);
  assert.equal((await db.one('SELECT status FROM payouts WHERE id=$1', [second.id])).status, 'requested', 'nothing changed');
  // the earlier one is within the limit: it can still be sent
  assert.equal(await core.canSend(first.code, staff), true);
  // the later one already approved (before this fix): a batch or Rise refuses it; Mark Sent offers Record Hand-Sent Payout
  await db.q("UPDATE payouts SET status='approved', approved_at=now() WHERE id=$1", [second.id]);
  const cs = await core.canSend(second.code, staff).catch((e) => e); assert.match(String(cs.message), /monthly payout limit/);
  const mk = await core.reviewPayout(staff, second.code, 'pay', '', null, { tx: 'qa', closedOk: true }).catch((e) => e);
  assert.match(String(mk.message), /monthly payout limit/); assert.deepEqual(mk.handSent, ['month_cap']);
  // the evidence panel shows the limit was passed because of the linked login
  const ev = await require('../../server/riskscan').evidence(second.code, 30);
  assert.deepEqual([ev.month.cap, ev.month.own, ev.month.linked, ev.month.over, ev.month.byLinks, ev.month.links[0].tid], [20000, 0, 15000, true, true, t2]);
  // the other login's payout denied: the later one is fine again
  await db.q("UPDATE payouts SET status='denied' WHERE id=$1", [first.id]);
  assert.equal(await core.monthStop(db, await db.one('SELECT * FROM payouts WHERE id=$1', [second.id])), null);
  assert.equal(await core.canSend(second.code, staff), true);
});

T2('payouts: on a trailing line locked at the start, a payout leaves $1 above it and never breaches on the hold', async () => {
  const A = await fundedReady();
  // the line is at 47,900 after +900 (high 50,900); lift the high so the line locks at 50,000
  await E.withFs(A.id, (t, x) => E.adjust(t, x, { amount: 3000, key: 'qa-lock-' + A.id, reason: 'QA profit' }));
  await E.withFs(A.id, (t, x) => E.adjust(t, x, { amount: -3000, key: 'qa-unlock-' + A.id, reason: 'QA loss' }));
  const ta = await taRow(A.ta.id); assert.deepEqual([ta.rules.lines.max, +ta.balance], [50000, 50900]);
  await db.q("INSERT INTO kv(k,v) VALUES('store.payouts.perps', $1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ capPctFirst: 100 })]);
  try {
    const cat = await core.catalog(); const a = await fsRow(A.id); await B.preload([a]); const q = R.payoutQuote(cat, a, {});
    // profit 900, line 50,000: 899 of it may leave the account, 80% of that is the share
    assert.deepEqual([q.withdrawable, q.max, q.quote.limitBy], [899, 719, 'line']);
    const r = await core.requestPayout(A.uid, A.id, null, A.method); assert.equal(r.net, 719);
    const t2 = await taRow(A.ta.id); assert.equal(t2.status, 'active'); assert.ok(+t2.balance > 50000, String(t2.balance));
  } finally { await db.q("DELETE FROM kv WHERE k='store.payouts.perps'"); }
});

// ---------- priceCart: reward codes and pack cards keep the floor and the 50% cap ----------
async function coupon(uid, kind, pct, meta, source = 'card') {
  const c = 'FS-QB-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,meta,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7, now() + interval '30 days')", [c, uid, pct, 'QA ' + kind + ' ' + pct, kind, source, JSON.stringify(meta || {})]); return c;
}
T2('priceCart: a card or reward code stops at the floor (and the 50% cap), says so, and is refused when there is no room', async () => {
  const uid = await mkUser(); const it = (plan, size, qty = 1, addons = []) => ({ plan, size, qty, addons });
  const cat = await core.catalog(); const z = cat.plans.find((p) => p.id === 'classic').sizes.find((s) => s.size === 50000);
  const P = (items, code) => core.priceCart(items, { userId: uid, coupon: code, noCard: true });
  // a big reward (60% off, no dollar cap) on one 50K Classic: the price stops at the floor
  const rw = await coupon(uid, 'discount', 60, { maxOff: 5000 }, 'reward');
  const one = await P([it('classic', 50000)], rw);
  assert.equal(one.total, Math.ceil(z.floor)); const ln = one.lines.find((l) => l.kind === 'coupon'); assert.equal(ln.note, "Limited: a plan can't go below its minimum price");
  assert.ok(one.discount <= one.subtotal * 0.5 + 1e-9);
  // a small card that fits is not limited
  const c5 = await coupon(uid, 'discount', 5, { maxOff: 50 }); const small = await P([it('classic', 50000)], c5); assert.equal(small.lines.find((l) => l.kind === 'coupon').note, undefined);
  // 4 accounts in the bundle ladder: the card takes only the room left above the floor of the line
  const four = await P([it('classic', 50000, 4)], rw); const base4 = await P([it('classic', 50000, 4)]);
  assert.ok(four.total >= 4 * z.floor - 1e-9, `${four.total} >= ${4 * z.floor}`); assert.ok(four.discount <= four.subtotal * 0.5 + 1e-9);
  assert.ok(four.total < base4.total); assert.match(four.lines.find((l) => l.kind === 'coupon').note || '', /^Limited/);
  // 5 accounts in a 30% sale: the sale and the ladder already take 50% off, so a card has no room: refused with a reason
  const row = await db.one('SELECT data FROM catalog WHERE id=1');
  try {
    await db.q('UPDATE catalog SET data=$1 WHERE id=1', [Object.assign({}, row.data, { autos: [{ name: 'QA Sale', pct: 30, active: true, starts: '2000-01-01', ends: '2100-01-01' }] })]); await core.catalog(true);
    const nocard = await P([it('classic', 50000, 5)]); assert.equal(nocard.discount, Math.floor(nocard.subtotal * 0.5));
    const five = await P([it('classic', 50000, 5)], rw).catch((e) => e); assert.match(String(five.message), /already has the most discount allowed \((the plan's minimum price|50% off in total)\)/);
    // with add-ons in the cart the cap is still 50% of the accounts' list price (add-ons left out), for the bundle and for a card
    // alike (core.capMax): an add-on card on a 50K Classic with both add-ons in the sale stops at 50% of the plan line, not of the cart
    const plainList = (r) => r.lines.filter((l) => l.kind === 'plan').reduce((t, l) => t + l.amount, 0);
    const ac = await coupon(uid, 'discount', 100, { lines: 'addon', maxOff: 5000 });
    const fa = await P([it('classic', 50000, 1, ['split90', 'feeBack'])], ac);
    assert.ok(fa.subtotal > plainList(fa), 'add-ons are in the cart'); assert.ok(fa.discount <= Math.floor(plainList(fa) * 0.5) + 1e-9, `card with add-ons: ${fa.discount} <= 50% of ${plainList(fa)}`);
    assert.equal(fa.lines.find((l) => l.kind === 'coupon').note, 'Limited: at most 50% off in total');
  } finally { await db.q('UPDATE catalog SET data=$1 WHERE id=1', [row.data]); await core.catalog(true); }
  // the free add-on pair on a cart already at the cap: limited to the 50% cap of the order
  const pair = await coupon(uid, 'free_addon', 0, { addon: 'both' }); const withAdd = await P([it('classic', 50000, 1, ['split90', 'feeBack'])], pair);
  assert.ok(withAdd.discount <= Math.floor(withAdd.subtotal * 0.5) + 1e-9);
  // a staff code and a free account are not limited here (staff compensation; the free-evaluation reward is free by design)
  const st = await coupon(uid, 'discount', 60, {}, 'staff'); const sr = await P([it('classic', 50000)], st); assert.ok(sr.total < z.floor);
  const fe = 'FS-QB-' + crypto.randomBytes(4).toString('hex').toUpperCase(); await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,size,meta,expires_at) VALUES($1,$2,0,'Free 25K','free_eval','reward',25000,'{}', now() + interval '30 days')", [fe, uid]);
  assert.equal((await P([it('classic', 25000)], fe)).total, 0);
});
