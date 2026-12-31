#!/usr/bin/env node
// PTE provisioning (plan /tmp/team/pte/plan.md 1.5 and 3, lane pte-provision), against the local fake engine (tools/dev/pte-fake):
//   - switch.pick (kv pte.mode via adminapi.readMode): off by default (nobody on PTE), staff mode takes staff users only, comp / no order / integration not
//     set up stay on our engine, Phase 2 and funded inherit the engine of the account they come from (whatever the mode)
//   - a staff purchase in staff mode: trade account engine 'pte' status 'provisioning' + pte_provision row + accounts.engine, in the
//     purchase transaction; provision.run() -> POST /v1/accounts -> active, first trade day, outbox 'opened' delivered once
//   - a trader's purchase in staff mode stays 'fs'; a rolled-back purchase leaves nothing
//   - 202 (pending, then replay), 500 after the engine acted (uncertain, then replay), 409 with a different account (failed + alert),
//     422 (failed + alert, no retry), not configured (waits), requeue; diff() for a 409 whose account matches
//   - Phase 2 (two-step) opens on PTE when its parent is on PTE, even with the mode off
//   - funded accounts never open on PTE (owner decision 6): not new in mode all or staff, not inherited from a PTE evaluation (audited
//     pte.funded_on_fs); a snapshot with an engine-config rule marked block stays on our engine
//   - bridge.withFs / payLockSync / payLockSweep on a PTE row go through server/pte/payouts.js, never through our engine
//   - read-back after opening (gap G4, owner Q2 alert only): the engine's record matches -> 'ok' + held snapshot, silent; a field differs
//     or the engine holds a rule we did not send -> 'mismatch', audit + one risk alert, account stays active, nothing changed; read
//     failure -> retried (account already active), alert at VERIFY_ALERT_AT, 'unread' at VERIFY_MAX; the journal path and a crash
//     after the claim are read back once; compare() rules (decimals, unset defaults, omitted off-values)
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_provision.test.js
//
// Local lane database only (fs_<lane> on localhost); stop the lane server first (its worker would race the test's runs).
// Everything made here is removed at the end; kv pte.mode is put back. Mail and alerts are recorded, not sent.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id, sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; } quote() { return null; } async bookFor() { return null; } book() { return null; } watch() { return true; } unwatch() {}
}
const CFG0 = { startBalance: 10000, takerBps: 4.5, makerBps: 1.5, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000 };

let db, core, B, M, I, SW, PV, C, FAKE, E; let MODE0 = null; let mailT = null; let alertT = null;
const USERS = []; const SENT = []; const ALERTS = [];
const tag = () => crypto.randomBytes(5).toString('hex');
async function mkUser(role) {
  const t = tag(); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified) VALUES($1,$2,'x','Pte','Provision',$3,true) RETURNING id", ['T-PV' + t, 'pte-provision-' + t + '@qa.fundedsky.test', role || 'trader']);
  USERS.push(u.id); return u.id;
}
async function buy(uid, plan = 'classic', size = 50000) {
  const pr = await core.priceCart([{ plan, size, qty: 1 }], { userId: uid, noCard: true });
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation',$3,$4,$5,$6,$7,'paid','test',now()) RETURNING id, code",
    ['FS-ORD-QA' + tag(), uid, JSON.stringify(pr.lines), JSON.stringify(pr.items), pr.subtotal, pr.discount, pr.total]);
  const f = await core.fulfilOrder(o.id); assert.equal(f.accounts.length, 1); return { id: f.accounts[0], order: o };
}
const fake = (p, body) => fetch(FAKE.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
const ta = (fsId) => db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [fsId]);
const prov = (acctId) => db.one('SELECT * FROM pte_provision WHERE acct_id=$1', [acctId]);
const due = (acctId) => db.q('UPDATE pte_provision SET next_at=now() WHERE acct_id=$1', [acctId]);
// the shape server/pte/adminapi.js POST /pte/mode writes
const setMode = (mode) => db.q("INSERT INTO kv(k,v) VALUES('pte.mode',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify({ mode, reason: 'pte_provision test', by: null, byName: 'QA', at: new Date().toISOString() })]);
const PLAT = { role: 'platform', subject: 'fs-backend' };
// The worker runs the thin-market screen before its first POST and saves the answer in the stored body (provision.js sendOne). A test
// that posts a body itself does the same first, so its body is the one the worker would send.
async function sendable(body) { return PV.needsResolve(body) ? (await PV.resolveBody(body)).body : body; }
async function provSendable(acctId) {
  const p = await prov(acctId); const b = await sendable(p.body);
  if (b !== p.body) { await db.q('UPDATE pte_provision SET body=$2 WHERE acct_id=$1', [acctId, JSON.stringify(b)]); await db.q('UPDATE trade_accounts SET ext_cfg=$2 WHERE id=$1', [acctId, JSON.stringify(b.config)]); }
  return Object.assign(p, { body: b });
}

test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db');
  core = require('../../server/core'); B = require('../../server/trade/bridge'); M = require('../../server/mail'); I = require('../../server/integrations');
  SW = require('../../server/pte/switch'); PV = require('../../server/pte/provision'); C = require('../../server/pte/client');
  mailT = M.t; M.t = (key, uid, vars) => { SENT.push({ key, uid, vars }); };
  alertT = I.alert; I.alert = async (kind, text) => { ALERTS.push({ kind, text }); };
  const ENG = require('../../server/trade/engine'); const F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' });
  E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }); B.use(E);
  FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 });
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, '');
  // the fake's documented test pair (tools/dev/pte-fake/README.md); never a real credential
  C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' }));
  C.configure({ log: () => {}, retryBaseMs: 1, timeoutMs: 3000 });
  SW.setConfigured(async () => true);
  MODE0 = await db.one("SELECT v FROM kv WHERE k='pte.mode'");
});
test.after(async () => {
  if (!DB_OK) return;
  M.t = mailT; I.alert = alertT; await B.drain().catch(() => {}); await PV.stop();
  if (MODE0) await db.q("UPDATE kv SET v=$1 WHERE k='pte.mode'", [JSON.stringify(MODE0.v)]); else await db.q("DELETE FROM kv WHERE k='pte.mode'");
  const ids = (await db.all('SELECT id FROM accounts WHERE user_id = ANY($1)', [USERS])).map((x) => x.id);
  const ocodes = (await db.all('SELECT code FROM orders WHERE user_id = ANY($1)', [USERS])).map((x) => x.code);
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1)', [USERS])).map((x) => 'T' + x.id);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [ids.concat(ocodes, tids)]);
  await db.q('DELETE FROM payouts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM trade_accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM days WHERE account_id = ANY($1)', [ids]).catch(() => {});
  await db.q('UPDATE accounts SET parent_id=NULL WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM user_packs WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  if (FAKE) await FAKE.stop(); await db.end();
});

