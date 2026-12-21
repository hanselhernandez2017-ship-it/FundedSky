#!/usr/bin/env node
// Tests for the FundedSky Trade back-office controls (server/trade/adminapi.js): who may read and change them, the kv shapes the
// engine reads (trade.markets fractions and statuses, trade.halt), the audit rows, and the account tools' engine checks.
// The routes run in this process on a small express app with a fake feed and engine; kv, audit and trade_accounts are the local
// database's. kv trade.markets and trade.halt are saved first and put back at the end; the users, accounts and audit rows the
// test makes are removed. Nothing here reaches Hyperliquid, fundedsky.com or any other outside service.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_adminapi.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const express = require('express');
const db = require('../../server/db');
const { HttpError } = require('../../server/util');
const A = require('../../server/trade/adminapi');

// ---------- pure ----------
test('pctToFrac: percent from the board becomes a fraction; empty clears; nonsense refused', () => {
  assert.equal(A.pctToFrac(1), 0.01); assert.equal(A.pctToFrac('2.5'), 0.025); assert.equal(A.pctToFrac(100), 1); assert.equal(A.pctToFrac('0.001'), 0.00001);
  assert.equal(A.pctToFrac(''), null); assert.equal(A.pctToFrac(null), null);
  for (const v of [0, -1, 101, 'abc', '1e2', '1%', {}, [], NaN, 0.0001]) assert.throws(() => A.pctToFrac(v), HttpError, String(v));
});
test('statusOf: Halt All wins; unknown statuses read as open', () => {
  const c = { markets: { 'BTC-PERP': { status: 'close_only' }, 'ETH-PERP': { status: 'halted' }, 'SOL-PERP': { status: 'weird' } }, halt: {} };
  assert.equal(A.statusOf(c, 'BTC-PERP'), 'close_only'); assert.equal(A.statusOf(c, 'ETH-PERP'), 'halted'); assert.equal(A.statusOf(c, 'SOL-PERP'), 'open'); assert.equal(A.statusOf(c, 'XRP-PERP'), 'open');
  assert.equal(A.statusOf(Object.assign({}, c, { halt: { all: true } }), 'XRP-PERP'), 'halted'); assert.equal(A.statusOf(Object.assign({}, c, { halt: { all: false } }), 'XRP-PERP'), 'open');
  assert.equal(A.statusOf(null, 'BTC-PERP'), 'open');
});
test('staticMarkets: ids in our format and on category lists only', () => {
  const L = A.staticMarkets(); const by = Object.fromEntries(L.map((m) => [m.id, m]));
  assert.equal(by['BTC-PERP'].cat, 'crypto'); assert.equal(by['XYZ-NVDA-PERP'].cat, 'stocks'); assert.equal(by['XYZ-GOLD-PERP'].cat, 'commodities'); assert.ok(!by['NVDA-PERP'], 'stocks never on the main dex');
});

// ---------- routes ----------
const INSTR = [{ id: 'BTC-PERP', coin: 'BTC', dex: '', sym: 'BTC', label: 'BTC-USD', name: 'Bitcoin', cat: 'crypto', szDec: 5, hlMaxLev: 40, maxLev: 20 },
  { id: 'XYZ-NVDA-PERP', coin: 'xyz:NVDA', dex: 'xyz', sym: 'NVDA', label: 'NVDA-USD', name: 'Nvidia', cat: 'stocks', szDec: 3, hlMaxLev: 10, maxLev: 10 }];
const now = Date.now();
const QUOTES = { 'BTC-PERP': { id: 'BTC-PERP', mid: 90000, mark: 90000, oi: 1000, halted: false, midAt: now }, 'XYZ-NVDA-PERP': { id: 'XYZ-NVDA-PERP', mid: 180, mark: 180, oi: 5000, halted: true, haltWhy: 'stale', midAt: now - 60000 } };
const FEED = { name: 'fake', list: () => INSTR, instrument: (id) => INSTR.find((i) => i.id === id) || null, quote: (id) => QUOTES[id] || null, guard: { staleMs: 20000 }, stats: {}, sock: { open: true } };
let ENGINE = {}; const CALLS = []; let APPROVE = async () => null;

