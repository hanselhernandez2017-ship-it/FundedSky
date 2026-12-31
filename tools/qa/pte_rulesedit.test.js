#!/usr/bin/env node
// Tests for staff rule changes on engine accounts (server/pte/rulesedit.js, gap report row H) against the fake engine
// (tools/dev/pte-fake, POST /v1/accounts/{id}/rules in rulecmd.js) started in this process. The journal reaches the real ingester
// (server/pte/ingest.js catchUp), which hands RULES_* to rulesedit.onEvent.
//   - preview: applies now / next UTC day / refused (open position + non-loss rule, version conflict); nothing changes on a preview
//   - apply now: engine terms, rulesVersion, ext_cfg, the trade snapshot (dll, target line), audit rows, the trader's bell
//   - next day: RULES_SCHEDULED, then applied automatically at the roll (pte.rules.result, automatic)
//   - version conflict on Apply (someone changed the rules after the preview): rejected, nothing changed
//   - cancel a scheduled change; pause / resume; per-market halt (orders refused with TRADING_HALTED) and resume
//   - Apply only by the person who previewed, once; an uncertain answer is retried with the same requestId (replayed, not twice)
//   - fair-change rules (LEG engine-v1 review item 3): a pause with positions is Close Only (closing works, SL/TP stay, opening
//     orders cancelled), a halt is refused on a held market and for the next day, stricter changes default to the next UTC day (Now
//     only for legal / abuse), minimum days never above what the account was opened with, a reason category is required and the
//     trader's notices name it (never the note), and a position opened between preview and Apply stops the send
// Nothing reaches a real engine or a real person.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/pte_rulesedit.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { test('pte rule edits (needs a local lane database)', { skip: 'set DATABASE_URL to a local fs_<lane> database' }, () => {}); return; }
delete process.env.PTE_BASE;

const ROOT = path.join(__dirname, '..', '..');
const db = require(path.join(ROOT, 'server', 'db'));
const client = require(path.join(ROOT, 'server', 'pte', 'client'));
const I = require(path.join(ROOT, 'server', 'pte', 'ingest'));
const RE = require(path.join(ROOT, 'server', 'pte', 'rulesedit'));
const bridge = require(path.join(ROOT, 'server', 'trade', 'bridge'));
const FAKE = require(path.join(ROOT, 'tools', 'dev', 'pte-fake', 'server'));

