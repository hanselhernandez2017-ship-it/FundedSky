#!/usr/bin/env node
// Risk scan and SkyX Copy Trading between a trader's own accounts (copy trading task 3; plan /tmp/team/copytrade/plan.md):
//   1. Hedge exemption (riskperps.crossDetect copyExempt): a hedge pair is not counted only when both accounts are one login's, in the
//      same copy group when the overlap began, one of the two positions was opened or closed by a copy order of that group, and the
//      overlap is 10 s or less. Manual opposite positions, other traders, stays outside the group, longer overlaps and competition
//      accounts are flagged as before. Same-direction copying inside a group raises nothing.
//   2. Copy detector between different traders: still fires; each position counts in one match at most (a 5-account group copying
//      one outsider trade is one match, not five; A-B and B-A are one pair).
//   3. Copied vs manual in the evidence (Copy Trading column), and riskscan.copyTags on the database: our engine through the fill's
//      order (follower order id or cid), the trading engine by account, market and the copy order's time.
//   4. The scan (dryRun) and the payout evidence on fresh rows: the exempt reverse raises nothing, a manual hedge in the same group does.
//
//   node --test tools/qa/risk_copy_exempt.test.js                                                     (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/risk_copy_exempt.test.js
//
// The database must be local (localhost, named fs or fs_<lane>); never production or Railway. Everything this makes is tagged
// RCX-<run> (example.invalid addresses) and removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
global.fetch = async (url) => { throw new Error('no network in this test: ' + url); };

const RP = require('../../server/riskperps');
const RS = require('../../server/riskscan');

// ---------- synthetic fills ----------
const T0 = Date.UTC(2026, 11, 28, 14, 0, 0) + 211;
let FID = 1;
const fill = (acct, market, sd, sz, at, o = {}) => ({ id: FID++, acct_id: acct, market, side: sd, sz, px: o.px || 3000, realized: o.realized || 0, kind: o.kind || 'trade', epoch: 1, created_at: new Date(at).toISOString(), copy: o.copy || undefined });
const ACCTS = (map) => Object.fromEntries(Object.entries(map).map(([id, v]) => [id, Object.assign({ fs: 'FS-' + id, start: 50000, rules: {} }, v)]));
const TH = { hedge: [60, 3], copy: [3, 10, 80], group: [3, 5, 3] };
const CP = (g, action) => ({ group: String(g), action: String(action || 1), leader: '1' });
// members: [[acct, group, joinedMs, leftMs|null]]
const MEM = (list) => ({ members: list.map(([acct, group, j, l]) => ({ acct: String(acct), group: String(group), joined: new Date(j).toISOString(), left: l == null ? null : new Date(l).toISOString() })) });
const run = (fills, accts, o = {}) => RP.crossDetect(Object.assign({ pos: RP.positions(fills), accts, th: TH, since: new Date(T0 - 3600e3), now: T0 + 30 * 3600e3 }, o));
const only = (hits, type) => hits.filter((x) => x.type === type);

// The leader (acct L) goes long; the follower (acct F) copies it `lag` ms later. After `rev` ms the leader reverses to short in one
// order; the copy reaches the follower `lag2` ms later (copy close of the long and copy open of the short in one flipping fill).
// Both flat 10 minutes later (the leader by hand, the follower by a copy close). Three times, an hour apart.
function reverses(L, F, o = {}) {
  const lag = o.lag == null ? 300 : o.lag, lag2 = o.lag2 == null ? 400 : o.lag2, rev = o.rev || 20000; const g = o.group || 9; const f = []; let act = 100;
  const tagF = o.manual ? () => undefined : () => CP(g, act++);
  for (let i = 0; i < 3; i++) { const t = T0 + i * 3600e3;
    f.push(fill(L, 'ETH-PERP', 'buy', 1, t), fill(F, 'ETH-PERP', 'buy', 2, t + lag, { copy: tagF() }));
    f.push(fill(L, 'ETH-PERP', 'sell', 2, t + rev, { realized: 5 }), fill(F, 'ETH-PERP', 'sell', 4, t + rev + lag2, { realized: 10, copy: tagF() }));
    f.push(fill(L, 'ETH-PERP', 'buy', 1, t + 600e3, { realized: -3 }), fill(F, 'ETH-PERP', 'buy', 2, t + 600e3 + lag, { realized: -6, copy: tagF() })); }
  return f;
}
const GROUP9 = (L, F, from, to) => MEM([[L, 9, from == null ? T0 - 7200e3 : from, to == null ? null : to], [F, 9, from == null ? T0 - 7200e3 : from, to == null ? null : to]]);