const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out || { ok: true }); } catch (e) { res.status(e instanceof HttpError ? e.status : 500).json({ error: e.message }); } };
let server; let PORT; const U = {}; let SAVED = null; const TA = {};
// the staff member for a request comes from the X-QA-User header (the real gate is auth.needStaff, tested on the lane server)
const gate = (req, res, next) => { const u = U[req.headers['x-qa-user']]; if (!u) return res.status(401).json({ error: 'Please log in.' }); req.user = u; next(); };

function call(method, path, who, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body); const headers = { 'Content-Type': 'application/json' }; if (who) headers['X-QA-User'] = who;
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: '/api/admin/trade' + path, headers }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); }); });
    r.on('error', reject); r.end(data || undefined);
  });
}
const kvOf = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v || null;
const auditFor = (actor, action) => db.all('SELECT action, target, meta FROM audit WHERE actor_id=$1 AND action=$2 ORDER BY id', [actor, action]);
const skip = () => !DB_OK;

test.before(async () => {
  if (!DB_OK) return;
  SAVED = Object.fromEntries((await db.all("SELECT k, v FROM kv WHERE k IN ('trade.markets','trade.halt')")).map((r) => [r.k, r.v]));
  await db.q("DELETE FROM kv WHERE k IN ('trade.markets','trade.halt')");
  for (const role of ['admin', 'risk', 'finance', 'support', 'trader']) {
    const tag = crypto.randomBytes(5).toString('hex');
    const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role) VALUES($1,$2,'x','QA',$3,$4) RETURNING id, role, first, last", ['QA-TADM-' + tag, `qa-tadm-${tag}@example.test`, role, role]);
    U[role] = u;
  }
  const fsId = 'QA-TADM-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',50000,'evaluation','active',50000,50000,50000,47000)", [fsId, U.trader.id]);
  TA.fs = fsId;
  TA.eval = (await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance,rules,day_start_equity) VALUES($1,'eval',$2,'active',50000,50250,'{\"mode\":\"perps\"}',50100) RETURNING id", [U.trader.id, fsId])).id;
  TA.practice = (await db.one("INSERT INTO trade_accounts(user_id,kind,status,start_balance,balance) VALUES($1,'practice','active',50000,50000) RETURNING id", [U.trader.id])).id;
  await db.q("INSERT INTO trade_positions(acct_id,market,sz,entry_px,lev) VALUES($1,'BTC-PERP',0.1,89000,5)", [TA.eval]);
  const app = express(); app.use(express.json());
  // staff actions run through perpsw (by FundedSky account id) and admin.js secondPerson; here both are fakes over ENGINE and APPROVE
  const PWF = { pause: (fs, o) => ENGINE.pause(TA.eval, o), unpause: (fs, o) => ENGINE.unpause(TA.eval, o), close: (fs, o) => ENGINE.close(TA.eval, o) };
  const APF = { secondPerson: async (req, kind, target, payload) => APPROVE(req, kind, target, payload), dropStale: async () => {} };
  A.mount(app, { h, gate, db, feed: () => FEED, engine: () => ENGINE, perpsw: PWF, approvals: APF });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); PORT = server.address().port;
});
test.after(async () => {
  if (server) server.close();
  if (DB_OK) {
    const ids = Object.values(U).map((u) => u.id);
    if (ids.length) { await db.q('DELETE FROM audit WHERE actor_id = ANY($1::int[])', [ids]); await db.q('DELETE FROM trade_accounts WHERE user_id = ANY($1::int[])', [ids]); await db.q('DELETE FROM accounts WHERE user_id = ANY($1::int[])', [ids]); await db.q('DELETE FROM users WHERE id = ANY($1::int[])', [ids]); }
    await db.q("DELETE FROM kv WHERE k IN ('trade.markets','trade.halt')");
    for (const [k, v] of Object.entries(SAVED || {})) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [k, JSON.stringify(v)]);
  }
  await db.end().catch(() => {});
});