const TAG = 'PTRE' + process.pid.toString(36).toUpperCase();
let fake; let uid; let sample; let staff; let other; const made = [];
const CFG = { phase: 'challenge-1', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', dailyLossRate: '0.03', dailyLossAction: 'FAIL_ACCOUNT', maxDrawdownRate: '0.06', drawdownType: 'STATIC', profitTargetRate: '0.08', schedule: { timezone: 'UTC', dayStartMinute: 0 } };
const acct = (ext) => fake.state.account(ext);
const taRow = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
const edit = (id) => db.one('SELECT * FROM pte_rule_edits WHERE id=$1', [id]);
const audits = (action, target) => db.all('SELECT actor_id, meta FROM audit WHERE action=$1 AND target=$2 ORDER BY id', [action, target]);
const catchUp = async (A) => { await I.catchUp(A.ext); assert.equal(Number((await taRow(A.taId)).ext_seq), acct(A.ext).journal.length, 'ingest caught up'); };
const ta = (A) => taRow(A.taId);
const fails = (p, re, status) => assert.rejects(p, (e) => { assert.match(e.message, re); if (status) assert.equal(e.status, status); return true; });
const plat = (method, p, body) => client.call(method, p, { as: { role: 'platform', subject: 'fs-backend' }, body });

async function makeAccount(n) {
  const fsId = TAG + '-' + n; const ext = 'fs-' + fsId;
  await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', $1::text, 'user_id', $2::int, 'phase', 'active', 'parent_id', NULL, 'order_id', NULL,
    'balance', 25000, 'size', 25000, 'stage', 1, 'breached_at', NULL, 'passed_at', NULL, 'closed_at', NULL, 'breach_reason', NULL, 'comp', NULL, 'steps', '{}'::jsonb, 'days_traded', 0))).* FROM accounts a WHERE a.id=$3`, [fsId, uid, sample.fs]);
  const row = await db.one(`INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, rules, engine, ext_id, ext_seq, ext_cfg)
    VALUES($1,'eval',$2,'provisioning',25000,25000,$3,'pte',$4,0,$5) RETURNING *`, [uid, fsId, JSON.stringify(Object.assign({}, sample.rules, { kind: 'eval', start: 25000, lines: { max: 23500, target: 27000 }, dll: 750, maxLoss: 1500, target: 2000 })), ext, JSON.stringify(CFG)]);
  const A = { fsId, ext, taId: row.id }; made.push(A);
  fake.state.createAccount({ accountId: ext, traderId: 'u' + uid, initialBalance: '25000', config: CFG });
  await catchUp(A);
  return A;
}

test.before(async () => {
  fake = await FAKE.start({ port: 0, delayMs: 0, walkMs: 0 });
  client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ log: () => {} });
  uid = (await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'")).id;
  staff = await db.one("SELECT id, role, first, last FROM users WHERE email='qa-risk@example.test'");
  other = await db.one("SELECT id, role, first, last FROM users WHERE email='qa-admin@example.test'");
  assert.ok(uid && staff && other, 'qa users exist in the lane database');
  sample = await db.one("SELECT a.id AS fs, t.rules FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.kind='evaluation' AND t.kind='eval' ORDER BY a.created_at DESC LIMIT 1");
  I.configure({ alert: async () => {}, bridge: () => ({ mirror: bridge.mirror, kick: () => {} }), log: () => {}, warn: () => {}, gapWaitMs: 50, payouts: () => ({ onEvent: async () => null }) });
  I._lead(true);
});
test.after(async () => {
  I._reset();
  for (const m of made) {
    await db.q('DELETE FROM pte_rule_edits WHERE acct_id=$1', [m.taId]);
    await db.q('DELETE FROM trade_events WHERE acct_id=$1', [m.taId]);
    await db.q('DELETE FROM trade_days WHERE acct_id=$1', [m.taId]);
    await db.q('DELETE FROM trade_accounts WHERE id=$1', [m.taId]);
    await db.q('DELETE FROM audit WHERE target=$1 OR target=$2', ['T' + m.taId, m.fsId]);
    await db.q('DELETE FROM notifications WHERE user_id=$1 AND title LIKE $2', [uid, '%' + m.fsId + '%']);
    await db.q('DELETE FROM days WHERE account_id=$1', [m.fsId]);
    await db.q('DELETE FROM accounts WHERE id=$1', [m.fsId]);
  }
  await db.q('DELETE FROM kv WHERE k=$1', [I.LEASE_KEY]);
  fake.stop();
  await db.end();
});

test('preview: now / next day / refused; nothing changes on the engine or here', async () => {
  const A = await makeAccount(1); const t0 = await ta(A);
  const p = await RE.preview(staff, t0, { op: 'change', category: 'abuse', when: 'now', set: { dll: 500 }, reason: 'tighter daily loss for review' });
  assert.equal(p.outcome, 'now'); assert.equal(p.rulesVersion, 1); assert.deepEqual(p.stricter, ['dll']);
  assert.deepEqual(p.changes.map((c) => [c.n, c.from, c.to]), [['Daily Loss Limit', '$750.00', '$500.00']]);
  const nd = await RE.preview(staff, t0, { op: 'change', category: 'error', when: 'next_day', set: { target: 1500 }, reason: 'lower target from tomorrow' });
  assert.equal(nd.outcome, 'next_day'); assert.ok(Date.parse(nd.effectiveAt) > Date.now());
  assert.equal(acct(A.ext).rulesVersion, 1, 'a preview changes no version'); assert.equal(acct(A.ext).config.dailyLossRate, '0.03');
  const row = await edit(p.edit); assert.equal(row.status, 'previewed'); assert.equal(row.body.requestId, 'fs-rules-' + p.edit); assert.equal(row.body.config.dailyLossRate, '0.02');
  assert.equal(row.body.reason, 'FundedSky staff action (staff:' + staff.id + ')', 'the engine gets a neutral reason'); assert.equal(row.reason, 'tighter daily loss for review');
  // refused: an open position and a rule the engine cannot change with one (a market halt is fine)
  fake.state.placeOrder(acct(A.ext), { clientOrderId: TAG + 'o1', instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.01' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(acct(A.ext).positions.size, 1, 'position open');
  const cfg2 = RE.editTerms(acct(A.ext).current, { dll: 600 }, 25000, 25000, 'eval'); assert.equal(cfg2.dailyLossRate, '0.024');
  const lev = await plat('POST', '/v1/accounts/' + A.ext + '/rules/preview', { requestId: 'qa-lev', expectedVersion: 1, action: 'APPLY_NOW', reason: 'x', config: Object.assign({}, acct(A.ext).current, { maxLeverage: 10, maxPositionNotional: '1000' }) });
  assert.equal(lev.data.event.data.applicable, false); assert.equal(lev.data.event.data.code, 'RULES_NOT_APPLICABLE');
  const ok = await RE.preview(staff, t0, { op: 'change', category: 'abuse', when: 'now', set: { maxLoss: 1400 }, reason: 'max loss with a position' });
  assert.equal(ok.outcome, 'now', 'a loss threshold can change with a position open');
  // a halt would stop the trader closing BTC: refused while they hold it; another market can be halted
  await fails(RE.preview(staff, t0, { op: 'halt', category: 'abuse', market: 'BTCUSDT-PERP', reason: 'halt with a position' }), /holds a position in .*refused/, 409);
  const h = await RE.preview(staff, t0, { op: 'halt', category: 'abuse', market: 'ETHUSDT-PERP', reason: 'halt a market not held' });
  assert.equal(h.outcome, 'now', 'a halt-only edit runs with positions elsewhere');
  // refused: a limit already reached (the position is down more than the new daily limit)
  const px = fake.state.mark('BTCUSDT-PERP'); fake.state.setMark('BTCUSDT-PERP', px * 0.9);
  const reach = await RE.preview(staff, t0, { op: 'change', category: 'abuse', when: 'now', set: { dll: 10 }, reason: 'a daily limit below today\'s loss' });
  assert.equal(reach.outcome, 'rejected'); assert.equal(reach.code, 'RULES_NOT_APPLICABLE'); assert.match(reach.text, /already reached/);
  assert.equal((await edit(reach.edit)).status, 'refused');
  await fails(RE.apply(staff, t0, reach.edit), /would not make this change/, 409);
  fake.state.setMark('BTCUSDT-PERP', px);
  const prev = await audits('pte.rules.preview', A.fsId); assert.ok(prev.length >= 5); assert.equal(prev[0].actor_id, staff.id); assert.equal(prev[0].meta.reason, 'tighter daily loss for review');
  fake.state.flatten(acct(A.ext), 'test'); await catchUp(A);
  // nothing to do / bad input are refused here with nothing sent
  await fails(RE.preview(staff, t0, { op: 'change', category: 'error', set: { dll: 750 }, reason: 'same value' }), /already this account's rules/);
  await fails(RE.preview(staff, t0, { op: 'change', category: 'error', set: { dll: 99999 }, reason: 'too big' }), /must be from/);
  await fails(RE.preview(staff, t0, { op: 'change', category: 'error', set: { dll: 500 }, reason: 'x' }), /note/);
  await fails(RE.preview(staff, t0, { op: 'pause', category: 'abuse', when: 'next_day', reason: 'pause tomorrow' }), /Only rule changes/);
  await fails(RE.preview(staff, t0, { op: 'cancel', reason: 'nothing scheduled' }), /no scheduled change/, 409);
});

test('apply now: engine terms, version, ext_cfg, snapshot, audit and bell; only the previewer, only once', async () => {
  const A = await makeAccount(2); const t0 = await ta(A);
  const p = await RE.preview(staff, t0, { op: 'change', category: 'abuse', when: 'now', set: { dll: 500, target: 1500 }, reason: 'risk review case 12' });
  await fails(RE.apply(other, t0, p.edit), /Only the person who previewed/, 403);
  const r = await RE.apply(staff, t0, p.edit);
  assert.equal(r.status, 'applied'); assert.equal(r.version, 2);
  await fails(RE.apply(staff, t0, p.edit), /already sent \(applied\)/, 409);
  const a = acct(A.ext); assert.equal(a.rulesVersion, 2); assert.equal(a.config.dailyLossRate, '0.02'); assert.equal(a.config.profitTargetRate, '0.06'); assert.equal(a.original.dailyLossRate, '0.03', 'the original terms are kept apart');
  await catchUp(A);
  const t1 = await ta(A);
  assert.equal(t1.ext_cfg.dailyLossRate, '0.02', 'ext_cfg follows the applied config (reconcile compares against it)');
  assert.equal(t1.rules.dll, 500); assert.equal(t1.rules.target, 1500); assert.equal(t1.rules.lines.target, 26500); assert.equal(t1.rules.maxLoss, 1500);
  const ap = await audits('pte.rules.apply', A.fsId); assert.equal(ap.length, 1); assert.equal(ap[0].actor_id, staff.id);
  assert.deepEqual(ap[0].meta.changes.map((c) => c.n + ' ' + c.from + ' → ' + c.to), ['Daily Loss Limit $750.00 → $500.00', 'Profit Target $2,000.00 → $1,500.00']);
  assert.equal(ap[0].meta.reason, 'risk review case 12'); assert.equal(ap[0].meta.status, 'applied');
  const rules = await audits('trade.pte_rules', 'T' + A.taId); assert.ok(rules.some((x) => x.meta.type === 'RULES_APPLIED' && x.meta.requestId === 'fs-rules-' + p.edit), 'ingest audited the journal event');
  const bell = await db.all('SELECT title, body FROM notifications WHERE user_id=$1 AND title=$2', [uid, 'Rules updated on ' + A.fsId]);
  assert.equal(bell.length, 1); assert.match(bell[0].body, /Daily Loss Limit \$750\.00 → \$500\.00/); assert.doesNotMatch(bell[0].body, /risk review/, 'never the staff note');
  assert.match(bell[0].body, /This applies from now\. Reason: to stop abuse or a breach of the rules\./, 'when and the reason category');
  assert.equal((await edit(p.edit)).category, 'abuse'); assert.equal(ap[0].meta.category, 'abuse');
  // the view shows the new terms and our change
  const v = await RE.view(t1); assert.equal(v.rulesVersion, 2); assert.equal(v.terms.find((x) => x.k === 'dll').value, 500); assert.equal(v.recent[0].status, 'applied'); assert.equal(v.recent[0].by, `${staff.first} ${staff.last}`.trim());
});

test('next day: scheduled, then applied at the roll (automatic); a cancelled one never applies', async () => {
  const A = await makeAccount(3); const t0 = await ta(A);
  // opened with 5 minimum days (our record of the creation body), run with none by an earlier change: 4 is allowed, and stricter
  await db.q("INSERT INTO pte_provision(acct_id, ext_id, body, status) VALUES($1,$2,$3,'done')", [A.taId, A.ext, JSON.stringify({ accountId: A.ext, config: Object.assign({}, CFG, { minTradingDays: 5 }) })]);
  const p = await RE.preview(staff, t0, { op: 'change', category: 'error', set: { minDays: 4 }, reason: 'minimum days from tomorrow' });
  assert.equal(p.outcome, 'next_day', 'stricter: the next UTC day by default'); assert.equal(p.when, 'next_day');
  const r = await RE.apply(staff, t0, p.edit); assert.equal(r.status, 'scheduled'); assert.ok(r.effectiveAt);
  assert.equal(acct(A.ext).scheduled.requestId, 'fs-rules-' + p.edit); assert.equal(acct(A.ext).config.minTradingDays, undefined, 'not yet');
  const busy = await RE.preview(staff, t0, { op: 'change', category: 'abuse', when: 'now', set: { dll: 600 }, reason: 'second change while one is pending' });
  assert.equal(busy.outcome, 'rejected'); assert.equal(busy.code, 'RULES_PENDING'); assert.match(busy.text, /already scheduled/);
  await catchUp(A);
  const v = await RE.view(await ta(A)); assert.equal(v.scheduled.requestId, 'fs-rules-' + p.edit); assert.equal(v.scheduled.ours, true); assert.equal(v.scheduled.reason, 'minimum days from tomorrow');
  assert.equal(v.planMinDays, 5); assert.equal(v.scheduled.category, 'error');
  // the trader hears of it before it applies, with the day and the reason
  const sb = await db.all('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [uid, 'Rules change scheduled on ' + A.fsId]);
  assert.equal(sb.length, 1); assert.match(sb[0].body, /^From 00:00 UTC on [A-Z][a-z]{2} \d{1,2}, FundedSky is changing this account's rules: Minimum Trading Days 0 → 4\. Until then your current rules apply\. Reason: to fix a clear error in how the account was set up\.$/);
  fake.state.rollDay(acct(A.ext)); await catchUp(A);
  const row = await edit(p.edit); assert.equal(row.status, 'applied'); assert.equal(row.result.automatic, true); assert.equal(row.rules_version, 3);
  assert.equal((await ta(A)).rules.minDays, 4);
  const ab = await db.all('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [uid, 'Rules updated on ' + A.fsId]);
  assert.equal(ab.length, 1); assert.match(ab[0].body, /Minimum Trading Days 0 → 4\. This applies from 00:00 UTC today\. Reason: to fix a clear error/);
  // never above what the account was opened with
  await fails(RE.preview(staff, await ta(A), { op: 'change', category: 'error', set: { minDays: 6 }, reason: 'above the plan' }), /can only be lowered: this account was opened with 5/);
  // Apply recorded 'scheduled' itself (pte.rules.apply); the engine's own decision at the boundary is the one result row
  assert.equal((await audits('pte.rules.apply', A.fsId))[0].meta.status, 'scheduled');
  const res = await audits('pte.rules.result', A.fsId); assert.equal(res.length, 1, 'the automatic decision');
  assert.equal(res[0].meta.status, 'applied'); assert.equal(res[0].meta.automatic, true); assert.equal(res[0].meta.staff, staff.id); assert.equal(res[0].meta.reason, 'minimum days from tomorrow');
  // cancel
  const q = await RE.preview(staff, await ta(A), { op: 'change', category: 'abuse', when: 'next_day', set: { dll: 400 }, reason: 'schedule then cancel' }); await RE.apply(staff, await ta(A), q.edit); await catchUp(A);
  const c = await RE.preview(staff, await ta(A), { op: 'cancel', reason: 'owner changed their mind' });
  assert.equal(c.outcome, 'now'); assert.match(c.changes[0].from, /Daily Loss Limit \$750\.00 → \$400\.00/);
  const cr = await RE.apply(staff, await ta(A), c.edit); assert.equal(cr.status, 'applied');
  assert.equal((await edit(q.edit)).status, 'cancelled'); assert.equal(acct(A.ext).scheduled, null);
  await catchUp(A);
  fake.state.rollDay(acct(A.ext)); await catchUp(A);
  assert.equal(acct(A.ext).config.dailyLossRate, '0.03', 'the cancelled change never applied'); assert.equal((await edit(q.edit)).status, 'cancelled');
  assert.equal((await db.all('SELECT 1 FROM notifications WHERE user_id=$1 AND title=$2', [uid, 'Rules change cancelled on ' + A.fsId])).length, 1, 'the trader hears the scheduled change is off');
  const ca = await audits('pte.rules.apply', A.fsId); assert.ok(ca.some((x) => x.meta.op === 'cancel' && x.meta.reason === 'owner changed their mind'));
});

test('version conflict on Apply: rejected with plain words, nothing changed; a fresh preview works', async () => {
  const A = await makeAccount(4); const t0 = await ta(A);
  const p = await RE.preview(staff, t0, { op: 'change', category: 'abuse', when: 'now', set: { dll: 500 }, reason: 'first person' });
  const p2 = await RE.preview(other, t0, { op: 'change', category: 'abuse', when: 'now', set: { dll: 600 }, reason: 'second person, same version' });
  assert.equal((await RE.apply(other, t0, p2.edit)).status, 'applied');
  const r = await RE.apply(staff, t0, p.edit);
  assert.equal(r.status, 'rejected'); assert.equal(r.code, 'RULES_VERSION_CONFLICT'); assert.match(r.text, /Preview it again/);
  assert.equal(acct(A.ext).config.dailyLossRate, '0.024', 'the second change stands'); assert.equal(acct(A.ext).rulesVersion, 2);
  const f = await audits('pte.rules.apply.failed', A.fsId); assert.equal(f.length, 1); assert.equal(f[0].meta.code, 'RULES_VERSION_CONFLICT'); assert.equal(f[0].actor_id, staff.id);
  await catchUp(A);
  const again = await RE.preview(staff, await ta(A), { op: 'change', category: 'abuse', when: 'now', set: { dll: 500 }, reason: 'first person again' });
  assert.equal(again.outcome, 'now'); assert.equal(again.rulesVersion, 2); assert.equal((await RE.apply(staff, await ta(A), again.edit)).status, 'applied');
});

test('pause / resume and a per-market halt; an uncertain Apply is repeated with the same requestId', async () => {
  const A = await makeAccount(5); const t0 = await ta(A);
  const p = await RE.preview(staff, t0, { op: 'pause', category: 'abuse', reason: 'pause during review' });
  assert.equal(p.action, 'PAUSE_TRADING', 'flat: the full pause'); assert.match(p.text, /no open positions/);
  // the answer is lost after the engine acted: uncertain; Apply again replays, the engine does it once
  await fetch(fake.url + '/_fake/next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 500, method: 'POST', path: '/rules', commit: true }) });
  const u = await RE.apply(staff, t0, p.edit); assert.equal(u.status, 'uncertain'); assert.match(u.text, /may or may not/);
  assert.equal(acct(A.ext).platformPaused, true, 'the engine did act');
  const again = await RE.apply(staff, t0, p.edit); assert.ok(['applied'].includes(again.status), 'replayed: ' + again.status);
  assert.equal(acct(A.ext).journal.filter((e) => e.type === 'RULES_APPLIED' && e.data.requestId === 'fs-rules-' + p.edit).length, 1, 'once');
  await catchUp(A);
  await assert.rejects(plat('POST', '/v1/accounts/' + A.ext + '/orders', { clientOrderId: TAG + 'p1', instrumentId: 'ETHUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.01' }), (e) => e.code === 'TRADING_PAUSED');
  const bell = await db.one('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [uid, 'Trading paused on ' + A.fsId]); assert.ok(bell);
  assert.match(bell.body, /It had no open positions\. Until it reopens you cannot place orders or change leverage, and waiting orders were cancelled\. Reason: to stop abuse or a breach of the rules\./);
  assert.doesNotMatch(bell.body, /during review/);
  await fails(RE.preview(staff, await ta(A), { op: 'pause', category: 'abuse', reason: 'pause twice' }), /already paused/, 409);
  const rs = await RE.preview(staff, await ta(A), { op: 'resume', reason: 'review done' }); assert.equal((await RE.apply(staff, await ta(A), rs.edit)).status, 'applied');
  assert.equal(acct(A.ext).platformPaused, false);
  // halt BTC only: BTC refused (TRADING_HALTED), ETH trades
  await fails(RE.preview(staff, await ta(A), { op: 'halt', market: 'BTCUSDT-PERP', reason: 'no category' }), /Pick the reason/);
  await fails(RE.preview(staff, await ta(A), { op: 'halt', category: 'abuse', when: 'next_day', market: 'BTCUSDT-PERP', reason: 'halt tomorrow' }), /applies now only/);
  const h = await RE.preview(staff, await ta(A), { op: 'halt', category: 'abuse', market: 'BTCUSDT-PERP', reason: 'BTC feed review' });
  assert.deepEqual(h.changes.map((c) => c.to), ['Halted']);
  assert.equal((await RE.apply(staff, await ta(A), h.edit)).status, 'applied');
  await assert.rejects(plat('POST', '/v1/accounts/' + A.ext + '/orders', { clientOrderId: TAG + 'h1', instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.01' }), (e) => e.code === 'TRADING_HALTED');
  const eth = await plat('POST', '/v1/accounts/' + A.ext + '/orders', { clientOrderId: TAG + 'h2', instrumentId: 'ETHUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.01' }); assert.ok(eth.status < 300);
  const terms = (await plat('GET', '/v1/accounts/' + A.ext + '/trading-terms')).data.terms; assert.equal(terms.find((x) => x.instrumentId === 'BTCUSDT-PERP').accountHalted, true);
  await catchUp(A);
  const v = await RE.view(await ta(A)); assert.deepEqual(v.halted.map((x) => x.id), ['BTCUSDT-PERP']);
  await fails(RE.preview(staff, await ta(A), { op: 'halt', category: 'abuse', market: 'BTCUSDT-PERP', reason: 'halt twice' }), /already halted/);
  const hb = await db.all('SELECT title, body FROM notifications WHERE user_id=$1 AND title LIKE $2', [uid, '% halted on ' + A.fsId]);
  assert.equal(hb.length, 1); assert.match(hb[0].title, /^BTC.* halted on /); assert.match(hb[0].body, /You cannot place orders in it until it reopens\. You held no position in it.*Reason: to stop abuse/);
  const un = await RE.preview(staff, await ta(A), { op: 'unhalt', market: 'BTCUSDT-PERP', reason: 'BTC back' }); assert.equal(un.outcome, 'now', 'with an open ETH position');
  assert.equal((await RE.apply(staff, await ta(A), un.edit)).status, 'applied');
  assert.equal(acct(A.ext).config.orderPolicy, undefined, 'the halt entry is gone again, the rest unchanged');
  await catchUp(A);
  const res = await audits('pte.rules.apply', A.fsId); assert.deepEqual(res.map((x) => x.meta.op), ['pause', 'pause', 'resume', 'halt', 'unhalt']);
  assert.equal(res[0].meta.uncertain, true); assert.equal(res[1].meta.retry, true);
});

test('a preview older than 15 minutes is not applied', async () => {
  const A = await makeAccount(6); const t0 = await ta(A);
  const p = await RE.preview(staff, t0, { op: 'change', category: 'abuse', when: 'now', set: { dll: 500 }, reason: 'stale preview' });
  await db.q("UPDATE pte_rule_edits SET created_at=now() - interval '16 minutes' WHERE id=$1", [p.edit]);
  await fails(RE.apply(staff, t0, p.edit), /more than 15 minutes/, 409);
  assert.equal((await edit(p.edit)).status, 'expired'); assert.equal(acct(A.ext).rulesVersion, 1);
});

test('pause with an open position is Close Only: closing works, SL/TP stay, opening orders go; resume lifts only ours', async () => {
  const A = await makeAccount(7);
  const X = acct(A.ext); const px = fake.state.mark('BTCUSDT-PERP');
  fake.state.placeOrder(X, { clientOrderId: TAG + 'c1', instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.02' });
  await new Promise((r) => setTimeout(r, 50));
  fake.state.placeOrder(X, { clientOrderId: TAG + 'c2', instrumentId: 'BTCUSDT-PERP', side: 'SELL', type: 'STOP_MARKET', stopPrice: String(Math.round(px * 0.8)), qty: '0.02', reduceOnly: true });
  fake.state.placeOrder(X, { clientOrderId: TAG + 'c3', instrumentId: 'ETHUSDT-PERP', side: 'BUY', type: 'LIMIT', limitPrice: String(Math.round(fake.state.mark('ETHUSDT-PERP') * 0.5)), qty: '0.01' });
  await catchUp(A);
  const t0 = await ta(A);
  await fails(RE.preview(staff, t0, { op: 'pause', reason: 'no category given' }), /Pick the reason/);
  const p = await RE.preview(staff, t0, { op: 'pause', category: 'abuse', reason: 'close only during review 7' });
  assert.equal(p.mode, 'CLOSE_ONLY'); assert.equal(p.action, 'TRADING_MODE'); assert.match(p.text, /holds 1 open position, so this pause is Close Only/);
  assert.deepEqual(p.changes.map((c) => c.to), ['Close Only by FundedSky']);
  const r = await RE.apply(staff, t0, p.edit); assert.equal(r.status, 'applied', r.text); assert.match(r.text, /1 waiting order that would open or add was cancelled/);
  assert.ok(!X.platformPaused, 'never the full pause with a position'); assert.equal(fake.state.modes(X).platform, 'CLOSE_ONLY');
  const left = fake.state.openOrders(X).map((o) => o.clientOrderId);
  assert.ok(left.includes(TAG + 'c2'), 'the stop loss stays'); assert.ok(!left.includes(TAG + 'c3'), 'the opening limit is cancelled');
  // opening refused, closing works
  await assert.rejects(plat('POST', '/v1/accounts/' + A.ext + '/orders', { clientOrderId: TAG + 'c4', instrumentId: 'ETHUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.01' }), (e) => e.code === 'CLOSE_ONLY_MODE');
  const half = await plat('POST', '/v1/accounts/' + A.ext + '/orders', { clientOrderId: TAG + 'c5', instrumentId: 'BTCUSDT-PERP', side: 'SELL', type: 'MARKET', qty: '0.01', reduceOnly: true });
  assert.ok(half.status < 300, 'a reduce-only close is accepted');
  await new Promise((rr) => setTimeout(rr, 50));
  await catchUp(A);
  // our mirror and the trader: paused with the reason category, closing allowed (the bridge's 'paused' words)
  const t1 = await ta(A); assert.equal(t1.status, 'paused'); assert.equal(t1.closed_reason, 'Paused by FundedSky (reason: to stop abuse or a breach of the rules)');
  assert.match(require(path.join(ROOT, 'server', 'trade', 'api')).reasonOf(t1), /You can close positions/);
  const tr = await audits('pte.account.trading', A.fsId); assert.equal(tr.length, 1); assert.equal(tr[0].meta.via, 'rules'); assert.equal(tr[0].meta.category, 'abuse'); assert.equal(tr[0].meta.reason, 'close only during review 7');
  const ap = await audits('pte.rules.apply', A.fsId); assert.equal(ap[0].meta.mode, 'CLOSE_ONLY'); assert.equal(ap[0].meta.cancelled, 1);
  // the view offers Resume for our Close Only; a second pause is refused
  const v = await RE.view(t1); assert.equal(v.pause, 'close_only'); assert.equal(v.mode, 'CLOSE_ONLY');
  await fails(RE.preview(staff, t1, { op: 'pause', category: 'abuse', reason: 'pause twice' }), /already Close Only by FundedSky/, 409);
  // a halt of the held market is refused; the one it does not hold is fine
  await fails(RE.preview(staff, t1, { op: 'halt', category: 'abuse', market: 'BTCUSDT-PERP', reason: 'halt held market' }), /holds a position in/, 409);
  // resume: refused while a payout holds Close Only, then OPEN
  await db.q("UPDATE trade_accounts SET pay_lock='PQA7' WHERE id=$1", [A.taId]);
  await fails(RE.preview(staff, await ta(A), { op: 'resume', reason: 'payout open' }), /stays Close Only until the payout/, 409);
  await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [A.taId]);
  const rs = await RE.preview(staff, await ta(A), { op: 'resume', reason: 'review finished 7' }); assert.equal(rs.mode, 'OPEN');
  assert.equal((await RE.apply(staff, await ta(A), rs.edit)).status, 'applied'); assert.equal(fake.state.modes(X).platform, 'OPEN');
  await catchUp(A); assert.equal((await ta(A)).status, 'active');
  // a Close Only set elsewhere (Account Controls) is not ours to lift or to stack
  await plat('PUT', '/v1/accounts/' + A.ext + '/trading', { mode: 'CLOSE_ONLY', reason: 'FundedSky staff action (staff:1)' });
  await db.q("INSERT INTO audit(actor_id, action, target, meta) VALUES($1, 'pte.account.trading', $2, $3)", [other.id, A.fsId, JSON.stringify({ mode: 'CLOSE_ONLY', reason: 'controls', public: 'Paused by FundedSky' })]);
  await fails(RE.preview(staff, await ta(A), { op: 'resume', reason: 'not ours' }), /not paused by this tool/, 409);
  await fails(RE.preview(staff, await ta(A), { op: 'pause', category: 'abuse', reason: 'stack' }), /already Close Only \(set in Account Controls/, 409);
  await plat('PUT', '/v1/accounts/' + A.ext + '/trading', { mode: 'OPEN', reason: 'qa' });
});

test('a position opened between preview and Apply stops a full pause or a halt from being sent', async () => {
  const A = await makeAccount(8); const t0 = await ta(A);
  const p = await RE.preview(staff, t0, { op: 'pause', category: 'error', reason: 'flat when previewed' }); assert.equal(p.action, 'PAUSE_TRADING');
  const h = await RE.preview(staff, t0, { op: 'halt', category: 'error', market: 'SOLUSDT-PERP', reason: 'halt SOL, flat when previewed' }); assert.equal(h.outcome, 'now');
  fake.state.placeOrder(acct(A.ext), { clientOrderId: TAG + 'd1', instrumentId: 'SOLUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '1' });
  await new Promise((r) => setTimeout(r, 50));
  const v0 = acct(A.ext).rulesVersion;
  await fails(RE.apply(staff, t0, p.edit), /opened a position since the preview.*Close Only/, 409);
  await fails(RE.apply(staff, t0, h.edit), /opened a position in .* since the preview/, 409);
  assert.equal(acct(A.ext).platformPaused, false); assert.equal(acct(A.ext).rulesVersion, v0, 'nothing sent');
  assert.equal((await edit(p.edit)).status, 'expired'); assert.equal((await edit(h.edit)).status, 'expired');
  const f = await audits('pte.rules.apply.failed', A.fsId); assert.deepEqual(f.map((x) => x.meta.code), ['POSITION_OPENED', 'POSITION_OPENED']);
  fake.state.flatten(acct(A.ext), 'test'); await catchUp(A);
});

test('stricter changes wait for the next UTC day unless legal or abuse; looser apply now; a ground is required', async () => {
  const A = await makeAccount(9); const t0 = await ta(A);
  await fails(RE.preview(staff, t0, { op: 'change', set: { dll: 500 }, reason: 'no category' }), /Pick the reason: Legal or Regulatory Requirement, Fix a Clear Error, Abuse or Rule Breach/);
  await fails(RE.preview(staff, t0, { op: 'change', category: 'kindness', set: { dll: 500 }, reason: 'not a ground' }), /Pick the reason/);
  const auto = await RE.preview(staff, t0, { op: 'change', category: 'error', set: { maxLoss: 1200 }, reason: 'tighter max loss' });
  assert.equal(auto.outcome, 'next_day'); assert.equal(auto.when, 'next_day'); assert.deepEqual(auto.stricter, ['maxLoss']);
  await fails(RE.preview(staff, t0, { op: 'change', category: 'error', when: 'now', set: { maxLoss: 1200 }, reason: 'tighter now for an error' }), /stricter, so it applies from the next UTC day.*Legal or Regulatory Requirement or Abuse or Rule Breach/);
  for (const k of ['legal', 'abuse']) assert.equal((await RE.preview(staff, t0, { op: 'change', category: k, when: 'now', set: { maxLoss: 1200 }, reason: 'tighter now ' + k })).outcome, 'now');
  const target = await RE.preview(staff, t0, { op: 'change', category: 'error', set: { target: 2500 }, reason: 'higher target' }); assert.equal(target.outcome, 'next_day');
  const newDll = await RE.preview(staff, t0, { op: 'change', category: 'error', set: { dll: 0 }, reason: 'no daily limit' }); assert.equal(newDll.outcome, 'now', 'removing a limit is looser');
  const loose = await RE.preview(staff, t0, { op: 'change', category: 'error', set: { maxLoss: 2000, target: 1500 }, reason: 'easier rules' }); assert.equal(loose.outcome, 'now'); assert.deepEqual(loose.stricter, []);
  const mixed = await RE.preview(staff, t0, { op: 'change', category: 'error', set: { maxLoss: 2000, dll: 600 }, reason: 'one each way' }); assert.equal(mixed.outcome, 'next_day', 'any stricter part waits');
  // no provision row: opened with no minimum days, so none can be added
  await fails(RE.preview(staff, t0, { op: 'change', category: 'error', set: { minDays: 1 }, reason: 'add days' }), /opened with no minimum trading days/);
  const pv = await audits('pte.rules.preview', A.fsId); assert.ok(pv.every((x) => x.meta.category === 'error' || x.meta.category === 'legal' || x.meta.category === 'abuse'));
  // a looser change applied now: the trader's bell says now and names the ground, never the note
  assert.equal((await RE.apply(staff, t0, loose.edit)).status, 'applied'); await catchUp(A);
  const b = await db.one('SELECT body FROM notifications WHERE user_id=$1 AND title=$2', [uid, 'Rules updated on ' + A.fsId]);
  assert.match(b.body, /Max Loss \$1,500\.00 → \$2,000\.00, Profit Target \$2,000\.00 → \$1,500\.00\. This applies from now\. Reason: to fix a clear error in how the account was set up\./); assert.doesNotMatch(b.body, /easier rules/);
});