test('positions: the opening and closing fills\' copy orders are kept on the position, a flip carries both', () => {
  const f = [fill(1, 'BTC-PERP', 'buy', 1, T0, { copy: CP(4, 1) }), fill(1, 'BTC-PERP', 'sell', 2, T0 + 5000, { copy: CP(4, 2), realized: 1 }), fill(1, 'BTC-PERP', 'buy', 1, T0 + 9000, { realized: 1 })];
  const p = RP.positions(f); assert.equal(p.length, 2);
  assert.equal(p[0].copyOpen.action, '1'); assert.equal(p[0].copyClose.action, '2');
  assert.equal(p[1].copyOpen.action, '2'); assert.equal(p[1].copyClose, null, 'closed by hand');
  const m = RP.positions([fill(2, 'BTC-PERP', 'buy', 1, T0), fill(2, 'BTC-PERP', 'sell', 1, T0 + 1000, { realized: 1 })])[0];
  assert.equal(m.copyOpen, null); assert.equal(m.copyClose, null);
});

test('exempt: a leader\'s reverse reaching the follower in 0.4 s, same login, same group, copied: no hedge, 3 times', () => {
  const A = ACCTS({ 1: { uid: 7 }, 2: { uid: 7 } });
  assert.equal(only(run(reverses(1, 2), A, { copy: GROUP9(1, 2) }), 'hedge').length, 0);
  // without the group the same fills are a hedge (the exemption is what removed it)
  const h = only(run(reverses(1, 2), A), 'hedge'); assert.equal(h.length, 1); assert.equal(h[0].n, 3);
  // the copy reaching it in 9.9 s is still exempt; same-direction copying is not a flag of any kind
  assert.equal(only(run(reverses(1, 2, { lag2: 9900 }), A, { copy: GROUP9(1, 2) }), 'hedge').length, 0);
  assert.equal(run(reverses(1, 2), A, { copy: GROUP9(1, 2) }).length, 0, 'no copy, group or hedge alert for one trader\'s group');
});

test('flagged: overlap over 10 s, manual opposite positions, a different group, outside the group window', () => {
  const A = ACCTS({ 1: { uid: 7 }, 2: { uid: 7 } });
  // the copy came 15 s late: 15 s opposite is more than a copy delay
  let h = only(run(reverses(1, 2, { lag2: 15000 }), A, { copy: GROUP9(1, 2) }), 'hedge'); assert.equal(h.length, 1); assert.equal(h[0].n, 3);
  // the same timing with no copy order behind either position (the trader did it by hand on both accounts)
  h = only(run(reverses(1, 2, { manual: true }), A, { copy: GROUP9(1, 2) }), 'hedge'); assert.equal(h.length, 1, 'manual, even inside 10 s'); assert.equal(h[0].ev.rows[0][5], 'Manual');
  // a manual short on the follower held 10 minutes against the leader's long, both in the group
  const f = []; for (let i = 0; i < 3; i++) { const t = T0 + i * 3600e3; f.push(fill(1, 'ETH-PERP', 'buy', 1, t), fill(2, 'ETH-PERP', 'sell', 2, t + 5000), fill(1, 'ETH-PERP', 'sell', 1, t + 600e3, { realized: 1 }), fill(2, 'ETH-PERP', 'buy', 2, t + 600e3, { realized: -1 })); }
  h = only(run(f, A, { copy: GROUP9(1, 2) }), 'hedge'); assert.equal(h.length, 1); assert.equal(h[0].n, 3);
  // copy orders of group 9, but the accounts were in different groups (or one of them in none)
  h = only(run(reverses(1, 2), A, { copy: MEM([[1, 9, T0 - 7200e3, null], [2, 10, T0 - 7200e3, null]]) }), 'hedge'); assert.equal(h.length, 1, 'different groups');
  h = only(run(reverses(1, 2), A, { copy: MEM([[1, 9, T0 - 7200e3, null]]) }), 'hedge'); assert.equal(h.length, 1, 'follower never in the group');
  // the follower left the group an hour before the first trade, or joined after the last one
  h = only(run(reverses(1, 2), A, { copy: GROUP9(1, 2, T0 - 7200e3, T0 - 3600e3) }), 'hedge'); assert.equal(h.length, 1, 'left before');
  h = only(run(reverses(1, 2), A, { copy: GROUP9(1, 2, T0 + 5 * 3600e3, null) }), 'hedge'); assert.equal(h.length, 1, 'joined after');
  // in the group for the first two only: the third is counted, below the 3 the rule needs
  h = only(run(reverses(1, 2), A, { copy: GROUP9(1, 2, T0 - 7200e3, T0 + 1.5 * 3600e3), th: { hedge: [60, 1] } }), 'hedge'); assert.equal(h.length, 1); assert.equal(h[0].n, 1);
});