test('reads: admin, risk and finance open the controls; support and traders are refused', { skip: skip() }, async () => {
  for (const w of ['admin', 'risk', 'finance']) { const r = await call('GET', '/control', w); assert.equal(r.status, 200, w); assert.equal(r.json.can.write, w !== 'finance', w); }
  for (const w of ['support', 'trader']) { const r = await call('GET', '/control', w); assert.equal(r.status, 403, w); assert.match(r.json.error, /not available for your role/); }
  assert.equal((await call('GET', '/control')).status, 401);
  assert.equal((await call('GET', '/accounts?q=' + TA.fs, 'support')).status, 403);
  assert.equal((await call('GET', '/accounts/' + TA.eval, 'support')).status, 403);
  const c = (await call('GET', '/control', 'risk')).json; const btc = c.markets.find((m) => m.id === 'BTC-PERP'); const nv = c.markets.find((m) => m.id === 'XYZ-NVDA-PERP');
  assert.equal(btc.levClass, 'btc_eth'); assert.equal(btc.levCap, 10); assert.equal(btc.stale, false); assert.equal(nv.levClass, 'equity'); assert.equal(nv.levCap, 4); assert.equal(nv.stale, true); assert.equal(nv.feedHalt, 'stale');
  assert.equal(c.feed.on, true); assert.deepEqual(c.engine, { pause: false, unpause: false, close: false });
});

test('writes: support, finance and traders are refused and nothing is saved', { skip: skip() }, async () => {
  const body = { status: 'halted', reason: 'qa test', confirm: true };
  for (const w of ['support', 'finance', 'trader']) {
    const r1 = await call('POST', '/markets/BTC-PERP/status', w, body); assert.equal(r1.status, 403, w);
    assert.equal((await call('POST', '/markets/BTC-PERP/oi', w, { pct: 1, reason: 'qa test', confirm: true })).status, 403, w);
    assert.equal((await call('POST', '/halt-all', w, { reason: 'qa test', confirm: true })).status, 403, w);
    assert.equal((await call('POST', '/resume-all', w, { reason: 'qa test', confirm: true })).status, 403, w);
    assert.equal((await call('POST', '/accounts/' + TA.eval + '/act', w, { act: 'pause', reason: 'qa test', confirm: true })).status, 403, w);
  }
  assert.equal(await kvOf('trade.markets'), null); assert.equal(await kvOf('trade.halt'), null);
  const n = await db.one('SELECT count(*)::int n FROM audit WHERE actor_id = ANY($1::int[])', [[U.support.id, U.finance.id, U.trader.id]]); assert.equal(n.n, 0);
});

