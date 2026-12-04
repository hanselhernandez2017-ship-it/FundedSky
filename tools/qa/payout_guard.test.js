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

let T, S, O, T2, T3, CASE;
test.before(async () => {
  if (!DB_OK) return;
  T = await mkUser('trader'); T2 = await mkUser('trader2'); T3 = await mkUser('trader3', { points: 10000 });
  S = await mkUser('staffself', { role: 'admin', staff: true }); O = await mkUser('staffother', { role: 'admin', staff: true });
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
      await db.q('DELETE FROM accounts WHERE id = ANY($1)', [ids]).catch((e) => console.error('cleanup accounts', e.message));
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
  // the risk scan's consistency detector sees the open day too
  const rs = await require('../../server/riskscan').scan({ dryRun: true, only: 'consistency', key: 'consistency:' + acct });
  assert.equal(rs.hit, true);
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

e2e('a split boost is refused while a payout is open on the account, and works once it is cancelled', async () => {
  const tok = await mkSession(T3.id); const acct = await mkAcct(T3.id); await ready(acct);
  const { code } = await core.requestPayout(T3.id, acct, 500, T3.method);
  let r = await api('app', 'POST', '/api/rewards/r5/redeem', tok, { account: acct });
  assert.equal(r.status, 400, r.text); assert.match(r.json.error, /has a payout in progress/);
  assert.equal((await db.one('SELECT points FROM users WHERE id=$1', [T3.id])).points, 10000); assert.equal(((await row(acct)).perks || {}).splitOnce, undefined);
  r = await api('app', 'POST', `/api/payouts/${code}/cancel`, tok, {}); assert.equal(r.status, 200, r.text);
  r = await api('app', 'POST', '/api/rewards/r5/redeem', tok, { account: acct }); assert.equal(r.status, 200, r.text);
  const a = await row(acct); assert.equal(Number(a.perks.splitOnce), 95); assert.equal((await db.one('SELECT points FROM users WHERE id=$1', [T3.id])).points, 1000);
  assert.equal(R.payoutQuote(await core.catalog(), a).split, 95);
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
