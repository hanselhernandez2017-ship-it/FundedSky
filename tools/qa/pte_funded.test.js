#!/usr/bin/env node
// Funded on the engine (owner Dec 31 2026: a pass opens a NEW engine account for funded; the evaluation's engine account is never
// reset or reused and stays frozen), behind the funded switch (kv pte.funded exactly { on: true }; server/pte/switch.js rule 0), against
// the local fake engine (tools/dev/pte-fake):
//   - switch off (no kv, a bare true, { on: 'true' }): funded opens on our engine as before, audited pte.funded_on_fs, "You're funded" at once
//   - switch on with config.js's payoutFloor block in place: still our engine, nothing queued, the audit row names the block
//   - switch on with the block bypassed inside this test only (switch.setTestUnblock): 1-Step pass on the engine (traded to the target),
//     agreement -> one NEW engine account (fs-<funded id>, purchaseId o<order>.<funded id>, CLOSED_BALANCE_TRAILING, payouts off),
//     opened and read back; "You're funded" bell and email once it is open (not before, not twice); a repeated agreement / staff Fund
//     / activateFunded is refused and opens nothing more; the evaluation's engine account and trade row are unchanged
//   - 2-Step: Phase 1 -> Phase 2 on the engine -> funded with no order of its own: purchaseId carries the evaluation's order
//   - a funded account whose evaluation has no order: never sent without a purchaseId, opens on our engine (alert)
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_funded.test.js
//
// Local lane database only; stop the lane server first (its worker would race the test's runs). Everything made here is removed at
// the end; kv pte.mode and pte.funded are put back. Mail and alerts are recorded, not sent.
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

let db, core, B, M, I, SW, PV, C, OP, IN, FAKE; let KV0 = {};
const USERS = []; const SENT = []; const ALERTS = []; let mailT = null; let alertT = null;
const tag = () => crypto.randomBytes(5).toString('hex');
const until = async (fn, ms = 4000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };
async function mkUser() {
  const t = tag(); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,kyc_status) VALUES($1,$2,'x','Pte','Funded','trader',true,'verified') RETURNING id", ['T-PF' + t, 'pte-funded-' + t + '@qa.fundedsky.test']);
  USERS.push(u.id); return u.id;
}
async function buy(uid, plan = 'classic', size = 50000) {
  const pr = await core.priceCart([{ plan, size, qty: 1 }], { userId: uid, noCard: true });
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation',$3,$4,$5,$6,$7,'paid','test',now()) RETURNING id, code",
    ['FS-ORD-QA' + tag(), uid, JSON.stringify(pr.lines), JSON.stringify(pr.items), pr.subtotal, pr.discount, pr.total]);
  const f = await core.fulfilOrder(o.id); assert.equal(f.accounts.length, 1); return { id: f.accounts[0], order: o };
}
const ta = (fsId) => db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [fsId]);
const acc = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
const prov = (acctId) => db.one('SELECT * FROM pte_provision WHERE acct_id=$1', [acctId]);
const held = (ext) => FAKE.state.account(ext);
const setKv = (k, v) => (v === undefined ? db.q('DELETE FROM kv WHERE k=$1', [k]) : db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(v)]));
const setMode = (mode) => setKv('pte.mode', { mode, reason: 'pte_funded test', by: null, byName: 'QA', at: new Date().toISOString() });
const bells = (uid, re) => db.all('SELECT title, body FROM notifications WHERE user_id=$1 ORDER BY id', [uid]).then((r) => r.filter((x) => re.test(x.title)));
const mails = (uid, key) => SENT.filter((x) => x.uid === uid && x.key === key);