test('market status: confirm and reason required; kv shape; audit row; repeat writes nothing; unknown market 404', { skip: skip() }, async () => {
  assert.equal((await call('POST', '/markets/BTC-PERP/status', 'risk', { status: 'halted', reason: 'qa test' })).status, 400, 'no confirm');
  assert.equal((await call('POST', '/markets/BTC-PERP/status', 'risk', { status: 'halted', reason: '', confirm: true })).status, 400, 'no reason');
  assert.equal((await call('POST', '/markets/BTC-PERP/status', 'risk', { status: 'paused', reason: 'qa test', confirm: true })).status, 400, 'bad status');
  assert.equal((await call('POST', '/markets/NOPE-PERP/status', 'risk', { status: 'halted', reason: 'qa test', confirm: true })).status, 404);
  assert.equal((await call('POST', '/markets/bad%20id/status', 'risk', { status: 'halted', reason: 'qa test', confirm: true })).status, 404);
  let r = await call('POST', '/markets/BTC-PERP/status', 'risk', { status: 'halted', reason: 'qa bad prints', confirm: true }); assert.equal(r.status, 200); assert.equal(r.json.changed, true);
  let M = await kvOf('trade.markets'); assert.equal(M['BTC-PERP'].status, 'halted'); assert.equal(M['BTC-PERP'].reason, 'qa bad prints'); assert.equal(M['BTC-PERP'].by, U.risk.id); assert.ok(Date.parse(M['BTC-PERP'].at));
  r = await call('POST', '/markets/BTC-PERP/status', 'risk', { status: 'halted', reason: 'again', confirm: true }); assert.equal(r.json.changed, false);
  r = await call('POST', '/markets/BTC-PERP/status', 'admin', { status: 'close_only', reason: 'qa wind down', confirm: true }); assert.equal(r.json.from, 'halted');
  M = await kvOf('trade.markets'); assert.equal(M['BTC-PERP'].status, 'close_only');
  r = await call('POST', '/markets/BTC-PERP/status', 'admin', { status: 'open', reason: 'qa reopen', confirm: true }); assert.equal(r.json.changed, true);
  M = await kvOf('trade.markets'); assert.ok(!('BTC-PERP' in M), 'an open market with no override leaves no entry');
  const a1 = await auditFor(U.risk.id, 'trade.market.status'); assert.equal(a1.length, 1); assert.equal(a1[0].target, 'BTC-PERP'); assert.deepEqual(a1[0].meta, { market: 'BTC-PERP', from: 'open', to: 'halted', reason: 'qa bad prints' });
  const a2 = await auditFor(U.admin.id, 'trade.market.status'); assert.deepEqual(a2.map((x) => [x.meta.from, x.meta.to]), [['halted', 'close_only'], ['close_only', 'open']]);
});

test('open-interest override: percent in, fraction stored, cleared with empty; status kept alongside', { skip: skip() }, async () => {
  let r = await call('POST', '/markets/XYZ-NVDA-PERP/oi', 'risk', { pct: '0.5', reason: 'qa thin book', confirm: true }); assert.equal(r.status, 200); assert.equal(r.json.oiPct, 0.005);
  await call('POST', '/markets/XYZ-NVDA-PERP/status', 'risk', { status: 'close_only', reason: 'qa test', confirm: true });
  let M = await kvOf('trade.markets'); assert.equal(M['XYZ-NVDA-PERP'].oiPct, 0.005); assert.equal(M['XYZ-NVDA-PERP'].status, 'close_only');
  assert.equal((await call('POST', '/markets/XYZ-NVDA-PERP/oi', 'risk', { pct: 150, reason: 'qa test', confirm: true })).status, 400);
  assert.equal((await call('POST', '/markets/XYZ-NVDA-PERP/oi', 'risk', { pct: '0.5', reason: 'qa same', confirm: true })).json.changed, false);
  const c = (await call('GET', '/control', 'finance')).json.markets.find((m) => m.id === 'XYZ-NVDA-PERP'); assert.equal(c.oiPct, 0.005); assert.equal(c.status, 'close_only'); assert.equal(c.byName, 'QA risk');
  await call('POST', '/markets/XYZ-NVDA-PERP/status', 'risk', { status: 'open', reason: 'qa test', confirm: true });
  M = await kvOf('trade.markets'); assert.deepEqual(Object.keys(M['XYZ-NVDA-PERP']).sort(), ['at', 'by', 'oiPct'], 'override kept when reopened');
  r = await call('POST', '/markets/XYZ-NVDA-PERP/oi', 'risk', { pct: '', reason: 'qa back to plan', confirm: true }); assert.equal(r.json.oiPct, null);
  M = await kvOf('trade.markets'); assert.ok(!('XYZ-NVDA-PERP' in M));
  const a = await auditFor(U.risk.id, 'trade.market.oi'); assert.deepEqual(a.map((x) => [x.meta.from, x.meta.to]), [[null, 0.005], [0.005, null]]);
});

