#!/usr/bin/env node
// Payout guards (lane night-payout, nightly C-money items 1, 2, 4 and 10):
//   1. The consistency rule counts the day still open: best day = max(cycle_best, today_pnl), as rules.closeDay will count it
//      (rules.cycleBest), in the payout quote, the request, the dashboard (trader.acctView) and the risk scan.
//   2. Staff never act on their own payout: approve (first or second), Mark Sent, mark failed, retry, release, a batch, Rise
//      (core.selfCheck), and Pay All Due skips their own affiliate commission.
//   3. A suspended or banned trader's payout is not approved, sent in a batch or by Rise, or retried (core.payStop). Staff Mark Sent
//      still records it (a hand-sent payout may already have left; denying it then would pay twice), also on an account a ban
//      closed (closeTrader), and the audit entry keeps the trader's status. A refused Mark Sent never tells staff to deny.
//   5. A first approval the trader gave on their own payout does not count, and staff never change their own affiliate record.
//   4. A split boost cannot be redeemed on an account with a payout open (it would be lost when that payout is paid).
//   6. Record Hand-Sent Payout (core.sendCheck, HAND_OK): staff Mark Sent with sentAlready and a reason of 10+ characters records a
//      payout past a breach, a closure, a dispute or chargeback, Pause Payouts, a compliance hold or the balance check, with
//      { override, overrides, reason } on payout.pay, a Finance alert (and a Compliance one for a compliance hold), no points, no
//      Discord post and no review. Without both the refusal stays; approve, retry, batches and canSend refuse as before; a staff
//      pause, the daily limit and the self check are never passed; Support and the payout's own trader are refused.
//
//   node --test tools/qa/payout_guard.test.js                                                     (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/payout_guard.test.js
//   FS_E2E=http://127.0.0.1:<lane port> DATABASE_URL=... node --test tools/qa/payout_guard.test.js  (also over HTTP, lane running)
//
// The database must be local (localhost, named fs or fs_<lane>); never production or Railway. Everything this makes is tagged
// PGT-<run> (example.invalid addresses) and removed at the end, except audit entries.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const E2E = DB_OK && /^http:\/\/(127\.0\.0\.1|localhost):(80|81\d\d)$/.test(process.env.FS_E2E || '') ? process.env.FS_E2E : '';

const R = require('../../server/rules');
const { DEFAULT_CATALOG } = require('../../server/catalog');
const P26 = require('../../server/plans2026');
const { tradeDate } = require('../../server/util');

// ---------- pure: the reviewer's case on the 2026 catalog ----------
const CAT26 = P26.buildCatalog(DEFAULT_CATALOG);
function freshFunded(cat, extra) {
  const rs = R.snapshot(cat, 'essential', 50000);
  const a = { id: 'FS-50K-T', plan: 'essential', size: 50000, kind: 'funded', phase: 'active', rs, addons: [], perks: {}, payout_count: 0, paid_total: 0, today_pnl: 0, halted_today: false,
    days_traded: 0, best_day: 0, cycle_best: 0, cycle_win_days: 0, cycle_scalp: 0, scalp_profit: 0, sim: {}, ...(extra || {}) };
  return Object.assign(a, R.initialState(cat, a));
}
const tr = (pnl, iso, hh) => ({ ts: new Date(`${iso}T${hh}:00:00-05:00`), instrument: 'ES', side: 'Long', qty: 1, pnl, hold_min: 30, tag: '' });
const PAST = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27', '2026-11-30'];
function fiveDays(cat, a) { for (const iso of PAST) { a = R.applyTrade(cat, a, tr(300, iso, '11')).a; a = R.closeDay(cat, a, iso, 1).a; } return a; }
const cons = (q) => q.checks.find((c) => c.k === 'cons');
const CONS40 = 'Best day at or under 40% of cycle profit';

test('rules: 50K Essential funded has the 40% rule (the case below depends on it)', () => {
  const r = R.rulesFor(CAT26, freshFunded(CAT26));
  assert.equal(r.kind, 'funded'); assert.equal(r.consistency, 40); assert.equal(r.consOff, false); assert.equal(r.winDays, 5);
});
test('reviewer case: 5 closed days of +$300, then +$4,000 by 11 AM: the payout quote refuses, as it will after the close', () => {
  let a = fiveDays(CAT26, freshFunded(CAT26));
  assert.equal(a.cycle_win_days, 5); assert.equal(Number(a.cycle_best), 300);
  const day = '2026-12-01';
  for (const [p, hh] of [[1500, '09'], [1500, '10'], [1000, '10']]) a = R.applyTrade(CAT26, a, tr(p, day, hh)).a;
  assert.equal(Number(a.today_pnl), 4000);
  const q = R.payoutQuote(CAT26, a);
  assert.equal(q.ok, false); assert.equal(q.best, 4000); assert.equal(q.cycleProfit, 5500);
  assert.equal(cons(q).have, 73); assert.equal(cons(q).ok, false); assert.ok(q.reasons.includes(CONS40), q.reasons.join(' | '));
  // the gap this closes: with today's P&L left out the same account was allowed
  assert.equal(R.payoutQuote(CAT26, { ...a, today_pnl: 0 }).ok, true);
  const closed = R.closeDay(CAT26, a, day, 3).a; const q2 = R.payoutQuote(CAT26, closed);
  assert.equal(Number(closed.cycle_best), 4000); assert.equal(q2.ok, false); assert.equal(cons(q2).have, cons(q).have); assert.deepEqual(q2.reasons, q.reasons);
});
test('a small open day, or a losing one, does not change the answer', () => {
  const base = fiveDays(CAT26, freshFunded(CAT26));
  const up = R.applyTrade(CAT26, base, tr(200, '2026-12-01', '10')).a; const qu = R.payoutQuote(CAT26, up);
  assert.equal(qu.ok, true, qu.reasons.join(' | ')); assert.equal(qu.best, 300); assert.equal(cons(qu).have, 18);
  const down = R.applyTrade(CAT26, base, tr(-100, '2026-12-01', '10')).a; const qd = R.payoutQuote(CAT26, down);
  assert.equal(qd.best, 300); assert.equal(R.cycleBest(down), 300);
});
test('Daily Payouts: no consistency check mid-day either', () => {
  let a = fiveDays(CAT26, freshFunded(CAT26, { addons: ['daily'] }));
  a = R.applyTrade(CAT26, a, tr(4000, '2026-12-01', '10')).a;
  const q = R.payoutQuote(CAT26, a); assert.equal(cons(q), undefined); assert.ok(!q.reasons.includes(CONS40));
});

