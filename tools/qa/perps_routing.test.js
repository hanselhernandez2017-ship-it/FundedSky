#!/usr/bin/env node
// Tests for the perps routing lane (docs/plans/perps-handoff.md, "perps-writers" open items):
//   1. Advance Phase (staff pass) on a perps evaluation goes through the engine's transaction (perpsw.advance): trade account
//      passed, one 'passed' outbox row, phase by the bridge's mirror, the after-pass steps once from the outbox; refusals
//   2. End Review on a perps account: phase back to active inside the engine's transaction; a stopped trade account is refused
//   3. riskscan auto-pause / release on perps accounts pause and unpause in the engine (key per alert); the outbox tells the trader
//   4. one notification per dispute pause / close / unpause (the outbox for perps, the writer's bell only for futures accounts)
//   5. remaining writers: a perps account without a trade account is never closed/reinstated/advanced by a direct write,
//      Per-Account Rules refused for perps, a payout never puts a perps account into review, a competition prize trade account passes
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/perps_routing.test.js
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
let db, core, B, E, F, pay, RS, server, base; const USERS = []; const FSIDS = []; const ORDERS = []; const KV_BACK = {}; const STAFF = {}; const AUTO_KEYS = [];
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e7, bookMaxAge: 3000 };
function px(m, p) { F.Q.set(m, { id: m, mid: p, mark: p, oracle: p, bid: p, ask: p, oi: 1e9, funding: 0, halted: false, haltWhy: '' }); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
const cid = () => 'pr' + crypto.randomBytes(8).toString('hex');
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,kyc_status,status) VALUES($1,$2,'x','Routing','Test',$3,true,'verified','active') RETURNING id, tid, role, first, last", ['T-PR' + tag, 'routing-' + tag + '@qa.fundedsky.test', o.role || 'trader']);
  USERS.push(u.id); return u;
}
async function buy(o = {}) {
  const uid = o.uid || (await mkUser()).id;
  const id = await db.tx((c) => core.createAccount(c, Object.assign({ userId: uid, plan: 'classic', size: 50000, platform: 'Tradovate', addons: [] }, o.acct || {})));
  FSIDS.push(id); const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  return { uid, id, ta };
}
async function futures(uid, o = {}) {
  const id = 'FS-QAR' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform) VALUES($1,$2,$3,50000,$4,$5,50000,50000,50000,47500,'Tradovate')", [id, uid, o.plan || 'essential', o.kind || 'evaluation', o.phase || 'active']);
  FSIDS.push(id); return id;
}
const fsRow = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
const taOf = (id) => db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
const bells = (uid, like) => db.all('SELECT title, body FROM notifications WHERE user_id=$1 AND title ILIKE $2 ORDER BY id', [uid, like]);
async function order(uid, accts) {
  const code = 'FS-ORD-QAR' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const r = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at,meta) VALUES($1,$2,'evaluation','[]','[]',399,0,399,'paid','test',now(),$3) RETURNING *", [code, uid, JSON.stringify({ accounts: accts, earned: 0 })]);
  ORDERS.push(code); for (const a of accts) await db.q('UPDATE accounts SET order_id=$2 WHERE id=$1', [a, r.id]); return r;
}
function api(user, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const rq = http.request(base + '/api/admin' + p, { method, headers: Object.assign({ 'x-qa-user': String(user.id) }, data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode, body: j }); });
    });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
}
// Advance Phase always needs a second person: the first risk user asks, a second one completes it with the same action
async function advance(id, reason = 'qa pass') {
  const r1 = await api(STAFF.risk, 'POST', '/accounts/' + id + '/advance', { reason }); if (r1.status !== 200 || !r1.body.second) return r1;
  return api(STAFF.risk2, 'POST', '/accounts/' + id + '/advance', { reason });
}
async function kvSet(k, v) { if (!(k in KV_BACK)) KV_BACK[k] = (await db.one('SELECT v FROM kv WHERE k=$1', [k])) || null; if (v === undefined) await db.q('DELETE FROM kv WHERE k=$1', [k]); else await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]); }
const settle = async () => { await new Promise((r) => setTimeout(r, 30)); await B.drain(); };

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge'); pay = require('../../server/payments'); RS = require('../../server/riskscan');
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); px('BTC-PERP', 100);
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }); B.use(E); PW.setEngine(E);
  const cat = await core.catalog(true); assert.ok(R.isPerps(cat, { plan: 'classic', size: 50000 }), 'the lane catalog sells perps');
  const ds = ((await db.one("SELECT v FROM kv WHERE k='store.disputes.settings'")) || {}).v || {};
  await kvSet('store.disputes.settings', Object.assign({}, ds, { cbBlock: false, cbPause: true, cbEmail: false }));
  const tr = ((await db.one("SELECT v FROM kv WHERE k='store.team.rules'")) || {}).v || {};
  await kvSet('store.team.rules', Object.assign({}, tr, { adjust: false, close: false, reinstate: false }));
  for (const role of ['admin', 'risk', 'support', 'finance']) STAFF[role] = await mkUser({ role });
  STAFF.risk2 = await mkUser({ role: 'risk' });
  const express = require('express'); const app = express(); app.use(express.json());
  app.use((req, res, next) => { db.one('SELECT * FROM users WHERE id=$1', [+req.headers['x-qa-user']]).then((u) => { req.user = u; next(); }, next); });
  const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out === undefined ? { ok: true } : out); } catch (e) { res.status(e.status && e.status < 600 ? e.status : 500).json({ error: e.status ? e.message : String(e.stack || e) }); } };
  app.use('/api/admin', require('../../server/admin').router(h));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (!DB_OK) return;
  if (server) server.close();
  await B.drain().catch(() => {});
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => 'T' + x.id);
  const codes = (await db.all('SELECT code FROM payouts WHERE account_id = ANY($1)', [FSIDS])).map((x) => x.code);
  const disp = (await db.all("SELECT k FROM kv WHERE k LIKE 'dispute.qar%'")).map((x) => x.k);
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [disp]);
  if (AUTO_KEYS.length) await db.q("UPDATE kv SET v = v - $1::text[] WHERE k='risk.auto'", [AUTO_KEYS]);
  const apk = (await db.one("SELECT v FROM kv WHERE k='approvals.pending'")); if (apk && apk.v) { const v = apk.v; for (const k of Object.keys(v)) if (FSIDS.includes(v[k].target)) delete v[k]; await db.q("UPDATE kv SET v=$1 WHERE k='approvals.pending'", [JSON.stringify(v)]); }
  await db.q('DELETE FROM audit WHERE target = ANY($1) OR actor_id = ANY($2) OR target LIKE $3', [FSIDS.concat(tids, codes, ORDERS, disp.map((k) => k.slice(8))), USERS, 'advance:FS-%']);
  await db.q('DELETE FROM payouts WHERE account_id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM agreements WHERE account_id = ANY($1)', [FSIDS]).catch(() => {});
  await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [FSIDS]); await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM orders WHERE code = ANY($1)', [ORDERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM sessions WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  for (const [k, v] of Object.entries(KV_BACK)) { if (v) await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v.v)]); else await db.q('DELETE FROM kv WHERE k=$1', [k]); }
  await db.end();
});