test('Halt All and Resume: kv trade.halt, effective status, audit rows, idempotent', { skip: skip() }, async () => {
  await call('POST', '/markets/BTC-PERP/status', 'risk', { status: 'close_only', reason: 'qa test', confirm: true });
  const seen = []; const on = (c) => seen.push(c); A.events.on('change', on);
  assert.equal((await call('POST', '/halt-all', 'risk', { reason: 'qa test', confirm: false })).status, 400);
  let r = await call('POST', '/halt-all', 'risk', { reason: 'qa feed outage', confirm: true }); assert.equal(r.json.changed, true);
  let H = await kvOf('trade.halt'); assert.equal(H.all, true); assert.equal(H.by, U.risk.id); assert.equal(H.reason, 'qa feed outage');
  assert.equal((await call('POST', '/halt-all', 'admin', { reason: 'qa twice', confirm: true })).json.changed, false);
  let c = (await call('GET', '/control', 'risk')).json; assert.ok(c.markets.every((m) => m.effective === 'halted')); assert.equal(c.markets.find((m) => m.id === 'BTC-PERP').status, 'close_only');
  r = await call('POST', '/resume-all', 'admin', { reason: 'qa feed back', confirm: true }); assert.equal(r.json.changed, true);
  H = await kvOf('trade.halt'); assert.equal(H.all, false); assert.ok(H.haltedAt);
  assert.equal((await call('POST', '/resume-all', 'admin', { reason: 'qa twice', confirm: true })).json.changed, false);
  c = (await call('GET', '/control', 'risk')).json; assert.equal(c.markets.find((m) => m.id === 'BTC-PERP').effective, 'close_only'); assert.equal(c.markets.find((m) => m.id === 'XYZ-NVDA-PERP').effective, 'open');
  A.events.removeListener('change', on); assert.equal(seen.length, 2, 'halt, resume'); assert.equal(seen[0].halt.all, true); assert.equal(seen[1].halt.all, false);
  assert.equal((await auditFor(U.risk.id, 'trade.halt.all')).length, 1); const rs = await auditFor(U.admin.id, 'trade.halt.resume'); assert.equal(rs.length, 1); assert.equal(rs[0].meta.haltedBy, U.risk.id); assert.equal(rs[0].meta.reason, 'qa feed back');
  assert.ok(c.recent.some((x) => x.action === 'trade.halt.resume'));
  await call('POST', '/markets/BTC-PERP/status', 'risk', { status: 'open', reason: 'qa test', confirm: true });
});

test('account lookup and detail: by FundedSky id, trade id and email; equity, day start, positions', { skip: skip() }, async () => {
  const email = (await db.one('SELECT email FROM users WHERE id=$1', [U.trader.id])).email;
  for (const q of [TA.fs, 'T' + TA.eval, email]) { const r = await call('GET', '/accounts?q=' + encodeURIComponent(q), 'finance'); assert.equal(r.status, 200); assert.ok(r.json.rows.some((x) => x.id === +TA.eval), q); }
  assert.deepEqual((await call('GET', '/accounts?q=%25', 'risk')).json.rows.filter((x) => x.user === U.trader.id), [], 'a % is a literal, not a wildcard');
  const d = (await call('GET', '/accounts/T' + TA.eval, 'risk')).json;
  assert.equal(d.acct.status, 'active'); assert.equal(d.acct.fs, TA.fs); assert.equal(d.acct.dayStartEquity, 50100); assert.equal(d.acct.balance, 50250);
  assert.equal(d.positions.length, 1); assert.equal(d.positions[0].upl, 100); assert.equal(d.acct.equity, 50350); assert.equal(d.acct.priced, true);
  assert.deepEqual(d.actions.pause, { built: false, allowed: true }); assert.deepEqual(d.actions.unpause, { built: false, allowed: false });
  assert.equal((await call('GET', '/accounts/999999999999', 'risk')).status, 404); assert.equal((await call('GET', '/accounts/abc', 'risk')).status, 404);
});