// ---------- with the database ----------
const dbt = (name, fn) => test(name, { skip: !DB_OK && 'needs a local DATABASE_URL' }, fn);
const e2e = (name, fn) => test(name, { skip: !E2E && 'needs FS_E2E (a running lane) and a local DATABASE_URL' }, fn);
const db = require('../../server/db');
const core = DB_OK ? require('../../server/core') : null;
const sim = DB_OK ? require('../../server/sim') : null;
const TAG = 'PGT-' + Date.now().toString(36).toUpperCase();
const made = { users: [], accounts: [], sess: [] };
const WALLET = '0x' + 'ab'.repeat(20); const TX = () => '0x' + crypto.randomBytes(32).toString('hex');
async function mkUser(n, o = {}) {
  const u = await db.one(`INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,mfa_on,country,points) VALUES($1,$2,'x','Guard',$3,$4,'active','verified',true,$5,'United States',$6) RETURNING id`,
    [`${TAG}-${n}`, `${TAG.toLowerCase()}-${n}@example.invalid`, n, o.role || 'trader', !!o.staff, o.points || 0]);
  made.users.push(u.id);
  // accepted the legal documents in force, as a trader who signed up has (legal.guard answers 403 to buying and payouts otherwise;
  // Terms 4.2 of Dec 23 asks again)
  const now = new Date().toISOString(); await db.q('UPDATE users SET agreements=$2 WHERE id=$1', [u.id, JSON.stringify(Object.fromEntries(require('../../server/legal').DOCS.map((d) => [d[0], now])))]);
  const m = await db.one("INSERT INTO payout_methods(user_id,rail,label,is_default,unlock_at) VALUES($1,'USDC',$2,true,now()-interval '3 days') RETURNING id", [u.id, WALLET]);
  return { id: u.id, method: m.id };
}
async function mkSession(uid, mfa) { const t = 'pgt' + crypto.randomBytes(16).toString('hex'); await db.q("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at,mfa) VALUES($1,true,$2,'payout_guard test','127.0.0.1',now()+interval '1 hour',$3)", [crypto.createHash('sha256').update(t).digest('hex'), uid, !!mfa]); made.sess.push(uid); return t; }
// A 50K Essential funded account. A near-zero sim.activity keeps the lane's simulated feed off it (sim.tick; sim.paused would pause payouts).
async function mkAcct(uid) {
  const id = await db.tx((c) => core.createAccount(c, { userId: uid, plan: 'essential', size: 50000, platform: 'Tradovate', addons: [], kind: 'funded' }));
  await db.q("UPDATE accounts SET sim = COALESCE(sim,'{}'::jsonb) || '{\"activity\":1e-9}'::jsonb, funded_at = now() - interval '30 days' WHERE id=$1", [id]); made.accounts.push(id); return id;
}
// Ready for a payout without any open-day P&L: $3,000 cycle profit, best day $300 (10%)
const ready = (id) => db.q('UPDATE accounts SET balance=start_bal+3000, cycle_win_days=10, days_traded=10, cycle_best=300, best_day=300, cycle_profit_start=start_bal, today_pnl=0 WHERE id=$1', [id]);
const row = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
const pst = async (code) => (await db.one('SELECT status FROM payouts WHERE code=$1', [code])).status;
const SELF = /You can't act on your own payout\./;

function api(host, method, path, tok, body) {
  const u = new URL(E2E); const H = { Host: `${host}.fundedsky.localhost:${u.port}`, 'User-Agent': 'payout-guard-test' };
  if (!/^(GET|HEAD)$/.test(method)) H.Origin = `http://${H.Host}`;
  const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null; if (data) { H['Content-Type'] = 'application/json'; H['Content-Length'] = data.length; }
  if (tok) H.Cookie = 'fs_sess=' + tok;
  return new Promise((resolve, reject) => { const rq = http.request({ host: u.hostname, port: u.port, method, path, headers: H }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { j = null; } resolve({ status: res.statusCode, json: j, text: s }); }); });
    rq.on('error', reject); if (data) rq.write(data); rq.end(); });
}

let T, S, O, T2, T4, FIN, SUP, CASE;
test.before(async () => {
  if (!DB_OK) return;
  T = await mkUser('trader'); T2 = await mkUser('trader2');
  S = await mkUser('staffself', { role: 'admin', staff: true }); O = await mkUser('staffother', { role: 'admin', staff: true });
  T4 = await mkUser('trader4', { points: 40 }); FIN = await mkUser('finance', { role: 'finance', staff: true }); SUP = await mkUser('support', { role: 'support', staff: true });
});
test.after(async () => {
  if (DB_OK) {
    const ids = made.accounts; const uids = made.users;
    try {
      const codes = (await db.all('SELECT code FROM payouts WHERE user_id = ANY($1)', [uids])).map((x) => x.code);
      if (codes.length) {
        await db.q("UPDATE kv SET v = v - $1::text[] WHERE k IN ('payout.firstok','store.risk.payhold')", [codes]);
        const b = await db.one("SELECT v FROM kv WHERE k='store.batches'"); if (b && Array.isArray(b.v)) await db.q("UPDATE kv SET v=$1 WHERE k='store.batches'", [JSON.stringify(b.v.filter((x) => !(x.codes || []).some((c) => codes.includes(c))))]);
      }
      for (const t of ['payouts', 'trades', 'trades_void', 'days']) await db.q(`DELETE FROM ${t} WHERE account_id = ANY($1)`, [ids]).catch((e) => console.error('cleanup', t, e.message));
      await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [ids]).catch((e) => console.error('cleanup trade_accounts', e.message));
      await db.q('DELETE FROM accounts WHERE id = ANY($1)', [ids]).catch((e) => console.error('cleanup accounts', e.message));
      await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [uids]).catch((e) => console.error('cleanup orders', e.message));
      for (const t of ['sessions', 'notifications', 'points_log', 'payout_methods']) await db.q(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [uids]).catch((e) => console.error('cleanup', t, e.message));
      await db.q('DELETE FROM users WHERE id = ANY($1)', [uids]).catch((e) => console.error('cleanup users (left in place)', e.message));
    } catch (e) { console.error('cleanup', e.message); }
  }
  try { await db.pool.end(); } catch (e) { /* no database */ }
});

