#!/usr/bin/env node
// Tests for the Copy Trading Back Office routes (server/trade/copyadmin.js, mounted by adminapi.js): who may read and act, that a
// trader gets 401 / 403, that every staff change is audited with its actor and private reason, that the trader only ever sees the
// neutral sentence, and the list's counts, skip rate, p95 latency and filters. Runs in this process behind the real staff gate
// (auth.needStaff) against the lane database; everything it makes is removed.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/copy_admin.test.js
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
const CG = require('../../server/trade/copygroups');

const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out || { ok: true }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
const U = {}; const T = {}; let server; let PORT; let G; let G2; const skip = () => !DB_OK;

function call(method, path, who, body) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json' }; if (who) headers['X-QA-User'] = who;
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: '/api/admin/trade/copy' + path, headers }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); }); });
    r.on('error', reject); r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
async function acct(who, name, kind, start) {
  const fs = 'QA-CPA-' + crypto.randomBytes(5).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',$3,$4,'active',$5,$5,$5,$5)", [fs, U[who].id, start, kind === 'funded' ? 'funded' : 'evaluation', start]);
  const r = await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance) VALUES($1,$2,$3,'active',$4,$5) RETURNING id", [U[who].id, kind, fs, start, start]);
  T[name] = { id: +r.id, fs };
}
const audits = (group, action) => db.all('SELECT actor_id, action, meta FROM audit WHERE target=$1 AND action=$2 ORDER BY id', ['CG' + group, action]);

test.before(async () => {
  if (!DB_OK) return;
  await require('../../server/migrate').copySchema();
  for (const role of ['admin', 'risk', 'finance', 'support', 'trader', 'owner']) {
    const tag = crypto.randomBytes(5).toString('hex');
    const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role) VALUES($1,$2,'x','QA',$3,$4) RETURNING id, role, first, last, email", ['QA-CPA-' + tag, `qa-cpa-${tag}@example.test`, role, role === 'owner' ? 'trader' : role]);
    U[role] = Object.assign(u, { status: 'active', mfa_on: true, sess_mfa: true });
  }
  await acct('owner', 'lead', 'eval', 50000); await acct('owner', 'f1', 'eval', 100000); await acct('owner', 'f2', 'funded', 25000);
  await acct('owner', 'lead2', 'eval', 50000); await acct('owner', 'g1', 'eval', 50000);
  G = (await CG.create(U.owner.id, { leader: T.lead.id, followers: [T.f1.id, T.f2.id], consent: true })).id;
  G2 = (await CG.create(U.owner.id, { leader: T.lead2.id, followers: [T.g1.id], consent: true })).id;
  const a = await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,market,payload,state) VALUES($1,$2,'order','BTC-PERP','{\"side\":\"buy\",\"sz\":0.1}','done') RETURNING id", [G, T.lead.id]);
  await db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status,latency_ms) VALUES($1,$2,$3,'done',100)", [a.id, G, T.f1.id]);
  await db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status,reason,latency_ms) VALUES($1,$2,$3,'skipped','Not enough margin.',300)", [a.id, G, T.f2.id]);
  const app = express(); app.use(express.json());
  app.use((req, res, next) => { req.user = U[req.headers['x-qa-user']] || null; next(); });
  A.mount(app, { h, db, feed: () => null, engine: () => null });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); PORT = server.address().port;
});
test.after(async () => {
  if (server) server.close();
  if (DB_OK && SW_SAVED) { if (SW_WAS) await db.q("UPDATE kv SET v=$1 WHERE k='trade.copy'", [JSON.stringify(SW_WAS.v)]); else await db.q("DELETE FROM kv WHERE k='trade.copy'"); require('../../server/trade/copyswitch').clear(); }
  if (DB_OK && Object.keys(U).length) {
    const ids = Object.values(U).map((u) => u.id);
    await db.q('DELETE FROM audit WHERE actor_id = ANY($1::int[]) OR target = ANY($2::text[])', [ids, [G, G2].map((x) => 'CG' + x).concat(Object.values(T).map((x) => 'T' + x.id))]);
    await db.q('DELETE FROM accounts WHERE user_id = ANY($1::int[])', [ids]);
    await db.q('DELETE FROM users WHERE id = ANY($1::int[])', [ids]);
  }
  await db.end().catch(() => {});
});

