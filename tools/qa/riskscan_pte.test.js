#!/usr/bin/env node
// Risk scan on trading engine (PTE) accounts (plan row 19, lane pte-risk), against the fake engine (tools/dev/pte-fake) started in
// this process on 127.0.0.1:8983 and a local lane database:
//   1. roundTrips splits fills shaped as server/pte/ingest.js mirrors them (one fill crossing zero for a Reverse) like our own.
//   2. The scan reads mirrored trade_fills of an engine 'pte' account: the latency rule fires on its quick winners.
//   3. Open engine flags (pte_flags) are 'engine' alerts on our account and trader; always Alert Only, whatever the board stored.
//   4. A pause rule on a PTE account sets CLOSE_ONLY on the engine (audited pte.account.trading with our reason and the alert key);
//      release sets OPEN again. A refused call gives the claim back; a payout lock skips it; a mode staff changed since is left alone.
// Nothing reaches a real engine or a real person: Slack alerts are stubbed.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/riskscan_pte.test.js
//
// Runs only against a local database named fs or fs_<lane> (never production or Railway). Rows it makes are tagged RPTE<run> and
// removed at the end, except audit entries.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
delete process.env.PTE_BASE;

const RS = require('../../server/riskscan');
const FAKE_PORT = 8983;

// ---------- pure ----------
test('roundTrips: ingest-shaped PTE fills, a Reverse as one fill crossing zero, split into two trips at the fill', () => {
  const t = Date.UTC(2026, 11, 20, 10, 0, 0);
  const f = (id, side, sz, realized, s) => ({ id, acct_id: 7, market: 'BTC-PERP', side, sz, px: 100000, realized, kind: 'trade', epoch: 1, created_at: new Date(t + s * 1000).toISOString() });
  const trips = RS.roundTrips([f(1, 'buy', 1, 0, 0), f(2, 'sell', 3, 40, 10), f(3, 'buy', 2, 15, 25)]);
  assert.equal(trips.length, 2);
  assert.deepEqual(trips.map((x) => [x.sec, x.realized, x.fills]), [[10, 40, 2], [15, 15, 2]]);
});

test('defaults: the engine rule is listed and Alert Only', () => {
  assert.equal(RS.DEF.engine.act, 'alert'); assert.equal(RS.DEF.engine.on, true);
});

// ---------- database + fake engine ----------
const DBT = { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' };
let db, client, FAKE, fake; const alerts = [];
const RUN = crypto.randomBytes(3).toString('hex').toUpperCase(); const USERS = [], FS = [], FLAGS = [];
const KV_BACK = {};
async function kvSet(k, v) { if (!(k in KV_BACK)) KV_BACK[k] = (await db.one('SELECT v FROM kv WHERE k=$1', [k])) || null; if (v === undefined) await db.q('DELETE FROM kv WHERE k=$1', [k]); else await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]); }
async function mkUser(n) {
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,country) VALUES($1,$2,'x','Rpte',$3,'trader','active','verified',true,'Canada') RETURNING id",
    [`T-RPTE${RUN}${n}`, `rpte-${RUN.toLowerCase()}-${n}@example.invalid`, 'User' + n]); USERS.push(u.id); return u.id;
}
const CFG = { phase: 'challenge-1', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', dailyLossRate: '0.03', dailyLossAction: 'FAIL_ACCOUNT', maxDrawdownRate: '0.06', drawdownType: 'STATIC', profitTargetRate: '0.08', schedule: { timezone: 'UTC', dayStartMinute: 0 } };
// A FundedSky evaluation and its trade account on engine 'pte' (active, created on the fake unless o.noEngine)
async function mkPte(uid, n, o = {}) {
  const fs = `FS-RPTE${RUN}-${n}`; const ext = 'fs-' + fs; FS.push(fs);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform) VALUES($1,$2,'classic',50000,'evaluation','active',50000,50000,50000,47000,'FundedSky Trade')", [fs, uid]);
  const ta = await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance,rules,engine,ext_id,ext_seq) VALUES($1,'eval',$2,'active',50000,50000,$3,'pte',$4,1) RETURNING id", [uid, fs, JSON.stringify({ start: 50000 }), ext]);
  if (!o.noEngine) fake.state.createAccount({ accountId: ext, traderId: 'u' + uid, initialBalance: '50000', config: CFG });
  return { fs, ext, taId: ta.id };
}
const lastTrading = (fs) => db.one("SELECT action, meta FROM audit WHERE action IN ('pte.account.trading','pte.account.trading.failed') AND target=$1 ORDER BY id DESC LIMIT 1", [fs]);
const simOf = async (fs) => ((await db.one('SELECT sim FROM accounts WHERE id=$1', [fs])) || {}).sim || {};
const U = () => Object.fromEntries(USERS.map((i) => [i, { id: i, email: 'x@example.invalid', settings: {} }]));