dbt('reviewer case on the real catalog: the request is refused mid-day, and the dashboard and risk scan agree', async () => {
  const cat = await core.catalog(true);
  const acct = CASE = await mkAcct(T.id);
  assert.equal(R.rulesFor(cat, await row(acct)).consistency, 40, 'the local catalog has the 40% rule on 50K Essential funded');
  for (const iso of PAST) await db.tx(async (c) => { const a = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [acct]); await sim.ingestTrade(c, a, tr(300, iso, '11'), iso);
    await sim.closeAccountDay(c, await c.one('SELECT * FROM accounts WHERE id=$1', [acct]), iso); });
  const today = tradeDate();
  for (const [p, hh] of [[1500, '09'], [1500, '10'], [1000, '10']]) await db.tx(async (c) => { const a = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [acct]); await sim.ingestTrade(c, a, tr(p, today, hh), today); });
  let a = await row(acct);
  assert.equal(Number(a.cycle_best), 300); assert.equal(a.cycle_win_days, 5); assert.equal(Number(a.today_pnl), 4000); assert.equal(a.today_date, today);
  const bal0 = Number(a.balance);
  await assert.rejects(core.requestPayout(T.id, acct, null, T.method), (e) => e.message === CONS40);
  assert.equal(Number((await row(acct)).balance), bal0, 'nothing held'); assert.equal((await db.one('SELECT count(*)::int n FROM payouts WHERE account_id=$1', [acct])).n, 0);
  // the dashboard's own view of the account
  const view = require('../../server/trader').acctView(cat, a, { pays: [], ordById: {}, cbOrders: [], accts: [a], compsAll: [], today, dd: [], trs: [] });
  assert.equal(view.quote.ok, false); assert.equal(view.avail, 0); assert.equal(view.consNow, 73); assert.equal(view.quote.reasons[0], CONS40);
  // the risk scan's consistency detector sees the open day too. It alerts only while a payout is waiting on the account (without
  // one the refused quote above already holds payouts back), so a waiting payout is put in for the check and taken out again.
  const RSc = require('../../server/riskscan');
  assert.equal((await RSc.scan({ dryRun: true, only: 'consistency', key: 'consistency:' + acct })).hit, false, 'no payout waiting: no alert');
  const wcode = 'PO-PGW' + acct.replace(/\W/g, '').slice(-8);
  await db.q("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,1,1,80,0.8,'requested')", [wcode, acct, T.id]);
  try { assert.equal((await RSc.scan({ dryRun: true, only: 'consistency', key: 'consistency:' + acct })).hit, true); } finally { await db.q('DELETE FROM payouts WHERE code=$1', [wcode]); }
  if (E2E) {
    const tok = await mkSession(T.id);
    const b = await api('app', 'GET', '/api/trader/boot', tok); assert.equal(b.status, 200);
    const x = (b.json.ACC || []).find((y) => y.id === acct); assert.ok(x, 'account on the dashboard');
    assert.equal(x.quote.ok, false); assert.equal(x.avail, 0); assert.equal(x.consNow, 73); assert.equal(x.quote.reasons[0], CONS40);
    const r = await api('app', 'POST', '/api/payouts', tok, { account: acct, method: T.method }); assert.equal(r.status, 400); assert.equal(r.json.error, CONS40);
  }
  // after the close (what the 6 PM rollover does) the answer is the same
  await db.tx(async (c) => { await sim.closeAccountDay(c, await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [acct]), today); });
  a = await row(acct); assert.equal(Number(a.cycle_best), 4000); assert.equal(Number(a.today_pnl), 0);
  await assert.rejects(core.requestPayout(T.id, acct, null, T.method), (e) => e.message === CONS40);
});

dbt('staff cannot approve, send, fail or retry their own payout; another person can', async () => {
  const acct = await mkAcct(S.id); await ready(acct);
  const { code } = await core.requestPayout(S.id, acct, 500, S.method);
  await assert.rejects(core.reviewPayout(S.id, code, 'approve', ''), (e) => SELF.test(e.message) && e.status === 403);
  assert.equal(await pst(code), 'requested');
  await core.reviewPayout(O.id, code, 'approve', 'ok'); assert.equal(await pst(code), 'approved');
  await assert.rejects(core.canSend(code, S.id), SELF);
  await assert.rejects(core.reviewPayout(S.id, code, 'pay', '', null, { tx: TX(), closedOk: true }), SELF);
  await assert.rejects(core.reviewPayout(S.id, code, 'fail', 'x'), SELF);
  await core.reviewPayout(O.id, code, 'fail', 'Wallet bounced'); assert.equal(await pst(code), 'failed');
  await assert.rejects(core.reviewPayout(S.id, code, 'retry', ''), SELF);
  await core.reviewPayout(O.id, code, 'retry', ''); assert.equal(await pst(code), 'approved');
  assert.equal(await core.canSend(code, O.id), true);
  await core.reviewPayout(O.id, code, 'pay', '', null, { tx: TX(), closedOk: true }); assert.equal(await pst(code), 'paid');
});