test('flagged: competition accounts, and linked accounts of different traders, are never exempt', () => {
  const C = ACCTS({ 1: { uid: 7 }, 2: { uid: 7, kind: 'comp' } }); assert.equal(only(run(reverses(1, 2), C, { copy: GROUP9(1, 2) }), 'hedge').length, 1, 'comp kind');
  const C2 = ACCTS({ 1: { uid: 7 }, 2: { uid: 7, comp: 'c-1' } }); assert.equal(only(run(reverses(1, 2), C2, { copy: GROUP9(1, 2) }), 'hedge').length, 1, 'FundedSky account in a competition');
  // two sign-ups linked by a device: copy tags and a (corrupt) shared group do not exempt them
  const D = ACCTS({ 1: { uid: 7 }, 2: { uid: 8 } }); const h = only(run(reverses(1, 2), D, { copy: GROUP9(1, 2), link: () => ['Same device'] }), 'hedge');
  assert.equal(h.length, 1); assert.equal(h[0].key, 'hedge:7-8'); assert.match(h[0].ev.rows[0][5], /by copy \(CG9\)/);
});

test('hedge: exempt pairs are left out of the count and named in the summary; the Copy Trading column says copied or manual', () => {
  const A = ACCTS({ 1: { uid: 7 }, 2: { uid: 7 }, 3: { uid: 7 } });
  // three exempt reverses between 1 and 2, and three manual hedges between 1 and 3 (account 3 is not in the group) later
  const f = reverses(1, 2); for (let i = 0; i < 3; i++) { const t = T0 + 10 * 3600e3 + i * 3600e3; f.push(fill(1, 'SOL-PERP', 'buy', 10, t, { px: 150 }), fill(3, 'SOL-PERP', 'sell', 10, t + 3000, { px: 150 }), fill(1, 'SOL-PERP', 'sell', 10, t + 900e3, { px: 150, realized: 1 }), fill(3, 'SOL-PERP', 'buy', 10, t + 900e3, { px: 150, realized: -1 })); }
  const h = only(run(f, A, { copy: GROUP9(1, 2) }), 'hedge'); assert.equal(h.length, 1); assert.equal(h[0].n, 3); assert.equal(h[0].exempt, 3);
  assert.match(h[0].sum, /Not counted: 3 brief overlaps from Copy Trading/); assert.deepEqual(h[0].accts.sort(), ['FS-1', 'FS-3']);
  assert.equal(h[0].ev.h[5], 'Copy Trading'); assert.ok(h[0].ev.rows.every((r) => r[5] === 'Manual'));
  // a copied position in a flagged pair is named: the 15 s late copy
  const late = only(run(reverses(1, 2, { lag2: 15000 }), ACCTS({ 1: { uid: 7 }, 2: { uid: 7 } }), { copy: GROUP9(1, 2) }), 'hedge')[0];
  assert.equal(late.ev.rows[0][5], 'FS-2 opened and closed by copy (CG9)'); assert.equal(late.exempt, 0);
});