test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db'); client = require('../../server/pte/client'); FAKE = require('../../tools/dev/pte-fake/server');
  fake = await FAKE.start({ port: FAKE_PORT, delayMs: 0, walkMs: 0 });
  client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ log: () => {} });
  require('../../server/integrations').alert = async (kind, text) => { alerts.push([kind, text]); };
});

test.after(async () => {
  if (!DB_OK) return;
  const auto = ((await db.one("SELECT v FROM kv WHERE k='risk.auto'")) || {}).v || {};
  const mine = Object.keys(auto).filter((k) => k.includes('rpte' + RUN)); if (mine.length) await db.q("UPDATE kv SET v = v - $1::text[] WHERE k='risk.auto'", [mine]);
  if (FLAGS.length) await db.q('DELETE FROM pte_flags WHERE flag_id = ANY($1::text[])', [FLAGS]);
  if (FS.length) { await db.q('DELETE FROM trade_fills WHERE acct_id IN (SELECT id FROM trade_accounts WHERE fs_account = ANY($1::text[]))', [FS]); await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1::text[])', [FS]); await db.q('DELETE FROM accounts WHERE id = ANY($1::text[])', [FS]); }
  if (USERS.length) { await db.q('DELETE FROM notifications WHERE user_id = ANY($1::int[])', [USERS]).catch(() => {}); await db.q('DELETE FROM users WHERE id = ANY($1::int[])', [USERS]); }
  for (const [k, v] of Object.entries(KV_BACK)) { if (v) await db.q('UPDATE kv SET v=$2 WHERE k=$1', [k, JSON.stringify(v.v)]); else await db.q('DELETE FROM kv WHERE k=$1', [k]); }
  await new Promise((r) => fake.server.close(r));
  await db.end().catch(() => {});
});

test('database: the scan reads mirrored fills of an engine account (latency fires on its quick winners)', DBT, async () => {
  const uid = await mkUser('l'); const a = await mkPte(uid, 'L', { noEngine: true });
  const base = Date.now() - 2 * 3600e3; let seq = 1;
  const add = (side, sz, realized, at) => db.q("INSERT INTO trade_fills(acct_id,epoch,market,side,px,sz,fee,liquidity,kind,realized,balance_after,ext_seq,created_at) VALUES($1,1,'BTC-PERP',$2,100000,$3,0,'taker','trade',$4,50000,$5,$6)", [a.taId, side, sz, realized, ++seq, new Date(at)]);
  for (let i = 0; i < 20; i++) { const at = base + i * 120e3; await add('buy', 0.1, 0, at); await add('sell', 0.1, 25, at + 10e3); }
  const d = await RS.scan({ dryRun: true, only: 'latency', key: 'latency:' + a.fs });
  assert.equal(d.hit, true, JSON.stringify(d));
});

test('database: an open engine flag is an Engine alert on our account; reviewed flags are not; always Alert Only', DBT, async () => {
  const uid = await mkUser('f'); const a = await mkPte(uid, 'F', { noEngine: true });
  const id = 'rpte' + RUN + '1'; FLAGS.push(id, id + 'x');
  await db.q("INSERT INTO pte_flags(flag_id, ext_acct, acct_id, kind, data) VALUES($1,$2,$3,'copy_trading',$4)", [id, a.ext, a.taId, JSON.stringify({ id, detector: 'copy_trading', accounts: [a.ext], score: '0.93' })]);
  await db.q("INSERT INTO pte_flags(flag_id, ext_acct, acct_id, kind, data, status) VALUES($1,$2,$3,'martingale','{}','dismissed')", [id + 'x', a.ext, a.taId]);
  assert.equal((await RS.scan({ dryRun: true, only: 'engine', key: 'engine:' + id })).hit, true);
  assert.equal((await RS.scan({ dryRun: true, only: 'engine', key: 'engine:' + id + 'x' })).hit, false);
  // the board stored Hold Payouts for it: still listed and run as Alert Only, and act() does nothing for it
  await kvSet('store.risk.detectors', Object.assign({}, ((await db.one("SELECT v FROM kv WHERE k='store.risk.detectors'")) || {}).v || {}, { engine: { on: true, th: [0], sev: 'high', act: 'hold' } }));
  const row = (await RS.detectorList()).find((x) => x.id === 'engine'); assert.equal(row.act, 'alert'); assert.equal(row.label, 'Engine Risk Flag');
  assert.deepEqual(row.acts, ['alert'], 'the Action list offers only Alert Only'); assert.deepEqual((await RS.detectorList()).find((x) => x.id === 'hft').acts, ['alert', 'hold', 'pause', 'close']);
  assert.equal(await RS.act({ key: 'engine:' + id, id: 'RK-RPTE' + RUN + 'F', type: 'engine', uids: [uid], accts: [a.fs] }, 'hold', U()), false);
});

