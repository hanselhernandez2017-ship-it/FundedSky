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
//   5. Follow-up before the copy deploy (risk check of task 3, scenarios of /tmp/team/risk-copy3/sim.js): one leader action is one unit
//      (a slow reverse across 5 followers, or one manual short against a 6-account group, counts 1); the exemption is decided before a
//      unit pair is marked counted; exempt only when the position that ENDED the overlap was closed by a copy order of the group; switched
//      off or paused members never qualify; the exact cid link (copy_fills) for every suffix and a resting copied limit; the time window
//      only for engine fills with no cid; the leader's own fill linked to its action.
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
const fill = (acct, market, sd, sz, at, o = {}) => ({ id: FID++, acct_id: acct, market, side: sd, sz, px: o.px || 3000, realized: o.realized || 0, kind: o.kind || 'trade', epoch: 1, created_at: new Date(at).toISOString(), copy: o.copy || undefined, lead: o.lead || undefined });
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

// ---------- follow-up: one unit per leader action, the closing guard, switched off / paused (scenarios of risk-copy3/sim.js) ----------
const S0 = Date.UTC(2026, 11, 28, 14);
const at = (s) => S0 + s * 1000;
const H1 = { hedge: [60, 1] };
const G6 = (ids, extra) => MEM(ids.map((a) => [a, 9, S0 - 3600e3, null]).concat(extra || []));
const A7 = () => ACCTS(Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((i) => [i, { uid: 7 }])));
// one leader reverse: the leader (1, its own orders, linked to actions 1 and 2) long at 0 s, followers 2..n+1 copy it at 0.3 s; the
// leader reverses at 20 s, the copies (action 2: a flip that closes the copied long and opens the short) land `lag` s later
const rev = (lag, n = 5, o = {}) => { const F = [fill(1, 'ETH-PERP', 'buy', 1, at(0), { lead: CP(9, 1) })];
  for (let i = 2; i <= n + 1; i++) F.push(fill(i, 'ETH-PERP', 'buy', 1, at(0.3 + i * 0.01), { copy: CP(9, 1) }));
  F.push(fill(1, 'ETH-PERP', 'sell', 2, at(20), { realized: 1, lead: CP(9, 2) }));
  for (let i = 2; i <= n + 1; i++) { if (o.byHand === i) F.push(fill(i, 'ETH-PERP', 'sell', 1, at(20 + o.handAt), { realized: 1 })); else F.push(fill(i, 'ETH-PERP', 'sell', 2, at(20 + lag + i * 0.01), { realized: 1, copy: CP(9, 2) })); }
  return F; };
const go = (fills, copy, o = {}) => only(RP.crossDetect(Object.assign({ pos: RP.positions(fills), accts: A7(), copy, since: new Date(S0 - 3600e3), now: S0 + 3600e3, th: H1, on: { copy: false, group: false } }, o)), 'hedge')[0] || null;

test('positions: the leader\'s own opening fill keeps its action (leadOpen), never as a copy tag', () => {
  const p = RP.positions(rev(0.8, 1)); const l = p.filter((x) => x.acct === 1);
  assert.equal(l[0].leadOpen.action, '1'); assert.equal(l[1].leadOpen.action, '2'); assert.equal(l[0].copyClose, null, 'the leader\'s close is its own order');
  assert.equal(p.find((x) => x.acct === 2).leadOpen, null);
});

