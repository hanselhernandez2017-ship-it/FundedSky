#!/usr/bin/env node
// Live equity of engine (PTE) accounts on the trader dashboard, Sky and the Back Office account view (server/pte/live.js):
//   - unit: parse() reads the engine's equity (else balance + unrealized), counts open positions, refuses a shape it cannot trust;
//     read() caches a good answer and a failure for ttlMs, shares one call between callers, gives up after waitMs (null), reads only
//     accounts that can hold positions; view() never gives room from the balance when the engine could not be read (unknown)
//   - against the local fake engine (tools/dev/pte-fake): an evaluation moved to the engine with an open BTC position at a loss.
//     trader.boot (dashboard), the Back Office view (trader.acctView + perpsw.engineView) and /api/trade's own numbers agree:
//     equity, Daily Loss Left and Max Loss Room come from the engine, not the closed balance. With the engine down they are
//     unknown (left null, "not live"), never the balance's larger room.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_live.test.js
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

const LIVE = require('../../server/pte/live');
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- unit ----------
test('parse: engine equity first, else balance + unrealized; open positions counted; untrusted shapes refused', () => {
  assert.deepEqual(LIVE.parse({ balance: '25000', equity: '24685.5', unrealizedPnl: '-314.5', positions: [{ qty: '0.05' }, { qty: '0' }] }, 1), { equity: 24685.5, balance: 25000, upnl: -314.5, positions: 1, at: 1 });
  assert.equal(LIVE.parse({ balance: '25000', unrealizedPnl: '-300', positions: [{ qty: '1' }] }, 1).equity, 24700);
  assert.equal(LIVE.parse({ balance: '25000', positions: [{ qty: '1', unrealizedPnl: '-120' }, { qty: '-2', unrealizedPnl: '20' }] }, 1).equity, 24900);
  assert.equal(LIVE.parse({ balance: '25000', positions: [{ qty: '1' }] }, 1), null, 'an open position without its P&L is not guessed');
  assert.equal(LIVE.parse({ balance: '25000' }, 1), null, 'no positions list');
  assert.equal(LIVE.parse({ equity: '1', positions: [] }, 1), null, 'no balance');
  assert.equal(LIVE.parse(null, 1), null);
});

test('read: cached for ttlMs, failures too; one call shared; waitMs gives up with null; only accounts that can hold positions', async () => {
  const o = LIVE._opts; const keep = Object.assign({}, o); let calls = 0; let mode = 'ok'; let now = 1000;
  o.now = () => now; o.ttlMs = 5000; o.waitMs = 50;
  o.call = async (m, p) => {
    calls++; assert.equal(m, 'GET'); assert.equal(p, '/v1/accounts/fs-FS-25K-1');
    if (mode === 'down') { const e = new Error('down'); e.code = 'NETWORK'; throw e; }
    if (mode === 'slow') await tick(200);
    return { data: { balance: '25000', equity: '24685', positions: [{ qty: '0.05', unrealizedPnl: '-315' }] } };
  };
  const ta = { id: 901, engine: 'pte', status: 'active', ext_id: 'fs-FS-25K-1', balance: '25000' };
  try {
    LIVE.reset();
    const [a, b] = await Promise.all([LIVE.read(ta), LIVE.read(ta)]); assert.equal(calls, 1, 'one call for two callers'); assert.equal(a.equity, 24685); assert.equal(b.positions, 1);
    await LIVE.read(ta); assert.equal(calls, 1, 'cached');
    now += 5001; mode = 'down'; assert.equal(await LIVE.read(ta), null); assert.equal(calls, 2);
    assert.equal(await LIVE.read(ta), null); assert.equal(calls, 2, 'a failure is remembered for ttlMs');
    now += 5001; mode = 'slow'; const t0 = Date.now(); assert.equal(await LIVE.read(ta), null, 'gave up after waitMs'); assert.ok(Date.now() - t0 < 180);
    await tick(250); assert.equal((await LIVE.read(ta)).equity, 24685, 'the slow answer filled the cache');
    for (const st of ['passed', 'breached', 'closed', 'provisioning']) assert.equal(await LIVE.read(Object.assign({}, ta, { status: st })), null, st);
    assert.equal(await LIVE.read(Object.assign({}, ta, { engine: 'fs' })), null);
    assert.equal(await LIVE.read(Object.assign({}, ta, { id: 902, ext_id: '../x' })), null, 'a bad engine id is never sent');
    const m = await LIVE.many([ta, Object.assign({}, ta, { id: 903, status: 'breached' })]); assert.deepEqual(Object.keys(m), ['901']);
    // view: the dashboard's numbers
    assert.deepEqual(LIVE.view(ta, m), { eq: 24685, live: true, open: true, unknown: false });
    assert.deepEqual(LIVE.view(ta, {}), { eq: 25000, live: false, open: false, unknown: true }, 'not read -> unknown, never live room');
    assert.deepEqual(LIVE.view(ta, undefined), { eq: 25000, live: false, open: false, unknown: true }, 'a caller that did not read -> unknown');
    assert.equal(LIVE.view(Object.assign({}, ta, { status: 'passed' }), {}), null, 'a passed account uses its closed balance');
  } finally { Object.assign(o, keep); LIVE.reset(); }
});

