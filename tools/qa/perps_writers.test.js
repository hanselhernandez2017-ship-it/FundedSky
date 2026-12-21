#!/usr/bin/env node
// Tests for the perps writers (server/perpsw.js and its callers; docs/plans/perps-conversion.md, lane "writers"):
//   1. resets are refused on FundedSky Trade accounts (payments reset quote and order, the packs Free Reset card, the admin tool);
//      old futures accounts are unchanged
//   2. every balance writer goes through the engine: staff adjustments, the packs balance card, disputes (opened: pause, won:
//      unpause, lost: close), refunds that close accounts, closeTrader (ban), competition accounts; accounts follows by the mirror
//   3. per-trader caps (catalog traderCaps) at purchase time and on staff grants
//   4. Finance pays amount + fee_refund (ledger, boot list, account view)
//   5. catalog and payout settings validation on save
//   6. admin fields: accounts/:id/full engine, health trade, ticket engine, Trades tab from trade_fills, the one-time saved replies reset
//   7. /risk/simulate perps keys
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/perps_writers.test.js
//
// Local database only, with a fake price feed and the back-office router mounted in this process (no outside service is called;
// test users have *.fundedsky.test addresses, which mail.t never sends to). Everything it makes is removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const ENG = require('../../server/trade/engine');
const R = require('../../server/rules');
const PW = require('../../server/perpsw');

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, core, B, E, F, pay, server, base; const USERS = []; const FSIDS = []; const ORDERS = []; const KV_BACK = {}; const STAFF = {};
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e7, bookMaxAge: 3000 };
function px(m, p) { F.Q.set(m, { id: m, mid: p, mark: p, oracle: p, bid: p, ask: p, oi: 1e9, funding: 0, halted: false, haltWhy: '' }); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
const cid = () => 'pw' + crypto.randomBytes(8).toString('hex');
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,kyc_status,status) VALUES($1,$2,'x','Writers','Test',$3,true,'verified','active') RETURNING id, tid, role, first, last", ['T-PW' + tag, 'writers-' + tag + '@qa.fundedsky.test', o.role || 'trader']);
  USERS.push(u.id); return u;
}
async function buy(o = {}) {
  const uid = o.uid || (await mkUser()).id;
  const id = await db.tx((c) => core.createAccount(c, Object.assign({ userId: uid, plan: 'classic', size: 50000, platform: 'Tradovate', addons: [] }, o.acct || {})));
  FSIDS.push(id); const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  return { uid, id, ta };
}
// an old futures account (a plan with no perps rule set), written directly as old data would be
async function futures(uid, o = {}) {
  const id = 'FS-QAW' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform) VALUES($1,$2,$3,50000,$4,$5,50000,50000,50000,47500,'Tradovate')", [id, uid, o.plan || 'essential', o.kind || 'evaluation', o.phase || 'active']);
  FSIDS.push(id); return id;
}
const fsRow = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
const taOf = (id) => db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
async function order(uid, accts, o = {}) {
  const code = 'FS-ORD-QAW' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const r = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at,meta) VALUES($1,$2,'evaluation','[]','[]',399,0,399,'paid','test',now(),$3) RETURNING *", [code, uid, JSON.stringify(Object.assign({ accounts: accts, earned: 0 }, o.meta || {}))]);
  ORDERS.push(code); for (const a of accts) await db.q('UPDATE accounts SET order_id=$2 WHERE id=$1', [a, r.id]); return r;
}
// the back-office API as a staff member (the router mounted here with the app's own error handling)
function api(user, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const rq = http.request(base + '/api/admin' + p, { method, headers: Object.assign({ 'x-qa-user': String(user.id) }, data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode, body: j }); });
    });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
}
async function kvSet(k, v) { if (!(k in KV_BACK)) KV_BACK[k] = (await db.one('SELECT v FROM kv WHERE k=$1', [k])) || null; if (v === undefined) await db.q('DELETE FROM kv WHERE k=$1', [k]); else await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]); }

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge'); pay = require('../../server/payments');
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); px('BTC-PERP', 100);
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }); B.use(E); PW.setEngine(E);
  const cat = await core.catalog(true); assert.ok(R.isPerps(cat, { plan: 'classic', size: 50000 }), 'the lane catalog sells perps');
  // a disputed order never blocks the test card, email or address (Disputes > Settings), and is restored at the end
  const ds = ((await db.one("SELECT v FROM kv WHERE k='store.disputes.settings'")) || {}).v || {};
  await kvSet('store.disputes.settings', Object.assign({}, ds, { cbBlock: false, cbPause: true, cbEmail: false }));
  // only one second person rule matters here: adjustments go through without a second approval in this test
  const tr = ((await db.one("SELECT v FROM kv WHERE k='store.team.rules'")) || {}).v || {};
  await kvSet('store.team.rules', Object.assign({}, tr, { adjust: false, close: false, reinstate: false }));
  for (const role of ['admin', 'risk', 'support', 'finance']) STAFF[role] = await mkUser({ role });
  const express = require('express'); const app = express(); app.use(express.json());
  app.use((req, res, next) => { db.one('SELECT * FROM users WHERE id=$1', [+req.headers['x-qa-user']]).then((u) => { req.user = u; next(); }, next); });
  const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out === undefined ? { ok: true } : out); } catch (e) { res.status(e.status && e.status < 600 ? e.status : 500).json({ error: e.status ? e.message : String(e.stack || e) }); } };
  app.use('/api/admin', require('../../server/admin').router(h));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (!DB_OK) return;
  if (server) server.close();
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => 'T' + x.id);
  const codes = (await db.all('SELECT code FROM payouts WHERE account_id = ANY($1)', [FSIDS])).map((x) => x.code);
  const disp = (await db.all("SELECT k FROM kv WHERE k LIKE 'dispute.qaw%'")).map((x) => x.k);
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [disp]);
  await db.q('DELETE FROM audit WHERE target = ANY($1) OR actor_id = ANY($2)', [FSIDS.concat(tids, codes, ORDERS, disp.map((k) => k.slice(8))), USERS]);
  await db.q('DELETE FROM payouts WHERE account_id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM user_cards WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [FSIDS]); await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM orders WHERE code = ANY($1)', [ORDERS]);
  await db.q('DELETE FROM tickets WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM sessions WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  for (const [k, v] of Object.entries(KV_BACK)) { if (v) await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v.v)]); else await db.q('DELETE FROM kv WHERE k=$1', [k]); }
  await db.end();
});