dbt('Pay All Due skips the person running it when they are an affiliate with commission owed (dry run)', async (t) => {
  const A = require('../../server/affiliates');
  const all = await A.payAll({ id: -1 }, core, true); const due = all.paid.concat(all.skipped)[0];
  if (!due) { t.skip('no affiliate has commission owed in this database'); return; }
  const mine = await A.payAll({ id: due.user, first: 'Self' }, core, true);
  const me = mine.skipped.find((k) => k.user === due.user); assert.ok(me); assert.match(me.why, SELF); assert.ok(!mine.paid.some((p) => p.user === due.user));
  const other = await A.payAll({ id: O.id }, core, true); const them = other.paid.concat(other.skipped).find((k) => k.user === due.user);
  assert.ok(them); assert.doesNotMatch(String(them.why || ''), SELF);
});

dbt('a suspended or banned trader\'s payout is not approved, sent in a batch or retried; staff Mark Sent still records it', async () => {
  const acct = await mkAcct(T2.id); await ready(acct);
  let { code } = await core.requestPayout(T2.id, acct, 500, T2.method);
  const status = (s) => db.q('UPDATE users SET status=$2 WHERE id=$1', [T2.id, s]);
  const audit = async (c) => (await db.one("SELECT meta FROM audit WHERE action='payout.pay' AND target=$1 ORDER BY id DESC LIMIT 1", [c])).meta;
  await status('suspended');
  await assert.rejects(core.reviewPayout(O.id, code, 'approve', ''), (e) => /This trader is suspended/.test(e.message) && /Mark Sent/.test(e.message)); assert.equal(await pst(code), 'requested');
  await status('active'); await core.reviewPayout(O.id, code, 'approve', ''); assert.equal(await pst(code), 'approved');
  await status('suspended');
  // a batch or Rise (canSend) refuses: no money has moved yet
  await assert.rejects(core.canSend(code, O.id), /suspended/);
  // the reviewer's case: the USDC payout was sent by hand, then the trader was suspended. Mark Sent records it (never a denial)
  await core.reviewPayout(O.id, code, 'pay', '', null, { tx: TX(), closedOk: true }); assert.equal(await pst(code), 'paid');
  assert.equal((await audit(code)).userStatus, 'suspended');
  // a second payout: failing it is allowed, retrying is not while suspended or banned
  await status('active'); await ready(acct);
  ({ code } = await core.requestPayout(T2.id, acct, 500, T2.method)); await core.reviewPayout(O.id, code, 'approve', '');
  await status('suspended');
  await core.reviewPayout(O.id, code, 'fail', 'Bounced'); assert.equal(await pst(code), 'failed');
  await assert.rejects(core.reviewPayout(O.id, code, 'retry', ''), /suspended/);
  await status('banned');
  await assert.rejects(core.reviewPayout(O.id, code, 'retry', ''), /This trader is banned/); assert.equal(await pst(code), 'failed');
  // the ban closed the account (closeTrader) and left this payout approved for Finance: a batch or Rise refuse, Mark Sent records it
  await db.q("UPDATE payouts SET status='approved' WHERE code=$1", [code]);
  await db.q("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason='Account closed by FundedSky' WHERE id=$1", [acct]);
  await assert.rejects(core.canSend(code, O.id), /closed/);
  await core.reviewPayout(O.id, code, 'pay', '', null, { tx: TX(), closedOk: true }); assert.equal(await pst(code), 'paid');
  const au = await audit(code); assert.equal(au.closedAccount, 'Account closed by FundedSky'); assert.equal(au.userStatus, 'banned');
  await status('active');
});

