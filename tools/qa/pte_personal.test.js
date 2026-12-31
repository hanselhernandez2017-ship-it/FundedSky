#!/usr/bin/env node
// Risk Settings on engine accounts (server/pte/personal.js) end to end against the fake engine (tools/dev/pte-fake): the real
// /api/trade/personal routes (server/trade/personalapi.js) over the real SkyX proxy (server/pte/tradeapi.js) and the real ingester.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/pte_personal.test.js
//
// Runs only against a local database named fs or fs_<lane>. Nothing reaches a real engine or a real person. Rows it makes are removed.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { test('pte personal limits (needs a local lane database)', { skip: 'set DATABASE_URL to a local fs_<lane> database' }, () => {}); return; }
delete process.env.PTE_BASE;

const ROOT = path.join(__dirname, '..', '..');
const express = require('express');
const db = require(path.join(ROOT, 'server', 'db'));
const client = require(path.join(ROOT, 'server', 'pte', 'client'));
const I = require(path.join(ROOT, 'server', 'pte', 'ingest'));
const P = require(path.join(ROOT, 'server', 'pte', 'personal'));
const PTE = require(path.join(ROOT, 'server', 'pte', 'tradeapi'));
const API = require(path.join(ROOT, 'server', 'trade', 'personalapi'));
const PS = require(path.join(ROOT, 'server', 'trade', 'personal'));
const bridge = require(path.join(ROOT, 'server', 'trade', 'bridge'));
const FAKE = require(path.join(ROOT, 'tools', 'dev', 'pte-fake', 'server'));