// an engine evaluation, open on the fake (the purchase in mode 'all', then the worker)
// a 2-Step plan (classic2 is a Draft plan in the lane catalog, not on sale): the order and account written as the provision test does
async function buyDraft(uid, plan, size) {
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation','[]','[]',0,0,0,'paid','test',now()) RETURNING id, code", ['FS-ORD-QA' + tag(), uid]);
  const id = await db.tx((c) => core.createAccount(c, { userId: uid, orderId: o.id, plan, size, platform: 'FundedSky Trade', addons: [] })); return { id, order: o };
}
async function engineEval(uid, plan, size, draft) {
  await setMode('all'); const b = draft ? await buyDraft(uid, plan, size) : await buy(uid, plan, size); await setMode('off');
  const t = await ta(b.id); assert.equal(t.engine, 'pte'); await PV.run(); assert.equal((await ta(b.id)).status, 'active');
  return Object.assign(b, { ext: t.ext_id, taId: t.id });
}
// the engine passes it for real: one long round trip to past the target on the fake, then our journal catch-up and the outbox
async function passOnEngine(e, start, target) {
  const st = FAKE.state; const id = 'BTCUSDT-PERP'; const px = 60000; const qty = Math.ceil(((target * 1.25) / (px * 0.2)) * 1000) / 1000;
  st.setMark(id, px);
  st.placeOrder(held(e.ext), { clientOrderId: 'pf' + tag(), instrumentId: id, side: 'BUY', type: 'MARKET', qty: String(qty) });
  await until(() => held(e.ext).positions.size === 1, 3000, 'position');
  st.setMark(id, px * 1.2);
  st.placeOrder(held(e.ext), { clientOrderId: 'pf' + tag(), instrumentId: id, side: 'SELL', type: 'MARKET', qty: String(qty), reduceOnly: true });
  await until(() => held(e.ext).status === 'PASSED', 3000, 'engine pass');
  await IN.catchUp(e.ext); await B.drain();
  await until(async () => (await acc(e.id)).phase === 'passed', 3000, 'FundedSky pass');
  assert.ok(+(await acc(e.id)).balance >= start + target);
}
// what must not change on the evaluation once its funded account opens: its engine account and its trade row
const evalPrint = async (e) => {
  const h = held(e.ext); const t = await ta(e.id);
  return JSON.stringify({ status: h.status, balance: h.balance, config: h.config, purchaseId: h.purchaseId, seq: (h.events || h.journal || []).length, t: { status: t.status, ext_id: t.ext_id, ext_cfg: t.ext_cfg, balance: t.balance, kind: t.kind } });
};