// ---------- against the fake engine ----------
let db, core, R, B, trader, PV, C, PW, FAKE; const USERS = []; const FSIDS = []; const ORDERS = [];
const PLAT = { role: 'platform', subject: 'fs-backend' };
test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db'); core = require('../../server/core'); R = require('../../server/rules'); B = require('../../server/trade/bridge');
  trader = require('../../server/trader'); PV = require('../../server/pte/provision'); C = require('../../server/pte/client'); PW = require('../../server/perpsw');
  FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 });
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, '');
  // the fake's documented test pair (tools/dev/pte-fake/README.md); never a real credential
  C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' }));
  C.configure({ log: () => {}, retryBaseMs: 1, timeoutMs: 1500, attempts: 1 });
  LIVE._opts.waitMs = 2000; LIVE._opts.ttlMs = 0; LIVE.reset();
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

T2('an engine evaluation with an open position at a loss: dashboard, Back Office and the engine agree; engine down -> not live', async () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,status) VALUES($1,$2,'x','PTE Live','trader',true,'active') RETURNING *", ['T-PL' + tag, 'ptelive-' + tag + '@qa.fundedsky.test']); USERS.push(u.id);
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,219,219,'paid',now()) RETURNING id", ['FS-ORD-PL' + tag.toUpperCase(), u.id, JSON.stringify([{ plan: 'classic', size: 25000, qty: 1, unit: 219, addons: [] }])]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: u.id, plan: 'classic', size: 25000, orderId: od.id, platform: 'FundedSky Trade', addons: [] })); FSIDS.push(id);
  const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); let ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  assert.equal(R.isPerps(await core.catalog(), a), true);
  // moved to the fake engine as provisioning would open it
  const rq = await PV.requestFor(db, a, ta.rules); await C.call('POST', '/v1/accounts', { as: PLAT, body: rq.body, read: false });
  await db.q("UPDATE trade_accounts SET engine='pte', ext_id=$2, status='active' WHERE id=$1", [ta.id, rq.body.accountId]); await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [id]);
  ta = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [ta.id]);
  const ext = rq.body.accountId;
  await C.call('POST', `/v1/accounts/${ext}/orders`, { as: PLAT, body: { clientOrderId: 'qalive' + tag, instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.05' }, read: false });
  const px = Number((await C.call('GET', `/v1/accounts/${ext}`, { as: PLAT })).data.positions[0].entryPrice || 0) || null;
  await fetch(FAKE.url + '/_fake/mark', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ instrumentId: 'BTCUSDT-PERP', price: (px || 65000) - 6000 }) });
  const eng = (await C.call('GET', `/v1/accounts/${ext}`, { as: PLAT })).data; const eEq = Number(eng.equity); const bal = Number(eng.balance);
  assert.ok(bal - eEq > 250, `the engine shows an open loss (${bal} -> ${eEq})`);
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_positions WHERE acct_id=$1', [ta.id])).n, 0, 'no trade_positions rows for an engine account');
  const S = ta.rules; const dse = Number(ta.day_start_equity); const ml = Number(S.maxLoss); const dll = Number(S.dll);
  const r2 = (x) => Math.round(x * 100) / 100;

  // trader dashboard (trader.boot)
  const boot = await trader.boot(u, null, 'app.fundedsky.localhost');
  const x = boot.ACC.concat(boot.HIST || []).find((y) => y.id === id); assert.ok(x && x.perps, 'perps view');
  assert.equal(x.perps.eq, r2(eEq)); assert.equal(x.perps.live, true); assert.equal(x.perps.unknown, false);
  assert.equal(x.perps.left.max, r2(eEq - (Number(S.start) - ml)), 'Max Loss Room from the engine equity');
  assert.equal(x.perps.left.daily, r2(eEq - (dse - dll)), 'Daily Loss Left from the engine equity');
  assert.ok(x.perps.left.max < r2(bal - (Number(S.start) - ml)), 'less room than the closed balance would show');
  assert.equal(x.dllUsed, r2(dse - eEq));

  // Back Office: the same view and the engine card
  const ev = await PW.engineView(id); assert.equal(r2(ev.equity), r2(eEq)); assert.equal(ev.positions, 1); assert.equal(ev.stale, false);
  const plive = await LIVE.many([ta]);
  const bo = trader.acctView(await core.catalog(), a, { tas: { [id]: ta }, tpos: {}, plive, pays: [], ordById: {}, cbOrders: [], accts: [a], compsAll: [], today: '', dd: [], trs: [] });
  assert.deepEqual(bo.perps.left, x.perps.left); assert.equal(bo.perps.eq, x.perps.eq);
  // a caller that did not read the engine gets unknown, not the balance's room
  const nr = trader.acctView(await core.catalog(), a, { tas: { [id]: ta }, tpos: {}, pays: [], ordById: {}, cbOrders: [], accts: [a], compsAll: [], today: '', dd: [], trs: [] });
  assert.equal(nr.perps.unknown, true); assert.equal(nr.perps.left.max, null); assert.equal(nr.perps.left.daily, null);

  // engine down: not live, no room shown (never the balance's), Back Office equity unknown
  await FAKE.stop(); LIVE.reset();
  try {
    const b2 = await trader.boot(u, null, 'app.fundedsky.localhost'); const y = b2.ACC.find((z) => z.id === id);
    assert.equal(y.perps.unknown, true); assert.equal(y.perps.live, false); assert.equal(y.perps.left.max, null); assert.equal(y.perps.left.daily, null);
    const e2 = await PW.engineView(id); assert.equal(e2.equity, null); assert.equal(e2.stale, true); assert.equal(e2.positions, null);
  } finally { FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 }); }
});