const TAG = 'PTEPL' + process.pid.toString(36).toUpperCase();
const CFG = { phase: 'challenge-1', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', dailyLossRate: '0.03', dailyLossAction: 'FAIL_ACCOUNT', maxDrawdownRate: '0.06', drawdownType: 'STATIC', profitTargetRate: '0.08' };
let fake; let uid; let sample; let srv; let base; const made = []; const notes = [];
const fakePost = async (p, body) => { const r = await fetch(fake.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return r.json().catch(() => null); };
const api = async (method, p, body) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
const row = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
const eng = (ext) => fake.state.account(ext);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (a) => { P._cache.clear(); return (await api('GET', '/api/trade/personal?acct=' + a.taId)).body.personal; };
const set = (a, b) => api('POST', '/api/trade/personal', Object.assign({ acct: a.taId }, b));
const order = (a, side, sz, extra) => PTE.placeOrder(PTE_ROW.get(a.taId), Object.assign({ cid: 'qa-' + Math.random().toString(36).slice(2, 14), market: 'BTC-PERP', side, type: 'market', sz }, extra || {}));
const PTE_ROW = new Map();

async function makeAccount(n) {
  const fsId = TAG + '-' + n; const ext = 'fs-' + fsId;
  await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', $1::text, 'user_id', $2::int, 'phase', 'active', 'parent_id', NULL, 'order_id', NULL,
    'balance', 25000, 'size', 25000, 'stage', 1, 'breached_at', NULL, 'passed_at', NULL, 'closed_at', NULL, 'breach_reason', NULL, 'comp', NULL, 'steps', '{}'::jsonb, 'days_traded', 0))).* FROM accounts a WHERE a.id=$3`, [fsId, uid, sample.fs]);
  const ta = await db.one(`INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, rules, engine, ext_id, ext_seq, day_start_equity, day_start_at)
    VALUES($1,'eval',$2,'active',25000,25000,$3,'pte',$4,0,25000,now()) RETURNING *`, [uid, fsId, JSON.stringify(Object.assign({}, sample.rules, { start: 25000, lines: { max: 23500, target: 27000 }, dll: 750 })), ext]);
  made.push({ fsId, taId: ta.id, ext }); PTE_ROW.set(ta.id, ta);
  fake.state.createAccount({ accountId: ext, traderId: 'u' + uid, initialBalance: '25000', config: CFG });
  return { fsId, ext, taId: ta.id };
}

test.before(async () => {
  fake = await FAKE.start({ port: 0, delayMs: 0, walkMs: 0 });
  client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ log: () => {} });
  const u = await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'");
  assert.ok(u, 'qa-trader1 exists in the lane database'); uid = u.id;
  sample = await db.one("SELECT a.id AS fs, t.rules FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.kind='evaluation' AND t.kind='eval' ORDER BY a.created_at DESC LIMIT 1");
  assert.ok(sample, 'a perps evaluation to copy');
  P.configure({ notify: async (t, userId, title, body) => { notes.push({ title, body }); } });
  I.configure({ alert: async () => {}, bridge: () => ({ mirror: bridge.mirror, kick: () => {} }), log: () => {}, warn: () => {}, gapWaitMs: 50 });
  I._lead(true);
  const app = express(); app.use(express.json()); app.use((req, res, next) => { req.user = { id: uid, status: 'active' }; next(); });
  API.mount(app, {
    h: (fn) => (req, res) => Promise.resolve(fn(req, res)).then((o) => res.json(o), (e) => res.status(e.status || 500).json({ error: e.message })),
    limit: () => (req, res, next) => next(), acctOf: async (req) => row(Number(req.query.acct || req.body.acct)), ENG: () => { throw new Error('our engine must not be used'); },
    isPte: (a) => a.engine === 'pte', bodyOf: (req) => req.body, PTE: () => PTE
  });
  srv = http.createServer(app); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + srv.address().port;
});

test.after(async () => {
  await sleep(100); I._reset();
  for (const m of made) {
    await db.q('DELETE FROM kv WHERE k=$1', [P.KEY(m.taId)]);
    await db.q('DELETE FROM audit WHERE target=$1 OR target=$2', ['T' + m.taId, m.fsId]);
    await db.q('DELETE FROM trade_accounts WHERE id=$1', [m.taId]);
    await db.q('DELETE FROM days WHERE account_id=$1', [m.fsId]);
    await db.q('DELETE FROM accounts WHERE id=$1', [m.fsId]);
  }
  srv.close(); fake.stop();
  await db.end();
});

test('a tighter value is sent to the engine and shown as the engine confirms it', async () => {
  const a = await makeAccount(1);
  assert.deepEqual([(await get(a)).available, (await get(a)).lossLimit], [true, null]);
  const r = await set(a, { lossLimit: 500, profitLock: 800, maxTrades: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(eng(a.ext).personal.current, { dailyLossAmount: '500.00', dailyProfitAmount: '800.00', maxTradesPerDay: 5 });
  const p = r.body.personal;
  assert.deepEqual([p.lossLimit, p.profitLock, p.maxTrades, p.pending, p.lossLine, p.lossLeft, p.trades], [500, 800, 5, null, 24500, 500, 0]);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='trade.personal.set' AND target=$1", ['T' + a.taId]));

  // the firm's daily loss limit still caps the personal one, with our engine's sentence; nothing is sent
  const v = eng(a.ext).personal.version;
  const no = await set(a, { lossLimit: 750 });
  assert.equal(no.status, 400); assert.match(no.body.error, /below this account's daily loss limit of \$750/);
  assert.equal(eng(a.ext).personal.version, v);
});

test('looser values wait for 00:00 UTC, can be cancelled, and a tighter change keeps the others waiting', async () => {
  const a = await makeAccount(2);
  await set(a, { lossLimit: 400, maxTrades: 4 });
  let p = (await set(a, { lossLimit: 600, maxTrades: null })).body.personal;
  assert.deepEqual([p.lossLimit, p.maxTrades], [400, 4]);
  assert.deepEqual(p.pending, { lossLimit: 600, maxTrades: null });
  assert.equal(p.pendingAt % 86400000, 0);
  // another, stricter change: both waiting changes stay
  p = (await set(a, { profitLock: 900 })).body.personal;
  assert.deepEqual([p.profitLock, p.pending], [900, { lossLimit: 600, maxTrades: null }]);
  p = (await api('POST', '/api/trade/personal/cancel', { acct: a.taId, field: 'lossLimit' })).body.personal;
  assert.deepEqual(p.pending, { maxTrades: null });
  const none = await api('POST', '/api/trade/personal/cancel', { acct: a.taId, field: 'lossLimit' });
  assert.equal(none.status, 409);
  await fakePost('/_fake/roll', { accountId: a.ext });
  p = await get(a);
  assert.deepEqual([p.lossLimit, p.maxTrades, p.profitLock, p.pending], [400, null, 900, null]);
});

test('the engine enforces the trade limit; the panel and the refusal say so', async () => {
  const a = await makeAccount(3);
  await set(a, { maxTrades: 1 });
  await order(a, 'buy', 0.01); await sleep(100);
  const p = await get(a);
  assert.deepEqual([p.trades, p.locked, p.lock.why], [1, true, 'trades']);
  assert.match(p.lock.msg, /^New trades are locked by your Max Trades Per Day until 00:00 UTC\./);
  await assert.rejects(order(a, 'buy', 0.01), /^Error: New trades are locked by your Max Trades Per Day/);
  await order(a, 'sell', 0.01, { reduceOnly: true });
  assert.equal(notes.filter((n) => n.title === 'Max Trades Per Day Reached').length, 1);
});

test('a loss limit hit on the engine reaches us through PERSONAL_LIMITS_UPDATED: locked, told once, hit shown', async () => {
  const a = await makeAccount(4);
  await set(a, { lossLimit: 100 });
  await order(a, 'buy', 0.1); await sleep(100);
  const id = [...eng(a.ext).positions.keys()][0];
  await fakePost('/_fake/mark', { instrumentId: id, price: fake.state.mark(id) - 2000 });
  assert.equal(eng(a.ext).positions.size, 0, 'the engine closed the position');
  const before = notes.length;
  await I.catchUp(a.ext);
  const rec = await P.stored(a.taId);
  assert.equal(P.settle(rec).pauseReason, 'PERSONAL_DAILY_LOSS');
  assert.equal(notes.length, before + 1);
  assert.equal(notes[notes.length - 1].title, 'Personal Daily Loss Limit Reached');
  assert.equal((await row(a.taId)).status, 'active', 'never a breach');
  const p = await get(a);
  assert.deepEqual([p.locked, p.lock.why, p.lock.title, p.hits[0].control], [true, 'loss', 'Personal Daily Loss Limit', 'loss']);
  assert.equal(notes.length, before + 1, 'not told twice');
  // the dashboard reads the same lock from the stored copy
  const rows = await P.lockRows([a.taId]);
  assert.equal(PS.lockOf(PS.effective(rows[a.taId], new Date()), new Date()).why, 'loss');
});

test('Lock Me Out: sent as lockUntilUs, opening orders cancelled, positions closed on request, never shortened', async () => {
  const a = await makeAccount(5);
  await order(a, 'buy', 0.01); await sleep(100);
  const px = fake.state.mark([...eng(a.ext).positions.keys()][0]);
  await order(a, 'buy', 0.01, { type: 'limit', px: Math.round(px * 0.9) });
  const bad = await api('POST', '/api/trade/personal/lock', { acct: a.taId, duration: '1h' });
  assert.equal(bad.status, 400);
  const r = await api('POST', '/api/trade/personal/lock', { acct: a.taId, duration: '4h', confirm: 'LOCK', closePositions: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.personal.out.until > Date.now() + 3.9 * 3600e3);
  assert.equal(r.body.closeFailed, 0);
  await sleep(100);
  assert.equal(eng(a.ext).positions.size, 0);
  assert.equal([...eng(a.ext).orders.values()].filter((o) => o.status === 'OPEN').length, 0);
  const shorter = await api('POST', '/api/trade/personal/lock', { acct: a.taId, duration: '1h', confirm: 'LOCK' });
  assert.equal(shorter.status, 409); assert.match(shorter.body.error, /extended, not shortened/);
  // a later settings change keeps the lock in the set we send
  await set(a, { maxTrades: 9 });
  assert.equal(eng(a.ext).personal.current.lockUntilUs, r.body.personal.out.until * 1000);
  await assert.rejects(order(a, 'buy', 0.01), /New trades are locked by your risk settings/);
});

test('an unclear answer is retried with the same request id; an outage keeps the last confirmed values', async () => {
  const a = await makeAccount(6);
  await fakePost('/_fake/next', { status: 'drop', method: 'POST', path: '/v1/accounts/' + a.ext + '/personal-limits' });
  const r = await set(a, { maxTrades: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.personal.maxTrades, eng(a.ext).personal.version], [3, 2], 'applied once');
  await fakePost('/_fake/next', { status: 500, method: 'GET', path: '/v1/accounts/' + a.ext + '/personal-limits', commit: false });
  await fakePost('/_fake/next', { status: 500, method: 'GET', path: '/v1/accounts/' + a.ext + '/personal-limits', commit: false });
  assert.equal((await get(a)).maxTrades, 3);
});
