#!/usr/bin/env node
// "Your account is ready" for engine (PTE) accounts (server/core.js fulfilOrder / readyNote, server/pte/opening.js bells):
//   - a purchase that opens on the engine says nothing at purchase (no bell, no 'ready' email); it writes the audit row
//     pte.ready.deferred instead, and the dashboard shows the account as Opening (server/trader.js)
//   - once the engine opens it (the provisioning worker, against the local fake engine), bells() sends exactly one ready bell and the
//     'ready' email; a second run sends nothing
//   - a purchase that opens on our engine is unchanged: bell and email at purchase, no deferral row
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_ready.test.js
//
// Local lane database only. Stop the lane's server while it runs (its provisioning worker and opening bells would race this test).
// Everything made here is removed at the end, and the engine mode is put back as it was.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

let db, core, PV, C, SW, OPN, mail, FAKE, modeWas; const USERS = []; const FSIDS = []; const ORDERS = []; const MAILS = []; let keepT;
test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db'); core = require('../../server/core'); PV = require('../../server/pte/provision'); C = require('../../server/pte/client');
  SW = require('../../server/pte/switch'); OPN = require('../../server/pte/opening'); mail = require('../../server/mail');
  FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 });
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, '');
  // the fake's documented test pair (tools/dev/pte-fake/README.md); never a real credential
  C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' }));
  C.configure({ log: () => {}, retryBaseMs: 1, timeoutMs: 1500, attempts: 1 });
  SW.setConfigured(async () => true);
  modeWas = await db.one("SELECT v FROM kv WHERE k='pte.mode'");
  // the emails core and opening.js send, caught here (the local database has email off anyway; test users are never mailed)
  keepT = mail.t; mail.t = (key, uid, vars) => { MAILS.push({ key, uid, account: vars && vars.account }); };
});
test.after(async () => {
  if (!DB_OK) return;
  mail.t = keepT;
  if (modeWas) await db.q("UPDATE kv SET v=$1 WHERE k='pte.mode'", [JSON.stringify(modeWas.v)]); else await db.q("DELETE FROM kv WHERE k='pte.mode'");
  await require('../../server/trade/bridge').drain().catch(() => {});
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => x.id);
  const pids = (await db.all('SELECT id FROM pte_provision WHERE acct_id = ANY($1::bigint[])', [tids])).map((x) => String(x.id));
  await db.q('DELETE FROM auto_sent WHERE key = ANY($1)', [pids.flatMap((p) => ['pte.open.wait.' + p, 'pte.open.ready.' + p])]).catch(() => {});
  for (const t of ['trade_fills', 'trade_days', 'trade_events', 'trade_positions', 'trade_orders']) await db.q(`DELETE FROM ${t} WHERE acct_id = ANY($1::bigint[])`, [tids]).catch(() => {});
  await db.q('DELETE FROM trade_accounts WHERE id = ANY($1::bigint[])', [tids]).catch(() => {});
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [FSIDS]).catch(() => {});
  await db.q('DELETE FROM days WHERE account_id = ANY($1)', [FSIDS]).catch(() => {});
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]).catch(() => {});
  await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM orders WHERE id = ANY($1)', [ORDERS]).catch(() => {});
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]).catch(() => {});
  await FAKE.stop(); await db.pool.end().catch(() => {});
});

async function buy(mode) {
  await db.q("INSERT INTO kv(k,v) VALUES('pte.mode',$1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [JSON.stringify({ mode })]);
  const tag = crypto.randomBytes(4).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,status) VALUES($1,$2,'x','PTE Ready','trader',true,'active') RETURNING *", ['T-PR' + tag, 'pteready-' + tag + '@qa.fundedsky.test']); USERS.push(u.id);
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,219,219,'paid',now()) RETURNING id", ['FS-ORD-PR' + tag.toUpperCase(), u.id, JSON.stringify([{ plan: 'classic', size: 25000, qty: 1, unit: 219, addons: [], platform: 'FundedSky Trade' }])]); ORDERS.push(od.id);
  const r = await core.fulfilOrder(od.id); const id = r.accounts[0]; FSIDS.push(id);
  return { u, id };
}
const readyBells = (uid, id) => db.all("SELECT * FROM notifications WHERE user_id=$1 AND title=$2", [uid, `Your account ${id} is ready`]);

T2('engine purchase: no ready at purchase; exactly one ready bell and email once the engine opens it', async () => {
  MAILS.length = 0;
  const { u, id } = await buy('all');
  const a = await db.one('SELECT engine FROM accounts WHERE id=$1', [id]); assert.equal(a.engine, 'pte', 'opened on the engine');
  const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]); assert.equal(ta.status, 'provisioning');
  await new Promise((r) => setImmediate(r));
  assert.equal((await readyBells(u.id, id)).length, 0, 'no ready bell at purchase');
  assert.equal(MAILS.filter((m) => m.key === 'ready').length, 0, 'no ready email at purchase');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.ready.deferred' AND target=$1", [id]), 'deferral written to the audit log');
  // the dashboard says Opening meanwhile
  const x = (await require('../../server/trader').boot(u, null, 'app.fundedsky.localhost')).ACC.find((y) => y.id === id);
  assert.equal(x.status, 'Opening');
  // still opening: bells() says nothing yet
  await OPN.bells(); assert.equal((await readyBells(u.id, id)).length, 0);
  // the engine opens it (the provisioning worker against the fake), then the bells run
  await PV.run();
  assert.equal((await db.one('SELECT status FROM trade_accounts WHERE id=$1', [ta.id])).status, 'active');
  const b1 = await OPN.bells(); assert.ok(b1.ready >= 1);
  await new Promise((r) => setImmediate(r));
  const bells = await readyBells(u.id, id); assert.equal(bells.length, 1, 'one ready bell');
  assert.match(bells[0].body, /Open SkyX/); assert.equal(bells[0].go, 'account?acct=' + id);
  assert.deepEqual(MAILS.filter((m) => m.key === 'ready').map((m) => [m.uid, m.account]), [[u.id, id]], 'one ready email, for this account');
  // a second run, and the minute tick after it, send nothing more
  await OPN.bells(); await OPN.bells();
  assert.equal((await readyBells(u.id, id)).length, 1); assert.equal(MAILS.filter((m) => m.key === 'ready').length, 1);
  assert.equal((await db.all("SELECT 1 FROM notifications WHERE user_id=$1 AND title LIKE '%being set up%'", [u.id])).length, 0, 'opened on time: no wait bell');
});

T2('our-engine purchase: unchanged, ready bell and email at purchase, nothing deferred', async () => {
  MAILS.length = 0;
  const { u, id } = await buy('off');
  assert.notEqual((await db.one('SELECT engine FROM accounts WHERE id=$1', [id])).engine, 'pte');
  await new Promise((r) => setImmediate(r));
  assert.equal((await readyBells(u.id, id)).length, 1);
  assert.deepEqual(MAILS.filter((m) => m.key === 'ready').map((m) => m.account), [id]);
  assert.equal(await db.one("SELECT 1 FROM audit WHERE action='pte.ready.deferred' AND target=$1", [id]), null);
  await OPN.bells(); assert.equal((await readyBells(u.id, id)).length, 1, 'bells() leaves it alone');
});