// ---------- 1. Advance Phase ----------
T2('Advance Phase on a perps evaluation: engine pass (trade passed, one outbox row), phase by the mirror, after-pass steps once', async () => {
  const A = await buy(); const pts0 = (await db.one('SELECT points FROM users WHERE id=$1', [A.uid])).points;
  const r = await advance(A.id, 'internal: manual pass RA-9'); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.phase, 'passed');
  const t = await taOf(A.id); assert.equal(t.status, 'passed'); assert.ok(t.passed_at);
  const a = await fsRow(A.id); assert.equal(a.phase, 'passed'); assert.ok(a.passed_at); assert.ok(a.steps.passed); assert.equal(+a.balance, +t.balance, 'balance untouched');
  const evs = await db.all("SELECT key, data FROM trade_events WHERE acct_id=$1 AND kind='passed'", [t.id]); assert.equal(evs.length, 1); assert.equal(evs[0].data.staff, true);
  assert.doesNotMatch(JSON.stringify(evs[0].data), /RA-9/, 'the staff reason stays in the audit log');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='trade.passed' AND target=$1", ['T' + t.id]));
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='rule.pass' AND target=$1", [A.id]), 'the mirror wrote the phase change');
  const au = await db.one("SELECT meta FROM audit WHERE action='account.advance' AND target=$1", [A.id]); assert.equal(au.meta.reason, 'internal: manual pass RA-9'); assert.equal(au.meta.trade, 'T' + t.id); assert.ok(au.meta.asked);
  await settle(); await settle();
  assert.equal((await bells(A.uid, 'You passed%')).length, 1, 'the after-pass bell once (outbox), never from the route too');
  assert.equal((await db.one('SELECT points FROM users WHERE id=$1', [A.uid])).points - pts0, 500, '500 credits once');
  assert.ok((await db.one('SELECT done_at FROM trade_events WHERE key=$1', [evs[0].key])).done_at);
  // a repeat is refused before anything changes (already passed)
  const r2 = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/advance', { reason: 'again' }); assert.equal(r2.status, 400); assert.match(r2.body.error, /already passed/);
  // the trade account takes no new orders now
  await assert.rejects(E.placeOrder(t.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'buy', sz: 1 }));
});
T2('Advance Phase refusals on perps: open position, paused trade account, funded, competition, no trade account; futures path unchanged', async () => {
  px('BTC-PERP', 100); const A = await buy();
  await E.placeOrder(A.ta.id, { cid: cid(), type: 'market', market: 'BTC-PERP', side: 'buy', sz: 1 });
  let r = await advance(A.id); assert.equal(r.status, 409, JSON.stringify(r.body)); assert.match(r.body.error, /open position/);
  assert.equal((await taOf(A.id)).status, 'active'); assert.equal((await fsRow(A.id)).phase, 'active');
  // paused (staff pause: sim flag and engine) is refused before a second person is asked
  const P = await buy(); assert.equal((await api(STAFF.risk, 'POST', '/accounts/' + P.id + '/pause', {})).status, 200);
  r = await api(STAFF.risk, 'POST', '/accounts/' + P.id + '/advance', { reason: 'qa' }); assert.equal(r.status, 400); assert.match(r.body.error, /Resume/);
  // paused in the engine only (sim flag missing): perpsw refuses
  const Q = await buy(); await PW.pause(Q.id, { reason: 'qa' }); r = await advance(Q.id); assert.equal(r.status, 409); assert.match(r.body.error, /paused/);
  const Fd = await buy({ acct: { kind: 'funded' } }); r = await api(STAFF.risk, 'POST', '/accounts/' + Fd.id + '/advance', { reason: 'qa' }); assert.equal(r.status, 400); assert.match(r.body.error, /no next phase/);
  await assert.rejects(PW.advance(Fd.id, {}), (e) => e.status === 409);
  // no trade account yet: refused, never written
  const N = await buy(); await db.q('DELETE FROM trade_accounts WHERE fs_account=$1', [N.id]);
  r = await advance(N.id); assert.equal(r.status, 409); assert.match(r.body.error, /cannot be advanced/); assert.equal((await fsRow(N.id)).phase, 'active');
  // futures: the old path
  const fid = await futures(A.uid); r = await advance(fid); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await fsRow(fid)).phase, 'passed');
});