// the Copy Trading launch switch (GET/POST /api/admin/trade/copy-switch, kv trade.copy): put back as it was at the end
let SW_WAS = null; let SW_SAVED = false;
test('launch switch: every board reader sees the mode, only admins change it (reason + confirm), audited once per change', { skip: skip() }, async () => {
  SW_WAS = await db.one("SELECT v FROM kv WHERE k='trade.copy'"); SW_SAVED = true;
  await db.q("DELETE FROM kv WHERE k='trade.copy'"); const SW = require('../../server/trade/copyswitch'); SW.clear();
  let r = await call('GET', '-switch', 'risk'); assert.equal(r.status, 200); assert.equal(r.json.mode, 'off', 'no row: off'); assert.deepEqual(r.json.modes, ['off', 'staff', 'all']); assert.ok(r.json.live >= 2, 'live groups counted');
  for (const who of ['admin', 'finance']) assert.equal((await call('GET', '-switch', who)).status, 200, who);
  assert.equal((await call('GET', '-switch', 'support')).status, 403, 'the board is not Support\'s'); assert.equal((await call('GET', '-switch', null)).status, 401);
  assert.equal((await call('GET', '-switch', 'trader')).status, 403);
  const body = { mode: 'staff', reason: 'Owner tries it on live', confirm: true };
  for (const who of ['risk', 'finance', 'support', 'trader']) { r = await call('POST', '-switch', who, body); assert.ok([401, 403].includes(r.status), who); }
  assert.equal((await call('POST', '-switch', 'admin', { mode: 'staff', reason: 'Owner tries it' })).status, 400, 'confirm needed');
  assert.match((await call('POST', '-switch', 'admin', { mode: 'staff', confirm: true })).json.error, /reason/);
  assert.equal((await call('POST', '-switch', 'admin', { mode: 'on', reason: 'xxx', confirm: true })).status, 400, 'unknown mode');
  assert.equal(await db.one("SELECT v FROM kv WHERE k='trade.copy' AND v ? 'mode'"), null, 'nothing saved by a refused change');
  const since = (await db.one('SELECT COALESCE(max(id),0) AS n FROM audit')).n;
  r = await call('POST', '-switch', 'admin', body); assert.equal(r.status, 200); assert.equal(r.json.changed, true); assert.equal(r.json.mode, 'staff'); assert.equal(r.json.by, U.admin.id); assert.ok(r.json.at);
  assert.equal((await SW.read(db)).mode, 'staff', 'the switch reads the new mode at once in this process');
  r = await call('POST', '-switch', 'admin', body); assert.equal(r.json.changed, false, 'the same mode again');
  r = await call('POST', '-switch', 'admin', { mode: 'off', reason: 'Lawyer not done yet', confirm: true }); assert.equal(r.json.mode, 'off');
  const A2 = await db.all("SELECT actor_id, target, meta FROM audit WHERE action='trade.copy.mode' AND id > $1 ORDER BY id", [since]);
  assert.equal(A2.length, 2, 'one row per change, none for the same mode');
  assert.deepEqual(A2.map((x) => [x.actor_id, x.target, x.meta.from, x.meta.to, x.meta.reason]), [[U.admin.id, 'trade.copy', 'off', 'staff', 'Owner tries it on live'], [U.admin.id, 'trade.copy', 'staff', 'off', 'Lawyer not done yet']]);
  assert.ok(A2[0].meta.liveGroups >= 2, 'the live groups at the time');
  // the switch's own reads
  assert.equal(SW.byMode('staff', { id: 1, role: 'risk', status: 'active' }), true); assert.equal(SW.byMode('staff', { id: 1, role: 'admin', status: 'suspended' }), false);
  assert.equal(SW.byMode('staff', { id: 1, role: 'trader', status: 'active' }), false); assert.equal(SW.byMode('all', null), true); assert.equal(SW.byMode('off', { id: 1, role: 'admin', status: 'active' }), false);
  assert.deepEqual(SW.norm({ mode: 'everyone' }), { mode: 'off' }, 'an unknown stored mode is off');
  assert.equal(await SW.allowedFor(U.owner.id, db), false); SW.clear(); await db.q("UPDATE kv SET v='{\"mode\":\"staff\"}' WHERE k='trade.copy'"); SW.clear();
  assert.equal(await SW.allowedFor(U.owner.id, db), false, 'staff only: the trader owner is left out'); assert.equal(await SW.allowedFor(U.risk.id, db), true);
  await db.q("DELETE FROM audit WHERE action='trade.copy.mode' AND id > $1", [since]);
});