test('sim: one leader reverse across 5 followers: exempt up to 10 s, then ONE hedge (n=1, not 5) at 10.1 s and 20 s', () => {
  const G = G6([1, 2, 3, 4, 5, 6]);
  for (const l of [0.8, 2, 9.9]) assert.equal(go(rev(l), G), null, `lag ${l}s is exempt`);
  for (const l of [10.1, 20]) { const h = go(rev(l), G); assert.ok(h, `lag ${l}s`); assert.equal(h.n, 1, `lag ${l}s counts once`); assert.equal(h.exempt, 0);
    assert.deepEqual(h.accts.sort(), ['FS-1', 'FS-2', 'FS-3', 'FS-4', 'FS-5', 'FS-6'], 'every account in the matched units is on the alert');
    assert.match(h.ev.rows[0][2] + ' ' + h.ev.rows[0][3], /and 4 more/, 'the evidence says the unit held 5 accounts'); }
  // at the rule's own count (3) one slow reverse raises nothing; three slow reverses do
  assert.equal(go(rev(10.1), G, { th: { hedge: [60, 3] } }), null);
  const three = []; for (let k = 0; k < 3; k++) rev(12).forEach((f) => three.push(Object.assign({}, f, { id: FID++, market: ['ETH-PERP', 'BTC-PERP', 'SOL-PERP'][k], created_at: new Date(+new Date(f.created_at) + k * 3600e3).toISOString(),
    copy: f.copy && CP(9, +f.copy.action + 10 * k), lead: f.lead && CP(9, +f.lead.action + 10 * k) })));
  assert.equal(go(three, G, { th: { hedge: [60, 3] } }).n, 3);
  // two followers, 11 s: one unit pair, below 3
  assert.equal(go(rev(11, 2), G6([1, 2, 3]), { th: { hedge: [60, 3] } }), null); assert.equal(go(rev(11, 2), G6([1, 2, 3])).n, 1);
});

test('sim: one manual short against a 6-account group long counts 1; a member\'s manual hedges still fire', () => {
  const G = G6([1, 2, 3, 4, 5, 6]);
  const f = [fill(1, 'ETH-PERP', 'buy', 1, at(0), { lead: CP(9, 1) })]; for (let i = 2; i <= 6; i++) f.push(fill(i, 'ETH-PERP', 'buy', 1, at(0.3), { copy: CP(9, 1) }));
  f.push(fill(7, 'ETH-PERP', 'sell', 1, at(5)));
  let h = go(f, G); assert.equal(h.n, 1, 'not 6'); assert.equal(h.exempt, 0); assert.equal(h.accts.length, 7);
  // without the leader link (older engine fills) the leader's position is its own unit: 2, never fewer
  h = go(f.map((x) => Object.assign({}, x, { lead: undefined })), G); assert.equal(h.n, 2);
  // member 6 switched on, shorts by hand against the copied long and closes by hand after 9 s, three rounds: 3, none exempt
  const off = []; for (let k = 0; k < 3; k++) { const t = k * 600;
    off.push(fill(1, 'ETH-PERP', 'buy', 1, at(t), { lead: CP(9, 10 + k) }), fill(2, 'ETH-PERP', 'buy', 1, at(t + 0.3), { copy: CP(9, 10 + k) }), fill(6, 'ETH-PERP', 'sell', 1, at(t + 1)), fill(6, 'ETH-PERP', 'buy', 1, at(t + 10), { realized: 1 }),
      fill(1, 'ETH-PERP', 'sell', 1, at(t + 100), { realized: 1, lead: CP(9, 20 + k) }), fill(2, 'ETH-PERP', 'sell', 1, at(t + 100.3), { realized: 1, copy: CP(9, 20 + k) })); }
  h = go(off, G6([1, 2, 6]), { th: { hedge: [60, 3] } }); assert.ok(h, 'fires'); assert.equal(h.n, 3); assert.equal(h.exempt, 0, 'a copied long on the other side no longer exempts it');
  h = go(off, G6([1, 2]), { th: { hedge: [60, 3] } }); assert.equal(h.n, 3, 'account 6 not in the group: 3, not 6');
});

