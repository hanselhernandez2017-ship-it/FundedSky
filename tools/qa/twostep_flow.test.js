#!/usr/bin/env node
// Two-step evaluations, the account flow (docs/plans/two-step-plan.md section 3, lane "twostep-flow"):
//   - Phase 1's pass opens exactly one Phase 2 (core.openPhase2 from the bridge's 'passed' outbox row): a retried row, a second call
//     and concurrent calls with the sweep all give the same one; Phase 1 closes with no passed_at, credits, Passed/Agreement email
//   - Phase 2: stage 2, the same order, fees and trader, the baked Phase 2 snapshot (5% target) on its trade account, steps.root
//   - Phase 1 is refused by the agreement (signAgreement, agreementReady, the activation order), funding (activateFunded, fundState,
//     staffFund) and payouts (requestPayout, before any identity check: KYC is asked at the first payout, which Phase 1 never reaches)
//   - Phase 2's pass is the ordinary pass (credits, Passed and Agreement emails); the agreement opens the funded account with
//     steps.root, the set's funded rules and Fee Back from the order; an open chargeback on the order stops its payouts (rules.cbFor)
//   - the sweep (bridge.openMissingPhase2) opens a Phase 2 the outbox missed, once, after its grace period
//   - one-step evaluations pass and fund exactly as before; trade account labels say Phase 1 / Phase 2
//   - a refund or chargeback on the order stops Phase 2 (held while it may still go back, Phase 1 closed once final); openPhase2 locks
//     the order, so a refund's claim waits and then finds Phase 2; a refund closes Phase 2 and the funded account two levels down
//   - the sweep reads two-step rows only, so passed 1-Step evaluations never crowd a stuck Phase 1 out
//   - the phase2 email's loss limits come from Phase 2's own snapshot; no ordinary 'ready' email for Phase 2
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/twostep_flow.test.js
//
// Local database only (localhost, fs or fs_<lane>), with a fake price feed; stop the lane server first (its outbox would deliver the
// rows these tests deliver by hand). Two-step plans are Draft, so accounts are made directly (no checkout). Test users have
// *.fundedsky.test addresses (mail.t is replaced by a recorder here; nothing is sent). Everything it makes is removed at the end.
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

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, core, B, E, F, M, PW, I; const USERS = []; const SENT = []; const ALERTS = []; let mailT = null; let alertF = null;
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e7, bookMaxAge: 3000 };
const PRICE = 360;
function px(m, p) { F.Q.set(m, { id: m, mid: p, mark: p, oracle: p, bid: p, ask: p, oi: 1e9, funding: 0, halted: false, haltWhy: '' }); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
const cid = () => 'ts' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,kyc_status) VALUES($1,$2,'x','TwoStep Test','trader',$3,$4) RETURNING id", ['T-TS' + tag, 'twostep-' + tag + '@qa.fundedsky.test', o.verified !== false, o.kyc || 'none']);
  USERS.push(u.id); return u.id;
}
// A paid order for one account (as core.fulfilOrder leaves it: meta.accounts), and the account made directly (the plan is Draft)
async function buy(o = {}) {
  const uid = o.uid || await mkUser(o); const plan = o.plan || 'classic2'; const size = o.size || 50000;
  const ord = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,provider,paid_at) VALUES($1,$2,'evaluation',$3,$4,$4,'paid','test',now()) RETURNING id",
    ['FS-ORD-QA' + crypto.randomBytes(5).toString('hex'), uid, JSON.stringify([{ plan, size, qty: 1, unit: PRICE, activation: 0, reset: 0 }]), PRICE]);
  const id = await db.tx((c) => core.createAccount(c, { userId: uid, orderId: ord.id, plan, size, addons: o.addons || [], fees: { price: PRICE, activation: 0, reset: 0 } }));
  await db.q("UPDATE orders SET meta = meta || $2 WHERE id=$1", [ord.id, JSON.stringify({ fulfilled: true, accounts: [id] })]);
  const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  return { uid, id, ta, order: ord.id };
}
const fsRow = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
const kids = (id) => db.all('SELECT * FROM accounts WHERE parent_id=$1', [id]);
const count = async (sql, args) => (await db.one(sql, args)).n;
const mails = (uid, key) => SENT.filter((x) => x.uid === uid && (!key || x.key === key));
// Engine pass: long then flat at a profit of gain dollars (1000 BTC from 100)
async function trade(ta, gain) {
  px('BTC-PERP', 100); await E.placeOrder(ta.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1000 }));
  px('BTC-PERP', 100 + gain / 1000); await E.placeOrder(ta.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1000 })); px('BTC-PERP', 100);
}
// The bridge drains on its own when the engine reports a row; tests wait for it and run it again
const settle = async () => { await B.drain(); await B.drain(); };

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge'); M = require('../../server/mail'); PW = require('../../server/perpsw');
  mailT = M.t; M.t = (key, uid, vars) => { SENT.push({ key, uid, vars }); };
  I = require('../../server/integrations'); alertF = I.alert; I.alert = async (kind, text) => { ALERTS.push({ kind, text }); };
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); px('BTC-PERP', 100);
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }); B.use(E); PW.setEngine(E);
  const cat = await core.catalog(true);
  assert.ok(R.isTwoStep(cat, 'classic2'), 'the lane catalog has the Draft two-step plans (lane twostep-catalog)');
  assert.ok(R.isPerps(cat, { plan: 'classic2', size: 50000 }));
});
test.after(async () => {
  if (!DB_OK) return;
  M.t = mailT; I.alert = alertF; await B.drain().catch(() => {});
  const ocodes = (await db.all('SELECT code FROM orders WHERE user_id = ANY($1)', [USERS])).map((x) => x.code);
  const ids = (await db.all('SELECT id FROM accounts WHERE user_id = ANY($1)', [USERS])).map((x) => x.id);
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1)', [USERS])).map((x) => 'T' + x.id);
  const codes = (await db.all('SELECT code FROM payouts WHERE user_id = ANY($1)', [USERS])).map((x) => x.code);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [ids.concat(tids, codes, ocodes)]);
  await db.q('DELETE FROM payouts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM days WHERE account_id = ANY($1)', [ids]);
  await db.q('DELETE FROM trade_accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q("DELETE FROM accounts WHERE user_id = ANY($1) AND kind='funded'", [USERS]);
  await db.q('DELETE FROM accounts WHERE user_id = ANY($1) AND stage=2', [USERS]);
  await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});