// ---------- 2. End Review ----------
T2('End Review on a perps account: phase back to active in the engine transaction; paused stays paused; stopped refused', async () => {
  const A = await buy({ acct: { kind: 'funded' } }); await db.q("UPDATE accounts SET phase='review' WHERE id=$1", [A.id]);
  let r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/endreview', {}); assert.equal(r.status, 400); assert.match(r.body.error, /reason/);
  r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/endreview', { reason: 'qa done' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await fsRow(A.id)).phase, 'active'); assert.equal((await taOf(A.id)).status, 'active'); assert.ok((await fsRow(A.id)).reinstated_at);
  assert.equal((await bells(A.uid, 'Trading is open again%')).length, 1);
  const au = await db.one("SELECT meta FROM audit WHERE action='account.endreview' AND target=$1", [A.id]); assert.equal(au.meta.trade, 'T' + A.ta.id);
  r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/endreview', { reason: 'again' }); assert.equal(r.status, 400); assert.match(r.body.error, /already active/);
  // a trade account paused for another reason stays paused
  const P = await buy({ acct: { kind: 'funded' } }); await PW.pause(P.id, { reason: 'qa other pause' }); await db.q("UPDATE accounts SET phase='review' WHERE id=$1", [P.id]);
  r = await api(STAFF.risk, 'POST', '/accounts/' + P.id + '/endreview', { reason: 'qa' }); assert.equal(r.status, 200); assert.equal(r.body.status, 'paused');
  assert.equal((await fsRow(P.id)).phase, 'active'); assert.equal((await taOf(P.id)).status, 'paused'); assert.equal((await bells(P.uid, 'Review finished%')).length, 1);
  // breached trade account: refused, phase unchanged
  const X = await buy({ acct: { kind: 'funded' } }); await PW.close(X.id, { reason: 'qa' }); await db.q("UPDATE accounts SET phase='review' WHERE id=$1", [X.id]);
  r = await api(STAFF.risk, 'POST', '/accounts/' + X.id + '/endreview', { reason: 'qa' }); assert.equal(r.status, 409); assert.equal((await fsRow(X.id)).phase, 'review');
  // no trade account: refused
  const N = await buy({ acct: { kind: 'funded' } }); await db.q('DELETE FROM trade_accounts WHERE fs_account=$1', [N.id]); await db.q("UPDATE accounts SET phase='review' WHERE id=$1", [N.id]);
  r = await api(STAFF.risk, 'POST', '/accounts/' + N.id + '/endreview', { reason: 'qa' }); assert.equal(r.status, 409); assert.equal((await fsRow(N.id)).phase, 'review');
});