// ---------- switch ----------
T2('switch.pick: off by default, staff mode, all, comp, no order, not configured; the Back Office mode value is the one read', async () => {
  await db.q("DELETE FROM kv WHERE k='pte.mode'");
  const st = await mkUser('support'); const tr = await mkUser('trader');
  const S = { mode: 'perps', kind: 'eval', start: 50000 };
  const a = (uid, x) => Object.assign({ id: 'FS-X', user_id: uid, order_id: 1, parent_id: null, comp: null }, x || {});
  assert.deepEqual(await SW.pick(db, a(st), S), { engine: 'fs', why: 'off' });
  await setMode('staff');
  assert.deepEqual(await SW.pick(db, a(st), S), { engine: 'pte', why: 'staff' });
  assert.deepEqual(await SW.pick(db, a(tr), S), { engine: 'fs', why: 'not_staff' });
  await setMode('all');
  assert.deepEqual(await SW.pick(db, a(tr), S), { engine: 'pte', why: 'all' });
  await db.q("UPDATE kv SET v='\"staff\"'::jsonb WHERE k='pte.mode'");
  assert.equal(await SW.modeOf(db), 'staff', 'a bare string is read too');
  await db.q("UPDATE kv SET v='{\"mode\":\"everyone\"}'::jsonb WHERE k='pte.mode'");
  assert.deepEqual(await SW.pick(db, a(st), S), { engine: 'fs', why: 'off' });
  await setMode('staff');
  assert.equal((await SW.pick(db, a(st, { order_id: null }), S)).why, 'no_order');
  assert.equal((await SW.pick(db, a(st, { comp: 'C1' }), S)).why, 'comp');
  assert.equal((await SW.pick(db, a(st), Object.assign({}, S, { kind: 'comp' }))).why, 'comp');
  SW.setConfigured(async () => false);
  assert.deepEqual(await SW.pick(db, a(st), S), { engine: 'fs', why: 'not_configured' });
  SW.setConfigured(async () => true);
  await setMode('off');
});