const paths = () => ['', '/account?acct=' + T.lead.id, '/' + G];
test('reads: all four staff roles; signed out 401; a trader 403 (also the group\'s owner)', { skip: skip() }, async () => {
  for (const p of paths()) {
    for (const w of ['admin', 'risk', 'finance', 'support']) assert.equal((await call('GET', p, w)).status, 200, w + ' ' + p);
    assert.equal((await call('GET', p)).status, 401, p);
    for (const w of ['trader', 'owner']) assert.equal((await call('GET', p, w)).status, 403, w + ' ' + p);
  }
  assert.equal((await call('GET', '', 'support')).json.can.write, false);
  assert.equal((await call('GET', '', 'risk')).json.can.write, true);
  assert.equal((await call('GET', '/999999999', 'admin')).status, 404);
  assert.equal((await call('GET', '/abc', 'admin')).status, 404);
});

test('list: stats, filters and search', { skip: skip() }, async () => {
  const mine = async (q) => (await call('GET', '?q=' + encodeURIComponent(U.owner.email) + q, 'admin')).json;
  const L = await mine(''); assert.equal(L.total, 2); assert.equal(L.stats.tried, 2); assert.equal(L.stats.skipped, 1); assert.equal(L.stats.skipRate, 0.5); assert.equal(L.stats.p95, 290); assert.equal(L.stats.failed, 0);
  const g = L.rows.find((r) => r.id === G); assert.equal(g.followers, 2); assert.equal(g.followersOn, 2); assert.equal(g.engine, 'fs'); assert.equal(g.stats.skipRate, 0.5);
  assert.equal((await mine('&engine=pte')).total, 0); assert.equal((await mine('&status=ended')).total, 0); assert.equal((await mine('&status=active&engine=fs')).total, 2);
  for (const q of ['CG' + G, 'T' + T.f1.id, T.f2.fs]) assert.deepEqual((await call('GET', '?q=' + q, 'risk')).json.rows.map((r) => r.id), [G], q);
});

test('labels: section 8 names from a code or a sentence, Skipped when unknown', () => {
  const L = require('../../server/trade/copyadmin').labelOf;
  for (const [r, want] of [['Not enough margin for 0.25 BTC.', 'Not Enough Margin'], ['too_small', 'Too Small'], ['Below minimum size', 'Too Small'], ['open_interest', 'Open Interest Limit'],
    ['position_cap', 'Position Limit'], ['Blocked by your risk settings on this account.', 'Your Risk Settings'], ['not_offered', 'Market Not Offered'], ['close_only', 'Close Only'], ['halted', 'Market Paused'],
    ['payout', 'Payout Requested'], ['not_active', "Account Can't Trade"], ['rule_limit', 'Rule Limit'], ['something new', 'Skipped'], [null, 'Skipped']]) assert.equal(L('skipped', r), want, String(r));
  assert.equal(L('done', null, '0.5'), 'Filled'); assert.equal(L('done', null, null), 'Copied'); assert.equal(L('partial', null, 1), 'Partly Filled'); assert.equal(L('partial', 'Only the closing part was copied', 1), 'Close Only Copied');
  for (const [code, want] of [['late', 'Not Copied In Time'], ['paused', 'Copying Paused'], ['liquidity', 'Not Enough Liquidity'], ['copy_off', 'Copying Unavailable'], ['margin', 'Not Enough Margin'], ['inactive', "Account Can't Trade"], ['skipped', 'Skipped'], ['toString', 'Skipped']]) assert.equal(L('skipped', null, null, code), want, code);
  assert.equal(L('skipped', 'Not enough margin for 1 BTC.', null, 'new_code'), 'Not Enough Margin', 'an unknown code falls back to the sentence');
  assert.equal(L('partial', 'x', 1, 'close_part'), 'Close Only Copied');
  assert.equal(L('noop'), 'Nothing To Copy'); assert.equal(L('failed', 'x'), 'Failed'); assert.equal(L('resting'), 'Waiting');
});