// ---------- 3. risk scan ----------
T2('risk scan auto-pause: perps accounts pause in the engine (key per alert), futures as before; release unpauses; one bell each', async () => {
  const A = await buy(); const fid = await futures(A.uid);
  const key = 'qa-route:' + crypto.randomBytes(4).toString('hex'); AUTO_KEYS.push(key);
  const U = { [A.uid]: { id: A.uid, email: 'not-a-test-address@example.invalid', settings: {} } };
  const rec = await RS.act({ key, id: 'RA-QA1', type: 'lev', uids: [A.uid], accts: [A.id, fid] }, 'pause', U); assert.ok(rec);
  assert.deepEqual(rec.paused.sort(), [A.id, fid].sort());
  const t = await taOf(A.id); assert.equal(t.status, 'paused'); assert.equal(t.closed_reason, RS.RISK_REASON);
  assert.equal((await fsRow(A.id)).sim.riskPause, key);
  const ev = await db.all("SELECT key FROM trade_events WHERE acct_id=$1 AND kind='paused'", [t.id]); assert.equal(ev.length, 1); assert.match(ev[0].key, /^paused:risk:/);
  const scanBell = await bells(A.uid, 'New trades are paused while we review%'); assert.equal(scanBell.length, 1); assert.ok(scanBell[0].body.includes(fid)); assert.ok(!scanBell[0].body.includes(A.id), 'the scan bell leaves the perps account out');
  await settle(); assert.equal((await bells(A.uid, A.id + ' paused')).length, 1, 'the outbox tells the trader once');
  assert.doesNotMatch((await bells(A.uid, A.id + ' paused'))[0].body, /lev|Leverage|RA-QA1/, 'never the rule or the alert');
  // released when staff decide the alert
  await RS.release(key, 'qa', 'Alert dismissed');
  assert.equal((await taOf(A.id)).status, 'active'); assert.equal((await fsRow(A.id)).sim.riskPause, undefined);
  const fr = await bells(A.uid, 'Trading is open again%'); assert.equal(fr.length, 1); assert.ok(!fr[0].body.includes(A.id) && !fr[0].title.includes(A.id), 'the scan bell is for the futures account only');
  await settle(); assert.equal((await bells(A.uid, A.id + ' is active again')).length, 1);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='account.autoresume' AND target=$1 AND meta->>'trade'='true'", [A.id]));
});
T2('risk scan: an account staff or a dispute paused is not taken; a staff takeover is not resumed by the release', async () => {
  const A = await buy(); const U = { [A.uid]: { id: A.uid, email: 'x@example.invalid', settings: {} } };
  assert.equal((await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/pause', {})).status, 200);
  const k1 = 'qa-route:' + crypto.randomBytes(4).toString('hex'); AUTO_KEYS.push(k1);
  const r1 = await RS.act({ key: k1, id: 'RA-QA2', type: 'oi', uids: [A.uid], accts: [A.id] }, 'pause', U); assert.deepEqual(r1.paused, []);
  // engine paused but the sim flag missing (paused outside the board): the claim is given back
  const C = await buy({ uid: A.uid }); await PW.pause(C.id, { reason: 'qa elsewhere' });
  const k2 = 'qa-route:' + crypto.randomBytes(4).toString('hex'); AUTO_KEYS.push(k2);
  const r2 = await RS.act({ key: k2, id: 'RA-QA3', type: 'oi', uids: [A.uid], accts: [C.id] }, 'pause', U); assert.deepEqual(r2.paused, []); assert.equal((await fsRow(C.id)).sim.paused, undefined);
  // staff take over a scan pause: the release leaves it paused
  const D = await buy({ uid: A.uid }); const k3 = 'qa-route:' + crypto.randomBytes(4).toString('hex'); AUTO_KEYS.push(k3);
  await RS.act({ key: k3, id: 'RA-QA4', type: 'oi', uids: [A.uid], accts: [D.id] }, 'close', U); assert.equal((await taOf(D.id)).status, 'paused');
  const r = await api(STAFF.risk, 'POST', '/accounts/' + D.id + '/pause', {}); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await fsRow(D.id)).sim.riskPause, undefined);
  await RS.release(k3, 'qa', 'Alert decided'); assert.equal((await taOf(D.id)).status, 'paused');
});