dbt('a refused Mark Sent never tells staff to deny (the money may already have left)', async () => {
  const acct = await mkAcct(T2.id); await ready(acct);
  const { code } = await core.requestPayout(T2.id, acct, 500, T2.method); await core.reviewPayout(O.id, code, 'approve', '');
  await db.q("UPDATE accounts SET phase='breached', breached_at=now(), breach_reason='Max loss' WHERE id=$1", [acct]);
  await assert.rejects(core.reviewPayout(O.id, code, 'pay', '', null, { tx: TX(), closedOk: true }), (e) => /breached/.test(e.message) && /don't deny/.test(e.message) && !/Deny the payout/.test(e.message));
  await db.q("UPDATE accounts SET phase='active', breached_at=NULL, breach_reason=NULL, sim = sim || '{\"paused\":true}'::jsonb WHERE id=$1", [acct]);
  await assert.rejects(core.reviewPayout(O.id, code, 'pay', '', null, { tx: TX(), closedOk: true }), (e) => /paused/.test(e.message) && /don't deny/.test(e.message));
  assert.equal(await pst(code), 'approved');
  await db.q("UPDATE accounts SET sim = sim - 'paused' WHERE id=$1", [acct]);
  await core.reviewPayout(O.id, code, 'deny', 'test clean-up');
});

// ---------- Record Hand-Sent Payout ----------
const HAND = { reason: 'Sent by hand from the treasury wallet before the stop' };
const REASON10 = /at least 10 characters/;
const payMeta = async (code) => ((await db.one("SELECT meta FROM audit WHERE action='payout.pay' AND target=$1 ORDER BY id DESC LIMIT 1", [code])) || {}).meta;
const handSql = async (code) => (await db.one(`SELECT ${require('../../server/discord').HAND_SENT('$1::text')} hand`, [code])).hand;
const kvGet = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const kvSet = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]);
// Alerts and the Discord post are caught in this process (core calls require('./integrations').alert and discord.payoutSoon)
function spy() {
  const I = require('../../server/integrations'); const D = require('../../server/discord'); const a0 = I.alert; const p0 = D.payoutSoon;
  const got = { alerts: [], posts: [] }; I.alert = async (k, t) => { got.alerts.push([k, String(t)]); }; D.payoutSoon = (c) => { got.posts.push(c); };
  got.done = () => { I.alert = a0; D.payoutSoon = p0; }; return got;
}
// one approved payout (Mark Sent) and one requested payout (approve) on two accounts of the same trader
async function twoPayouts(U) {
  const a1 = await mkAcct(U.id); await ready(a1); const p1 = await core.requestPayout(U.id, a1, 500, U.method); await core.reviewPayout(O.id, p1.code, 'approve', '');
  const a2 = await mkAcct(U.id); await ready(a2); const p2 = await core.requestPayout(U.id, a2, 500, U.method);
  return { a1, a2, code: p1.code, req: p2.code };
}
const acctSet = (ids, sql) => db.q(`UPDATE accounts SET ${sql} WHERE id = ANY($1)`, [ids]);
// each stop: how it is put on (and taken off), and whether approving refused it before (Pause Payouts only ever stopped sending)
const STOPS = [
  { k: 'breached', approve: true, on: (x) => acctSet([x.a1, x.a2], "phase='breached', breached_at=now(), breach_reason='Max loss'"), re: /breached/ },
  { k: 'closed', approve: true, on: (x) => acctSet([x.a1, x.a2], "phase='closed', closed_at=now(), breach_reason='Closed by staff'"), re: /closed/ },
  { k: 'dispute', approve: true, on: (x) => acctSet([x.a1, x.a2], "sim = sim || '{\"paused\":true,\"pausedFor\":\"PGT-ORDER\"}'::jsonb"), re: /payment dispute/ },
  { k: 'chargeback', approve: true, on: (x, U) => db.q("INSERT INTO orders(code,user_id,kind,status,meta) VALUES($1,$2,'evaluation','paid',$3)", [`${TAG}-CB-${x.a1}`, U.id, { chargeback: 'lost', accounts: [x.a1, x.a2] }]), re: /chargeback/ },
  { k: 'payouts_paused', approve: false, on: async () => { const v = (await kvGet('store.risk.switches')) || {}; await kvSet('store.risk.switches', Object.assign({}, v, { payouts: true })); return async () => kvSet('store.risk.switches', v); }, re: /Pause Payouts/ },
  { k: 'compliance_hold', approve: false, on: async (x, U) => { const v = (await kvGet('store.compliance.holds')) || []; await kvSet('store.compliance.holds', v.concat([U.id])); return async () => kvSet('store.compliance.holds', v); }, re: /held by Compliance/ },
  { k: 'balance', approve: true, on: (x) => acctSet([x.a1, x.a2], 'balance=floor'), re: /lost money after this payout was requested/ }
];
for (const st of STOPS) {
  dbt(`Record Hand-Sent Payout past ${st.k}: refused without sentAlready and a reason, recorded with both; approve, retry and canSend still refuse`, async () => {
    const x = await twoPayouts(T4); const pts0 = (await db.one('SELECT points FROM users WHERE id=$1', [T4.id])).points;
    const off = await st.on(x, T4); const got = spy();
    try {
      if (st.approve) await assert.rejects(core.reviewPayout(O.id, x.req, 'approve', ''), st.re);
      assert.equal(await pst(x.req), 'requested');
      // a batch or Rise (canSend): refused as before, and never offered the override
      await assert.rejects(core.canSend(x.code, O.id), (e) => st.re.test(e.message) && !e.handSent && !/Record Hand-Sent/.test(e.message));
      // Mark Sent without sentAlready: the refusal stays, never "deny", and the back office is told the override may be offered
      await assert.rejects(core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true }), (e) => st.re.test(e.message) && /don't deny/.test(e.message) && Array.isArray(e.handSent) && e.handSent.includes(st.k));
      // a reason under 10 characters: still refused
      await assert.rejects(core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: { reason: 'too short' } }), (e) => st.re.test(e.message) && REASON10.test(e.message));
      await assert.rejects(core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: { reason: '          sent    ' } }), REASON10);
      assert.equal(await pst(x.code), 'approved'); assert.equal(got.alerts.filter(([k]) => k === 'finance').length, 0);
      // the handSent override is only read on Mark Sent (closedOk): without it, the same reason changes nothing
      await assert.rejects(core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), handSent: HAND }), st.re);
      // the payout's own trader is refused before any stop is looked at
      await assert.rejects(core.reviewPayout(T4.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: HAND }), SELF);
      const ph0 = (await row(x.a1)).phase;
      const out = await core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: HAND });
      assert.deepEqual(out.override, [st.k]); assert.equal(await pst(x.code), 'paid');
      const m = await payMeta(x.code); assert.equal(m.override, st.k); assert.deepEqual(m.overrides, [st.k]); assert.equal(m.reason, HAND.reason);
      // treated like an account closed with the trader: no points, no Discord post (now or on the 15-minute run), no review
      assert.equal((await db.one('SELECT points FROM users WHERE id=$1', [T4.id])).points, pts0);
      assert.equal((await db.one('SELECT count(*)::int n FROM points_log WHERE user_id=$1 AND label=$2', [T4.id, 'Payout ' + x.code])).n, 0);
      assert.deepEqual(got.posts.filter((c) => c === x.code), []); assert.equal(await handSql(x.code), true);
      const a = await row(x.a1); assert.equal(a.phase, ph0); assert.notEqual(a.phase, 'review'); assert.equal(a.payout_count, 1);
      // alerts: Finance always, Compliance only when its hold was bypassed
      const fin = got.alerts.filter(([k, t]) => k === 'finance' && t.includes(x.code)); assert.equal(fin.length, 1); assert.match(fin[0][1], new RegExp(st.k)); assert.match(fin[0][1], /treasury wallet/);
      assert.equal(got.alerts.filter(([k, t]) => k === 'compliance' && t.includes(x.code)).length, st.k === 'compliance_hold' ? 1 : 0);
      // retry still refuses (account stops; the switch and the hold never stopped a retry)
      if (st.approve) { await db.q("UPDATE payouts SET status='failed' WHERE code=$1", [x.req]); await assert.rejects(core.reviewPayout(O.id, x.req, 'retry', ''), st.re); await db.q("UPDATE payouts SET status='requested' WHERE code=$1", [x.req]); }
    } finally { got.done(); if (typeof off === 'function') await off(); }
    await core.reviewPayout(O.id, x.req, 'deny', 'test clean-up');
  });
}