test('guard: exempt only when the position that ended the overlap was closed by a copy order of that group', () => {
  const G = G6([1, 2, 3, 4, 5, 6]);
  // follower 6 closes its copied long by hand 3 s after the reverse (before the copy), the others are copied in 0.8 s: counted, once
  let h = go(rev(0.8, 5, { byHand: 6, handAt: 3 }), G); assert.ok(h); assert.equal(h.n, 1); assert.equal(h.exempt, 0, 'the unit pair is counted, not also exempt');
  // the exempt pairs were found first (followers 2..5 open before 6), and still do not hide follower 6's
  // follower 6's long was opposite the leader's short and the other followers' copied shorts (one unit): one row, FS-6 named
  assert.equal(h.ev.rows.length, 1); assert.match(h.ev.rows[0][2], /^FS-6 Long 1 /); assert.match(h.ev.rows[0][3], /^FS-1 Short 1 .* and 4 more$/); assert.ok(h.accts.includes('FS-6'));
  // a follower position closed by its engine TP (no copy tag) inside 10 s of the leader's reverse: counted
  const tp = rev(0.8, 1).map((f) => (f.acct_id === 2 && f.side === 'sell' ? Object.assign({}, f, { copy: undefined, kind: 'trade' }) : f));
  assert.equal(go(tp, G6([1, 2])).n, 1);
  // a copy close of ANOTHER group does not count
  assert.equal(go(rev(0.8, 1).map((f) => (f.acct_id === 2 && f.side === 'sell' ? Object.assign({}, f, { copy: CP(10, 2) }) : f)), G6([1, 2])).n, 1);
  // the overlap ended by the leader's own close (a manual short on a member, open across the leader's copy close of a follower):
  // the leader pair is never exempt
  const m = [fill(1, 'ETH-PERP', 'buy', 1, at(0), { lead: CP(9, 1) }), fill(2, 'ETH-PERP', 'buy', 1, at(0.3), { copy: CP(9, 1) }), fill(3, 'ETH-PERP', 'sell', 1, at(5)),
    fill(1, 'ETH-PERP', 'sell', 1, at(8.7), { realized: 1 }), fill(2, 'ETH-PERP', 'sell', 1, at(9), { realized: 1, copy: CP(9, 2) }), fill(3, 'ETH-PERP', 'buy', 1, at(600), { realized: 1 })];
  h = go(m, G6([1, 2, 3])); assert.equal(h.n, 1, 'manual short vs the group long'); assert.equal(h.exempt, 0);
});

test('switched off or paused: no exemption while off; before and after it the copied reverse is exempt', () => {
  const off = (acct, from, to) => [acct, 9, S0 - 3600e3, null, from, to];
  const M = (rows) => ({ members: rows.map(([acct, g, j, l, f, t]) => ({ acct: String(acct), group: String(g), joined: new Date(j).toISOString(), left: l, off: f == null ? [] : [[new Date(f).toISOString(), t == null ? null : new Date(t).toISOString()]] })) });
  assert.equal(go(rev(0.8, 1), M([[1, 9, S0 - 3600e3, null], [2, 9, S0 - 3600e3, null]])), null, 'on');
  assert.equal(go(rev(0.8, 1), M([[1, 9, S0 - 3600e3, null], off(2, at(10), null)])).n, 1, 'follower switched off and still off');
  assert.equal(go(rev(0.8, 1), M([[1, 9, S0 - 3600e3, null], off(2, at(20.2), at(30))])).n, 1, 'switched off during the overlap');
  // the group paused (copygroups.pause: every member gets the pause time)
  assert.equal(go(rev(0.8, 1), M([off(1, at(-60), at(60)), off(2, at(-60), at(60))])).n, 1, 'group paused');
  assert.equal(go(rev(0.8, 1), M([[1, 9, S0 - 3600e3, null], off(2, at(-600), at(-60))])), null, 'switched back on before');
  assert.equal(go(rev(0.8, 1), M([[1, 9, S0 - 3600e3, null], off(2, at(60), null)])), null, 'switched off after');
});

test('an overlap still open and under 10 s is left for the next scan; over 10 s it counts', () => {
  const f = rev(0.8, 1).filter((x) => !(x.acct_id === 2 && x.side === 'sell'));
  assert.equal(go(f, G6([1, 2]), { now: at(25) }), null, 'copy still on its way');
  assert.equal(go(f, G6([1, 2]), { now: at(31) }).n, 1);
  assert.equal(go(f, null, { now: at(25) }).n, 1, 'no group: counted at once');
});