// ---------- 4. dispute notifications ----------
T2('dispute: the trader is told once per account (outbox for perps, the writer bell lists only futures accounts)', async () => {
  const A = await buy(); const fid = await futures(A.uid); const o = await order(A.uid, [A.id]); const id = 'qar' + crypto.randomBytes(4).toString('hex');
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', ['dispute.' + id, JSON.stringify({ id, order: o.code, user: A.uid, amount: 399, status: 'open', opened: new Date().toISOString() })]);
  await pay.disputeOpened(o, id); assert.equal((await taOf(A.id)).status, 'paused');
  const wb = await bells(A.uid, 'Your accounts are paused'); assert.equal(wb.length, 1); assert.ok(wb[0].body.includes(fid)); assert.ok(!wb[0].body.includes(A.id));
  await settle(); assert.equal((await bells(A.uid, A.id + ' paused')).length, 1);
  await pay.disputeClosed(id, 'won', STAFF.finance.id); await settle();
  assert.equal((await bells(A.uid, 'Your accounts are open again')).length, 1, 'the futures account still gets the writer bell');
  assert.equal((await bells(A.uid, A.id + ' is active again')).length, 1);
  // a perps-only trader: no writer bell at all on open or won; lost: the outbox close bell only
  const P = await buy(); const o2 = await order(P.uid, [P.id]); const id2 = 'qar' + crypto.randomBytes(4).toString('hex');
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', ['dispute.' + id2, JSON.stringify({ id: id2, order: o2.code, user: P.uid, amount: 399, status: 'open', opened: new Date().toISOString() })]);
  await pay.disputeOpened(o2, id2); await settle();
  assert.equal((await bells(P.uid, 'Your accounts are paused')).length, 0); assert.equal((await bells(P.uid, P.id + ' paused')).length, 1);
  const l = await pay.disputeClosed(id2, 'lost', STAFF.finance.id); assert.ok(l.closed.includes(P.id)); await settle();
  assert.equal((await bells(P.uid, '%after a chargeback')).length, 0); assert.equal((await bells(P.uid, P.id + ' closed')).length, 1);
});