T2('switch.pick: a funded account never opens on the engine, in any mode, new or inherited; blocked rules keep a snapshot off it', async () => {
  const st = await mkUser('support');
  const a = (x) => Object.assign({ id: 'FS-X', user_id: st, order_id: 1, parent_id: null, comp: null }, x || {});
  const F = { mode: 'perps', kind: 'funded', start: 50000 };
  for (const m of ['off', 'staff', 'all']) { await setMode(m); assert.deepEqual(await SW.pick(db, a(), F), { engine: 'fs', why: 'funded' }, m); }
  // the real funded snapshot is blocked by the engine config too (trailing max loss on the closed balance)
  const cat = await core.catalog(); await setMode('staff'); const { id: e1 } = await buy(st); await setMode('off');
  // open it now, so no queued row is left for the next test's run()
  await due((await ta(e1)).id); await PV.run();
  const ev = await db.one('SELECT * FROM accounts WHERE id=$1', [e1]);
  const R = require('../../server/rules'); const fs0 = R.snapshotForTrade(cat, Object.assign({}, ev, { kind: 'funded', id: 'FS-Y' }));
  assert.equal(fs0.kind, 'funded'); assert.equal(SW.blockedBy(fs0), 'fundedOnEngine');
  // an evaluation snapshot has no blocking rule; one with a blocking rule (marked by config.js) is kept off the engine on every path
  const evS = R.snapshotForTrade(cat, ev); assert.equal(SW.blockedBy(evS), null);
  const CFGM = require('../../server/pte/config'); const real = CFGM.configFor;
  CFGM.configFor = (S, o) => { const m = real(S, o); m.unsupported.push({ rule: 'qaBlock', block: true }); return m; };
  try {
    await setMode('all'); assert.deepEqual(await SW.pick(db, a(), evS), { engine: 'fs', why: 'blocked:qaBlock' });
    await setMode('off'); assert.deepEqual(await SW.pick(db, a({ parent_id: e1 }), evS), { engine: 'fs', why: 'blocked:qaBlock' }, 'a Phase 2 of a PTE journey');
  } finally { CFGM.configFor = real; }
  assert.deepEqual(await SW.pick(db, a({ parent_id: e1 }), evS), { engine: 'pte', why: 'inherit' });
  await setMode('off');
});

// ---------- purchase -> provisioning -> active ----------
T2('mode off (default): a staff purchase opens on SkyX; nothing is queued for the engine', async () => {
  await setMode('off'); const st = await mkUser('support');
  const { id } = await buy(st); const t = await ta(id);
  assert.equal(t.engine, 'fs'); assert.equal(t.status, 'active'); assert.equal(t.ext_id, null);
  assert.equal(await prov(t.id), null); assert.equal((await db.one('SELECT engine FROM accounts WHERE id=$1', [id])).engine, null);
});
T2('staff mode: a staff purchase queues a PTE account in the purchase transaction, run() opens it, opened is written once', async () => {
  await setMode('staff'); const st = await mkUser('support');
  const { id } = await buy(st); const t = await ta(id);
  assert.equal(t.engine, 'pte'); assert.equal(t.status, 'provisioning'); assert.equal(t.ext_id, 'fs-' + id); assert.equal(t.kind, 'eval');
  assert.equal(t.ext_cfg.phase, 'challenge'); assert.equal(typeof t.ext_cfg.takerFeeRate, 'string');
  const p = await prov(t.id); assert.equal(p.status, 'queued'); assert.equal(p.body.accountId, 'fs-' + id); assert.equal(p.body.traderId, 'u' + st);
  assert.equal(Number(p.body.initialBalance), Number(t.start_balance));
  assert.equal((await db.one('SELECT engine FROM accounts WHERE id=$1', [id])).engine, 'pte');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.provision.queued' AND target=$1", [id]));
  // our engine refuses the row (fail closed); bridge.withFs sends it to server/pte/payouts.js instead; nothing opened yet
  await assert.rejects(E.withFs(id, async () => 1), /new trading engine/);
  assert.deepEqual(await B.withFs(id, async (x, row, fsRow, P) => [row.engine, fsRow.id, P]), ['pte', id, []]);
  assert.equal(await db.one('SELECT 1 FROM trade_events WHERE key=$1', ['opened:' + id]), null);
  // as for a row made by hand: no day base yet. The activation sets it to the starting balance (Daily Loss meter right at once)
  assert.equal(Number(t.day_start_equity), Number(t.start_balance), 'enqueue writes the day base');
  await db.q('UPDATE trade_accounts SET day_start_equity=NULL, day_start_at=NULL WHERE id=$1', [t.id]);
  const actives = []; const on = (x) => actives.push(x); PV.on('active', on);
  const r = await PV.run(); PV.off('active', on);
  assert.ok(r.active >= 1, JSON.stringify(r));
  const t2 = await ta(id); assert.equal(t2.status, 'active'); assert.equal(t2.ext_status, 'ACTIVE');
  assert.equal(Number(t2.day_start_equity), Number(t.start_balance)); assert.ok(t2.day_start_at);
  assert.equal((await prov(t.id)).status, 'done');
  assert.ok(await db.one('SELECT 1 FROM trade_days WHERE acct_id=$1', [t.id]));
  assert.deepEqual(actives.map((x) => x.extId), ['fs-' + id]);
  const ev = await db.all('SELECT * FROM trade_events WHERE key=$1', ['opened:' + id]); assert.equal(ev.length, 1); assert.equal(ev[0].data.engine, 'pte');
  await B.drain(); assert.ok((await db.one('SELECT done_at FROM trade_events WHERE id=$1', [ev[0].id])).done_at, 'the outbox delivered opened');
  // the engine has it with our config, and a second run sends nothing
  const g = await C.call('GET', '/v1/accounts/fs-' + id, { as: PLAT });
  assert.equal(g.data.traderId, 'u' + st); assert.equal(g.data.status, 'ACTIVE'); assert.deepEqual(PV.diff(p.body, g.data), []);
  assert.equal((await PV.run()).sent, 0);
  // the journal's ACCOUNT_CREATED later (the ingester) changes nothing
  assert.equal(await db.tx((x) => PV.created(x, 'fs-' + id, { sequence: 1 })), null);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.provision.done' AND target=$1 AND meta->>'via'='create'", [id]));
  // a repeated openFor returns the same row
  const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]);
  const again = await db.tx((c) => B.openFor(c, a)); assert.equal(again.created, false); assert.equal(Number(again.id), Number(t.id));
});
T2('staff mode: a trader purchase stays on SkyX; a rolled-back purchase leaves nothing', async () => {
  await setMode('staff'); const tr = await mkUser('trader');
  const { id } = await buy(tr); const t = await ta(id); assert.equal(t.engine, 'fs'); assert.equal(await prov(t.id), null);
  const st = await mkUser('support');
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation','[]','[]',0,0,0,'paid','test',now()) RETURNING id", ['FS-ORD-QA' + tag(), st]);
  let made = null;
  await assert.rejects(db.tx(async (c) => { made = await core.createAccount(c, { userId: st, orderId: o.id, plan: 'classic', size: 50000, platform: 'FundedSky Trade', addons: [] }); throw new Error('boom'); }), /boom/);
  assert.ok(made); assert.equal(await db.one('SELECT 1 FROM accounts WHERE id=$1', [made]), null);
  assert.equal(await db.one('SELECT 1 FROM trade_accounts WHERE fs_account=$1', [made]), null);
  assert.equal(await db.one('SELECT 1 FROM pte_provision WHERE ext_id=$1', ['fs-' + made]), null);
});