test('staff actions: Coming Soon (501) without engine functions; with them the engine is called and audited', { skip: skip() }, async () => {
  ENGINE = {};
  let r = await call('POST', '/accounts/' + TA.eval + '/act', 'risk', { act: 'pause', reason: 'qa review', confirm: true }); assert.equal(r.status, 501); assert.match(r.json.error, /coming soon/i);
  assert.equal((await auditFor(U.risk.id, 'trade.staff.pause')).length, 0);
  ENGINE = { pause: async (id, o) => { CALLS.push(['pause', id, o]); await db.q("UPDATE trade_accounts SET status='paused' WHERE id=$1", [id]); return { status: 'paused' }; }, close: async () => { throw new HttpError(409, 'qa engine refused'); } };
  assert.equal((await call('POST', '/accounts/' + TA.practice + '/act', 'risk', { act: 'pause', reason: 'qa test', confirm: true })).status, 400, 'practice');
  assert.equal((await call('POST', '/accounts/' + TA.eval + '/act', 'risk', { act: 'pause', reason: 'qa test' })).status, 400, 'no confirm');
  r = await call('POST', '/accounts/' + TA.eval + '/act', 'risk', { act: 'pause', reason: 'qa review', confirm: true }); assert.equal(r.status, 200);
  // the trader is told a neutral reason; the staff reason is only in the audit row
  assert.deepEqual(CALLS[0], ['pause', +TA.eval, { actor: U.risk.id, reason: 'Paused by FundedSky' }]);
  assert.equal((await call('POST', '/accounts/' + TA.eval + '/act', 'risk', { act: 'pause', reason: 'qa test', confirm: true })).status, 409, 'already paused');
  assert.equal((await call('POST', '/accounts/' + TA.eval + '/act', 'risk', { act: 'unpause', reason: 'qa test', confirm: true })).status, 501, 'unpause not built');
  r = await call('POST', '/accounts/' + TA.eval + '/act', 'admin', { act: 'close', reason: 'qa close', confirm: true }); assert.equal(r.status, 409); assert.equal(r.json.error, 'qa engine refused');
  const a = await auditFor(U.risk.id, 'trade.staff.pause'); assert.equal(a.length, 1); assert.equal(a[0].target, 'T' + TA.eval); assert.equal(a[0].meta.ok, true); assert.equal(a[0].meta.from, 'active'); assert.equal(a[0].meta.fs, TA.fs); assert.equal(a[0].meta.reason, 'qa review'); assert.equal(a[0].meta.told, 'Paused by FundedSky');
  // Close waits for a second person when the approval rule says so: the engine is not called
  const n0 = CALLS.length; APPROVE = async (req, kind, target) => { CALLS.push(['approve', kind, target]); return { second: true, msg: 'Sent for a second approval.' }; };
  r = await call('POST', '/accounts/' + TA.eval + '/act', 'risk', { act: 'close', reason: 'qa close wait', confirm: true }); assert.equal(r.status, 200); assert.equal(r.json.waiting, true);
  assert.deepEqual(CALLS.slice(n0), [['approve', 'close', TA.fs]], 'kind close on the FundedSky account, nothing closed'); APPROVE = async () => null;
  const wt = await auditFor(U.risk.id, 'trade.staff.close'); assert.equal(wt.length, 1); assert.equal(wt[0].meta.waiting, 'second person');
  const c = await auditFor(U.admin.id, 'trade.staff.close'); assert.equal(c.length, 1); assert.equal(c[0].meta.ok, false); assert.equal(c[0].meta.error, 'qa engine refused');
  const d = (await call('GET', '/accounts/' + TA.eval, 'risk')).json; assert.deepEqual(d.actions.pause, { built: true, allowed: false }); assert.deepEqual(d.actions.close, { built: true, allowed: true });
  ENGINE = {};
});