test('copy between different traders: still fires; each position counts once (a 5-account group is one match per trade)', () => {
  // trader 20 (one account, 10) trades by hand; trader 21 copies it into a 5-account group (11 leads, 12-15 follow, copy tags)
  const A = ACCTS({ 10: { uid: 20 }, 11: { uid: 21 }, 12: { uid: 21 }, 13: { uid: 21 }, 14: { uid: 21 }, 15: { uid: 21 } });
  const mk = (times, outsiderFirst) => { const f = []; for (let i = 0; i < times; i++) { const t = T0 + i * 1800e3; const o = outsiderFirst(i) ? 0 : 1500;
    f.push(fill(10, 'BTC-PERP', 'buy', 0.1, t + o, { px: 90000 }), fill(10, 'BTC-PERP', 'sell', 0.1, t + 600e3, { px: 90100, realized: 10 }));
    [11, 12, 13, 14, 15].forEach((a, j) => { const at = t + 700 - o / 2 + j * 50; f.push(fill(a, 'BTC-PERP', 'buy', 0.1, at, { px: 90000, copy: a === 11 ? undefined : CP(5, i + 1) }), fill(a, 'BTC-PERP', 'sell', 0.1, t + 600e3 + 200, { px: 90100, realized: 10, copy: a === 11 ? undefined : CP(5, 100 + i) })); }); }
    return f; };
  const copy = MEM([11, 12, 13, 14, 15].map((a) => [a, 5, T0 - 7200e3, null]));
  // 10 trades, the outsider first on even ones and second on odd ones (A-B and B-A): 10 matches, not 50
  let h = only(run(mk(10, (i) => i % 2 === 0), A, { copy }), 'copy'); assert.equal(h.length, 1); assert.equal(h[0].key, 'copy:20-21'); assert.equal(h[0].n, 10);
  assert.equal(h[0].accts.length, 6, 'every account that matched is listed'); assert.equal(h[0].ev.h[5], 'Copy Trading');
  // 2 trades into the group were 10 pairs before (and held payouts); now 2 matches, below the rule
  assert.equal(only(run(mk(2, () => true), A, { copy }), 'copy').length, 0);
  h = only(run(mk(2, () => true), A, { copy, th: Object.assign({}, TH, { copy: [3, 1, 80] }) }), 'copy'); assert.equal(h[0].n, 2);
  // one account each, as before: every matching position is a match
  const B = ACCTS({ 10: { uid: 20 }, 11: { uid: 21 } }); const f = []; for (let i = 0; i < 10; i++) { const t = T0 + i * 1800e3; f.push(fill(10, 'ETH-PERP', 'buy', 1, t), fill(11, 'ETH-PERP', 'buy', 1, t + 1000), fill(10, 'ETH-PERP', 'sell', 1, t + 600e3, { realized: 1 }), fill(11, 'ETH-PERP', 'sell', 1, t + 600e3, { realized: 1 })); }
  h = only(run(f, B), 'copy'); assert.equal(h.length, 1); assert.equal(h[0].n, 10); assert.equal(h[0].ev.rows[0][5], 'Manual');
  // the group trading detector counts people: one trader's group with the outsider is two people, below its 3
  assert.equal(only(run(mk(10, () => true), A, { copy }), 'group').length, 0);
});