// ---------- engine answers ----------
T2('202: pending with the commandId, then the same body again is a replay and opens it', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id);
  await fake('/_fake/next', { status: 202, method: 'POST', path: '/v1/accounts' });
  const r = await PV.run(); assert.equal(r.retry, 1, JSON.stringify(r));
  let p = await prov(t.id); assert.equal(p.status, 'pending'); assert.ok(p.command_id); assert.match(p.last_error, /PENDING/);
  assert.equal((await ta(id)).status, 'provisioning');
  await due(t.id); await PV.run();
  p = await prov(t.id); assert.equal(p.status, 'done'); assert.equal((await ta(id)).status, 'active');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.provision.done' AND target=$1 AND meta->>'via'='replay'", [id]));
});
T2('500 after the engine acted (uncertain): retried with the same body, replay opens it; never a second account', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id);
  await fake('/_fake/next', { status: 500, method: 'POST', path: '/v1/accounts', commit: true });
  await PV.run(); let p = await prov(t.id); assert.equal(p.status, 'queued'); assert.match(p.last_error, /may or may not/);
  assert.ok(new Date(p.next_at) > new Date(), 'backed off');
  await due(t.id); await PV.run(); p = await prov(t.id); assert.equal(p.status, 'done'); assert.equal((await ta(id)).status, 'active');
});
T2('409 with a different account on the engine: failed, audited, risk alert, never retried; requeue puts it back', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id); const p0 = await provSendable(t.id);
  const other = JSON.parse(JSON.stringify(p0.body)); other.initialBalance = '12345';
  await C.call('POST', '/v1/accounts', { as: PLAT, body: other });
  ALERTS.length = 0; await PV.run();
  const p = await prov(t.id); assert.equal(p.status, 'failed'); assert.match(p.last_error, /different initialBalance/);
  assert.equal((await ta(id)).status, 'provisioning');
  assert.ok(ALERTS.some((x) => x.kind === 'risk' && x.text.includes('fs-' + id)));
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.provision.failed' AND target=$1", [id]));
  assert.equal((await PV.run()).sent, 0, 'a failed row is not sent again');
  assert.equal(await PV.requeue(t.id, null), true); assert.equal((await prov(t.id)).status, 'queued');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.provision.requeue' AND target=$1", [id]));
  await db.q("UPDATE pte_provision SET status='failed' WHERE acct_id=$1", [t.id]);
});
test('diff: a 409 whose engine account matches what we sent is the same account (decimals compared as numbers)', () => {
  const PVp = require('../../server/pte/provision');
  const body = { accountId: 'fs-A', traderId: 'u1', initialBalance: '50000', config: { maxLeverage: 10, takerFeeRate: '0.00045', schedule: { timezone: 'UTC', dayStartMinute: 0 } } };
  assert.deepEqual(PVp.diff(body, { traderId: 'u1', initialBalance: '50000.00', config: { maxLeverage: 10, takerFeeRate: '0.000450', schedule: { timezone: 'UTC', dayStartMinute: 0 }, extra: 1 } }), []);
  assert.deepEqual(PVp.diff(body, { traderId: 'u2', initialBalance: '5', config: { maxLeverage: 5, takerFeeRate: '0.00045', schedule: { timezone: 'Europe/London', dayStartMinute: 0 } } }), ['traderId', 'initialBalance', 'config.maxLeverage', 'config.schedule']);
});
T2('422 INVALID_CONFIG: failed with the engine code, alert, no retry', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id);
  // a config our copy of the v1 rules passes but the engine refuses
  await fake('/_fake/next', { status: 422, code: 'INVALID_CONFIG', method: 'POST', path: '/v1/accounts', commit: false });
  ALERTS.length = 0; await PV.run();
  const p = await prov(t.id); assert.equal(p.status, 'failed'); assert.match(p.last_error, /INVALID_CONFIG/);
  assert.ok(ALERTS.some((x) => x.text.includes('fs-' + id))); assert.equal((await ta(id)).status, 'provisioning');
  assert.equal(held('fs-' + id), null, 'never created');
});
T2('a stored body our copy of the v1 rules refuses: failed before any POST (there is no preview for a create), alert, no retry', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id);
  await db.q("UPDATE pte_provision SET body = jsonb_set(body, '{config,maxLeverage}', '0') WHERE acct_id=$1", [t.id]);
  ALERTS.length = 0; await PV.run();
  const p = await prov(t.id); assert.equal(p.status, 'failed'); assert.match(p.last_error, /not valid for the engine: maxLeverage must be a whole number/);
  assert.equal(held('fs-' + id), null, 'never sent'); assert.ok(ALERTS.some((x) => x.text.includes('fs-' + id)));
  assert.equal((await PV.run()).sent, 0, 'not retried');
});
T2('not configured: the queued row waits and retries (no failure)', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id);
  C.setCredentials(async () => null);
  try { await PV.run(); } finally { C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' })); }
  const p = await prov(t.id); assert.equal(p.status, 'queued'); assert.match(p.last_error, /NOT_CONFIGURED/);
  await due(t.id); await PV.run(); assert.equal((await ta(id)).status, 'active');
});