dbt('Record Hand-Sent Payout: an ordinary Mark Sent with no stop keeps no override and gets points and its Discord post', async () => {
  const x = await twoPayouts(T4); const got = spy();
  try {
    const out = await core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: HAND });
    assert.equal(out.override, undefined); const m = await payMeta(x.code); assert.equal(m.override, undefined); assert.equal(m.reason, undefined);
    assert.equal((await db.one('SELECT count(*)::int n FROM points_log WHERE user_id=$1 AND label=$2', [T4.id, 'Payout ' + x.code])).n, 1);
    assert.deepEqual(got.posts, [x.code]); assert.equal(await handSql(x.code), false); assert.equal(got.alerts.filter(([k]) => k === 'finance' || k === 'compliance').length, 0);
  } finally { got.done(); }
  await core.reviewPayout(O.id, x.req, 'deny', 'test clean-up');
});

dbt('Record Hand-Sent Payout: several stops at once are all named; a staff pause or the daily limit is never passed', async () => {
  const x = await twoPayouts(T4); const holds = (await kvGet('store.compliance.holds')) || []; const fs0 = await kvGet('store.finance.settings'); const got = spy();
  try {
    // a staff pause (no dispute) is not overridable: refused even with a reason, and the back office is not offered the override
    await acctSet([x.a1], "sim = sim || '{\"paused\":true}'::jsonb");
    await assert.rejects(core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: HAND }), (e) => /paused/.test(e.message) && !e.handSent && /tell the owner/.test(e.message));
    // breached and paused: still refused, the staff pause is named, no override offered
    await acctSet([x.a1], "phase='breached', breach_reason='Max loss'");
    await assert.rejects(core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: HAND }), (e) => /paused/.test(e.message) && !e.handSent);
    assert.equal(await pst(x.code), 'approved');
    await acctSet([x.a1], "sim = sim - 'paused'");
    // breached and under a compliance hold: both bypassed and named, both alerts
    await kvSet('store.compliance.holds', holds.concat([T4.id]));
    // the daily limit still applies to a hand-sent record
    await kvSet('store.finance.settings', Object.assign({}, fs0 || {}, { dailyCap: 1 }));
    await assert.rejects(core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: HAND }), /daily limit/);
    await kvSet('store.finance.settings', fs0 || {});
    const out = await core.reviewPayout(O.id, x.code, 'pay', '', null, { tx: TX(), closedOk: true, handSent: HAND });
    assert.deepEqual(out.override, ['breached', 'compliance_hold']);
    const m = await payMeta(x.code); assert.equal(m.override, 'breached'); assert.deepEqual(m.overrides, ['breached', 'compliance_hold']);
    assert.equal(got.alerts.filter(([k, t]) => k === 'finance' && t.includes(x.code)).length, 1); assert.equal(got.alerts.filter(([k, t]) => k === 'compliance' && t.includes(x.code)).length, 1);
    assert.equal((await row(x.a1)).phase, 'breached');
  } finally { got.done(); await kvSet('store.compliance.holds', holds); if (fs0) await kvSet('store.finance.settings', fs0); }
  await core.reviewPayout(O.id, x.req, 'deny', 'test clean-up');
});

// ---------- over HTTP, on a running lane ----------
e2e('back office: own payout refused on approve (first and second), release, Mark Sent, fail and in a batch', async () => {
  const sTok = await mkSession(S.id, true); const oTok = await mkSession(O.id, true);
  const acct = await mkAcct(S.id); await ready(acct);
  const { code } = await core.requestPayout(S.id, acct, 400, S.method);
  const A = (tok, p, body) => api('admin', 'POST', '/api/admin' + p, tok, body || {});
  let r = await A(sTok, `/payouts/${code}/approve`); assert.equal(r.status, 403); assert.match(r.json.error, SELF);
  await db.q("INSERT INTO kv(k,v) VALUES('payout.firstok','{}'::jsonb) ON CONFLICT (k) DO NOTHING");
  await db.q("UPDATE kv SET v = v || jsonb_build_object($1::text, $2::jsonb) WHERE k='payout.firstok'", [code, JSON.stringify({ id: O.id, name: 'Other', note: '', at: new Date().toISOString() })]);
  r = await A(sTok, `/payouts/${code}/approve`); assert.equal(r.status, 403, 'second approval'); assert.match(r.json.error, SELF);
  assert.ok(((await db.one("SELECT v FROM kv WHERE k='payout.firstok'")).v || {})[code], 'the first approval is untouched');
  // a first approval the trader gave themself (saved before the self check existed) does not count: the second is refused too
  await db.q("UPDATE kv SET v = v || jsonb_build_object($1::text, $2::jsonb) WHERE k='payout.firstok'", [code, JSON.stringify({ id: S.id, name: 'Self', note: '', at: new Date().toISOString() })]);
  r = await A(oTok, `/payouts/${code}/approve`); assert.equal(r.status, 403, 'second approval on top of the trader\'s own first'); assert.match(r.json.error, SELF); assert.equal(await pst(code), 'requested');
  await db.q("UPDATE kv SET v = v - $1::text WHERE k='payout.firstok'", [code]);
  r = await A(sTok, `/payouts/${code}/release`); assert.equal(r.status, 403); assert.match(r.json.error, SELF);
  assert.equal(await pst(code), 'requested');
  r = await A(oTok, `/payouts/${code}/approve`, { note: 'checked' }); assert.equal(r.status, 200, r.text); assert.equal(await pst(code), 'approved');
  r = await A(sTok, `/payouts/${code}/pay`, { tx: TX() }); assert.equal(r.status, 403); assert.match(r.json.error, SELF);
  r = await A(sTok, `/payouts/${code}/fail`, { note: 'x' }); assert.equal(r.status, 403); assert.match(r.json.error, SELF);
  r = await A(sTok, '/batches', { codes: [code] }); assert.equal(r.status, 200, r.text);
  assert.ok((r.json.manual || []).some((m) => m.code === code && SELF.test(m.why)), JSON.stringify(r.json.manual)); assert.equal(await pst(code), 'approved');
  r = await A(oTok, `/payouts/${code}/pay`, { tx: TX() }); assert.equal(r.status, 200, r.text); assert.equal(await pst(code), 'paid');
});