test('account card: leader sees every follower result, a follower only its own', { skip: skip() }, async () => {
  const L = (await call('GET', '/account?fs=' + T.lead.fs, 'support')).json;
  assert.equal(L.member.role, 'leader'); assert.equal(L.group.id, G); assert.equal(L.members.length, 3); assert.equal(L.recent.length, 2); assert.equal(L.can.board, false);
  const F = (await call('GET', '/account?fs=' + T.f2.fs, 'risk')).json;
  assert.equal(F.member.role, 'follower'); assert.equal(F.member.scale, 0.5); assert.equal(F.recent.length, 1); assert.equal(F.recent[0].reason, 'Not enough margin.'); assert.equal(F.recent[0].label, 'Not Enough Margin');
  const c = (await call('GET', '/' + G, 'risk')).json.consents; assert.equal(c.length, 1); assert.equal(c[0].userId, U.owner.id); assert.equal(c[0].accounts.length, 3); assert.equal(c[0].terms, require('../../server/legaldocs').VERSION, 'the Terms version of the consent');
  assert.equal((await call('GET', '/account?fs=NOPE', 'admin')).json.acct, null);
});

test('writes: support, finance and traders cannot act; nothing changes and nothing is audited', { skip: skip() }, async () => {
  const off = { acct: T.f1.id, reason: 'qa test', confirm: true }; const end = { positions: 'keep', reason: 'qa test', confirm: true };
  for (const [w, status] of [['support', 403], ['finance', 403], ['trader', 403], ['owner', 403], [undefined, 401]]) {
    assert.equal((await call('POST', `/${G}/off`, w, off)).status, status, String(w));
    assert.equal((await call('POST', `/${G}/end`, w, end)).status, status, String(w));
  }
  assert.equal((await db.one('SELECT status FROM copy_groups WHERE id=$1', [G])).status, 'active');
  assert.equal((await db.one('SELECT is_on FROM copy_members WHERE acct_id=$1 AND left_at IS NULL', [T.f1.id])).is_on, true);
  assert.equal((await db.all("SELECT 1 FROM audit WHERE target=$1 AND action LIKE 'trade.staff.%'", ['CG' + G])).length, 0);
});