test('database: a pause rule sets CLOSE_ONLY on the engine (audited), release sets OPEN', DBT, async () => {
  const uid = await mkUser('p'); const a = await mkPte(uid, 'P');
  const key = 'hft:' + a.fs + ':rpte' + RUN + 'p';
  const rec = await RS.act({ key, id: 'RK-RPTE' + RUN + 'P', type: 'hft', uids: [uid], accts: [a.fs] }, 'pause', U());
  assert.deepEqual(rec.paused, [a.fs]);
  assert.equal(fake.state.account(a.ext).mode, 'CLOSE_ONLY');
  const t = await lastTrading(a.fs); assert.equal(t.action, 'pte.account.trading'); assert.equal(t.meta.mode, 'CLOSE_ONLY'); assert.equal(t.meta.reason, RS.RISK_REASON); assert.equal(t.meta.riskKey, key);
  const ap = await db.one("SELECT meta FROM audit WHERE action='account.autopause' AND target=$1 ORDER BY id DESC LIMIT 1", [a.fs]); assert.equal(ap.meta.engine, 'pte');
  assert.equal((await simOf(a.fs)).riskPause, key);
  // the engine's journal says why: the reason it got is neutral (no trader, no rule)
  const ev = fake.state.account(a.ext).journal.filter((e) => e.type === 'TRADING_MODE_SET').pop(); assert.ok(ev); assert.equal(JSON.stringify(ev).includes('Under review'), false);
  await RS.release(key, 'test', 'Alert dismissed');
  assert.equal(fake.state.account(a.ext).mode, 'OPEN');
  const t2 = await lastTrading(a.fs); assert.equal(t2.meta.mode, 'OPEN'); assert.equal(t2.meta.riskKey, key);
  assert.equal((await simOf(a.fs)).paused, undefined);
});

test('database: a refused engine call gives the claim back; a payout lock skips; a mode staff changed since is left alone', DBT, async () => {
  const uid = await mkUser('r');
  // refused: the engine has no such account (404)
  const r = await mkPte(uid, 'R', { noEngine: true }); const k1 = 'hft:' + r.fs + ':rpte' + RUN + 'r';
  const rec1 = await RS.act({ key: k1, id: 'RK-RPTE' + RUN + 'R', type: 'hft', uids: [uid], accts: [r.fs] }, 'pause', U());
  assert.deepEqual(rec1.paused, []); assert.equal((await simOf(r.fs)).paused, undefined);
  assert.equal((await lastTrading(r.fs)).action, 'pte.account.trading.failed');
  await RS.release(k1, 'test', 'cleanup');
  // payout lock: nothing is sent to the engine
  const l = await mkPte(uid, 'K'); await db.q("UPDATE trade_accounts SET pay_lock='PO-X' WHERE id=$1", [l.taId]); const k2 = 'hft:' + l.fs + ':rpte' + RUN + 'k';
  const rec2 = await RS.act({ key: k2, id: 'RK-RPTE' + RUN + 'K', type: 'hft', uids: [uid], accts: [l.fs] }, 'pause', U());
  assert.deepEqual(rec2.paused, []); assert.equal(await lastTrading(l.fs), null); assert.notEqual(fake.state.account(l.ext).mode, 'CLOSE_ONLY');
  await RS.release(k2, 'test', 'cleanup');
  // staff set the mode after the scan: release leaves the engine as staff left it
  const s = await mkPte(uid, 'S'); const k3 = 'hft:' + s.fs + ':rpte' + RUN + 's';
  const rec3 = await RS.act({ key: k3, id: 'RK-RPTE' + RUN + 'S', type: 'hft', uids: [uid], accts: [s.fs] }, 'pause', U());
  assert.deepEqual(rec3.paused, [s.fs]);
  await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'pte.account.trading',$1,$2)", [s.fs, JSON.stringify({ mode: 'FLATTEN', reason: 'staff test' })]);
  await RS.release(k3, 'test', 'Alert dismissed');
  assert.equal(fake.state.account(s.ext).mode, 'CLOSE_ONLY');
  assert.equal((await lastTrading(s.fs)).meta.mode, 'FLATTEN');
});