// ---------- journeys stay on one engine ----------
T2('Phase 2 inherits PTE from its parent with the mode off; funded from a PTE evaluation opens on our engine; an fs parent with mode all stays fs', async () => {
  await setMode('staff'); const st = await mkUser('support');
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation','[]','[]',0,0,0,'paid','test',now()) RETURNING id", ['FS-ORD-QA' + tag(), st]);
  const p1 = await db.tx((c) => core.createAccount(c, { userId: st, orderId: o.id, plan: 'classic2', size: 50000, platform: 'FundedSky Trade', addons: [] }));
  const t1 = await ta(p1); assert.equal(t1.engine, 'pte'); assert.equal(t1.ext_cfg.phase, 'challenge-1');
  await setMode('off');
  await db.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [p1, { passed: new Date().toISOString() }]);
  const r = await core.openPhase2(null, p1, { why: 'test' }); assert.ok(r.created, JSON.stringify(r));
  const t2 = await ta(r.id); assert.equal(t2.engine, 'pte'); assert.equal(t2.status, 'provisioning'); assert.equal(t2.ext_cfg.phase, 'challenge-2');
  // funded from a passed PTE evaluation (1-Step): opens on our engine (owner decision 6), with mode all as well, audited; nothing queued
  await setMode('staff'); const { id: e1 } = await buy(st); assert.equal((await ta(e1)).engine, 'pte'); await setMode('all');
  await db.q("UPDATE accounts SET phase='passed' WHERE id=$1", [e1]);
  const f = await db.tx((c) => core.activateFunded(c, e1, st, null, { staff: true }));
  const tf = await ta(f); assert.equal(tf.engine, 'fs'); assert.equal(tf.kind, 'funded'); assert.equal(tf.status, 'active'); assert.equal(tf.ext_id, null);
  assert.equal((await db.one('SELECT engine FROM accounts WHERE id=$1', [f])).engine || 'fs', 'fs');
  assert.equal(await prov(tf.id), null, 'nothing queued for the engine');
  const au = await db.one("SELECT meta FROM audit WHERE action='pte.funded_on_fs' AND target=$1", [f]); assert.ok(au); assert.equal(au.meta.parent, e1);
  await setMode('off');
  // an fs journey stays fs even with mode all
  const tr = await mkUser('trader'); const { id: e2 } = await buy(tr); assert.equal((await ta(e2)).engine, 'fs');
  await setMode('all'); await db.q("UPDATE accounts SET phase='passed' WHERE id=$1", [e2]);
  const f2 = await db.tx((c) => core.activateFunded(c, e2, tr, null, { staff: true })); assert.equal((await ta(f2)).engine, 'fs');
  await setMode('off');
  // the queued children are opened on the engine like any other
  await db.q('UPDATE pte_provision SET next_at=now() WHERE acct_id = ANY($1::bigint[])', [[t2.id]]); await PV.run();
  assert.equal((await ta(r.id)).status, 'active'); assert.equal((await ta(f)).engine, 'fs');
});