// ---------- 5. remaining writers ----------
T2('perps account without a trade account: staff close and reinstate refused (never a direct phase write)', async () => {
  const A = await buy(); await db.q('DELETE FROM trade_accounts WHERE fs_account=$1', [A.id]);
  let r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/breach', { reason: 'qa' }); assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal((await fsRow(A.id)).phase, 'active');
  await db.q("UPDATE accounts SET phase='breached' WHERE id=$1", [A.id]);
  r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/reinstate', { reason: 'qa' }); assert.equal(r.status, 409); assert.equal((await fsRow(A.id)).phase, 'breached');
});
T2('Per-Account Rules are refused for perps accounts (the engine never reads accounts.ovr)', async () => {
  const A = await buy(); const r = await api(STAFF.risk, 'POST', '/accounts/' + A.id + '/rules', { reason: 'qa', set: { dll: 1000 } });
  assert.equal(r.status, 409); assert.match(r.body.error, /Per-Account Rules are not available/); assert.equal((await fsRow(A.id)).ovr, null);
});
T2('a sent payout never puts a perps account into review (the engine would keep trading it)', async () => {
  const A = await buy({ acct: { kind: 'funded' } }); const code = 'PO-QAR' + crypto.randomBytes(3).toString('hex').toUpperCase();
  await db.q("INSERT INTO payouts(code,user_id,account_id,number,gross,split,amount,status,method,rail,requested_at,approved_at) VALUES($1,$2,$3,1,500,80,400,'approved','Rise','Rise',now(),now())", [code, A.uid, A.id]);
  const orig = R.rulesFor; R.rulesFor = (cat, a) => { const x = orig(cat, a); return a && a.id === A.id ? Object.assign({}, x, { reviewAfter: 1 }) : x; };
  try { await core.reviewPayout(STAFF.finance.id, code, 'pay', '', null, { sent: true, tx: 'qa' }); } finally { R.rulesFor = orig; }
  const a = await fsRow(A.id); assert.equal(a.phase, 'active'); assert.equal(a.payout_count, 1);
});
T2('competition prize: the trade account opened with the passed prize account is passed too, and the outbox sends nothing more', async () => {
  const u = await mkUser(); const pts0 = (await db.one('SELECT points FROM users WHERE id=$1', [u.id])).points;
  const id = await db.tx(async (t) => {
    const acct = await core.createAccount(t, { userId: u.id, plan: 'classic', size: 50000, platform: 'FundedSky Trade', addons: [], fees: { price: 0, activation: 0, reset: 0 } });
    await t.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [acct, { passed: new Date().toISOString(), prize: 'qa-comp' }]);
    const ta = await PW.tradeOf(acct, t); assert.ok(ta); const r = await PW.passIn(t, ta, null, { reason: 'Competition prize', prize: 'qa-comp' }); assert.equal(r.status, 'passed');
    return acct; });
  FSIDS.push(id); assert.equal((await taOf(id)).status, 'passed');
  await settle(); assert.equal((await bells(u.id, 'You passed%')).length, 0); assert.equal((await db.one('SELECT points FROM users WHERE id=$1', [u.id])).points, pts0);
  // the nightly reconcile's rule: a passed trade account matches a passed account (no drift)
  assert.equal((await fsRow(id)).phase, 'passed');
});