// ---------- database ----------
const DBT = { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' };
const db = require('../../server/db');
const RUN = crypto.randomBytes(3).toString('hex').toUpperCase(); const USERS = [], FS = [], CODES = [];
async function mkUser(n) {
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,country,kyc) VALUES($1,$2,'x','Rcx',$3,'trader','active','verified',true,'Canada',$4) RETURNING id, tid",
    [`T-RCX${RUN}${n}`, `rcx-${RUN.toLowerCase()}-${n}@example.invalid`, 'User' + n, JSON.stringify({ name: 'Rcx Person ' + n + RUN, dob: '1980-0' + (1 + (n.length % 8)) + '-11', idLast4: String(1000 + n.length), country: 'Canada' })]); USERS.push(u.id); return u;
}
async function mkAcct(uid, n, kind) { const id = `FS-RCX${RUN}-${n}`; FS.push(id);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform,funded_at) VALUES($1,$2,'classic',50000,$3,'active',50000,50000,50000,47000,'FundedSky Trade',$4)", [id, uid, kind, kind === 'funded' ? new Date(Date.now() - 20 * 864e5) : null]); return id; }
async function mkTrade(uid, fs, kind, engine) { return (await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,start_balance,balance,rules,engine) VALUES($1,$2,$3,50000,50000,$4,$5) RETURNING id", [uid, kind === 'funded' ? 'funded' : 'eval', fs, JSON.stringify({ lev: { btc_eth: 10 }, start: 50000 }), engine || 'fs'])).id; }
let OID = 0;
async function addOrder(acct, market, sd, sz, cid) { return (await db.one("INSERT INTO trade_orders(acct_id,cid,market,side,type,sz,filled_sz,status) VALUES($1,$2,$3,$4,'market',$5,$5,'filled') RETURNING id", [acct, cid || 'rcx' + RUN + (OID++), market, sd, sz])).id; }
async function addFill(acct, market, sd, sz, at, o = {}) { return (await db.one("INSERT INTO trade_fills(acct_id,order_id,market,side,px,sz,realized,kind,created_at) VALUES($1,$2,$3,$4,3000,$5,$6,'trade',$7) RETURNING id", [acct, o.order || null, market, sd, sz, o.realized || 0, new Date(at)])).id; }
async function mkGroup(uid, leader, followers, joined) {
  const g = await db.one("INSERT INTO copy_groups(user_id,engine,leader_acct,created_at) VALUES($1,'fs',$2,$3) RETURNING id", [uid, leader, new Date(joined)]);
  await db.q("INSERT INTO copy_members(group_id,acct_id,role,scale,joined_at) VALUES($1,$2,'leader',1,$3)", [g.id, leader, new Date(joined)]);
  for (const f of followers) await db.q("INSERT INTO copy_members(group_id,acct_id,role,scale,joined_at) VALUES($1,$2,'follower',1,$3)", [g.id, f, new Date(joined)]);
  return g.id;
}
// a copied order on the follower: the leader's action, the follower's order (cp_ cid), its fill and the copy result
async function copied(gid, leader, follower, market, sd, sz, at, o = {}) {
  const a = await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,market,state,created_at) VALUES($1,$2,'order',$3,'done',$4) RETURNING id", [gid, leader, market, new Date(at - 200)]);
  const cid = 'cp_' + crypto.randomBytes(15).toString('hex'); const oid = o.engine === 'pte' ? null : await addOrder(follower, market, sd, sz, cid);
  const fid = await addFill(follower, market, sd, sz, at, { order: oid, realized: o.realized });
  await db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status,follower_cid,follower_order_id,size,filled,latency_ms,created_at,updated_at) VALUES($1,$2,$3,'done',$4,$5,$6,$6,150,$7,$7)",
    [a.id, gid, follower, cid, o.byCid ? null : (o.engine === 'pte' ? 'ext-' + a.id : String(oid)), sz, new Date(at + 100)]);
  return fid;
}

test.after(async () => {
  if (!DB_OK) return;
  try {
    await db.q('DELETE FROM payouts WHERE code = ANY($1)', [CODES]);
    await db.q('DELETE FROM copy_groups WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM trade_accounts WHERE fs_account = ANY($1)', [FS]);
    await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FS]);
    for (const t of ['notifications', 'points_log', 'sessions']) await db.q(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [USERS]).catch(() => {});
    await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  } finally { await db.end().catch(() => {}); }
});