// ---------- database ----------
const DBT = { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' };
const db = require('../../server/db');
const RUN = crypto.randomBytes(3).toString('hex').toUpperCase(); const USERS = [], FS = [], CODES = [], AUD = [];
async function mkUser(n) {
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,country,kyc) VALUES($1,$2,'x','Rcx',$3,'trader','active','verified',true,'Canada',$4) RETURNING id, tid",
    [`T-RCX${RUN}${n}`, `rcx-${RUN.toLowerCase()}-${n}@example.invalid`, 'User' + n, JSON.stringify({ name: 'Rcx Person ' + n + RUN, dob: '1980-0' + (1 + (n.length % 8)) + '-11', idLast4: String(1000 + n.length), country: 'Canada' })]); USERS.push(u.id); return u;
}
async function mkAcct(uid, n, kind) { const id = `FS-RCX${RUN}-${n}`; FS.push(id);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform,funded_at) VALUES($1,$2,'classic',50000,$3,'active',50000,50000,50000,47000,'FundedSky Trade',$4)", [id, uid, kind, kind === 'funded' ? new Date(Date.now() - 20 * 864e5) : null]); return id; }
async function mkTrade(uid, fs, kind, engine) { return (await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,start_balance,balance,rules,engine) VALUES($1,$2,$3,50000,50000,$4,$5) RETURNING id", [uid, kind === 'funded' ? 'funded' : 'eval', fs, JSON.stringify({ lev: { btc_eth: 10 }, start: 50000 }), engine || 'fs'])).id; }
let OID = 0;
async function addOrder(acct, market, sd, sz, cid) { return (await db.one("INSERT INTO trade_orders(acct_id,cid,market,side,type,sz,filled_sz,status) VALUES($1,$2,$3,$4,'market',$5,$5,'filled') RETURNING id", [acct, cid || 'rcx' + RUN + (OID++), market, sd, sz])).id; }
async function addFill(acct, market, sd, sz, at, o = {}) { return (await db.one("INSERT INTO trade_fills(acct_id,order_id,market,side,px,sz,realized,kind,created_at,cid) VALUES($1,$2,$3,$4,3000,$5,$6,'trade',$7,$8) RETURNING id", [acct, o.order || null, market, sd, sz, o.realized || 0, new Date(at), o.cid || null])).id; }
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
    await db.q('DELETE FROM audit WHERE target = ANY($1)', [AUD]);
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

test('database: the exact link covers every copy cid suffix and a resting copied limit; the time window only for engine fills with no cid; leader fills linked; off times', DBT, async () => {
  const u = await mkUser('xxxx'); const l = await mkTrade(u.id, await mkAcct(u.id, 'X1', 'evaluation'), 'eval'); const f = await mkTrade(u.id, await mkAcct(u.id, 'X2', 'evaluation'), 'eval');
  const base = Date.now() - 3 * 3600e3; const gid = await mkGroup(u.id, l, [f], base - 6 * 3600e3);
  const hex = () => 'cp_' + crypto.randomBytes(15).toString('hex');
  // the leader's order and its action (leader_order_id, as the fan-out sets it when the leader's answer comes back)
  const lo = await addOrder(l, 'ETH-PERP', 'buy', 1, 'lead' + RUN + 'a1');
  const act = await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,market,state,leader_cid,leader_order_id,created_at,ready_at) VALUES($1,$2,'order','ETH-PERP','done',$3,$4,$5,$5) RETURNING id", [gid, l, 'lead' + RUN + 'a1', String(lo), new Date(base - 3 * 3600e3)]);
  const lf = await addFill(l, 'ETH-PERP', 'buy', 1, base - 3 * 3600e3 + 100, { order: lo });
  // a copied limit placed 3 hours ago and still resting when its result was written; it fills now, with its legs and retries
  const B = hex();
  await db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status,code,follower_cid,size,filled,latency_ms,created_at,updated_at) VALUES($1,$2,$3,'resting','resting',$4,1,0,120,$5,$5)", [act.id, gid, f, B, new Date(base - 3 * 3600e3 + 200)]);
  const tagged = {}; for (const sfx of ['', '-c', '-1', '-2', '~tp', '~tp1', '~sl']) tagged[sfx || 'base'] = await addFill(f, 'ETH-PERP', sfx ? 'sell' : 'buy', 1, base + 1000 * Object.keys(tagged).length, { order: await addOrder(f, 'ETH-PERP', sfx ? 'sell' : 'buy', 1, B + sfx) });
  // not copies: a 'cp_' id no result holds, the follower's id on another account (the leader), a hand order
  const fake = await addFill(f, 'ETH-PERP', 'buy', 1, base + 9000, { order: await addOrder(f, 'ETH-PERP', 'buy', 1, hex()) });
  const other = await addFill(l, 'ETH-PERP', 'sell', 1, base + 9500, { order: await addOrder(l, 'ETH-PERP', 'sell', 1, B + '-9') });
  const hand = await addFill(f, 'ETH-PERP', 'buy', 1, base + 9800, { order: await addOrder(f, 'ETH-PERP', 'buy', 1) });
  // the trading engine: fills carry the cid (base, ':tp' / ':sl'); one with a hand cid and one with none, both inside the window
  const pl = await mkTrade(u.id, await mkAcct(u.id, 'X3', 'evaluation'), 'eval', 'pte'); const pf = await mkTrade(u.id, await mkAcct(u.id, 'X4', 'evaluation'), 'eval', 'pte');
  const g2 = await mkGroup(u.id, pl, [pf], base - 6 * 3600e3); const P = hex(); const pAt = base + 60e3;
  const a2 = await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,market,state,leader_cid,leader_order_id,created_at,ready_at) VALUES($1,$2,'order','BTC-PERP','done',$3,$3,$4,$4) RETURNING id", [g2, pl, 'pl' + RUN + 'b1', new Date(pAt - 300)]);
  await db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status,code,follower_cid,follower_order_id,size,filled,latency_ms,created_at,updated_at) VALUES($1,$2,$3,'done','filled',$4,$4,0.1,0.1,150,$5,$5)", [a2.id, g2, pf, P, new Date(pAt + 100)]);
  const pBase = await addFill(pf, 'BTC-PERP', 'buy', 0.1, pAt, { cid: P }); const pTp = await addFill(pf, 'BTC-PERP', 'sell', 0.1, pAt + 3600e3, { cid: P + ':tp' }); const pSl = await addFill(pf, 'BTC-PERP', 'sell', 0.1, pAt + 7200e3, { cid: P + ':sl' });
  const pHand = await addFill(pf, 'BTC-PERP', 'buy', 0.1, pAt + 1000, { cid: 'mine' + RUN }); const pNone = await addFill(pf, 'BTC-PERP', 'buy', 0.1, pAt + 1500); const pLate = await addFill(pf, 'BTC-PERP', 'buy', 0.1, pAt + 600e3);
  const plf = await addFill(pl, 'BTC-PERP', 'buy', 0.1, pAt - 200, { cid: 'pl' + RUN + 'b1' }); const plNone = await addFill(pl, 'BTC-PERP', 'buy', 0.1, pAt - 100); const plHand = await addFill(pl, 'BTC-PERP', 'buy', 0.1, pAt + 900e3, { cid: 'pl' + RUN + 'zz' });
  // switched off 2 h ago and back on 1 h ago (follower f), the fs group paused 30 min ago and not resumed; the engine follower switched
  // off without an audit row (older data): off from its last change
  AUD.push('CG' + gid, 'CG' + g2);
  await db.q("INSERT INTO audit(action,target,meta,created_at) VALUES('trade.copy.off',$1,$2,$3),('trade.copy.on',$1,$2,$4),('trade.copy.pause',$1,$5,$6)",
    ['CG' + gid, JSON.stringify({ group: gid, acct: f }), new Date(Date.now() - 2 * 3600e3), new Date(Date.now() - 3600e3), JSON.stringify({ group: gid }), new Date(Date.now() - 1800e3)]);
  await db.q("UPDATE copy_members SET is_on=false, off_reason='test', off_by='trader', updated_at=$2 WHERE acct_id=$1 AND left_at IS NULL", [pf, new Date(Date.now() - 600e3)]);
  const rows = await db.all('SELECT f.id, f.acct_id, f.order_id, f.market, f.created_at, ta.engine FROM trade_fills f JOIN trade_accounts ta ON ta.id = f.acct_id WHERE f.acct_id = ANY($1::bigint[]) ORDER BY f.id', [[l, f, pl, pf]]);
  const out = await RS.copyTags(rows); const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  Object.entries(tagged).forEach(([k, id]) => { assert.ok(by[id].copy, 'suffix ' + k); assert.equal(by[id].copy.action, String(act.id), 'suffix ' + k); assert.equal(by[id].copy.group, String(gid)); });
  assert.equal(by[fake].copy, undefined, 'a cp_ id no result holds'); assert.equal(by[other].copy, undefined, "another account's copy id"); assert.equal(by[hand].copy, undefined, 'hand order');
  [pBase, pTp, pSl].forEach((id) => assert.equal(by[id].copy && by[id].copy.action, String(a2.id), 'engine cid ' + id));
  assert.equal(by[pHand].copy, undefined, 'an engine fill with its own cid is never matched by time'); assert.equal(by[pNone].copy.action, String(a2.id), 'no cid: inside the window'); assert.equal(by[pLate].copy, undefined, 'no cid, 10 minutes later');
  // the leader's own fills: linked to the action (our engine by order id, the engine by cid or, with no cid, by time), never a copy tag
  assert.deepEqual(by[lf].lead, { group: String(gid), action: String(act.id) }); assert.equal(by[lf].copy, undefined);
  assert.equal(by[plf].lead.action, String(a2.id)); assert.equal(by[plNone].lead.action, String(a2.id)); assert.equal(by[plHand].lead, undefined);
  const mf = out.members.find((m) => m.acct === String(f)); const mpf = out.members.find((m) => m.acct === String(pf)); const ml = out.members.find((m) => m.acct === String(l));
  assert.equal(mf.off.length, 2, JSON.stringify(mf.off)); assert.ok(mf.off.some(([x, y]) => y && Math.abs(+new Date(y) - (Date.now() - 3600e3)) < 60e3), 'switched off, then on');
  assert.ok(mf.off.some(([x, y]) => y == null && Math.abs(+new Date(x) - (Date.now() - 1800e3)) < 60e3), 'the group pause, still paused'); assert.equal(ml.off.length, 1, 'the pause holds the leader too'); assert.equal(ml.role, 'leader');
  assert.equal(mpf.off.length, 1); assert.equal(mpf.off[0][1], null);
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