// ---------- payout lock on a PTE row ----------
T2('payLockSync / payLockSweep on a PTE account: through server/pte/payouts.js, our engine never touched', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id: e1 } = await buy(st); await setMode('off');
  await db.q("UPDATE accounts SET phase='passed' WHERE id=$1", [e1]);
  const fid = await db.tx((c) => core.activateFunded(c, e1, st, null, { staff: true }));
  // funded accounts open on our engine now (owner decision 6); for the lock paths the trade account is moved to the fake engine by hand,
  // as pte_payouts.test.js does
  { const t0 = await ta(fid); assert.equal(t0.engine, 'fs'); const fa = await db.one('SELECT * FROM accounts WHERE id=$1', [fid]); const rq = await PV.requestFor(db, fa, t0.rules); rq.body = await sendable(rq.body);
    await C.call('POST', '/v1/accounts', { as: PLAT, body: rq.body, read: false }); await db.q("UPDATE trade_accounts SET engine='pte', ext_id=$2, status='active' WHERE id=$1", [t0.id, rq.body.accountId]); await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [fid]); }
  const t = await ta(fid); assert.equal(t.engine, 'pte'); assert.equal(t.status, 'active');
  const code = 'PO-QA' + tag().toUpperCase();
  await db.q("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,1,100,80,80,'requested')", [code, fid, st]);
  // the sweep finds it (our engine's withFs would refuse it with 409) and sets the lock
  const s = await B.payLockSweep({ ids: [t.id] }); assert.deepEqual(s.fixed, [{ trade: 'T' + t.id, from: null, to: code }]);
  assert.equal((await ta(fid)).pay_lock, code);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='trade.pay_lock' AND target=$1 AND meta->>'payout'=$2", ['T' + t.id, code]));
  // in a payout transaction (core.payRun -> bridge.withFs -> payouts.withFs for PTE rows), no change -> nothing written
  const same = await B.withFs(fid, (x, row) => B.payLockSync(x, row, {})); assert.equal(same.changed, false); assert.equal(same.locked, true);
  await db.q("UPDATE payouts SET status='paid' WHERE code=$1", [code]);
  const u = await B.withFs(fid, (x, row) => B.payLockSync(x, row, { actor: null })); assert.equal(u.changed, true); assert.equal(u.locked, false); assert.equal(u.cancelled, 0);
  assert.equal((await ta(fid)).pay_lock, null);
  assert.ok(await db.one("SELECT 1 FROM notifications WHERE user_id=$1 AND title LIKE 'Trading resumed%'", [st]));
  await assert.rejects(B.withPte('FS-NOPE-' + tag(), async () => 1), /no trade account/);
  const fsAcct = (await db.one("SELECT fs_account FROM trade_accounts WHERE engine='fs' AND user_id = ANY($1) LIMIT 1", [USERS])).fs_account;
  await assert.rejects(B.withPte(fsAcct, async () => 1), /does not trade on the new trading engine/);
});

// ---------- read-back of the engine's record (gap G4) ----------
const held = (ext) => FAKE.state.account(ext);
const audits = (action, id) => db.all('SELECT meta FROM audit WHERE action=$1 AND target=$2', [action, id]);
const vdue = (acctId) => db.q('UPDATE pte_provision SET verify_next_at=now() WHERE acct_id=$1', [acctId]);
const faultGet = (ext, status = 404) => fake('/_fake/next', { status, method: 'GET', path: '/v1/accounts/' + ext, code: status === 404 ? 'NOT_FOUND' : undefined });

T2('read-back: the engine holds what we sent -> ok, the record is kept, audited once, no alert, never read again', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id);
  ALERTS.length = 0; const r = await PV.run();
  assert.ok(r.active >= 1 && r.verify && r.verify.ok >= 1, JSON.stringify(r));
  const p = await prov(t.id); assert.equal(p.verify, 'ok'); assert.ok(p.verified_at); assert.equal(p.verify_error, null);
  assert.deepEqual(p.verify_diff, { diffs: [], extra: [], omitted: [] });
  assert.equal(p.held.traderId, 'u' + st); assert.equal(Number(p.held.initialBalance), Number(t.start_balance)); assert.deepEqual(p.held.config, p.body.config);
  assert.equal((await audits('pte.provision.verified', id)).length, 1); assert.equal((await audits('pte.provision.config_mismatch', id)).length, 0);
  assert.ok(!ALERTS.some((x) => x.text.includes('fs-' + id)), 'silent when it matches');
  const c = await PV.checkOf(t.id); assert.equal(c.state, 'ok'); assert.deepEqual(c.held.config, p.body.config);
  await vdue(t.id); assert.equal((await PV.verify()).checked, 0, 'a verified row is never claimed again');
  assert.equal((await audits('pte.provision.verified', id)).length, 1);
});