test('database: copyTags marks copied fills (our engine by order id or cid, the trading engine by time) and leaves manual ones', DBT, async () => {
  const u = await mkUser('t'); const l = await mkTrade(u.id, await mkAcct(u.id, 'T1', 'evaluation'), 'eval'); const f = await mkTrade(u.id, await mkAcct(u.id, 'T2', 'evaluation'), 'eval');
  const base = Date.now() - 2 * 3600e3; const gid = await mkGroup(u.id, l, [f], base - 3600e3);
  const manual = await addFill(f, 'ETH-PERP', 'buy', 1, base, { order: await addOrder(f, 'ETH-PERP', 'buy', 1) });
  const byId = await copied(gid, l, f, 'ETH-PERP', 'sell', 1, base + 60e3, { realized: 1 }); const byCid = await copied(gid, l, f, 'ETH-PERP', 'buy', 1, base + 120e3, { byCid: true });
  const rows = await db.all("SELECT f.id, f.acct_id, f.order_id, f.market, f.created_at, ta.engine FROM trade_fills f JOIN trade_accounts ta ON ta.id = f.acct_id WHERE f.acct_id = ANY($1::bigint[]) ORDER BY f.id", [[l, f]]);
  const out = await RS.copyTags(rows); const by = Object.fromEntries(rows.map((r) => [r.id, r.copy]));
  assert.equal(by[manual], undefined, 'manual'); assert.equal(by[byId].group, String(gid)); assert.equal(by[byCid].group, String(gid)); assert.equal(by[byId].leader, String(l));
  assert.deepEqual(out.members.map((m) => m.acct), [String(f)], 'stays of the accounts in the fills only');
  // the trading engine (no order id on its fills): same account and market, from just before the copy order to just after its result
  const pf = await mkTrade(u.id, await mkAcct(u.id, 'T3', 'evaluation'), 'eval', 'pte'); const pl = await mkTrade(u.id, await mkAcct(u.id, 'T4', 'evaluation'), 'eval', 'pte');
  const g2 = await mkGroup(u.id, pl, [pf], base - 3600e3); const pc = await copied(g2, pl, pf, 'BTC-PERP', 'buy', 0.1, base + 30e3, { engine: 'pte' });
  const pMan = await addFill(pf, 'BTC-PERP', 'sell', 0.1, base + 300e3); const pOther = await addFill(pf, 'SOL-PERP', 'buy', 1, base + 30e3);
  const prow = await db.all("SELECT f.id, f.acct_id, f.order_id, f.market, f.created_at, ta.engine FROM trade_fills f JOIN trade_accounts ta ON ta.id = f.acct_id WHERE f.acct_id = $1 ORDER BY f.id", [pf]);
  await RS.copyTags(prow); const pb = Object.fromEntries(prow.map((r) => [r.id, r.copy]));
  assert.equal(pb[pc].group, String(g2)); assert.equal(pb[pMan], undefined, '4.5 minutes later is manual'); assert.equal(pb[pOther], undefined, 'another market');
  // accounts never in a group: nothing read, nothing tagged
  const x = await mkTrade(u.id, await mkAcct(u.id, 'T5', 'evaluation'), 'eval'); const xr = [{ id: await addFill(x, 'ETH-PERP', 'buy', 1, base), acct_id: x, order_id: null, market: 'ETH-PERP', created_at: new Date(base), engine: 'fs' }];
  assert.deepEqual(await RS.copyTags(xr), { members: [] }); assert.equal(xr[0].copy, undefined);
});