test('switch a follower off: reason and confirm; audited with actor; the trader sees only the neutral sentence', { skip: skip() }, async () => {
  const offStops = async () => db.all("SELECT a.payload, a.state FROM copy_actions a WHERE a.group_id=$1 AND a.kind='stop' AND a.leader_cid LIKE 'off-%' ORDER BY a.id", [G]);
  assert.equal((await call('POST', `/${G}/off`, 'risk', { acct: T.f1.id, reason: 'qa test' })).status, 400, 'no confirm');
  assert.equal((await call('POST', `/${G}/off`, 'risk', { acct: T.f1.id, confirm: true, reason: '' })).status, 400, 'no reason');
  assert.equal((await call('POST', `/${G}/off`, 'risk', { acct: T.lead.id, confirm: true, reason: 'qa test' })).status, 409, 'the leader');
  assert.equal((await call('POST', `/${G}/off`, 'risk', { acct: T.g1.id, confirm: true, reason: 'qa test' })).status, 404, 'another group');
  const r = await call('POST', `/${G}/off`, 'risk', { acct: T.f1.id, confirm: true, reason: 'qa private note' });
  assert.equal(r.status, 200); assert.equal(r.json.changed, true);
  const s = await audits(G, 'trade.staff.copy_off'); assert.equal(s.length, 1); assert.equal(s[0].actor_id, U.risk.id); assert.equal(s[0].meta.reason, 'qa private note'); assert.equal(s[0].meta.acct, T.f1.id);
  const hook = await audits(G, 'trade.copy.off'); assert.equal(hook.length, 1); assert.equal(hook[0].actor_id, U.risk.id); assert.equal(hook[0].meta.by, 'staff');
  const trader = JSON.stringify([await CG.list(U.owner.id), await CG.activity(U.owner.id, String(G))]);
  assert.ok(trader.includes('Switched off by FundedSky Support.')); assert.ok(!trader.includes('qa private note'));
  assert.equal((await call('POST', `/${G}/off`, 'admin', { acct: T.f1.id, confirm: true, reason: 'again' })).json.changed, false);
  assert.equal((await audits(G, 'trade.staff.copy_off')).length, 1, 'no second row'); assert.equal((await offStops()).length, 1, 'no second stop job');
  // one bell to the trader with the neutral sentence (never the staff reason); offBy and staffLock in the trader's view
  const bells = async () => db.all("SELECT title, body FROM notifications WHERE user_id=$1 AND title='Account Stopped Copying' ORDER BY id", [U.owner.id]);
  for (let i = 0; i < 50 && !(await bells()).length; i++) await new Promise((x) => setTimeout(x, 20));
  const B = await bells(); assert.equal(B.length, 1); assert.ok(!B[0].body.includes('qa private'));
  assert.equal(B[0].body, `${T.f1.fs} no longer copies trades. Its positions and TP / SL stay. Copied pending orders are cancelled. Switched off by FundedSky Support. Contact Support for details.`);
  // the switch-off queued its stop job in the same transaction (the fan-out cancels the copied pending orders of this stay); once
  const os = await offStops(); assert.equal(os.length, 1); assert.equal(os[0].state, 'ready'); assert.deepEqual(os[0].payload.stop, { member: +(await db.one('SELECT id FROM copy_members WHERE acct_id=$1 AND left_at IS NULL', [T.f1.id])).id, acct: T.f1.id, close: false, off: true });
  let me = (await CG.list(U.owner.id)).groups.find((g) => g.id === G).followers.find((x) => x.acct === T.f1.id); assert.equal(me.offBy, 'staff'); assert.equal(me.staffLock, true);
  await assert.rejects(CG.setOn(U.owner.id, G, T.f1.id, true), (e) => e.status === 409 && e.message === 'FundedSky Support switched this account off. Contact Support for details.');
  // Switch Back On (admin / risk, reason, confirm): copies again, the lock is gone, audited
  for (const [w, st] of [['support', 403], ['finance', 403], ['owner', 403], [undefined, 401]]) assert.equal((await call('POST', `/${G}/on`, w, { acct: T.f1.id, confirm: true, reason: 'qa on' })).status, st, String(w));
  assert.equal((await call('POST', `/${G}/on`, 'risk', { acct: T.f1.id, confirm: true })).status, 400, 'no reason');
  const on = await call('POST', `/${G}/on`, 'risk', { acct: T.f1.id, confirm: true, reason: 'qa back on' }); assert.equal(on.status, 200); assert.equal(on.json.changed, true);
  me = (await CG.list(U.owner.id)).groups.find((g) => g.id === G).followers.find((x) => x.acct === T.f1.id); assert.equal(me.on, true); assert.equal(me.offBy, null); assert.equal(me.staffLock, false);
  const so = await audits(G, 'trade.staff.copy_on'); assert.equal(so.length, 1); assert.equal(so[0].actor_id, U.risk.id); assert.equal(so[0].meta.reason, 'qa back on');
  assert.equal((await call('POST', `/${G}/on`, 'admin', { acct: T.f1.id, confirm: true, reason: 'again' })).json.changed, false);
  // the trader is told it copies again (one bell, never the staff reason); what they were told is in the staff audit row
  const onBells = async () => db.all("SELECT body FROM notifications WHERE user_id=$1 AND title='Copying Switched Back On' ORDER BY id", [U.owner.id]);
  for (let i = 0; i < 50 && !(await onBells()).length; i++) await new Promise((x) => setTimeout(x, 20));
  await new Promise((x) => setTimeout(x, 50));
  const OB = await onBells(); assert.equal(OB.length, 1, 'one bell, none for the unchanged retry');
  assert.equal(OB[0].body, `${T.f1.fs} copies ${T.lead.fs}'s orders again, from the next one. Switched back on by FundedSky Support.`);
  assert.equal(so[0].meta.told, 'Switched back on by FundedSky Support.');
  // off again for the tests below
  assert.equal((await call('POST', `/${G}/off`, 'risk', { acct: T.f1.id, confirm: true, reason: 'qa private note 2' })).json.changed, true);
});