T2('read-back: a field differs and the engine holds rules we did not send -> mismatch, audit, one alert; account stays active, nothing changed', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id); const ext = 'fs-' + id;
  // the read right after the creation fails (404: not readable yet), so the engine's record can be changed before the read-back
  await faultGet(ext); ALERTS.length = 0; const r = await PV.run();
  assert.equal((await ta(id)).status, 'active', 'the trader is never held back by the read-back'); assert.equal(r.verify.retry, 1, JSON.stringify(r));
  let p = await prov(t.id); assert.equal(p.verify, null); assert.match(p.verify_error, /NOT_FOUND/); assert.ok(new Date(p.verify_next_at) > new Date(), 'backed off');
  assert.equal((await PV.checkOf(t.id)).state, 'checking');
  const a = held(ext); const sentLev = p.body.config.maxLeverage;
  // the engine's active terms (v1 effectiveConfig is read back, not the original purchase terms in config)
  a.current = Object.assign({}, a.current, { maxLeverage: sentLev + 5, takerFeeRate: '0.000450000', inactivityDays: 30, consistencyRate: '0.4', minTradingDays: 0, newsBlackoutSeconds: null, shortHold: { seconds: 0 } });
  await vdue(t.id); const r2 = await PV.verify(); assert.equal(r2.mismatch, 1, JSON.stringify(r2));
  p = await prov(t.id); assert.equal(p.verify, 'mismatch');
  assert.deepEqual(p.verify_diff.diffs, [{ key: 'maxLeverage', field: 'effectiveConfig.maxLeverage', sent: sentLev, held: sentLev + 5 }], 'decimal-equal fees are the same');
  assert.deepEqual(p.verify_diff.extra.map((x) => x.field).sort(), ['effectiveConfig.consistencyRate', 'effectiveConfig.inactivityDays'], 'unset defaults (0, null, {seconds:0}) are not flagged');
  assert.equal(p.held.effectiveConfig.inactivityDays, 30); assert.deepEqual(p.held.config, p.body.config, 'the original terms are kept as read');
  const au = await audits('pte.provision.config_mismatch', id); assert.equal(au.length, 1); assert.equal(au[0].meta.diffs[0].field, 'effectiveConfig.maxLeverage'); assert.equal(au[0].meta.diffs[0].key, 'maxLeverage');
  const al = ALERTS.filter((x) => x.text.includes(ext)); assert.equal(al.length, 1); assert.equal(al[0].kind, 'risk');
  assert.match(al[0].text, /effectiveConfig\.maxLeverage is \d+ \(we sent \d+\)/); assert.match(al[0].text, /effectiveConfig\.inactivityDays is 30 \(we sent nothing\)/); assert.match(al[0].text, /stays open and nothing was changed/);
  // alert only: our account and request are untouched, the engine's record is not overwritten
  const t2 = await ta(id); assert.equal(t2.status, 'active'); assert.deepEqual(t2.ext_cfg, p.body.config); assert.equal(held(ext).current.maxLeverage, sentLev + 5);
  await vdue(t.id); assert.equal((await PV.verify()).checked, 0); assert.equal(ALERTS.filter((x) => x.text.includes(ext)).length, 1, 'never alerted twice');
});

T2('read-back: only an extra rule the engine set (nothing we sent differs) is still a mismatch', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id); const ext = 'fs-' + id;
  await faultGet(ext); await PV.run();
  const a = held(ext); a.current = Object.assign({}, a.current, { shortHold: { seconds: 30, action: 'FLAG' } });
  ALERTS.length = 0; await vdue(t.id); await PV.verify();
  const p = await prov(t.id); assert.equal(p.verify, 'mismatch'); assert.deepEqual(p.verify_diff.diffs, []);
  assert.deepEqual(p.verify_diff.extra, [{ key: 'shortHold', field: 'effectiveConfig.shortHold', held: { seconds: 30, action: 'FLAG' } }]);
  assert.equal(ALERTS.filter((x) => x.text.includes(ext)).length, 1); assert.equal((await ta(id)).status, 'active');
});

