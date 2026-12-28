#!/usr/bin/env node
// Tests for server/pte/adjust.js and the Paper Trading Engine branches it serves (plan lane 17): the Balance Card (packs.useCard),
// a refunded card taken back (reversal), staff credit/debit (admin.js uses adjust.staff), the perpsw / mock guards.
// Runs against the fake engine (tools/dev/pte-fake, in-process on a free port) and the lane database.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_adjust.test.js
//
// The database must be local (fs or fs_<lane>). Everything made here is removed at the end. Nothing reaches a real engine.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const ids = require('../../server/pte/ids');
const client = require('../../server/pte/client');
const ADJ = require('../../server/pte/adjust');

let db, core, PK, PW, FAKE, I; const USERS = []; const FSIDS = []; const ORDERS = []; const ALERTS = []; const ORIG = {}; let kvBack = [];
const KV = ['pte.cardMode', 'pte.staffAdjustMode', 'pte.mode', 'settings.flags'];
const PLATFORM = { role: 'platform', subject: ids.PLATFORM };
const eng = (m, p, body) => client.call(m, p, { as: PLATFORM, body, read: m === 'GET' });
const fake = (p, body) => fetch(FAKE.url + '/_fake/' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
const acct = async (ext) => (await eng('GET', `/v1/accounts/${ext}`)).data;
const adjEvents = async (ext) => (await eng('GET', `/v1/accounts/${ext}/events?afterSeq=0&limit=1000`)).data.filter((e) => e.type === 'BALANCE_ADJUSTED');
const marks = async (id) => (await db.all("SELECT action FROM audit WHERE target=$1 AND action LIKE 'pte.adjust.%' ORDER BY id", [id])).map((r) => r.action.replace('pte.adjust.', ''));
const setKv = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]);
const refused = (p, re) => p.then(() => assert.fail('expected a refusal'), (e) => { assert.match(String(e.message), re); return e; });

