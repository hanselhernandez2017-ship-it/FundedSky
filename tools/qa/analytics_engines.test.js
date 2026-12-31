#!/usr/bin/env node
// Analytics (server/analytics.js view) on both engines: an account on our engine, and one moved to the local fake engine
// (tools/dev/pte-fake) with a mirrored trading day. The fake has no /stats, so the stats answer is stood in for through
// analytics._opts.call; without it the real call 404s against the fake and the mirrored history shows, marked.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/analytics_engines.test.js
//
// Local lane database only (fs_<lane> on localhost). Everything made here is removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

let db, core, B, A, C, PV, LIVE, FAKE, realCall; const USERS = []; const FSIDS = []; const ORDERS = [];
const PLAT = { role: 'platform', subject: 'fs-backend' };
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db'); core = require('../../server/core'); B = require('../../server/trade/bridge');
  A = require('../../server/analytics'); C = require('../../server/pte/client'); PV = require('../../server/pte/provision'); LIVE = require('../../server/pte/live');
  FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 });
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, '');
  // the fake's documented test pair (tools/dev/pte-fake/README.md); never a real credential
  C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' }));
  C.configure({ log: () => {}, retryBaseMs: 1, timeoutMs: 1500, attempts: 1 });
  LIVE._opts.ttlMs = 0; A._opts.ttlMs = 0; realCall = A._opts.call;
});
test.after(async () => {
  if (!DB_OK) return;
  await B.drain().catch(() => {});
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => x.id);
  for (const t of ['trade_fills', 'trade_days', 'trade_events', 'trade_positions', 'trade_orders']) await db.q(`DELETE FROM ${t} WHERE acct_id = ANY($1::bigint[])`, [tids]).catch(() => {});
  await db.q('DELETE FROM trade_accounts WHERE id = ANY($1::bigint[])', [tids]).catch(() => {});
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [FSIDS]).catch(() => {});
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]).catch(() => {});
  await db.q('DELETE FROM orders WHERE id = ANY($1)', [ORDERS]).catch(() => {});
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]).catch(() => {});
  await FAKE.stop(); await db.pool.end().catch(() => {});
});

// an evaluation with two fills two days ago, one funding-only day yesterday (not a trading day)
async function account(engine) {
  const tag = crypto.randomBytes(4).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,status) VALUES($1,$2,'x','Analytics','trader',true,'active') RETURNING *", ['T-AN' + tag, 'an-' + tag + '@qa.fundedsky.test']); USERS.push(u.id);
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,219,219,'paid',now()) RETURNING id", ['FS-ORD-AN' + tag.toUpperCase(), u.id, JSON.stringify([{ plan: 'classic', size: 25000, qty: 1, unit: 219, addons: [] }])]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: u.id, plan: 'classic', size: 25000, orderId: od.id, platform: 'FundedSky Trade', addons: [] })); FSIDS.push(id);
  let ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  if (engine === 'pte') {
    const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); const rq = await PV.requestFor(db, a, ta.rules); rq.body = (await PV.resolveBody(rq.body)).body; await C.call('POST', '/v1/accounts', { as: PLAT, body: rq.body, read: false });
    await db.q("UPDATE trade_accounts SET engine='pte', ext_id=$2, status='active' WHERE id=$1", [ta.id, rq.body.accountId]); await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [id]);
  } else await db.q("UPDATE trade_accounts SET engine='fs', ext_id=NULL, status='active' WHERE id=$1", [ta.id]);
  ta = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [ta.id]);
  await db.q('DELETE FROM trade_days WHERE acct_id=$1', [ta.id]);
  const fill = (n, side, realized, bal) => db.q(`INSERT INTO trade_fills(acct_id,epoch,market,side,px,sz,fee,liquidity,kind,realized,balance_after,created_at) VALUES($1,$2,'BTC-PERP',$3,60000,0.1,3,'taker','trade',$4,$5,$6)`, [ta.id, ta.epoch || 1, side, realized, bal, day(n) + 'T12:00:00Z']);
  await fill(2, 'buy', 0, 24997); await fill(2, 'sell', 100, 25094);
  await db.q('INSERT INTO trade_days(acct_id,day,start_equity,end_equity,realized,fees,funding,trades,volume) VALUES($1,$2,25000,25094,100,6,0,2,12000),($1,$3,25094,25092,0,0,-2,0,0)', [ta.id, day(2), day(1)]);
  return { u, id, ta };
}
const STATS = { fills: 4, closedTrades: 2, winningTrades: 2, losingTrades: 0, grossProfit: '150', grossLoss: '0', fees: '9', funding: '-3', volume: '24000', tradingDays: 1 };

T2('our engine: history figures, no source mark, no engine call; trading days from trade_days', async () => {
  const { u, id } = await account('fs'); let calls = 0;
  A._opts.call = async () => { calls++; return { data: STATS }; };
  const v = await A.view(u, id);
  assert.equal(v.engine, 'fs'); assert.equal(calls, 0);
  assert.equal(v.ranges.all.source, undefined); assert.equal(v.ranges.all.closedTrades, undefined);
  assert.deepEqual([v.ranges.all.gross, v.ranges.all.fees, v.ranges.all.funding, v.lifetime], [100, 6, -2, 92]);
  assert.equal(v.status.tradingDays, 1); assert.equal(v.ranges.all.activeDays, 1);
});

T2('engine account: All Time totals are the engine stats; the other ranges are history; unreadable -> history, marked', async () => {
  const { u, id, ta } = await account('pte');
  let asked = null;
  A._opts.call = async (m, p, o) => { asked = [m, p, o.as.role]; return { data: STATS }; };
  let v = await A.view(u, id);
  assert.deepEqual(asked, ['GET', `/v1/accounts/${ta.ext_id}/stats`, 'platform']);
  assert.equal(v.ranges.all.source, 'engine');
  assert.deepEqual([v.ranges.all.gross, v.ranges.all.fees, v.ranges.all.funding, v.ranges.all.closedTrades, v.ranges.all.fills, v.lifetime], [150, 9, -3, 2, 4, 138]);
  assert.deepEqual([v.ranges[7].source, v.ranges[7].gross, v.ranges[30].source, v.ranges[30].fees], ['history', 100, 'history', 6]);
  // the dashboard's count (bridge.mirror: trade_days with trades > 0)
  assert.equal(v.status.tradingDays, (await db.one('SELECT count(*)::int n FROM trade_days WHERE acct_id=$1 AND trades > 0', [ta.id])).n);

  // the real client against the fake, asked for an account the engine does not have (404)
  A._opts.call = (m, p, o) => realCall(m, p.replace('/stats', '-gone/stats'), o); A._stats.clear();
  const err = console.error; console.error = () => {};
  try { v = await A.view(u, id); } finally { console.error = err; }
  assert.equal(v.ranges.all.source, 'history'); assert.equal(v.ranges.all.closedTrades, undefined);
  assert.deepEqual([v.ranges.all.gross, v.ranges.all.fees, v.ranges.all.funding, v.lifetime], [100, 6, -2, 92]);
});