T2('read-back: unreadable -> retried, one alert at VERIFY_ALERT_AT, unread at VERIFY_MAX (audited, alert); the account trades throughout', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id); const ext = 'fs-' + id;
  await faultGet(ext, 500); await faultGet(ext, 500); await faultGet(ext, 500); ALERTS.length = 0; await PV.run();
  assert.equal((await ta(id)).status, 'active'); assert.equal((await prov(t.id)).verify, null); assert.equal(ALERTS.filter((x) => x.text.includes(ext)).length, 0, 'no alert on the first failures');
  await db.q('UPDATE pte_provision SET verify_tries=$2, verify_next_at=now() WHERE acct_id=$1', [t.id, PV.VERIFY_ALERT_AT - 1]);
  await faultGet(ext); await PV.verify();
  assert.equal((await audits('pte.provision.verify_stuck', id)).length, 1);
  let al = ALERTS.filter((x) => x.text.includes(ext)); assert.equal(al.length, 1); assert.match(al[0].text, /can trade it; we keep trying/);
  await vdue(t.id); await faultGet(ext); await PV.verify(); assert.equal(ALERTS.filter((x) => x.text.includes(ext)).length, 1, 'the stuck alert is sent once');
  await db.q('UPDATE pte_provision SET verify_tries=$2, verify_next_at=now() WHERE acct_id=$1', [t.id, PV.VERIFY_MAX - 1]);
  await faultGet(ext); const r = await PV.verify(); assert.equal(r.unread, 1, JSON.stringify(r));
  const p = await prov(t.id); assert.equal(p.verify, 'unread'); assert.match(p.verify_error, /NOT_FOUND/); assert.equal(p.held, null);
  assert.equal((await audits('pte.provision.verify_gave_up', id)).length, 1);
  al = ALERTS.filter((x) => x.text.includes(ext)); assert.equal(al.length, 2); assert.match(al[1].text, /nightly reconciliation/);
  assert.equal((await ta(id)).status, 'active'); await vdue(t.id); assert.equal((await PV.verify()).checked, 0, 'given up: not claimed again');
});

T2('read-back: an account opened by the journal (ACCOUNT_CREATED), and one whose read-back was claimed before a crash, are read back once', async () => {
  await setMode('staff'); const st = await mkUser('support'); const { id } = await buy(st); const t = await ta(id); const ext = 'fs-' + id;
  // the engine opened it (our POST answer lost); the journal's ACCOUNT_CREATED activates it in the ingester's transaction
  const p0 = await provSendable(t.id); await C.call('POST', '/v1/accounts', { as: PLAT, body: p0.body, read: false });
  const act = await db.tx((x) => PV.created(x, ext, { sequence: 1 })); assert.ok(act); assert.equal((await prov(t.id)).status, 'done');
  // a pass claims the read-back and the process dies before the GET: the lease (60 s) holds it, then it is due again
  await db.q("UPDATE pte_provision SET verify_tries=verify_tries+1, verify_next_at=now() + interval '60 seconds' WHERE acct_id=$1", [t.id]);
  assert.equal((await PV.verify()).checked, 0, 'held by the lease');
  await vdue(t.id); const [r1, r2] = await Promise.all([PV.verify(), PV.verify()]);
  assert.equal(r1, r2, 'one pass at a time in a process'); assert.equal(r1.ok, 1, JSON.stringify(r1));
  assert.equal((await prov(t.id)).verify, 'ok'); assert.equal((await audits('pte.provision.verified', id)).length, 1);
});

test('compare: decimals as numbers, nested fields, set vs unset extras, off-values the record leaves out', () => {
  const PVp = require('../../server/pte/provision');
  const body = { accountId: 'fs-A', traderId: 'u1', initialBalance: '50000', config: { phase: 'challenge', maxLeverage: 10, takerFeeRate: '0.00045', payoutsEnabled: false, schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false } } };
  const same = PVp.compare(body, { traderId: 'u1', initialBalance: '50000.00', config: { phase: 'challenge', maxLeverage: 10, takerFeeRate: '0.000450', schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false, holidays: [] }, inactivityDays: 0, consistencyRate: '0.0', shortHold: null } });
  assert.deepEqual(same, { diffs: [], extra: [], omitted: ['config.payoutsEnabled'] });
  const d = PVp.compare(body, { traderId: 'u1', initialBalance: '40000', config: { phase: 'challenge-1', maxLeverage: 10, takerFeeRate: '0.0005', payoutsEnabled: true, schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: true }, minTradingDays: 5 } });
  assert.deepEqual(d.diffs.map((x) => x.field), ['initialBalance', 'config.phase', 'config.takerFeeRate', 'config.payoutsEnabled', 'config.schedule.weekdaysOnly']);
  assert.deepEqual(d.extra, [{ key: 'minTradingDays', field: 'config.minTradingDays', held: 5 }]);
  assert.deepEqual(PVp.compare(body, null).diffs.map((x) => x.field).slice(0, 3), ['traderId', 'initialBalance', 'config.phase']);
  assert.deepEqual(PVp.compare(body, { traderId: 'u1', initialBalance: '50000', config: { phase: 'challenge', takerFeeRate: '0.00045', schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false } } }).diffs, [{ key: 'maxLeverage', field: 'config.maxLeverage', sent: 10, held: null }], 'a sent rule the engine does not hold');
});