// A FundedSky Trade funded account (Classic 50K, 80% split) with 3 profitable UTC days and +$900, set up through an in-process engine
// on a fake price feed (as payout_lock.test.js fundedReady; nothing reaches Hyperliquid). Everything after that goes over HTTP to the
// lane server: the payout request, the redeem and the cancel. Its trade account and rows are removed at the end with the account.
async function perpsFundedReady(uid) {
  const EventEmitter = require('events'); const ENG = require('../../server/trade/engine'); const B = require('../../server/trade/bridge');
  class FakeFeed extends EventEmitter { instrument() { return null; } quote() { return null; } async bookFor() { return null; } book() { return null; } watch() { return true; } unwatch() {} }
  const tids = []; const E = ENG.create({ db, feed: new FakeFeed(), cfg: { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 5, maxPositionNotional: 5e7, bookMaxAge: 3000, execDelayMs: 0 }, markets: {}, scope: async () => tids, audit: async () => {} });
  B.use(E);
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES('FS-ORD-' || nextval('seq_order'),$1,'evaluation',$2,399,399,'paid',now()) RETURNING id", [uid, JSON.stringify([{ plan: 'classic', size: 50000, qty: 1, unit: 399, addons: [] }])]);
  const id = await db.tx((c) => core.createAccount(c, { userId: uid, plan: 'classic', size: 50000, kind: 'funded', orderId: od.id, addons: [], fees: { price: 399, activation: 0, reset: 0 } })); made.accounts.push(id);
  const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]); tids.push(ta.id);
  const day = (n) => R.utcDay(new Date(Date.now() - n * 864e5));
  for (const [i, n] of [3, 2, 1].entries()) await db.q('INSERT INTO trade_days(acct_id,day,start_equity,end_equity) VALUES($1,$2,$3,$4) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=$3, end_equity=$4', [ta.id, day(n), 50000 + i * 300, 50300 + i * 300]);
  await E.withFs(id, (t, x) => E.adjust(t, x, { amount: 900, key: 'qa-pg-' + id, reason: 'QA profit' }));
  await db.q('UPDATE trade_days SET start_equity=50900 WHERE acct_id=$1 AND day=$2', [ta.id, R.utcDay()]); await db.q('UPDATE trade_accounts SET day_start_equity=50900 WHERE id=$1', [ta.id]);
  return { id, ta };
}

e2e('a split boost is refused while a payout is open on the account, and works once it is cancelled', async () => {
  // the split reward as the store sells it now (content.rewards, priced by funded size in rewardprice.js): its price for a $50K
  // account and its value, which on FundedSky Trade is at most 90% (index.js redeem; rules.perpsFinish caps the split)
  const r5 = (await require('../../server/content').rewards()).find((x) => x.id === 'r5'); assert.ok(r5 && r5.type === 'split', 'r5 is the split reward');
  const price = Number((r5.bySize || {})[50000]); const value = Number(r5.value); assert.ok(price > 0, 'r5 has a $50K price'); assert.ok(value > 80 && value <= 90, 'r5 raises an 80% split, at most to 90%');
  const U = await mkUser('trader3p', { points: price + 1000 }); const tok = await mkSession(U.id); const { id: acct } = await perpsFundedReady(U.id);
  const cat = await core.catalog(); assert.equal(R.rulesFor(cat, await row(acct)).split, 80, 'a Classic funded account pays 80% before the boost');
  let r = await api('app', 'POST', '/api/payouts', tok, { account: acct, method: U.method }); assert.equal(r.status, 200, r.text); const code = r.json.code || (r.json.payout || {}).code; assert.ok(code, r.text);
  assert.ok((await db.one('SELECT pay_lock FROM trade_accounts WHERE fs_account=$1', [acct])).pay_lock, 'the request locks the trade account');
  r = await api('app', 'POST', '/api/rewards/r5/redeem', tok, { account: acct });
  assert.equal(r.status, 400, r.text); assert.match(r.json.error, /has a payout in progress/);
  assert.equal((await db.one('SELECT points FROM users WHERE id=$1', [U.id])).points, price + 1000, 'no credits spent'); assert.equal(((await row(acct)).perks || {}).splitOnce, undefined);
  r = await api('app', 'POST', `/api/payouts/${code}/cancel`, tok, {}); assert.equal(r.status, 200, r.text);
  assert.equal((await db.one('SELECT pay_lock FROM trade_accounts WHERE fs_account=$1', [acct])).pay_lock, null, 'the cancel unlocks it');
  r = await api('app', 'POST', '/api/rewards/r5/redeem', tok, { account: acct }); assert.equal(r.status, 200, r.text);
  const a = await row(acct); assert.equal(Number(a.perks.splitOnce), value); assert.equal((await db.one('SELECT points FROM users WHERE id=$1', [U.id])).points, 1000, 'charged the $50K price');
  assert.equal(R.rulesFor(cat, a).split, value, 'the next payout is at the boosted split');
});