// ---------- pure ----------
test('leverage caps by class come from the markets\' own maxLev (instruments.classMaxLev), never above the ceiling', () => {
  const INS = require('../../server/trade/instruments'); const R = require('../../server/rules'); const keys = ['btc_eth', 'top10', 'crypto', 'equity', 'metals_energy', 'fx'];
  const list = [{ sym: 'BTC', cat: 'crypto', maxLev: 20 }, { sym: 'ETH', cat: 'crypto', maxLev: 20 }, { sym: 'SOL', cat: 'crypto', maxLev: 20 }, { sym: 'PEPE', cat: 'crypto', maxLev: 10 }, { sym: 'WIF', cat: 'crypto', maxLev: 5 },
    { sym: 'NVDA', cat: 'stocks', dex: 'xyz', maxLev: 10 }, { sym: 'XYZ100', cat: 'indices', dex: 'xyz', maxLev: 15 }, { sym: 'GOLD', cat: 'commodities', dex: 'xyz', maxLev: 50 }];
  const M = INS.classMaxLev(list, (i) => R.levClass(i), keys);
  assert.deepEqual(M, { btc_eth: 20, top10: 20, crypto: 10, equity: 15, metals_energy: 20, fx: 20 });
  assert.deepEqual(INS.classMaxLev(null, (i) => R.levClass(i), keys), Object.fromEntries(keys.map((k) => [k, 20])));
  const set = JSON.parse(JSON.stringify(require('../../server/catalog').DEFAULT_CATALOG.planRules.classic[50000]));
  set.funded.lev.equity = 16; assert.match(PW.perpsSetErrors(set, 50000, M).join('|'), /Funded leverage for Stocks and Indices must be a whole number from 0 to 15x/);
  set.funded.lev.equity = 15; set.eval.lev.crypto = 11; assert.match(PW.perpsSetErrors(set, 50000, M).join('|'), /Evaluation leverage for Other Crypto must be a whole number from 0 to 10x/);
  set.eval.lev.crypto = 0; assert.deepEqual(PW.perpsSetErrors(set, 50000, M), []);
});
test('the reset message is the one core.resetAccount uses', () => { assert.equal(PW.NO_RESET, require('../../server/core').PERPS_NO_RESET); });
test('catalog validation: the shipped perps catalog passes; out-of-range rules and caps are refused with the page\'s wording', () => {
  const C = JSON.parse(JSON.stringify(require('../../server/catalog').DEFAULT_CATALOG));
  assert.deepEqual(PW.catalogErrors(C), []);
  const s = C.planRules.classic[50000];
  s.eval.dllPct = 7; s.eval.dll = 3500; assert.match(PW.catalogErrors(C).join('|'), /Classic \$50K: Evaluation daily loss can't be above the max loss/);
  s.eval.dllPct = 3; s.eval.dll = 1499; assert.match(PW.catalogErrors(C).join('|'), /daily loss in dollars doesn't match 3% of the size/);
  s.eval.dll = 1500; s.funded.bestDayPct = 40; assert.match(PW.catalogErrors(C).join('|'), /Best day limit must be above 0% and at most 100%/);
  // leverage: never above what the class's markets allow (TRADE_LEV_CAP ceiling, 20 by default, with no live market list)
  s.funded.bestDayPct = 0.4; s.eval.lev.btc_eth = 200; assert.match(PW.catalogErrors(C).join('|'), /Classic \$50K: Evaluation leverage for BTC and ETH must be a whole number from 0 to 20x/);
  s.eval.lev.btc_eth = 21; assert.match(PW.catalogErrors(C).join('|'), /leverage for BTC and ETH must be a whole number from 0 to 20x/);
  s.eval.lev.btc_eth = 2.5; assert.match(PW.catalogErrors(C).join('|'), /leverage for BTC and ETH must be a whole number/);
  s.eval.lev.btc_eth = 20; assert.deepEqual(PW.catalogErrors(C), []);
  s.eval.lev.btc_eth = 10; s.funded.split = 40; assert.match(PW.catalogErrors(C).join('|'), /Profit split must be from 50% to 100%/);
  s.funded.split = 80; s.funded.firstDays = 2.5; assert.match(PW.catalogErrors(C).join('|'), /whole number from 0 to 60/);
  s.funded.firstDays = 3; s.eval.targetPct = 0; assert.match(PW.catalogErrors(C).join('|'), /profit target must be above 0%/);
  s.eval.targetPct = 10; assert.deepEqual(PW.catalogErrors(C), []);
  C.traderCaps = { eval: -5, funded: 200000 }; assert.match(PW.catalogErrors(C).join('|'), /per-trader evaluation cap/);
  C.traderCaps = { eval: 400000, funded: 200000 };
  // a retired plan is read only: its old sets are not judged
  const p = C.plans.find((x) => x.id === 'classic'); p.forSale = false; s.eval.dllPct = 99; assert.deepEqual(PW.catalogErrors(C), []);
});
test('payout settings: valid values pass and are normalized; an invalid one is refused, never quietly defaulted', () => {
  assert.deepEqual(PW.payoutSettingsCheck({ payoutMin: 50, bestDayPct: 0.4, newDay: true }).errors, []);
  assert.equal(PW.payoutSettingsCheck({ bestDayPct: '0.35' }).value.bestDayPct, 0.35);
  assert.match(PW.payoutSettingsCheck({ bestDayPct: 40 }).errors.join(' '), /Best day limit must be above 0 and at most 1/);
  assert.match(PW.payoutSettingsCheck({ firstDays: 2.5 }).errors.join(' '), /whole number/);
  assert.match(PW.payoutSettingsCheck({ capPctFirst: 0 }).errors.join(' '), /First payout cap/);
  assert.match(PW.payoutSettingsCheck({ newDay: 'yes' }).errors.join(' '), /on or off/);
  assert.match(PW.payoutSettingsCheck({ hacked: 1 }).errors.join(' '), /not a payout setting/);
  assert.match(PW.payoutSettingsCheck([1]).errors.join(' '), /could not be read/);
});

// ---------- 1. resets ----------
T2('resets: refused on perps accounts (reset quote, reset order, Free Reset card, admin tool); a futures evaluation is not refused for being perps', async () => {
  const A = await buy(); const u = await db.one('SELECT * FROM users WHERE id=$1', [A.uid]);
  await assert.rejects(pay.quoteReset(u, { account: A.id }), (e) => e.status === 409 && e.message === PW.NO_RESET);
  await assert.rejects(pay.createResetOrder(u, { account: A.id }), (e) => e.status === 409 && e.message === PW.NO_RESET);
  // a perps evaluation that breached (status on the trade side and phase mirrored) is still refused
  await db.q("UPDATE accounts SET phase='breached' WHERE id=$1", [A.id]);
  await assert.rejects(pay.quoteReset(u, { account: A.id }), (e) => e.message === PW.NO_RESET);
  // the admin Reset Account tool
  const r = await api(STAFF.support, 'POST', '/accounts/' + A.id + '/reset', { reason: 'qa' }); assert.equal(r.status, 409); assert.equal(r.body.error, PW.NO_RESET);
  // the packs Free Reset card on a failed perps evaluation: refused, and the card stays unused
  const uc = await db.one("INSERT INTO user_cards(user_id,card,rarity,data,status,revealed_at) VALUES($1,'rreset','Rare',$2,'ready',now()) RETURNING id", [A.uid, JSON.stringify({ id: 'rreset', name: 'Free Reset', on: 'failed', fx: { t: 'reset' } })]);
  await assert.rejects(require('../../server/packs').useCard(u, uc.id, { account: A.id }), (e) => e.message === PW.NO_RESET);
  assert.equal((await db.one('SELECT status FROM user_cards WHERE id=$1', [uc.id])).status, 'ready');
  // a perps account found only by its rule set (no trade account yet) is refused too
  await db.q('DELETE FROM trade_accounts WHERE fs_account=$1', [A.id]); await assert.rejects(PW.refuseReset(await fsRow(A.id)), (e) => e.message === PW.NO_RESET);
  // futures: not refused for being perps (other checks are its own)
  const fid = await futures(A.uid); await PW.refuseReset(await fsRow(fid));
  const q = await pay.quoteReset(u, { account: fid }).catch((e) => e); assert.notEqual(q && q.message, PW.NO_RESET);
});

// ---------- 2. balance writers ----------
T2('staff adjustment: through the engine (key, day start moves), accounts follows by the mirror; a futures account is written as before', async () => {
  const A = await buy(); const dse0 = +(await taOf(A.id)).day_start_equity;
  const r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/adjust', { amount: 250, reason: 'qa correction' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = await taOf(A.id); assert.equal(+t.balance, 50250); assert.equal(+t.day_start_equity, dse0 + 250, 'shiftDay: not a day gain');
  assert.equal(+(await fsRow(A.id)).balance, 50250, 'mirrored into accounts');
  const ev = await db.one("SELECT data FROM trade_events WHERE acct_id=$1 AND kind='adjusted' ORDER BY id DESC LIMIT 1", [t.id]); assert.equal(ev.data.amount, 250); assert.match(ev.data.key, /^staff\.adjust:/);
  assert.equal(ev.data.reason, 'Staff adjustment', 'the staff reason never goes on the trade event');
  const au = await db.one("SELECT meta FROM audit WHERE action='account.adjust' AND target=$1 ORDER BY id DESC LIMIT 1", [A.id]); assert.equal(au.meta.reason, 'qa correction'); assert.equal(au.meta.trade, 'T' + t.id);
  // same key twice: nothing more
  const k = 'qa:twice:' + A.id; const a1 = await PW.adjust(A.id, { amount: 10, key: k, shiftDay: true }); const a2 = await PW.adjust(A.id, { amount: 10, key: k, shiftDay: true });
  assert.ok(!a1.dup); assert.equal(a2.dup, true); assert.equal(+(await taOf(A.id)).balance, 50260);
  // a negative adjustment past the max loss line breaches the account (judged after a staff change)
  await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/adjust', { amount: -3500, reason: 'qa big take' });
  assert.equal((await taOf(A.id)).status, 'breached'); assert.equal((await fsRow(A.id)).phase, 'breached');
  // futures: the old direct write
  const fid = await futures(A.uid); const rf = await api(STAFF.risk, 'POST', '/accounts/' + fid + '/adjust', { amount: 100, reason: 'qa' }); assert.equal(rf.status, 200);
  assert.equal(+(await fsRow(fid)).balance, 50100); assert.equal(await taOf(fid), null);
});
T2('staff close, reinstate, pause and resume on a perps account go through the engine; the trader never sees the staff reason', async () => {
  const A = await buy();
  let r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/pause', {}); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await taOf(A.id)).status, 'paused');
  r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/resume', {}); assert.equal(r.status, 200); assert.equal((await taOf(A.id)).status, 'active');
  r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/breach', { reason: 'internal: alert RA-123' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = await taOf(A.id); assert.equal(t.status, 'closed'); assert.doesNotMatch(t.closed_reason, /RA-123/); const a = await fsRow(A.id); assert.equal(a.phase, 'closed'); assert.doesNotMatch(a.breach_reason, /RA-123/);
  r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/breach', { reason: 'again' }); assert.equal(r.status, 400); assert.match(r.body.error, /already closed/);
  r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/reinstate', { reason: 'qa' }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await taOf(A.id)).status, 'active'); assert.equal((await fsRow(A.id)).phase, 'active');
  r = await api(STAFF.admin, 'POST', '/accounts/' + A.id + '/fastforward', { days: 2 }); assert.equal(r.status, 400); assert.match(r.body.error, /futures/);
});
T2('packs balance card on a perps funded account: through the engine once (card key), the card is used in the same transaction', async () => {
  const A = await buy({ acct: { kind: 'funded' } }); const u = await db.one('SELECT * FROM users WHERE id=$1', [A.uid]); assert.equal(A.ta.kind, 'funded');
  // payout cards work on funded accounts from a paid order only (pack lineup A+, owner Dec 2026)
  await order(A.uid, [A.id]);
  const uc = await db.one("INSERT INTO user_cards(user_id,card,rarity,data,status,revealed_at) VALUES($1,'mcash','Mythic',$2,'ready',now()) RETURNING id", [A.uid, JSON.stringify({ id: 'mcash', name: '$500 Balance Card', on: 'funded', fx: { t: 'balance', amt: 500 } })]);
  const out = await require('../../server/packs').useCard(u, uc.id, { account: A.id }); assert.equal(out.ok, true);
  const t = await taOf(A.id); assert.equal(+t.balance, 50500); assert.equal(+(await fsRow(A.id)).balance, 50500); assert.equal((await db.one('SELECT status FROM user_cards WHERE id=$1', [uc.id])).status, 'used');
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_events WHERE key=$1", ['adjusted:card:' + uc.id])).n, 1);
  await assert.rejects(require('../../server/packs').useCard(u, uc.id, { account: A.id }), /already been used/); assert.equal(+(await taOf(A.id)).balance, 50500);
});
T2('disputes: opened pauses the trade account (once), won unpauses it; lost closes the order\'s accounts in the engine', async () => {
  const A = await buy(); const o = await order(A.uid, [A.id]); const id = 'qaw' + crypto.randomBytes(4).toString('hex');
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', ['dispute.' + id, JSON.stringify({ id, order: o.code, user: A.uid, amount: 399, status: 'open', opened: new Date().toISOString() })]);
  await pay.disputeOpened(o, id);
  let t = await taOf(A.id); assert.equal(t.status, 'paused'); assert.equal((await fsRow(A.id)).sim.pausedFor, id);
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_events WHERE key=$1", ['paused:dispute:' + id + ':' + A.id])).n, 1);
  const w = await pay.disputeClosed(id, 'won', STAFF.finance.id); assert.equal(w.status, 'won');
  t = await taOf(A.id); assert.equal(t.status, 'active'); assert.equal((await fsRow(A.id)).sim.paused, undefined);
  // lost: a second account and dispute
  const C = await buy({ uid: A.uid }); const o2 = await order(A.uid, [C.id]); const id2 = 'qaw' + crypto.randomBytes(4).toString('hex');
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', ['dispute.' + id2, JSON.stringify({ id: id2, order: o2.code, user: A.uid, amount: 399, status: 'open', opened: new Date().toISOString() })]);
  await pay.disputeOpened(o2, id2); assert.equal((await taOf(C.id)).status, 'paused'); assert.equal((await taOf(A.id)).status, 'paused', 'every open account of the trader is paused');
  const l = await pay.disputeClosed(id2, 'lost', STAFF.finance.id); assert.ok(l.closed.includes(C.id), JSON.stringify(l));
  assert.equal((await taOf(C.id)).status, 'closed'); const c = await fsRow(C.id); assert.equal(c.phase, 'closed'); assert.equal(c.breach_reason, 'Chargeback');
  assert.equal((await taOf(A.id)).status, 'active', 'the other account opens again');
  // nothing wrote the balance directly: accounts equals the trade account
  assert.equal(+c.balance, +(await taOf(C.id)).balance);
});
T2('refund: the order\'s perps account closes through the engine (key per order); a repeat refund is refused', async () => {
  const A = await buy(); const o = await order(A.uid, [A.id]);
  const r = await pay.refund(STAFF.finance.id, o.code, 'qa', { external: true, confirm: true }); assert.ok(r.closed.includes(A.id), JSON.stringify(r));
  assert.equal((await taOf(A.id)).status, 'closed'); assert.equal((await fsRow(A.id)).phase, 'closed'); assert.equal((await fsRow(A.id)).breach_reason, 'Order refunded');
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_events WHERE key=$1", ['closed:refund:' + o.code + ':' + A.id])).n, 1);
  await assert.rejects(pay.refund(STAFF.finance.id, o.code, 'qa', { external: true, confirm: true }));
});
T2('closeTrader (ban): perps accounts close in the engine, futures accounts as before', async () => {
  const A = await buy(); const fid = await futures(A.uid);
  const r = await core.closeTrader(STAFF.admin.id, A.uid, 'Banned: qa internal note', 'Not paid');
  assert.ok(r.closed.includes(A.id) && r.closed.includes(fid), JSON.stringify(r));
  const t = await taOf(A.id); assert.equal(t.status, 'closed'); assert.doesNotMatch(t.closed_reason, /qa internal note/);
  assert.equal((await fsRow(A.id)).phase, 'closed'); assert.equal((await fsRow(fid)).phase, 'closed');
});
T2('competitions: a perps competition account closes while its competition is not live, and comp kind comes from createAccount', async () => {
  const comp = 'qaw-comp-' + crypto.randomBytes(3).toString('hex'); const A = await buy({ acct: { comp } }); assert.equal(A.ta.kind, 'comp');
  const out = await require('../../server/comps').perpsFollow(comp); assert.ok(out.closed.includes(A.id), JSON.stringify(out));
  assert.equal((await taOf(A.id)).status, 'closed'); assert.equal((await taOf(A.id)).closed_reason, 'Competition ended');
  const again = await require('../../server/comps').perpsFollow(comp); assert.deepEqual(again.closed, []);
});
T2('closing with a held position and no live price is refused, not written: the refund path alerts and moves on', async () => {
  px('BTC-PERP', 100); const A = await buy();
  await E.placeOrder(A.ta.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'buy', sz: 10 });
  F.Q.get('BTC-PERP').halted = true;
  await assert.rejects(PW.close(A.id, { reason: 'qa' }), (e) => e.status === 409);
  assert.equal((await taOf(A.id)).status, 'active');
  F.Q.get('BTC-PERP').halted = false; const c = await PW.close(A.id, { reason: 'qa' }); assert.equal(c.status, 'closed');
});

// ---------- 3. caps ----------
T2('per-trader caps: open evaluations up to $400,000 and funded up to $200,000; staff wording for grants; competition accounts do not count', async () => {
  const u = await mkUser(); const cat = await core.catalog();
  for (let i = 0; i < 3; i++) await buy({ uid: u.id, acct: { size: 100000 } });
  await buy({ uid: u.id, acct: { comp: 'qaw-comp-cap', size: 100000 } });
  await pay.checkCaps(u.id, [{ plan: 'classic', size: 100000, qty: 1 }], cat);
  await assert.rejects(pay.checkCaps(u.id, [{ plan: 'classic', size: 5000, qty: 1 }, { plan: 'classic', size: 100000, qty: 1 }], cat), (e) => e.status === 409 && /evaluation accounts can total up to \$400,000/.test(e.message) && /\$300,000 open/.test(e.message));
  await assert.rejects(pay.checkLimits({ id: u.id, country: '' }, [{ plan: 'classic', size: 200000, qty: 1 }]), /\$400,000/);
  await buy({ uid: u.id, acct: { kind: 'funded', size: 200000 } });
  await assert.rejects(pay.checkCaps(u.id, [{ plan: 'classic', size: 5000, qty: 1, kind: 'funded' }], cat, { staff: true }), (e) => /This trader's open funded accounts total \$200,000/.test(e.message));
  // a catalog without traderCaps (the old futures one) has no caps
  await pay.checkCaps(u.id, [{ plan: 'classic', size: 200000, qty: 5 }], Object.assign({}, cat, { traderCaps: undefined }));
});

// ---------- 4. finance ----------
T2('finance: the ledger, the boot list and the account view count amount + fee_refund', async () => {
  const A = await buy({ acct: { kind: 'funded' } }); const code = 'PO-QAW' + crypto.randomBytes(3).toString('hex').toUpperCase();
  await db.q("INSERT INTO payouts(code,user_id,account_id,number,gross,split,amount,fee_refund,status,method,rail,requested_at,paid_at) VALUES($1,$2,$3,1,500,80,400,49,'paid','Rise','Rise',now(),now())", [code, A.uid, A.id]);
  const led = await api(STAFF.finance, 'GET', '/ledger/page?type=Payout&q=' + code.replace(/^PO-/, ''));
  assert.equal(led.status, 200, JSON.stringify(led.body)); const row = led.body.rows.find((x) => x.ref.startsWith(code)); assert.ok(row); assert.equal(row.amt, -449);
  const full = await api(STAFF.finance, 'GET', '/accounts/' + A.id + '/full'); assert.equal(full.status, 200, JSON.stringify(full.body).slice(0, 300));
  const p = full.body.payouts.find((x) => x.code === code); assert.equal(p.amount, 400); assert.equal(p.feeRefund, 49); assert.equal(p.payTotal, 449);
});

// ---------- 5. validation on save ----------
T2('settings save: Perps Payouts refuses invalid values (admin only key) and stores the normalized object', async () => {
  const old = (await db.one("SELECT v FROM kv WHERE k='store.payouts.perps'")); await kvSet('store.payouts.perps', old ? old.v : undefined);
  let r = await api(STAFF.admin, 'PUT', '/store/payouts.perps', { value: { bestDayPct: 40 } }); assert.equal(r.status, 400); assert.match(r.body.error, /Best day limit/);
  r = await api(STAFF.admin, 'PUT', '/store/payouts.perps', { value: { bestDayPct: 0.35, payoutMin: 75 } }); assert.equal(r.status, 200, JSON.stringify(r.body));
  const v = (await db.one("SELECT v FROM kv WHERE k='store.payouts.perps'")).v; assert.equal(v.bestDayPct, 0.35); assert.equal(v.payoutMin, 75); assert.equal(v.capFirstN, 3);
  r = await api(STAFF.risk, 'PUT', '/store/payouts.perps', { value: { bestDayPct: 0.3 } }); assert.equal(r.status, 403);
});

// ---------- 6. admin fields ----------
T2('admin fields: engine on the account view and the ticket, trade health, Trades tab from trade_fills (UTC)', async () => {
  px('BTC-PERP', 100); const A = await buy();
  await E.placeOrder(A.ta.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'buy', sz: 10 });
  px('BTC-PERP', 110); await E.placeOrder(A.ta.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'sell', sz: 10 });
  const full = await api(STAFF.support, 'GET', '/accounts/' + A.id + '/full'); assert.equal(full.status, 200);
  const en = full.body.engine; assert.equal(en.id, A.ta.id); assert.equal(en.status, 'active'); assert.equal(en.equity, 50100); assert.equal(en.dayStartEquity, 50000);
  assert.deepEqual(en.lines, { max: 47000, daily: 48500, target: 55000 }); assert.equal(en.lev.btc_eth, 10); assert.equal(en.lev.fx, 0); assert.ok('closed_reason' in en);
  const fid = await futures(A.uid); assert.equal((await api(STAFF.support, 'GET', '/accounts/' + fid + '/full')).body.engine, null);
  const tr = await api(STAFF.support, 'GET', '/accounts/' + A.id + '/trades'); assert.equal(tr.status, 200); assert.equal(tr.body.perps, true); assert.equal(tr.body.tz, 'UTC'); assert.equal(tr.body.total, 2);
  assert.equal(tr.body.rows[0].instrument, 'BTC-PERP'); assert.equal(tr.body.rows[0].pnl, 100); assert.equal(tr.body.sum, 100); assert.equal(tr.body.rows[0].day, new Date().toISOString().slice(0, 10));
  // Engine Loop (Last Tick): the engine's own last price-loop / day-roll pass (engine.lastTick), not the last account change
  const before = E.lastTick().at; await E.sweep(); const tick = E.lastTick();
  const hl = await api(STAFF.finance, 'GET', '/health'); assert.equal(hl.status, 200); const T = hl.body.trade;
  assert.ok(T.engine && T.engine.at); assert.equal(T.engine.at, tick.at.toISOString()); assert.equal(T.engine.price, tick.price.toISOString()); assert.ok(!before || tick.at >= before); assert.ok(T.outbox && Number.isInteger(T.outbox.pending)); assert.ok(T.dayRoll && 'ok' in T.dayRoll); assert.ok('priceFeed' in T);
  const tk = await db.one("INSERT INTO tickets(user_id,subject,category,channel,status,priority) VALUES($1,'qa','account','Email','open','normal') RETURNING id", [A.uid]);
  const tg = await api(STAFF.support, 'GET', '/tickets/' + tk.id); assert.equal(tg.status, 200, JSON.stringify(tg.body));
  const ta = tg.body.accounts.find((x) => x.id === A.id); assert.equal(ta.engine.id, A.ta.id); assert.equal(tg.body.accounts.find((x) => x.id === fid).engine, null);
  // a trader session never reaches it
  const tu = await db.one('SELECT * FROM users WHERE id=$1', [A.uid]); assert.equal((await api(tu, 'GET', '/tickets/' + tk.id)).status, 403);
});
T2('QA fixes: Futures Platforms lists futures accounts only; the account view, profile and dashboard count fills (never trades rows too); support topics', async () => {
  px('BTC-PERP', 100); const A = await buy(); const fid = await futures(A.uid);
  await E.placeOrder(A.ta.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'buy', sz: 10 });
  px('BTC-PERP', 103); await E.placeOrder(A.ta.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'sell', sz: 10 });
  // a futures trades row on the perps account (what the old mock seed wrote next to its fills) and a real one on the futures account
  const today = R.utcDay();
  await db.q("INSERT INTO trades(account_id,ts,day,instrument,side,qty,pnl,hold_min) VALUES($1,now(),$2,'BTC-PERP','Buy',10,30,5),($3,now(),$2,'ES','Buy',1,50,7)", [A.id, today, fid]);
  try {
    // Trading Platforms > Futures Platforms (Read Only): era=futures has the futures account only; era=trade the perps one
    const ids = (x) => { assert.equal(x.status, 200, JSON.stringify(x.body)); return x.body.rows.map((r) => r.id); };
    const mineF = await api(STAFF.risk, 'GET', '/accounts/page?era=futures&q=' + encodeURIComponent((await db.one('SELECT tid FROM users WHERE id=$1', [A.uid])).tid));
    assert.deepEqual(ids(mineF), [fid]);
    const mineT = await api(STAFF.risk, 'GET', '/accounts/page?era=trade&q=' + encodeURIComponent((await db.one('SELECT tid FROM users WHERE id=$1', [A.uid])).tid));
    assert.deepEqual(ids(mineT), [A.id]);
    assert.equal((await api(STAFF.support, 'GET', '/accounts/page?era=futures')).status, 403);
    // account view: trades today and Days Traded from the fills (UTC), the trades row not counted
    const full = (await api(STAFF.support, 'GET', '/accounts/' + A.id + '/full')).body;
    assert.equal(full.tradesToday, 2); assert.equal(full.engine.tradesToday, 2); assert.equal(full.engine.daysTraded, 1); assert.equal(full.view.days, 1); assert.equal(full.engine.positions, 0);
    assert.equal((await api(STAFF.support, 'GET', '/accounts/' + fid + '/full')).body.tradesToday, 1, 'a futures account still counts its trades rows');
    // profile (Trading at a Glance): one round trip from the fills plus the futures trade; the perps account's trades row is left out
    const ex = (await api(STAFF.admin, 'GET', '/users/' + A.uid + '/extra')).body;
    const tr = ex.trades.filter((t) => t.account_id === A.id); assert.equal(tr.length, 1); assert.equal(tr[0].perps, true); assert.equal(tr[0].pnl, 30); assert.equal(tr[0].side, 'Long'); assert.ok(Number.isInteger(tr[0].hold_min));
    assert.equal(ex.trades.filter((t) => t.account_id === fid).length, 1);
    // trader dashboard: the perps account's trades are its round trips only
    const u = await db.one('SELECT * FROM users WHERE id=$1', [A.uid]); const bt = await require('../../server/trader').boot(u, null, '');
    const T = bt.TRADES.filter((t) => t.acct === A.id); assert.equal(T.length, 1); assert.match(T[0].t, /UTC/);
    // support: FundedSky Trade is a topic traders see and can send; the old name is still accepted
    const S = require('../../server/support');
    assert.equal(await S.topic('FundedSky Trade'), 'FundedSky Trade'); assert.equal(await S.topic('fundedsky trade'), 'FundedSky Trade'); assert.equal(await S.topic('Platform and Login'), 'Platform and Login'); assert.equal(await S.topic('Nonsense Topic'), null);
    assert.ok(bt.TOPICS.includes('FundedSky Trade')); assert.ok(!bt.TOPICS.includes('Platform and Login'));
    const tk = await S.openTicket(u, { subject: 'Leverage question', body: 'How do I change leverage?', category: 'FundedSky Trade' }); assert.equal((await db.one('SELECT category FROM tickets WHERE id=$1', [tk.id])).category, 'FundedSky Trade');
  } finally { await db.q('DELETE FROM trades WHERE account_id = ANY($1)', [[A.id, fid]]); }
});
T2('saved replies: reset once to the new defaults only when they are the old futures defaults; edited lists are kept and logged', async () => {
  const old = await db.one("SELECT v FROM kv WHERE k='store.support.macros'"); await kvSet('store.support.macros', old ? old.v : undefined); await kvSet('migr.supportmacros.perps.v1', undefined);
  // the old defaults (from git history), use counts changed: never an edit
  const src = fs.readFileSync(path.join(__dirname, 'fixtures', 'support_macros_futures.json'), 'utf8'); const L = JSON.parse(src).map((m) => Object.assign({}, m, { uses: 7 }));
  assert.equal(PW.macrosFp(L), PW.MACROS_OLD_FP);
  await db.q("INSERT INTO kv(k,v) VALUES('store.support.macros',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(L)]);
  assert.equal(await PW.macrosOnce(), 'reset'); assert.equal(await db.one("SELECT 1 FROM kv WHERE k='store.support.macros'"), null);
  assert.equal(await PW.macrosOnce(), null, 'claimed once');
  // edited: kept
  await db.q("DELETE FROM kv WHERE k='migr.supportmacros.perps.v1'"); const E2 = L.map((m, i) => (i ? m : Object.assign({}, m, { body: m.body + ' Edited.' })));
  await db.q("INSERT INTO kv(k,v) VALUES('store.support.macros',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(E2)]);
  assert.equal(await PW.macrosOnce(), 'kept'); assert.equal((await db.one("SELECT v FROM kv WHERE k='store.support.macros'")).v.length, L.length);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='support.macros.kept' AND created_at > now() - interval '1 minute'"));
  await db.q("DELETE FROM audit WHERE action IN ('support.macros.kept','support.macros.reset') AND created_at > now() - interval '5 minutes'");
});

// ---------- 7. rule simulator ----------
T2('/risk/simulate on a perps size: target, daily loss and static Max Loss only; no minimum days or consistency', async () => {
  px('BTC-PERP', 100); const A = await buy({ acct: { size: 5000 } });
  // a 30 loss on a $5,000 Classic (max loss 6% = 300, daily 3% = 150): no breach now, a breach with a $20 daily loss
  await E.placeOrder(A.ta.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'buy', sz: 3 });
  px('BTC-PERP', 90); await E.placeOrder(A.ta.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'sell', sz: 3 });
  let r = await api(STAFF.risk, 'POST', '/risk/simulate', { size: 5000 }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.perps, true); assert.deepEqual(Object.keys(r.body.now).sort(), ['dll', 'maxLoss', 'target']); assert.ok(r.body.evaluations >= 1);
  const base = r.body.current.breaches;
  r = await api(STAFF.risk, 'POST', '/risk/simulate', { size: 5000, rules: { target: r.body.now.target, dll: 20, maxLoss: r.body.now.maxLoss } });
  assert.ok(r.body.changed.breaches >= base + 1, 'a $20 daily loss breaches at least this test account too (sample data may add more)'); assert.deepEqual(r.body.changedKeys, ['dll']);
  r = await api(STAFF.risk, 'POST', '/risk/simulate', { size: 5000, rules: { target: 500, dll: 150, maxLoss: 0 } }); assert.equal(r.status, 400); assert.equal(r.body.error, 'Max Loss must be above zero.');
  assert.ok(!r.body.now || !('minDays' in r.body.now));
});