let FLOW = null; // the account chain of the main test, read by the later ones

T2('Phase 1 pass opens exactly one Phase 2 (outbox retried, called again, run with the sweep); no funded steps on Phase 1', async () => {
  const A = await buy(); const cat = await core.catalog();
  let a = await fsRow(A.id); assert.equal(a.stage, 1); assert.equal(core.isPhase1(cat, a), true);
  assert.equal(A.ta.rules.target, 4000, 'Phase 1: 8% of 50K'); assert.equal(A.ta.rules.lines.target, 54000);
  await trade(A.ta, 5000);
  a = await fsRow(A.id);
  // the mirror passes it; passed_at stays empty (certificates, recaps and milestones count the final pass only)
  assert.ok(['passed', 'closed'].includes(a.phase)); assert.ok(a.steps.passed); assert.equal(a.passed_at, null);
  assert.equal((await db.one("SELECT meta FROM audit WHERE action='rule.pass' AND target=$1", [A.id])).meta.phase, 1);
  await settle();
  a = await fsRow(A.id); const K = await kids(A.id);
  assert.equal(K.length, 1, 'one Phase 2'); const p2 = K[0];
  assert.equal(a.phase, 'closed'); assert.equal(a.steps.phase2, p2.id); assert.equal(a.passed_at, null);
  assert.equal(p2.kind, 'evaluation'); assert.equal(p2.stage, 2); assert.equal(p2.phase, 'active'); assert.equal(p2.user_id, A.uid); assert.equal(p2.order_id, A.order);
  assert.equal(p2.plan, 'classic2'); assert.equal(+p2.size, 50000); assert.equal(+p2.balance, 50000); assert.deepEqual(p2.fees, { price: PRICE, activation: 0, reset: 0 }); assert.equal(p2.ovr, null);
  assert.equal(p2.steps.root, A.id); assert.equal(p2.steps.phase1.id, A.id); assert.equal(p2.steps.phase1.balance, 55000); assert.equal(p2.steps.phase1.passed_at, a.steps.passed); assert.equal(p2.steps.phase1.trade, 'T' + A.ta.id);
  // nothing of the final pass on Phase 1: no credits, no "You passed X!" bell, no Passed, Agreement or Funded email
  assert.equal(await count("SELECT count(*)::int n FROM points_log WHERE user_id=$1", [A.uid]), 0);
  assert.equal(await count('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `You passed ${A.id}!`]), 0);
  assert.equal(await count('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `You passed Phase 1 of ${A.id}`]), 1);
  for (const k of ['passed', 'agreement', 'funded', 'actfee']) assert.equal(mails(A.uid, k).length, 0, 'no ' + k + ' email');
  assert.equal(mails(A.uid, 'phase2').length, 1, "the 'phase2' email is asked for once (mail.sendT skips it until the template exists)");
  assert.equal(mails(A.uid, 'phase2')[0].vars.account, p2.id);
  // its loss limits are Phase 2's own (classic2 50K: 4% daily, 8% max), and no ordinary 'ready' email for Phase 2
  const pv = mails(A.uid, 'phase2')[0].vars; assert.equal(pv.dll, '$2,000'); assert.equal(pv.max_loss, '$4,000');
  assert.equal(M.fillVars('phase2', Object.assign({}, pv)).limits_line, 'Your daily loss limit is $2,000 and your max loss is $4,000.');
  assert.equal(mails(A.uid, 'ready').length, 0);
  assert.equal(await count("SELECT count(*)::int n FROM audit WHERE action='account.phase2' AND target = ANY($1)", [[A.id, p2.id]]), 2);
  // the outbox row again, a second call and three at once with the sweep: still one Phase 2, nothing sent again
  const ev = await db.one("SELECT id FROM trade_events WHERE fs_account=$1 AND kind='passed'", [A.id]);
  await db.q('UPDATE trade_events SET done_at=NULL WHERE id=$1', [ev.id]); assert.equal(await B.deliverOne(ev.id), true);
  assert.deepEqual(await core.openPhase2(null, A.id), { id: p2.id, created: false });
  const all = await Promise.all([core.openPhase2(null, A.id), core.openPhase2(null, A.id), B.openMissingPhase2({ graceMs: 0 })]);
  assert.equal(all[0].id, p2.id); assert.equal(all[1].id, p2.id); assert.equal(all[2].opened.length, 0);
  assert.equal((await kids(A.id)).length, 1); assert.equal(mails(A.uid, 'phase2').length, 1);
  // Phase 2 trades on FundedSky Trade with the Phase 2 target (5%) and Phase 1's loss limits
  const t2 = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [p2.id]);
  assert.equal(t2.kind, 'eval'); assert.equal(t2.status, 'active'); assert.equal(t2.rules.target, 2500); assert.deepEqual(t2.rules.lines, { max: 46000, target: 52500 });
  assert.equal(t2.rules.stage, 2); assert.equal(t2.rules.dll, 2000);
  const r2 = R.rulesFor(cat, p2); assert.equal(r2.target, 2500); assert.equal(r2.stage, 2); assert.equal(R.stageOf(p2), 2); assert.equal(p2.rs.o.stage, 2);
  assert.equal(core.isPhase1(cat, p2), false);
  // reconcile: Phase 1 passed on the trade side, closed with a child here, is no drift
  const rep = await B.reconcile(); assert.equal(rep.all.filter((x) => [A.id, p2.id].includes(x.account)).length, 0);
  FLOW = { A, p2, t2 };
});

T2('concurrent: two openPhase2 calls and the sweep at once on a passed Phase 1 open one Phase 2', async () => {
  const A = await buy();
  await db.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [A.id, JSON.stringify({ passed: new Date(Date.now() - 600e3).toISOString() })]);
  const all = await Promise.all([core.openPhase2(null, A.id), core.openPhase2(null, A.id), B.openMissingPhase2({ graceMs: 0 }), core.openPhase2(null, A.id)]);
  const K = await kids(A.id); assert.equal(K.length, 1);
  const created = [all[0], all[1], all[3]].filter((x) => x.created).length + all[2].opened.length; assert.equal(created, 1, 'exactly one call created it');
  assert.ok([all[0], all[1], all[3]].every((x) => x.id === K[0].id));
  assert.equal(await count('SELECT count(*)::int n FROM trade_accounts WHERE fs_account=$1', [K[0].id]), 1);
  assert.equal(await count('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `You passed Phase 1 of ${A.id}`]), 1);
});

T2('guards: Phase 1 is refused by the agreement, funding, the activation order and payouts (before any identity check)', async () => {
  const A = await buy({ kyc: 'none' });
  // passed, outbox not run yet: the window in which a trader or staff could try to fund it
  await db.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [A.id, JSON.stringify({ passed: new Date().toISOString() })]);
  const a = await fsRow(A.id);
  await assert.rejects(core.signAgreement(A.uid, A.id), /Phase 1 of a 2-Step evaluation\. There is no agreement to sign yet/);
  await assert.rejects(db.tx((c) => core.activateFunded(c, A.id, A.uid, null)), /Phase 1 of a 2-Step evaluation\. Pass Phase 2/);
  await assert.rejects(db.tx((c) => core.activateFunded(c, A.id, A.uid, null, { staff: true })), /It cannot be funded/);
  await assert.rejects(core.fundState(db, a), /It cannot be funded/);
  const staff = await mkUser(); await assert.rejects(core.staffFund(staff, A.id, 'QA two-step guard'), /It cannot be funded/);
  await assert.rejects(require('../../server/payments').createActivationOrder({ id: A.uid, role: 'trader' }, { account: A.id }), /Pass Phase 2 to get your funded account/);
  // payouts: the Phase 1 refusal comes before the identity check (KYC is asked at the first payout, on the funded account only)
  await assert.rejects(core.requestPayout(A.uid, A.id, 100, null), /Payouts start on the funded account, after you pass Phase 2/);
  // the agreement email is never sent for Phase 1, and the reminders skip it
  const n0 = SENT.length; await core.agreementReady(null, a); assert.equal(SENT.length, n0, 'no agreement email');
  assert.equal(await require('../../server/automations').passedReminders(Object.assign({}, a, { steps: { passed: new Date(Date.now() - 5 * 864e5).toISOString() } }), await core.catalog()), '');
  assert.equal(await count('SELECT count(*)::int n FROM accounts WHERE parent_id=$1', [A.id]), 0, 'nothing opened');
  assert.equal((await fsRow(A.id)).steps.agreement, undefined, 'no signature recorded');
  // still refused once Phase 2 is open (Phase 1 closed)
  await core.openPhase2(null, A.id); await assert.rejects(core.signAgreement(A.uid, A.id), /Phase 1 of a 2-Step/);
});

T2('Phase 2 pass -> agreement -> funded with steps.root, the funded rules and Fee Back from the order; a chargeback stops payouts', async () => {
  assert.ok(FLOW, 'needs the first test'); const { A, p2, t2 } = FLOW; const cat = await core.catalog();
  // +3,000: under Phase 1's 8% ($4,000), over Phase 2's 5% ($2,500)
  await trade(t2, 3000); await settle();
  const b = await fsRow(p2.id); assert.equal(b.phase, 'passed'); assert.ok(b.passed_at, 'the final pass has passed_at (certificate)');
  assert.equal(await count('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `You passed ${p2.id}!`]), 1);
  assert.equal(await count('SELECT count(*)::int n FROM points_log WHERE user_id=$1 AND label=$2', [A.uid, 'Passed ' + p2.id]), 1, 'credits on the final pass');
  assert.equal(mails(A.uid, 'passed').length, 1); assert.equal(mails(A.uid, 'agreement').length, 1); assert.equal(mails(A.uid, 'agreement')[0].vars.account, p2.id);
  assert.equal((await kids(p2.id)).length, 0, 'no Phase 3');
  const out = await core.signAgreement(A.uid, p2.id); assert.ok(out.funded);
  const f = await fsRow(out.funded); assert.equal(f.kind, 'funded'); assert.equal(f.parent_id, p2.id); assert.equal(f.stage, 1);
  assert.equal(f.steps.root, A.id, 'activateFunded copies steps: root reaches the funded account'); assert.ok(f.steps.funded); assert.equal(f.steps.phase1.id, A.id);
  assert.equal(core.isPhase1(cat, f), false, 'a funded account from a two-step is not Phase 1');
  assert.equal((await fsRow(p2.id)).phase, 'closed');
  const ft = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [f.id]); assert.equal(ft.kind, 'funded');
  const set = cat.planRules.classic2[50000].funded; assert.equal(ft.rules.maxLoss, set.maxLoss); assert.equal(ft.rules.dll, set.dll); assert.equal(ft.rules.target, null);
  // Fee Back: the evaluation fee from the order two levels up (Phase 2 carries order_id and fees)
  await B.preload([f]); assert.equal(B._cache.get(f.id).feeCents, PRICE * 100);
  // refunds and chargebacks find all three accounts of the order
  const o = await db.one('SELECT * FROM orders WHERE id=$1', [A.order]);
  assert.deepEqual((await core.accountsForOrder(o)).map((x) => x.id).sort(), [A.id, p2.id, f.id].sort());
  // an open chargeback on the order (meta.accounts names Phase 1 only) stops payouts on the funded account (cbFor via steps.root)
  await db.q("UPDATE orders SET meta = meta || '{\"chargeback\":\"open\"}' WHERE id=$1", [A.order]);
  const os = await db.all("SELECT id, meta FROM orders WHERE user_id=$1 AND meta ? 'chargeback'", [A.uid]);
  assert.equal(R.cbFor(f, os), 'open'); assert.equal(R.cbFor(Object.assign({}, f, { steps: {} }), os), '', 'without root it would not be found');
  await db.q("UPDATE users SET kyc_status='verified' WHERE id=$1", [A.uid]);
  await assert.rejects(core.requestPayout(A.uid, f.id, 100, null), /payment dispute/);
  await db.q("UPDATE orders SET meta = meta || '{\"chargeback\":\"lost\"}' WHERE id=$1", [A.order]);
  await assert.rejects(core.requestPayout(A.uid, f.id, 100, null), /closed after a chargeback/);
});

T2('sweep: a passed Phase 1 whose outbox row was given up gets its Phase 2, once, after the grace period', async () => {
  const A = await buy();
  // hold the bridge's own drain so the 'passed' row stays undelivered, then mark it given up (as after MAX_TRIES)
  await B.drain(); const kicks = E.listeners('outbox'); E.removeAllListeners('outbox');
  try {
    await trade(A.ta, 5000);
    assert.equal((await fsRow(A.id)).phase, 'passed');
    await db.q("UPDATE trade_events SET done_at=now(), last_error='Gave up after 12 tries: test' WHERE fs_account=$1 AND kind='passed'", [A.id]);
  } finally { for (const l of kicks) E.on('outbox', l); }
  assert.equal((await B.openMissingPhase2()).opened.filter((x) => x.phase1 === A.id).length, 0, 'within the grace period: left to the outbox');
  const r = await B.openMissingPhase2({ graceMs: 0 }); assert.deepEqual(r.opened.filter((x) => x.phase1 === A.id).length, 1);
  const K = await kids(A.id); assert.equal(K.length, 1); assert.equal(K[0].stage, 2);
  assert.equal((await B.openMissingPhase2({ graceMs: 0 })).opened.filter((x) => x.phase1 === A.id).length, 0, 'second run: nothing');
  assert.equal((await kids(A.id)).length, 1); assert.equal((await fsRow(A.id)).phase, 'closed');
  assert.equal(mails(A.uid, 'phase2').length, 1); assert.equal(mails(A.uid, 'agreement').length, 0);
  // staff Advance Phase on a Phase 1 goes through the same outbox path
  const S = await buy(); await PW.advance(S.id, { reason: 'QA advance' }); await settle();
  const SK = await kids(S.id); assert.equal(SK.length, 1); assert.equal(SK[0].stage, 2);
  assert.equal((await db.one("SELECT meta FROM audit WHERE action='account.phase2' AND target=$1", [S.id])).meta.via, 'staff');
});

T2('one-step: pass and fund unchanged (no Phase 2); labels', async () => {
  const A = await buy({ plan: 'classic' }); const cat = await core.catalog();
  assert.equal((await fsRow(A.id)).stage, 1); assert.equal(core.isPhase1(cat, await fsRow(A.id)), false);
  await trade(A.ta, 5000); await settle();
  const a = await fsRow(A.id); assert.equal(a.phase, 'passed'); assert.ok(a.passed_at); assert.equal((await kids(A.id)).length, 0);
  assert.equal(await count('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [A.uid, `You passed ${A.id}!`]), 1);
  assert.equal(await count('SELECT count(*)::int n FROM points_log WHERE user_id=$1 AND label=$2', [A.uid, 'Passed ' + A.id]), 1);
  assert.equal(mails(A.uid, 'agreement').length, 1); assert.equal(mails(A.uid, 'phase2').length, 0);
  assert.equal((await db.one("SELECT meta FROM audit WHERE action='rule.pass' AND target=$1", [A.id])).meta.phase, undefined);
  const out = await core.signAgreement(A.uid, A.id); const f = await fsRow(out.funded); assert.equal(f.kind, 'funded'); assert.equal(f.steps.root, undefined);
  // trade account labels (FundedSky Trade picker)
  const L = require('../../server/trade/api').labelOf;
  const CA = require('../../server/catalog'); const nm = CA.displayName('classic2', { cat }); const k = CA.fmtK(50000);
  assert.equal(L({ kind: 'eval' }, { plan: 'classic', size: 50000, kind: 'evaluation', stage: 1 }, cat), `${String(cat.plans.find((p) => p.id === 'classic').name).replace(/ Plan$/, '')} ${k} Evaluation`, 'one-step label as before');
  assert.equal(L({ kind: 'eval' }, { plan: 'classic2', size: 50000, kind: 'evaluation', stage: 1 }, cat), `${nm} ${k} Phase 1`);
  assert.equal(L({ kind: 'eval' }, { plan: 'classic2', size: 50000, kind: 'evaluation', stage: 2 }, cat), `${nm} ${k} Phase 2`);
  assert.equal(L({ kind: 'funded' }, { plan: 'classic2', size: 50000, kind: 'funded', stage: 1 }, cat), `${nm} ${k} Funded`);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const passP1 = (id) => db.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [id, JSON.stringify({ passed: new Date(Date.now() - 600e3).toISOString() })]);
const blockedRows = (id) => db.all("SELECT meta FROM audit WHERE action='account.phase2.blocked' AND target=$1 ORDER BY id", [id]);

T2('refund race: a refunding order or open chargeback holds Phase 2; refunded or charged back closes Phase 1, once, audited and alerted', async () => {
  // refunding: no Phase 2, Phase 1 stays passed, one audit row and one alert however often it is asked
  const A = await buy(); await passP1(A.id); await db.q("UPDATE orders SET status='refunding' WHERE id=$1", [A.order]);
  const a0 = ALERTS.length;
  assert.deepEqual(await core.openPhase2(null, A.id), { id: null, created: false, blocked: 'refunding', closed: false });
  await core.openPhase2(null, A.id); const sw = await B.openMissingPhase2({ graceMs: 0 });
  assert.ok((sw.blocked || []).some((x) => x.phase1 === A.id && x.why === 'refunding')); assert.equal(sw.opened.filter((x) => x.phase1 === A.id).length, 0);
  assert.equal((await kids(A.id)).length, 0); assert.equal((await fsRow(A.id)).phase, 'passed');
  const r1 = await blockedRows(A.id); assert.equal(r1.length, 1); assert.equal(r1[0].meta.why, 'refunding'); assert.equal(r1[0].meta.closed, false);
  assert.equal(ALERTS.slice(a0).filter((x) => x.kind === 'risk' && x.text.includes(A.id)).length, 1);
  // the processor refused the refund (paid again): the next try opens Phase 2
  await db.q("UPDATE orders SET status='paid' WHERE id=$1", [A.order]);
  const r = await core.openPhase2(null, A.id); assert.equal(r.created, true); assert.equal(mails(A.uid, 'phase2').length, 1);
  // open chargeback: held the same way
  const C = await buy(); await passP1(C.id); await db.q("UPDATE orders SET meta = meta || '{\"chargeback\":\"open\"}' WHERE id=$1", [C.order]);
  assert.equal((await core.openPhase2(null, C.id)).blocked, 'chargeback_open'); assert.equal((await fsRow(C.id)).phase, 'passed'); assert.equal((await kids(C.id)).length, 0);
  // refunded, or a lost chargeback: Phase 1 closes here and on FundedSky Trade; asked again, nothing more happens
  const shut = [];
  for (const [how, why, reason] of [["status='refunded', refunded_at=now()", 'refunded', 'Order refunded'], ["meta = meta || '{\"chargeback\":\"lost\"}'", 'chargeback_lost', 'Chargeback']]) {
    const X = await buy(); shut.push(X.id); await passP1(X.id); await db.q(`UPDATE orders SET ${how} WHERE id=$1`, [X.order]);
    assert.deepEqual(await core.openPhase2(null, X.id), { id: null, created: false, blocked: why, closed: true });
    const x = await fsRow(X.id); assert.equal(x.phase, 'closed'); assert.equal(x.breach_reason, reason); assert.equal((await kids(X.id)).length, 0);
    await settle(); assert.equal((await db.one('SELECT status FROM trade_accounts WHERE fs_account=$1', [X.id])).status, 'closed');
    await assert.rejects(core.openPhase2(null, X.id), /has not passed/);
    const rows = await blockedRows(X.id); assert.equal(rows.length, 1); assert.equal(rows[0].meta.closed, true);
    assert.equal(mails(X.uid, 'phase2').length, 0); assert.equal(mails(X.uid, 'acctclosed').length, 1, 'the trader is told the account closed');
  }
  // closed on both sides: no drift
  const rep = await B.reconcile(); assert.equal(rep.all.filter((x) => shut.includes(x.account)).length, 0);
});

T2('lock: openPhase2 holds the order, so a refund claim waits for Phase 2 to commit and then finds it', async () => {
  const A = await buy(); await passP1(A.id);
  let release; const gate = new Promise((r) => { release = r; }); let opened = null; const after = [];
  const t1 = db.tx(async (c) => { opened = await core.openPhase2(c, A.id, { after }); await gate; });
  while (!opened) await sleep(10);
  let claimed = false; const claim = db.q("UPDATE orders SET status='refunding' WHERE id=$1 AND status='paid'", [A.order]).then(() => { claimed = true; });
  await sleep(300); assert.equal(claimed, false, 'the claim waits for the Phase 2 transaction');
  release(); await t1; await claim; assert.equal(claimed, true);
  const o = await db.one('SELECT * FROM orders WHERE id=$1', [A.order]);
  assert.ok((await core.accountsForOrder(o)).some((x) => x.id === opened.id), 'the refund finds Phase 2');
});

T2('refund after Phase 2: closes Phase 2 and the funded account two levels down (even when the preview was read before Phase 2 opened); payouts and funding refuse', async () => {
  const P = require('../../server/payments');
  // funded account two levels down
  const A = await buy(); await passP1(A.id); const p2 = (await core.openPhase2(null, A.id)).id;
  const t2 = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [p2]); await trade(t2, 3000); await settle();
  const f = (await core.signAgreement(A.uid, p2)).funded; assert.ok(f);
  const code = (await db.one('SELECT code FROM orders WHERE id=$1', [A.order])).code;
  const out = await P.refund(null, code, 'QA two-step refund', { external: true }); await settle();
  for (const id of [A.id, p2, f]) assert.equal((await fsRow(id)).phase, 'closed', id);
  assert.ok(out.closed.includes(f));
  await db.q("UPDATE users SET kyc_status='verified' WHERE id=$1", [A.uid]);
  await assert.rejects(core.requestPayout(A.uid, f, 100, null), /not active|closed/);
  await assert.rejects(db.tx((c) => core.activateFunded(c, p2, A.uid, null)), /has not passed/);
  // the race: the refund's preview was read before Phase 2 opened (accountsForOrder without it); the read after the claim finds it
  const Bq = await buy(); await passP1(Bq.id); const q2 = (await core.openPhase2(null, Bq.id)).id;
  const orig = core.accountsForOrder; let n = 0;
  core.accountsForOrder = async (o, c) => { const r = await orig(o, c); return n++ === 0 ? r.filter((x) => x.id !== q2) : r; };
  try {
    const code2 = (await db.one('SELECT code FROM orders WHERE id=$1', [Bq.order])).code;
    const o2 = await P.refund(null, code2, 'QA two-step refund race', { external: true }); await settle();
    assert.ok(n >= 2, 'read again after the claim'); assert.ok(o2.closed.includes(q2), 'Phase 2 closed by the refund');
  } finally { core.accountsForOrder = orig; }
  assert.equal((await fsRow(q2)).phase, 'closed'); assert.equal((await db.one('SELECT status FROM trade_accounts WHERE fs_account=$1', [q2])).status, 'closed');
});

T2('sweep: a stuck Phase 1 is found behind 250 passed 1-Step evaluations waiting for their agreement', async () => {
  const O = await buy({ plan: 'classic' }); const tag = crypto.randomBytes(3).toString('hex');
  await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', 'QA1S-' || $2 || '-' || g, 'phase', 'passed',
    'created_at', now() - interval '60 days', 'steps', jsonb_build_object('passed', now() - interval '59 days')))).* FROM accounts a, generate_series(1, 250) g WHERE a.id=$1`, [O.id, tag]);
  assert.equal(await count("SELECT count(*)::int n FROM accounts WHERE id LIKE $1 AND phase='passed'", ['QA1S-' + tag + '-%']), 250);
  const S = await buy(); await passP1(S.id);
  const r = await B.openMissingPhase2({ graceMs: 0, limit: 200 });
  assert.equal(r.opened.filter((x) => x.phase1 === S.id).length, 1, 'the stuck Phase 1 gets its Phase 2');
  assert.equal(r.opened.filter((x) => /^QA1S-/.test(x.phase1)).length, 0);
  assert.equal(await count("SELECT count(*)::int n FROM accounts WHERE parent_id LIKE $1", ['QA1S-' + tag + '-%']), 0, 'one-step rows untouched');
});

T2('phase2 email: the limits line follows the values given (no daily loss limit too); the sample renders it', async () => {
  assert.equal(M.DEFS.E.phase2.st[0][1], '{target_sent} {limits_line}');
  assert.equal(M.fillVars('phase2', { max_loss: '$4,000', dll: '' }).limits_line, 'Your max loss is $4,000. There is no daily loss limit.');
  assert.equal(M.fillVars('phase2', {}).limits_line, '');
  const v = await M.sample('phase2', null); assert.equal(v.limits_line, 'Your daily loss limit is $2,000 and your max loss is $4,000.');
  const e = Object.assign({ id: 'phase2' }, M.DEFS.E.phase2); const html = M.render(e, Object.assign({}, v, { url: 'https://fundedsky.com/app', unsub: '#', prefs: '#' }), { name: 'FundedSky', address: '', support: 'support@fundedsky.com', legal: '' });
  assert.match(html, /Your daily loss limit is \$2,000 and your max loss is \$4,000\./); assert.doesNotMatch(html, /stay the same as in Phase 1/);
});