test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db');
  core = require('../../server/core'); B = require('../../server/trade/bridge'); M = require('../../server/mail'); I = require('../../server/integrations');
  SW = require('../../server/pte/switch'); PV = require('../../server/pte/provision'); C = require('../../server/pte/client'); OP = require('../../server/pte/opening'); IN = require('../../server/pte/ingest');
  mailT = M.t; M.t = (key, uid, vars) => { SENT.push({ key, uid, vars }); };
  alertT = I.alert; I.alert = async (kind, text) => { ALERTS.push({ kind, text }); };
  const ENG = require('../../server/trade/engine'); const F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' });
  B.use(ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }));
  FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 });
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, '');
  // the fake's documented test pair (tools/dev/pte-fake/README.md); never a real credential
  C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' }));
  C.configure({ log: () => {}, retryBaseMs: 1, timeoutMs: 3000 });
  IN.configure({ alert: async (t) => { ALERTS.push({ kind: 'ingest', text: t }); }, log: () => {}, warn: () => {}, leaseEveryMs: 3600e3, followEveryMs: 3600e3, sweepEveryMs: 3600e3 });
  SW.setConfigured(async () => true);
  for (const k of ['pte.mode', 'pte.funded']) KV0[k] = await db.one('SELECT v FROM kv WHERE k=$1', [k]);
});
test.after(async () => {
  if (!DB_OK) return;
  SW.setTestUnblock([]); M.t = mailT; I.alert = alertT; await B.drain().catch(() => {}); await PV.stop(); await IN.stop().catch(() => {});
  for (const k of Object.keys(KV0)) await setKv(k, KV0[k] ? KV0[k].v : undefined);
  const ids = (await db.all('SELECT id FROM accounts WHERE user_id = ANY($1)', [USERS])).map((x) => x.id);
  const ocodes = (await db.all('SELECT code FROM orders WHERE user_id = ANY($1)', [USERS])).map((x) => x.code);
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1)', [USERS])).map((x) => 'T' + x.id);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [ids.concat(ocodes, tids)]);
  await db.q("DELETE FROM auto_sent WHERE key LIKE 'pte.open.%' AND NOT EXISTS (SELECT 1 FROM pte_provision p WHERE 'pte.open.ready.' || p.id = key OR 'pte.open.wait.' || p.id = key)").catch(() => {});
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

T2('switch off (no kv, bare true, on as a string): funded opens on our engine as before, audited, "You\'re funded" at once', async () => {
  for (const v of [undefined, true, { on: 'true' }, [true]]) {
    await setKv('pte.funded', v); SW.setTestUnblock(['payoutFloor']);
    assert.equal(await SW.fundedSwitchOn(db), false, JSON.stringify(v));
    const uid = await mkUser(); const e = await engineEval(uid);
    await db.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [e.id, { passed: new Date().toISOString() }]);
    const r = await core.signAgreement(uid, e.id); assert.ok(r.funded);
    const t = await ta(r.funded); assert.equal(t.engine, 'fs'); assert.equal(t.kind, 'funded'); assert.equal(t.status, 'active'); assert.equal(await prov(t.id), null);
    assert.equal((await acc(r.funded)).engine || 'fs', 'fs');
    const au = await db.one("SELECT meta FROM audit WHERE action='pte.funded_on_fs' AND target=$1", [r.funded]); assert.equal(au.meta.parent, e.id); assert.equal(au.meta.blocked, 'fundedOnEngine');
    assert.equal(mails(uid, 'funded').length, 1); assert.equal((await bells(uid, /^You're funded/)).length, 1);
    assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action='pte.funded.deferred' AND target=$1", [r.funded])).n, 0);
  }
  SW.setTestUnblock([]);
});

T2('switch on with the payoutFloor block in place: nothing opens on the engine; the audit row names the block', async () => {
  await setKv('pte.funded', { on: true }); SW.setTestUnblock([]);
  assert.equal(await SW.fundedSwitchOn(db), true);
  const uid = await mkUser(); const e = await engineEval(uid); const n0 = FAKE.state.accounts.size;
  await db.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [e.id, { passed: new Date().toISOString() }]);
  const f = await db.tx((c) => core.activateFunded(c, e.id, uid, null, { staff: true }));
  const t = await ta(f); assert.equal(t.engine, 'fs'); assert.equal(await prov(t.id), null); assert.equal(t.ext_id, null);
  await PV.run(); assert.equal(FAKE.state.accounts.size, n0, 'no engine account made');
  const au = await db.one("SELECT meta FROM audit WHERE action='pte.funded_on_fs' AND target=$1", [f]); assert.equal(au.meta.blocked, 'payoutFloor');
  assert.equal(mails(uid, 'funded').length, 1);
  await setKv('pte.funded', undefined);
});

T2('1-Step: pass on the engine -> agreement -> one NEW funded engine account; bells after it opens; retries open nothing; evaluation frozen', async () => {
  await setKv('pte.funded', { on: true }); SW.setTestUnblock(['payoutFloor']);
  const uid = await mkUser(); const e = await engineEval(uid, 'classic', 50000);
  await passOnEngine(e, 50000, 5000);
  const before = await evalPrint(e); const n0 = FAKE.state.accounts.size;
  const r = await core.signAgreement(uid, e.id); const fid = r.funded; assert.ok(fid); assert.notEqual(fid, e.id);
  const f = await acc(fid); assert.equal(f.kind, 'funded'); assert.equal(f.parent_id, e.id); assert.equal(f.engine, 'pte'); assert.equal(f.order_id, null);
  const ev = await acc(e.id); assert.equal(ev.phase, 'closed'); assert.ok(ev.steps.funded); assert.ok(f.steps.funded);
  const t = await ta(fid); assert.equal(t.engine, 'pte'); assert.equal(t.status, 'provisioning'); assert.equal(t.kind, 'funded'); assert.equal(t.ext_id, 'fs-' + fid); assert.notEqual(t.ext_id, e.ext);
  const p = await prov(t.id); assert.equal(p.body.purchaseId, `o${e.order.id}.${fid}`); assert.equal(p.body.config.phase, 'funded');
  assert.equal(p.body.config.drawdownType, 'CLOSED_BALANCE_TRAILING'); assert.equal(p.body.config.payoutsEnabled, false); assert.equal(+p.body.initialBalance, 50000);
  // not open yet: told it is being opened, not "You're funded"
  assert.equal(mails(uid, 'funded').length, 0); assert.equal((await bells(uid, /^You're funded/)).length, 0); assert.equal((await bells(uid, /^Your funded account .* is being opened$/)).length, 1);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.funded.promoted' AND target=$1", [e.id]));
  // retries: the agreement again, staff Fund, activateFunded again -> the same account, nothing more queued or sent
  await assert.rejects(core.signAgreement(uid, e.id), /not waiting for an agreement/);
  // (the evaluation is closed now: activateFunded refuses, as it always has, and opens nothing)
  await assert.rejects(db.tx((c) => core.activateFunded(c, e.id, uid, null)), /has not passed/);
  await assert.rejects(db.tx((c) => core.activateFunded(c, e.id, uid, null, { staff: true })), /has not passed/);
  assert.equal((await db.one('SELECT count(*)::int n FROM accounts WHERE parent_id=$1', [e.id])).n, 1);
  assert.equal((await db.one('SELECT count(*)::int n FROM pte_provision WHERE ext_id=$1', ['fs-' + fid])).n, 1);
  // the worker opens it on the engine (one account), the read-back matches
  await PV.run(); await PV.run();
  assert.equal((await ta(fid)).status, 'active'); assert.equal(FAKE.state.accounts.size, n0 + 1);
  const h = held('fs-' + fid); assert.equal(h.status, 'ACTIVE'); assert.equal(h.purchaseId, `o${e.order.id}.${fid}`); assert.equal(h.config.drawdownType, 'CLOSED_BALANCE_TRAILING');
  await PV.verify(); assert.equal((await prov(t.id)).verify, 'ok', JSON.stringify((await prov(t.id)).verify_diff));
  // "You're funded" once it is open: one bell, one email, never again
  await OP.bells(); await OP.bells();
  assert.equal(mails(uid, 'funded').length, 1); assert.equal(mails(uid, 'funded')[0].vars.account, fid);
  assert.equal((await bells(uid, /^You're funded/)).length, 1);
  // the evaluation's engine account and trade row are as they were at the pass
  assert.equal(await evalPrint(e), before, 'evaluation untouched'); assert.equal(held(e.ext).status, 'PASSED');
  await PV.run(); assert.equal(FAKE.state.accounts.size, n0 + 1, 'no second engine account');
  SW.setTestUnblock([]); await setKv('pte.funded', undefined);
});

T2('2-Step: Phase 2 on the engine -> funded with no order of its own carries the evaluation order in purchaseId; root kept', async () => {
  await setKv('pte.funded', { on: true }); SW.setTestUnblock(['payoutFloor']);
  const uid = await mkUser(); const e = await engineEval(uid, 'classic2', 50000, true);
  await db.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [e.id, { passed: new Date().toISOString() }]);
  const p2 = await core.openPhase2(null, e.id, { why: 'test' }); assert.ok(p2.created);
  assert.equal((await ta(p2.id)).engine, 'pte'); await PV.run(); assert.equal((await ta(p2.id)).status, 'active');
  await db.q("UPDATE accounts SET phase='passed', steps=steps || $2::jsonb WHERE id=$1", [p2.id, JSON.stringify({ passed: new Date().toISOString() })]);
  const r = await core.signAgreement(uid, p2.id); const fid = r.funded; assert.ok(fid);
  const f = await acc(fid); assert.equal(f.engine, 'pte'); assert.equal(f.parent_id, p2.id); assert.equal(f.steps.root, e.id);
  const p = await prov((await ta(fid)).id); assert.equal(p.body.purchaseId, `o${e.order.id}.${fid}`); assert.equal(p.body.config.phase, 'funded');
  await PV.run(); assert.equal((await ta(fid)).status, 'active'); assert.equal(held('fs-' + fid).purchaseId, `o${e.order.id}.${fid}`);
  SW.setTestUnblock([]); await setKv('pte.funded', undefined);
});

T2('a funded account with no order anywhere is never sent without a purchaseId: it opens on our engine, with an alert', async () => {
  await setKv('pte.funded', { on: true }); SW.setTestUnblock(['payoutFloor']);
  const uid = await mkUser(); const e = await engineEval(uid);
  await db.q("UPDATE accounts SET phase='passed', order_id=NULL, steps=$2 WHERE id=$1", [e.id, { passed: new Date().toISOString() }]);
  const a0 = ALERTS.length;
  const fid = await db.tx((c) => core.activateFunded(c, e.id, uid, null, { staff: true }));
  const t = await ta(fid); assert.equal(t.engine, 'fs'); assert.equal(await prov(t.id), null);
  assert.ok(ALERTS.slice(a0).some((x) => /purchaseId/.test(x.text)), JSON.stringify(ALERTS.slice(a0)));
  assert.equal(mails(uid, 'funded').length, 1);
  SW.setTestUnblock([]); await setKv('pte.funded', undefined);
});

T2('setTestUnblock is refused in production', async () => {
  const env = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  try { assert.throws(() => SW.setTestUnblock(['payoutFloor']), /tests only/); } finally { process.env.NODE_ENV = env; }
});