async function mkUser() {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,kyc_status,status) VALUES($1,$2,'x','PTE Adj Test','trader',true,'verified','active') RETURNING id, email", ['T-PA' + tag, 'pteadj-' + tag + '@qa.fundedsky.test']);
  USERS.push(u.id); return u;
}
// A funded perps account from a paid order, moved to the fake engine (engine 'pte', ext_id fs-<id>), 50,000 on both sides
async function fundedPte() {
  const u = await mkUser(); const code = 'FS-ORD-PA' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,399,399,'paid',now()) RETURNING id", [code, u.id, JSON.stringify([{ plan: 'classic', size: 50000, qty: 1, unit: 399, addons: [] }])]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: u.id, plan: 'classic', size: 50000, kind: 'funded', orderId: od.id, addons: [], fees: { price: 399, activation: 0, reset: 0 } })); FSIDS.push(id);
  const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  const ext = ids.account(id);
  await eng('POST', '/v1/accounts', { accountId: ext, traderId: ids.trader(u.id), initialBalance: '50000', config: { phase: 'funded', maxLeverage: 5, makerFeeRate: '0', takerFeeRate: '0', payoutsEnabled: true, profitShareRate: '1' } });
  await db.q("UPDATE trade_accounts SET engine='pte', ext_id=$2, status='active' WHERE id=$1", [ta.id, ext]);
  return { user: { id: u.id, email: u.email, role: 'trader' }, uid: u.id, id, tid: ta.id, ext, oid: od.id };
}
const balCard = async (uid) => { const d = PK.DEF.cards.find((x) => x.id === 'mcash'); return (await db.one("INSERT INTO user_cards(user_id,card,rarity,data,status,revealed_at) VALUES($1,$2,$3,$4,'ready',now()) RETURNING id", [uid, d.id, d.r, JSON.stringify(d)])).id; };
const cardRow = (id) => db.one('SELECT * FROM user_cards WHERE id=$1', [id]);

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'pte', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); PK = require('../../server/packs'); PW = require('../../server/perpsw'); I = require('../../server/integrations');
  FAKE = await require('../dev/pte-fake/server').start({ port: 0, delayMs: 0 });
  process.env.PTE_BASE = FAKE.url;
  client.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ retryBaseMs: 5, attempts: 2, log: () => {} });
  ORIG.alert = I.alert; I.alert = (kind, text, data) => { ALERTS.push({ kind, text, data }); };
  kvBack = await db.all('SELECT k, v FROM kv WHERE k = ANY($1)', [KV]);
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [['pte.cardMode', 'pte.staffAdjustMode', 'pte.mode']]);
  await setKv('settings.flags', Object.assign({}, ((kvBack.find((r) => r.k === 'settings.flags') || {}).v) || {}, { packs: true }));
  Object.assign(ADJ._opts, { lease: false, minAgeMs: 0 });
});
test.after(async () => {
  if (!DB_OK) return;
  I.alert = ORIG.alert;
  const cards = (await db.all('SELECT id FROM user_cards WHERE user_id = ANY($1)', [USERS])).map((r) => String(r.id));
  await db.q("DELETE FROM audit WHERE target = ANY($1) OR actor_id = ANY($2) OR (action LIKE 'pte.adjust.%' AND meta->>'account' = ANY($3)) OR (action = 'card.use.undone' AND target = ANY($4))", [FSIDS, USERS, FSIDS, cards]);
  await db.q('DELETE FROM user_cards WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [FSIDS]); await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]);
  await db.q('DELETE FROM orders WHERE id = ANY($1) OR user_id = ANY($2)', [ORDERS, USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [KV]);
  for (const r of kvBack) await setKv(r.k, r.v);
  await ADJ.stop(); if (FAKE) await FAKE.stop(); await db.end();
});

T2('modes: one setting each, KEEP_LIMITS by default, bad values fall back', async () => {
  assert.equal(await ADJ.cardMode(), 'KEEP_LIMITS'); assert.equal(await ADJ.staffMode(), 'KEEP_LIMITS');
  await setKv('pte.cardMode', 'SCALE_LIMITS'); assert.equal(await ADJ.cardMode(), 'SCALE_LIMITS');
  await setKv('pte.cardMode', { mode: 'KEEP_LIMITS', by: 'qa' }); assert.equal(await ADJ.cardMode(), 'KEEP_LIMITS');
  await setKv('pte.cardMode', 'COUNT_AS_PROFIT'); assert.equal(await ADJ.cardMode(), 'KEEP_LIMITS', 'a card never counts as profit');
  await setKv('pte.staffAdjustMode', 'COUNT_AS_PROFIT'); assert.equal(await ADJ.staffMode(), 'COUNT_AS_PROFIT');
  await db.q("DELETE FROM kv WHERE k IN ('pte.cardMode','pte.staffAdjustMode')");
});

T2('Balance Card on a PTE account: applied once with fs-card-<id>, card used, a second use refused', async () => {
  const A = await fundedPte(); const cid = await balCard(A.uid); const id = ids.card(cid);
  const r = await PK.useCard(A.user, cid, { account: A.id });
  assert.equal(r.ok, true); assert.equal(r.usedOn, A.id); assert.match(r.msg, /\$500 added to/); assert.ok(!r.pending);
  const ev = await adjEvents(A.ext); assert.equal(ev.length, 1);
  assert.equal(ev[0].data.adjustmentId, id); assert.equal(Number(ev[0].data.amount), 500); assert.equal(ev[0].data.mode, 'KEEP_LIMITS'); assert.equal(ev[0].data.reason, 'Card: $500 Balance Card');
  assert.equal(Number((await acct(A.ext)).balance), 50500);
  assert.deepEqual(await marks(id), ['intent', 'posting', 'applied']);
  const uc = await cardRow(cid); assert.equal(uc.status, 'used'); assert.equal(uc.used_on, A.id);
  const a = await db.one('SELECT perks, balance FROM accounts WHERE id=$1', [A.id]); assert.equal(a.perks.cards.length, 1); assert.equal(Number(a.balance), 50000, 'accounts.balance follows the ingester, not this code');
  await refused(PK.useCard(A.user, cid, { account: A.id }), /already been used/);
  assert.equal((await adjEvents(A.ext)).length, 1);
  // sending again for the same id: the outcome is final, nothing goes to the engine
  assert.equal((await ADJ.send(id)).state, 'applied'); assert.equal((await adjEvents(A.ext)).length, 1);
  // the refund takes it back once (a reversal of fs-card-<id>), and a repeat does nothing more
  const j = { id: A.id, card: '$500 Balance Card', cardId: cid, amt: 500, key: 'refund:qa:card:' + cid, reason: 'Order QA refunded: balance boost from $500 Balance Card taken back' };
  assert.equal(await PK._ptePackTake(j), '');
  assert.equal(await PK._ptePackTake(j), '');
  const ev2 = await adjEvents(A.ext); assert.equal(ev2.length, 2); assert.equal(ev2[1].data.reverses, id); assert.equal(Number(ev2[1].data.amount), -500);
  assert.equal(Number((await acct(A.ext)).balance), 50000);
});

T2('card mode SCALE_LIMITS is sent when set', async () => {
  await setKv('pte.cardMode', 'SCALE_LIMITS');
  const A = await fundedPte(); const cid = await balCard(A.uid);
  await PK.useCard(A.user, cid, { account: A.id });
  const ev = await adjEvents(A.ext); assert.equal(ev[0].data.mode, 'SCALE_LIMITS'); assert.equal(Number(ev[0].data.limitBaseAfter), 50500);
  await db.q("DELETE FROM kv WHERE k='pte.cardMode'");
});

T2('refused by the engine: the card goes back to the collection, perks entry removed; it can be used again', async () => {
  const A = await fundedPte(); const cid = await balCard(A.uid); const id = ids.card(cid);
  await eng('POST', `/v1/accounts/${A.ext}/close`, { reason: 'qa' });
  await refused(PK.useCard(A.user, cid, { account: A.id }), /not added: This account is closed\. Your card stays in your collection/);
  const uc = await cardRow(cid); assert.equal(uc.status, 'ready'); assert.equal(uc.used_on, null);
  assert.equal(((await db.one('SELECT perks FROM accounts WHERE id=$1', [A.id])).perks.cards || []).length, 0);
  assert.deepEqual(await marks(id), ['intent', 'posting', 'refused']);
  assert.equal((await db.one("SELECT count(*)::int n FROM notifications WHERE user_id=$1", [A.uid])).n, 0, 'told in the answer, no bell');
  // our side closed too: refused before anything is recorded
  await db.q("UPDATE trade_accounts SET status='closed' WHERE id=$1", [A.tid]);
  await refused(PK.useCard(A.user, cid, { account: A.id }), /closed, so its balance cannot be changed\. Your card stays/);
  assert.deepEqual(await marks(id), ['intent', 'posting', 'refused']);
});

T2('a plain refusal (429, nothing ran) returns the card; using it again sends the same id once and applies', async () => {
  const A = await fundedPte(); const cid = await balCard(A.uid); const id = ids.card(cid);
  await fake('next', { status: 429, method: 'POST', path: `/v1/accounts/${A.ext}/balance-adjustments`, commit: false });
  await refused(PK.useCard(A.user, cid, { account: A.id }), /Your card stays in your collection/);
  assert.equal((await cardRow(cid)).status, 'ready');
  const r = await PK.useCard(A.user, cid, { account: A.id });
  assert.equal(r.ok, true); assert.ok(!r.pending);
  assert.deepEqual(await marks(id), ['intent', 'posting', 'refused', 'intent', 'posting', 'applied']);
  assert.equal((await adjEvents(A.ext)).length, 1); assert.equal((await cardRow(cid)).status, 'used');
});

T2('uncertain answer (500 after the engine applied it): looked up, applied, never resent', async () => {
  const A = await fundedPte(); const cid = await balCard(A.uid); const id = ids.card(cid);
  await fake('next', { status: 500, method: 'POST', path: `/v1/accounts/${A.ext}/balance-adjustments` });
  const r = await PK.useCard(A.user, cid, { account: A.id });
  assert.equal(r.ok, true); assert.ok(!r.pending);
  assert.equal((await adjEvents(A.ext)).length, 1);
  const out = (await db.one("SELECT meta FROM audit WHERE target=$1 AND action='pte.adjust.applied'", [id])).meta; assert.equal(out.lookedUp, true);
});

T2('uncertain answer that never ran: pending, card on hold, sweep looks up only, stuck alert once', async () => {
  const A = await fundedPte(); const cid = await balCard(A.uid); const id = ids.card(cid);
  await fake('next', { status: 'drop', method: 'POST', path: `/v1/accounts/${A.ext}/balance-adjustments`, commit: false });
  const r = await PK.useCard(A.user, cid, { account: A.id });
  assert.equal(r.pending, true); assert.match(r.msg, /is being added to/);
  assert.equal((await cardRow(cid)).status, 'used');
  assert.equal((await adjEvents(A.ext)).length, 0);
  ADJ._opts.stuckMs = 0; ALERTS.length = 0;
  const s1 = (await ADJ.sweep()).find((x) => x.id === id); assert.equal(s1.state, 'pending');
  await ADJ.sweep();
  assert.equal((await adjEvents(A.ext)).length, 0, 'never resent');
  assert.deepEqual(await marks(id), ['intent', 'posting', 'stuck']);
  assert.equal(ALERTS.filter((a) => a.data && a.data.adjustmentId === id).length, 1);
  ADJ._opts.stuckMs = 15 * 60000;
  // the engine later shows it (applied out of band with the same id and body): the sweep finishes it
  await eng('POST', `/v1/accounts/${A.ext}/balance-adjustments`, { adjustmentId: id, amount: '500.00', mode: 'KEEP_LIMITS', reason: 'Card: $500 Balance Card' });
  const s2 = (await ADJ.sweep()).find((x) => x.id === id); assert.equal(s2.state, 'applied');
  assert.deepEqual(await marks(id), ['intent', 'posting', 'stuck', 'applied']);
});

T2('202 PENDING: looked up by id, not resent', async () => {
  const A = await fundedPte(); const cid = await balCard(A.uid);
  await fake('next', { status: 202, method: 'POST', path: `/v1/accounts/${A.ext}/balance-adjustments` });
  const r = await PK.useCard(A.user, cid, { account: A.id });
  assert.equal(r.ok, true); assert.ok(!r.pending, 'the fake ran it, so the lookup finds it');
  assert.equal((await adjEvents(A.ext)).length, 1);
});

T2('DUPLICATE_ADJUSTMENT_ID: reconciled by reading it back; a different body is a conflict with an alert', async () => {
  const A = await fundedPte(); const cid = await balCard(A.uid); const id = ids.card(cid);
  await eng('POST', `/v1/accounts/${A.ext}/balance-adjustments`, { adjustmentId: id, amount: '500', mode: 'KEEP_LIMITS', reason: 'earlier try' });
  const r = await PK.useCard(A.user, cid, { account: A.id });
  assert.equal(r.ok, true); assert.ok(!r.pending);
  assert.equal((await db.one("SELECT meta FROM audit WHERE target=$1 AND action='pte.adjust.applied'", [id])).meta.already, true);
  assert.equal((await adjEvents(A.ext)).length, 1);

  const B = await fundedPte(); const cid2 = await balCard(B.uid); const id2 = ids.card(cid2); ALERTS.length = 0;
  await eng('POST', `/v1/accounts/${B.ext}/balance-adjustments`, { adjustmentId: id2, amount: '123', mode: 'KEEP_LIMITS' });
  await refused(PK.useCard(B.user, cid2, { account: B.id }), /could not confirm/);
  assert.deepEqual(await marks(id2), ['intent', 'posting', 'conflict']);
  assert.equal((await cardRow(cid2)).status, 'used', 'on hold for staff');
  await new Promise((res) => setImmediate(res));
  assert.equal(ALERTS.filter((a) => a.data && a.data.adjustmentId === id2).length, 1);
});

T2('staff credit/debit: fs-adj-<audit id>, once per request key, refusals in words; mode from kv', async () => {
  const A = await fundedPte();
  const r = await ADJ.staff(A.id, { amount: 250, reason: 'Staff adjustment', actor: null, key: 'staff.adjust:' + A.id + ':qa1' });
  assert.equal(r.state, 'applied'); assert.match(r.id, /^fs-adj-\d+$/);
  const auditId = Number(r.id.slice(7)); const row = await db.one('SELECT action, target, meta FROM audit WHERE id=$1', [auditId]);
  assert.equal(row.action, 'pte.adjust.intent'); assert.equal(row.target, r.id); assert.equal(row.meta.mode, 'KEEP_LIMITS');
  const again = await ADJ.staff(A.id, { amount: 250, reason: 'Staff adjustment', key: 'staff.adjust:' + A.id + ':qa1' });
  assert.equal(again.repeat, true); assert.equal(again.id, r.id);
  assert.equal((await adjEvents(A.ext)).length, 1);
  await setKv('pte.staffAdjustMode', 'COUNT_AS_PROFIT');
  const d = await ADJ.staff(A.id, { amount: -100, reason: 'Staff adjustment', key: 'staff.adjust:' + A.id + ':qa2' });
  assert.equal(d.state, 'applied'); assert.notEqual(d.id, r.id);
  const ev = await adjEvents(A.ext); assert.equal(ev[1].data.mode, 'COUNT_AS_PROFIT'); assert.equal(Number(ev[1].data.amount), -100);
  assert.equal(Number((await acct(A.ext)).balance), 50150);
  await db.q("DELETE FROM kv WHERE k='pte.staffAdjustMode'");
  // a debit the engine cannot take: refused, nothing applied
  const big = await ADJ.staff(A.id, { amount: -60000, reason: 'Staff adjustment', key: 'staff.adjust:' + A.id + ':qa3' });
  assert.equal(big.state, 'refused'); assert.equal(big.code, 'INSUFFICIENT_MARGIN'); assert.match(big.message, /free margin for this debit/);
  assert.equal((await adjEvents(A.ext)).length, 2);
  // still opening on the engine: refused before anything is recorded
  await db.q("UPDATE trade_accounts SET status='provisioning' WHERE id=$1", [A.tid]);
  await refused(ADJ.staff(A.id, { amount: 10, key: 'staff.adjust:' + A.id + ':qa4' }), /provisioning/);
});

T2('our engine and the mock writer never touch a PTE row', async () => {
  const A = await fundedPte();
  await refused(PW.adjust(A.id, { amount: 10, key: 'qa-x' }), /new trading engine/);
  // pause and close are sent to the engine (server/pte/control.js; tools/qa/pte_control.test.js), never run by our engine
  assert.ok((await PW.pause(A.id, { reason: 'qa' })).pte, 'pause routed to the engine');
  assert.ok((await PW.close(A.id, { reason: 'qa' })).pte, 'close routed to the engine');
  await refused(PW.reinstate(A.id, { reason: 'qa' }), /new trading engine/);
  await refused(PW.advance(A.id, { reason: 'qa' }), /new trading engine/);
  const ta = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [A.tid]);
  await refused(db.tx((t) => PW.passIn(t, ta, null, {})), /new trading engine/);
  await refused(require('../../server/mock').history(A.id, 'live', Date.now() - 5 * 864e5), /Trading Engine account/);
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_fills WHERE acct_id=$1', [A.tid])).n, 0);
});