test('end group: positions choice required; audited; close is recorded for the fan-out; ended once', { skip: skip() }, async () => {
  assert.equal((await call('POST', `/${G}/end`, 'admin', { reason: 'qa test', confirm: true })).status, 400, 'no choice');
  assert.equal((await call('POST', `/${G}/end`, 'admin', { positions: 'close', reason: 'qa test' })).status, 400, 'no confirm');
  const r = await call('POST', `/${G}/end`, 'admin', { positions: 'close', reason: 'qa private end', confirm: true });
  assert.equal(r.status, 200);
  const g = await db.one('SELECT status, ended_reason FROM copy_groups WHERE id=$1', [G]); assert.equal(g.status, 'ended'); assert.equal(g.ended_reason, 'Stopped by FundedSky Support. Contact Support for details.');
  assert.equal((await db.one('SELECT count(*)::int n FROM copy_members WHERE group_id=$1 AND close_copied', [G])).n, 2);
  const s = await audits(G, 'trade.staff.copy_end'); assert.equal(s.length, 1); assert.equal(s[0].actor_id, U.admin.id); assert.equal(s[0].meta.reason, 'qa private end'); assert.equal(s[0].meta.positions, 'close');
  assert.equal((await audits(G, 'trade.copy.end'))[0].actor_id, U.admin.id);
  assert.ok(!JSON.stringify([await CG.list(U.owner.id, { ended: true }), await CG.activity(U.owner.id, String(G))]).includes('qa private end'));
  assert.equal((await call('POST', `/${G}/end`, 'risk', { positions: 'keep', reason: 'qa test', confirm: true })).status, 409);
  assert.equal((await audits(G, 'trade.staff.copy_end')).length, 1);
  // the trader's bell; endedBy staff; every account of the group keeps the staff lock until staff clear it (Clear Staff Lock)
  const eb = async () => db.all("SELECT body FROM notifications WHERE user_id=$1 AND title='Copy Trading Stopped'", [U.owner.id]);
  for (let i = 0; i < 50 && !(await eb()).length; i++) await new Promise((x) => setTimeout(x, 20));
  const EB = await eb(); assert.equal(EB.length, 1); assert.ok(!EB[0].body.includes('qa private'));
  assert.equal(EB[0].body, `FundedSky Support stopped copying from ${T.lead.fs}. Copied positions are being closed at market; check each follower. Copied pending orders are cancelled. Contact Support for details.`);
  const ended = (await CG.list(U.owner.id, { ended: true })).ended.find((x) => x.id === G); assert.equal(ended.endedBy, 'staff'); assert.equal(ended.endedReason, 'Stopped by FundedSky Support. Contact Support for details.');
  // the staff lock names the account it is on (several may be picked) and never says "switch it back on"
  await assert.rejects(CG.create(U.owner.id, { leader: T.lead.id, followers: [T.f2.id], consent: true }), (e) => e.status === 409 && e.message === `${T.lead.fs} can't join Copy Trading: FundedSky Support stopped copying on this account. Contact Support for details.`);
  await assert.rejects(CG.create(U.owner.id, { leader: T.g1.id, followers: [T.f2.id], consent: true }), (e) => e.status === 409 && e.message.startsWith(`${T.f2.fs} can't join Copy Trading:`));
  let dv = (await call('GET', '/' + G, 'admin')).json; assert.ok(dv.members.every((m) => m.staffLock), 'every account locked'); assert.equal(dv.group.endedBy, 'staff');
  assert.equal((await call('POST', `/${G}/clear`, 'support', { acct: T.lead.id, confirm: true, reason: 'qa clear' })).status, 403);
  for (const x of [T.lead, T.f2]) { const c = await call('POST', `/${G}/clear`, 'risk', { acct: x.id, confirm: true, reason: 'qa clear' }); assert.equal(c.status, 200); assert.equal(c.json.changed, true); }
  assert.equal((await call('POST', `/${G}/clear`, 'risk', { acct: T.lead.id, confirm: true, reason: 'qa clear' })).json.changed, false, 'once');
  assert.equal((await audits(G, 'trade.staff.copy_clear')).length, 2);
  // the trader hears of it (one short bell per account cleared; none for the repeat)
  const ub = async () => db.all("SELECT body FROM notifications WHERE user_id=$1 AND title='Copying Unlocked' ORDER BY id", [U.owner.id]);
  for (let i = 0; i < 50 && (await ub()).length < 2; i++) await new Promise((x) => setTimeout(x, 20));
  assert.deepEqual((await ub()).map((x) => x.body), [T.lead, T.f2].map((x) => `${x.fs} can join Copy Trading again. Unlocked by FundedSky Support.`));
  dv = (await call('GET', '/' + G, 'admin')).json; assert.equal(dv.members.find((m) => m.acct === T.lead.id).staffLock, false); assert.equal(dv.members.find((m) => m.acct === T.f1.id).staffLock, true);
  const d = (await call('GET', '/' + G, 'finance')).json; assert.equal(d.group.status, 'ended'); assert.equal(d.members.length, 3); assert.ok(d.audit.some((x) => x.action === 'trade.staff.copy_end')); assert.equal(d.actions.find((x) => x.kind === 'order').results.length, 2); assert.equal(d.actions.filter((x) => x.kind === 'stop' && x.stop && x.stop.off).length, 2, 'one stop job per staff switch-off'); assert.equal(d.can.write, false);
});