e2e('back office: staff cannot add themselves as an affiliate or change their own record; another person can', async () => {
  const sTok = await mkSession(S.id, true); const oTok = await mkSession(O.id, true); const SELFA = /You can't change your own affiliate record\./;
  const A = (tok, body) => api('admin', 'POST', '/api/admin/affiliates/act', tok, body);
  const list = async () => ((await db.one("SELECT v FROM kv WHERE k='list.affiliates'")) || {}).v || [];
  const code = TAG.replace(/-/g, '');
  try {
    let r = await A(sTok, { op: 'add', user: S.id, code, tier: 'Gold' }); assert.equal(r.status, 403, r.text); assert.match(r.json.error, SELFA);
    assert.ok(!(await list()).some((x) => x.user === S.id));
    r = await A(oTok, { op: 'add', user: S.id, code, tier: 'Bronze' }); assert.equal(r.status, 200, r.text);
    r = await A(sTok, { op: 'patch', user: S.id, tier: 'Gold' }); assert.equal(r.status, 403, r.text); assert.match(r.json.error, SELFA);
    // the whole-list save (Affiliates board): own tier or rate refused, the list as it is goes through
    const cur = await list(); const put = (tok, v) => api('admin', 'PUT', '/api/admin/list/affiliates', tok, { value: v });
    r = await put(sTok, cur.map((x) => (x.user === S.id ? Object.assign({}, x, { tier: 'Gold' }) : x))); assert.equal(r.status, 403, r.text); assert.match(r.json.error, SELFA);
    r = await put(sTok, cur.map((x) => (x.user === S.id ? Object.assign({}, x, { rate: 50 }) : x))); assert.equal(r.status, 403, r.text);
    r = await put(sTok, cur); assert.equal(r.status, 200, r.text);
    assert.equal((await list()).find((x) => x.user === S.id).tier, 'Bronze');
    r = await A(oTok, { op: 'patch', user: S.id, tier: 'Gold' }); assert.equal(r.status, 200, r.text); assert.equal((await list()).find((x) => x.user === S.id).tier, 'Gold');
  } finally { await db.q("UPDATE kv SET v = (SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) FROM jsonb_array_elements(v) e WHERE (e->>'user')::int <> $1) WHERE k='list.affiliates'", [S.id]); }
});

e2e('back office: Record Hand-Sent Payout needs sentAlready (true) and a reason, is Finance or admin only, never the trader; batch and approve still refuse', async () => {
  const fTok = await mkSession(FIN.id, true); const supTok = await mkSession(SUP.id, true); const oTok = await mkSession(O.id, true); const sTok = await mkSession(S.id, true);
  const A = (tok, p, body) => api('admin', 'POST', '/api/admin' + p, tok, body || {});
  const x = await twoPayouts(T4); const holds = (await kvGet('store.compliance.holds')) || [];
  await acctSet([x.a1], "phase='breached', breached_at=now(), breach_reason='Max loss'"); await kvSet('store.compliance.holds', holds.concat([T4.id]));
  try {
    let r = await A(fTok, `/payouts/${x.code}/pay`, { tx: TX() });
    assert.equal(r.status, 400, r.text); assert.match(r.json.error, /breached/); assert.match(r.json.error, /Record Hand-Sent Payout/); assert.deepEqual(r.json.handSent, ['breached', 'compliance_hold']);
    r = await A(fTok, `/payouts/${x.code}/pay`, { tx: TX(), sentAlready: true }); assert.equal(r.status, 400); assert.match(r.json.error, REASON10);
    r = await A(fTok, `/payouts/${x.code}/pay`, { tx: TX(), sentAlready: true, reason: 'too short' }); assert.equal(r.status, 400); assert.match(r.json.error, REASON10);
    r = await A(fTok, `/payouts/${x.code}/pay`, { tx: TX(), sentAlready: 'true', reason: HAND.reason }); assert.equal(r.status, 400, 'only exactly true'); assert.match(r.json.error, /breached/);
    r = await A(fTok, `/payouts/${x.code}/pay`, { tx: TX(), reason: HAND.reason }); assert.equal(r.status, 400, 'a reason alone'); assert.match(r.json.error, /breached/);
    r = await A(supTok, `/payouts/${x.code}/pay`, { tx: TX(), sentAlready: true, reason: HAND.reason }); assert.equal(r.status, 403, 'Support cannot');
    // a batch holds it with the same refusal as before (no override), and approving on a compliance hold still refuses
    r = await A(fTok, '/batches', { codes: [x.code] }); assert.equal(r.status, 200, r.text);
    const held = (r.json.manual || []).find((mm) => mm.code === x.code); assert.ok(held, JSON.stringify(r.json.manual)); assert.match(held.why, /breached/); assert.doesNotMatch(held.why, /Record Hand-Sent/);
    r = await A(oTok, `/payouts/${x.req}/approve`, { note: 'x' }); assert.equal(r.status, 400); assert.match(r.json.error, /held by Compliance/); assert.equal(await pst(x.req), 'requested');
    assert.equal(await pst(x.code), 'approved');
    r = await A(fTok, `/payouts/${x.code}/pay`, { tx: TX(), sentAlready: true, reason: HAND.reason }); assert.equal(r.status, 200, r.text); assert.deepEqual(r.json.override, ['breached', 'compliance_hold']);
    assert.equal(await pst(x.code), 'paid'); const m = await payMeta(x.code); assert.equal(m.override, 'breached'); assert.equal(m.reason, HAND.reason); assert.equal(await handSql(x.code), true);
    // Finance's boot carries the entry (the back-office bell's Finance and Compliance notes are built from it)
    const b = await api('admin', 'GET', '/api/admin/boot', fTok); assert.equal(b.status, 200);
    assert.ok((b.json.audit || []).some((a) => a.action === 'payout.pay' && a.target === x.code && a.meta && a.meta.override === 'breached'));
    // staff on their own payout: refused (403) even with sentAlready and a reason
    const sa = await mkAcct(S.id); await ready(sa); const own = await core.requestPayout(S.id, sa, 400, S.method); await core.reviewPayout(O.id, own.code, 'approve', '');
    await acctSet([sa], "phase='breached', breach_reason='Max loss'");
    r = await A(sTok, `/payouts/${own.code}/pay`, { tx: TX(), sentAlready: true, reason: HAND.reason }); assert.equal(r.status, 403); assert.match(r.json.error, SELF); assert.equal(await pst(own.code), 'approved');
    await core.reviewPayout(O.id, own.code, 'deny', 'test clean-up');
  } finally { await kvSet('store.compliance.holds', holds); }
  await core.reviewPayout(O.id, x.req, 'deny', 'test clean-up');
});