test('database: the scan leaves a copied reverse alone and flags a manual hedge in the same group; the payout evidence agrees', DBT, async () => {
  const u = await mkUser('s'); const lfs = await mkAcct(u.id, 'S1', 'evaluation'), ffs = await mkAcct(u.id, 'S2', 'funded');
  const l = await mkTrade(u.id, lfs, 'eval'), f = await mkTrade(u.id, ffs, 'funded'); const base = Date.now() - 6 * 3600e3 + 433; const gid = await mkGroup(u.id, l, [f], base - 3600e3);
  // three copied reverses: leader long, follower copies; leader reverses 20 s later, the copy flips the follower 0.4 s after
  for (let i = 0; i < 3; i++) { const t = base + i * 1800e3;
    await addFill(l, 'ETH-PERP', 'buy', 1, t, { order: await addOrder(l, 'ETH-PERP', 'buy', 1) }); await copied(gid, l, f, 'ETH-PERP', 'buy', 1, t + 300);
    await addFill(l, 'ETH-PERP', 'sell', 2, t + 20000, { order: await addOrder(l, 'ETH-PERP', 'sell', 2), realized: 2 }); await copied(gid, l, f, 'ETH-PERP', 'sell', 2, t + 20400, { realized: 2 });
    await addFill(l, 'ETH-PERP', 'buy', 1, t + 600e3, { order: await addOrder(l, 'ETH-PERP', 'buy', 1), realized: -1 }); await copied(gid, l, f, 'ETH-PERP', 'buy', 1, t + 600300, { realized: -1 }); }
  const key = 'hedge:' + u.id;
  assert.equal((await RS.scan({ dryRun: true, only: 'hedge', key })).hit, false, 'copy trading inside the group');
  const code = 'PO-RCX' + RUN; CODES.push(code);
  await db.q("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,1,1000,80,800,'requested')", [code, ffs, u.id]);
  let e = await RS.evidence(code, 30); assert.equal(e.matches.filter((m) => m.type === 'hedge').length, 0, JSON.stringify(e.matches));
  // three manual hedges on the same two accounts, still in the group: the follower shorts by hand 5 s after the leader's long
  for (let i = 0; i < 3; i++) { const t = base + 3 * 3600e3 + i * 1800e3;
    await addFill(l, 'SOL-PERP', 'buy', 10, t, { order: await addOrder(l, 'SOL-PERP', 'buy', 10) }); await addFill(f, 'SOL-PERP', 'sell', 10, t + 5000, { order: await addOrder(f, 'SOL-PERP', 'sell', 10) });
    await addFill(l, 'SOL-PERP', 'sell', 10, t + 900e3, { order: await addOrder(l, 'SOL-PERP', 'sell', 10), realized: 1 }); await addFill(f, 'SOL-PERP', 'buy', 10, t + 900e3, { order: await addOrder(f, 'SOL-PERP', 'buy', 10), realized: -1 }); }
  assert.equal((await RS.scan({ dryRun: true, only: 'hedge', key })).hit, true, 'manual opposite positions');
  e = await RS.evidence(code, 30); const m = e.matches.find((x) => x.type === 'hedge');
  assert.ok(m, JSON.stringify(e.matches)); assert.equal(m.count, 3); assert.equal(m.exempt, 3); assert.equal(m.fires, true);
  assert.ok(m.ev.rows.every((r) => r[1] === 'SOL-PERP' && r[5] === 'Manual'), JSON.stringify(m.ev.rows));
  // after the follower left the group, the same copied reverses are counted (rows stay; only the stay ends before them)
  await db.q("UPDATE copy_members SET left_at = $2, is_on = (role = 'leader'), off_reason = CASE WHEN role = 'leader' THEN NULL ELSE $3 END WHERE group_id = $1", [gid, new Date(base - 1800e3), 'test']);
  e = await RS.evidence(code, 30); assert.equal(e.matches.find((x) => x.type === 'hedge').count, 6);
});

test('database: two different traders copying each other are still flagged by the scan', DBT, async () => {
  const a = await mkUser('da'), b = await mkUser('dbb'); const ta = await mkTrade(a.id, await mkAcct(a.id, 'D1', 'evaluation'), 'eval'); const tb = await mkTrade(b.id, await mkAcct(b.id, 'D2', 'evaluation'), 'eval');
  const base = Date.now() - 8 * 3600e3 + 91;
  for (let i = 0; i < 10; i++) { const t = base + i * 1200e3; await addFill(ta, 'ETH-PERP', 'buy', 1, t); await addFill(tb, 'ETH-PERP', 'buy', 1, t + 1500); await addFill(ta, 'ETH-PERP', 'sell', 1, t + 600e3, { realized: 1 }); await addFill(tb, 'ETH-PERP', 'sell', 1, t + 600e3, { realized: 1 }); }
  const k = 'copy:' + [a.id, b.id].sort((x, y) => x - y).join('-');
  assert.equal((await RS.scan({ dryRun: true, only: 'copy', key: k })).hit, true);
});