test('database: a slow reverse across 5 followers is one match per leader event in the scan and the payout evidence; a manual short against the group is one', DBT, async () => {
  const u = await mkUser('yyyyy'); const lfs = await mkAcct(u.id, 'Y0', 'funded'); const l = await mkTrade(u.id, lfs, 'funded'); const F = [];
  for (let i = 1; i <= 5; i++) F.push(await mkTrade(u.id, await mkAcct(u.id, 'Y' + i, 'evaluation'), 'eval'));
  const o7 = await mkTrade(u.id, await mkAcct(u.id, 'Y7', 'evaluation'), 'eval');
  const base = Date.now() - 5 * 3600e3 + 77; const gid = await mkGroup(u.id, l, F, base - 3600e3);
  // one leader order -> one action (leader_order_id), each follower a result with its own cp_ order
  const leaderOrder = async (sd, sz, t, followerSz, lag, realized) => { const lo = await addOrder(l, 'ETH-PERP', sd, sz);
    const a = await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,market,state,leader_order_id,created_at,ready_at) VALUES($1,$2,'order','ETH-PERP','done',$3,$4,$4) RETURNING id", [gid, l, String(lo), new Date(t)]);
    await addFill(l, 'ETH-PERP', sd, sz, t, { order: lo, realized });
    for (const f of F) { const cid = 'cp_' + crypto.randomBytes(15).toString('hex'); const oid = await addOrder(f, 'ETH-PERP', sd, followerSz, cid); await addFill(f, 'ETH-PERP', sd, followerSz, t + lag, { order: oid, realized });
      await db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status,code,follower_cid,follower_order_id,size,filled,latency_ms,created_at,updated_at) VALUES($1,$2,$3,'done','filled',$4,$5,$6,$6,$7,$8,$8)", [a.id, gid, f, cid, String(oid), followerSz, lag, new Date(t + lag)]); } };
  // three slow reverses (the copies land 12 s after the leader's), flat 10 minutes later
  for (let i = 0; i < 3; i++) { const t = base + i * 1800e3; await leaderOrder('buy', 1, t, 1, 300, 0); await leaderOrder('sell', 2, t + 20000, 2, 12000, 1); await leaderOrder('buy', 1, t + 600e3, 1, 300, -1); }
  const code = 'PO-RCY' + RUN; CODES.push(code);
  await db.q("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,1,1000,80,800,'requested')", [code, lfs, u.id]);
  let m = (await RS.evidence(code, 30)).matches.find((x) => x.type === 'hedge'); assert.ok(m); assert.equal(m.count, 3, 'one per leader event, not 15'); assert.equal(m.exempt, 0);
  assert.ok(m.ev.rows.every((r) => / and 4 more/.test(r[2] + r[3])), JSON.stringify(m.ev.rows));
  assert.equal((await RS.scan({ dryRun: true, only: 'hedge', key: 'hedge:' + u.id })).hit, true, 'three slow reverses reach the rule (3)');
  // a manual short on account 7 (not in the group) against the group's long, held 5 minutes: one more, not six
  const t = base + 4 * 3600e3; await leaderOrder('buy', 1, t, 1, 300, 0); await addFill(o7, 'ETH-PERP', 'sell', 1, t + 5000, { order: await addOrder(o7, 'ETH-PERP', 'sell', 1) });
  await addFill(o7, 'ETH-PERP', 'buy', 1, t + 300e3, { order: await addOrder(o7, 'ETH-PERP', 'buy', 1), realized: 1 }); await leaderOrder('sell', 1, t + 600e3, 1, 300, 1);
  m = (await RS.evidence(code, 30)).matches.find((x) => x.type === 'hedge'); assert.equal(m.count, 4);
});

test('database: two different traders copying each other are still flagged by the scan', DBT, async () => {
  const a = await mkUser('da'), b = await mkUser('dbb'); const ta = await mkTrade(a.id, await mkAcct(a.id, 'D1', 'evaluation'), 'eval'); const tb = await mkTrade(b.id, await mkAcct(b.id, 'D2', 'evaluation'), 'eval');
  const base = Date.now() - 8 * 3600e3 + 91;
  for (let i = 0; i < 10; i++) { const t = base + i * 1200e3; await addFill(ta, 'ETH-PERP', 'buy', 1, t); await addFill(tb, 'ETH-PERP', 'buy', 1, t + 1500); await addFill(ta, 'ETH-PERP', 'sell', 1, t + 600e3, { realized: 1 }); await addFill(tb, 'ETH-PERP', 'sell', 1, t + 600e3, { realized: 1 }); }
  const k = 'copy:' + [a.id, b.id].sort((x, y) => x - y).join('-');
  assert.equal((await RS.scan({ dryRun: true, only: 'copy', key: k })).hit, true);
});
