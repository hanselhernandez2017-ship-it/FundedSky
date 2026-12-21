#!/usr/bin/env node
// Tests for the Discord recognition plugin (server/dc_recog.js, lane dc-recog). Discord is a local stand-in (DISCORD_API_BASE);
// nothing here reaches real Discord.
//
//   node --test tools/qa/dc_recog.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_recog.test.js   also the SQL (ranking, milestones, totals)
//
// Covers: post windows (Monday 9 AM leaderboard, 1st 9 AM recap, 1st 10 AM Trader of the Month), claimed once; % only and no dollars
// on the leaderboard; gold only on Trader of the Month; the ranking SQL (opted-in, active, real traders only; competition accounts
// out; reset attempts in; positive only; the payout-or-funded gate); milestones (once per trader, no backlog before the first run,
// none for traders not sharing, mock or test traders); the month totals; the stats counters (renamed only when different, once a
// day, voice channels only, a failed rename tried again).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

// The stand-in: messages are recorded; channels answer GET with their stored type and name and take a PATCH to rename
const sent = []; const calls = []; const CHANS = {}; const SD = { members: 1234, patchStatus: 200 };
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    let body = {}; try { body = b ? JSON.parse(b) : {}; } catch (e) { body = {}; }
    calls.push({ method: req.method, path: req.url, body }); res.setHeader('content-type', 'application/json');
    let m;
    if ((m = /^\/channels\/(\d+)\/messages$/.exec(req.url)) && req.method === 'POST') { sent.push({ ch: m[1], body }); return res.end('{"id":"1"}'); }
    if ((m = /^\/channels\/(\d+)$/.exec(req.url))) {
      const ch = CHANS[m[1]]; if (!ch) { res.statusCode = 404; return res.end('{"message":"Unknown Channel","code":10003}'); }
      if (req.method === 'PATCH') { if (SD.patchStatus !== 200) { res.statusCode = SD.patchStatus; return res.end('{"message":"no"}'); } ch.name = body.name; }
      return res.end(JSON.stringify(Object.assign({ id: m[1] }, ch)));
    }
    if (/^\/guilds\/\d+\?with_counts=true$/.test(req.url)) return res.end(JSON.stringify({ id: '1', approximate_member_count: SD.members }));
    res.statusCode = 404; res.end('{}');
  });
});
let DC, P, T; const dbm = require('../../server/db');
test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + srv.address().port;
  DC = require('../../server/discord'); P = require('../../server/dc_recog'); T = P._t;
  require('../../server/integrations').seen = async () => {};
  DC.D.sleep = async () => {};
  const H = require('../../server/hooks'); const keepStored = H.stored; H.stored = async (k) => (k === 'discord' ? { botToken: 'unit-test-token' } : keepStored(k));
});
test.after(() => { srv.close(); setTimeout(() => process.exit(0), 50).unref(); });

const CH = { payouts: '400000000000000001', recap: '400000000000000002', paid: '400000000000000003', members: '400000000000000004', text: '400000000000000005' };
const C = { botToken: 'unit-test-token', guildId: '111111111111111111', ch_payouts: CH.payouts, ch_recap: CH.recap, ch_stats_paid: CH.paid, ch_stats_members: CH.members };
const mem = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); DC.D.taken = async (k) => S.has(k); return S; };
// The plugins read the UTC clock (perps run 24/7 and FundedSky Trade's days are UTC days)
const et = (day, hm) => new Date(`${day}T${hm}:00Z`);
const at = (day, hm) => DC.etParts(et(day, hm));
const to = (ch) => sent.filter((s) => s.ch === ch);
const reset = () => { sent.length = 0; calls.length = 0; return mem(); };
const withDb = async (stubs, fn) => { const keep = {}; Object.keys(stubs).forEach((k) => { keep[k] = dbm[k]; }); Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } };
const ROWS = [{ uid: 1, discord_id: '500000000000000001', pnl: 2500, base: 50000 }, { uid: 2, discord_id: '500000000000000002', pnl: 1000, base: 100000 }];
const rankDb = (rows) => ({ all: async () => rows });

test('the plugin is registered with a clock and a tick, and the counter channels are in the settings', () => {
  const p = DC.plugins().get('recog'); assert.ok(p, 'registered'); assert.equal(typeof p.clock, 'function'); assert.equal(typeof p.tick, 'function');
  const keys = require('../../server/integrations').DC_CHANNELS.map((x) => x[0]); assert.ok(keys.includes('stats_paid')); assert.ok(keys.includes('stats_members'));
});

test('dates: previous month and ET instants', () => {
  assert.deepEqual(T.prevMonth('2027-01-01'), { ym: '2026-12', first: '2026-12-01', last: '2026-12-31', next: '2027-01-01' });
  assert.deepEqual(T.prevMonth('2028-03-01'), { ym: '2028-02', first: '2028-02-01', last: '2028-02-29', next: '2028-03-01' });
  assert.equal(T.etInstant('2026-12-01', '00:00').toISOString(), '2026-12-01T05:00:00.000Z');
  assert.equal(T.signedPct(4.2), '+4.20%');
});

test('leaderboard: Mondays 09:00 to 12:00 UTC, previous Monday to Sunday, % only, no dollars, blue, once', async () => {
  reset(); let args = null;
  await withDb({ all: async (sql, a) => { args = a; return ROWS; } }, async () => {
    assert.equal(await T.leaderboardPost(C, at('2026-12-07', '08:59')), 0); assert.equal(await T.leaderboardPost(C, at('2026-12-08', '09:30')), 0, 'Tuesday');
    assert.equal(await T.leaderboardPost(C, at('2026-12-07', '09:00')), 1);
    assert.deepEqual(args, ['2026-11-30', '2026-12-06', 10], 'Monday to Sunday (UTC) of the previous week, top 10');
    const e = to(CH.payouts)[0].body.embeds[0]; assert.equal(e.title, 'Weekly Leaderboard'); assert.equal(e.color, 0x7CC4FF);
    assert.match(e.description, /\*\*1\.\*\* <@500000000000000001> · \+5\.00%/); assert.match(e.description, /\*\*2\.\*\* <@500000000000000002> · \+1\.00%/);
    assert.match(e.description, /Nov 30 to Dec 6/); assert.doesNotMatch(JSON.stringify(e), /\$/, 'no dollar amounts');
    assert.deepEqual(to(CH.payouts)[0].body.allowed_mentions.users, ['500000000000000001', '500000000000000002']);
    assert.equal(await T.leaderboardPost(C, at('2026-12-07', '10:00')), 0, 'once'); assert.equal(await T.leaderboardPost(C, at('2026-12-07', '12:00')), 0);
  });
  reset(); await withDb(rankDb([]), async () => { assert.equal(await T.leaderboardPost(C, at('2026-12-07', '09:00')), 0); assert.equal(sent.length, 0, 'nobody ranked: no post'); });
  reset(); await withDb(rankDb(ROWS), async () => { assert.equal(await T.leaderboardPost({ botToken: 'x', guildId: C.guildId }, at('2026-12-07', '09:00')), 0, 'no channel'); assert.equal(sent.length, 0); });
});

test('Trader of the Month: the 1st from 10:00 UTC, previous month, gated, gold, once', async () => {
  reset(); let sql = '', args = null;
  await withDb({ all: async (s, a) => { sql = s; args = a; return ROWS.slice(0, 1); } }, async () => {
    assert.equal(await T.tomPost(C, at('2027-01-01', '09:59')), 0); assert.equal(await T.tomPost(C, at('2027-01-02', '10:00')), 0, 'the 1st only');
    assert.equal(await T.tomPost(C, at('2027-01-01', '10:00')), 1);
    assert.deepEqual(args, ['2026-12-01', '2026-12-31', 1]); assert.match(sql, /p\.status='paid'/); assert.match(sql, /f\.kind='funded'/);
    const e = to(CH.payouts)[0].body.embeds[0]; assert.match(e.title, /Trader of the Month/); assert.equal(e.color, T.GOLD); assert.match(e.description, /<@500000000000000001>.*December 2026.*\+5\.00%/);
    assert.doesNotMatch(JSON.stringify(e), /\$/); assert.equal(await T.tomPost(C, at('2027-01-01', '11:00')), 0, 'once');
  });
});

test('monthly recap: the 1st from 09:00 UTC to the recap channel, zero lines left out, nothing when all zero, once', async () => {
  reset(); let args = null;
  await withDb({ one: async (s, a) => { args = a; return /payouts/.test(s) ? { n: 3, total: 4500 } : /evaluation/.test(s) ? { n: 0 } : { n: 2 }; } }, async () => {
    assert.equal(await T.recapPost(C, at('2026-12-01', '08:59')), 0); assert.equal(await T.recapPost(C, at('2026-12-01', '09:00')), 1);
    assert.deepEqual(args, ['2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'], 'the UTC month');
    const e = to(CH.recap)[0].body.embeds[0]; assert.equal(e.title, 'Monthly Recap'); assert.match(e.description, /November 2026/); assert.match(e.description, /3 payouts, \$4,500/); assert.match(e.description, /Accounts Funded:\*\* 2/); assert.doesNotMatch(e.description, /Evaluations Passed/);
    assert.equal(e.color, 0x7CC4FF); assert.equal(await T.recapPost(C, at('2026-12-01', '10:00')), 0, 'once');
  });
  reset(); await withDb({ one: async () => ({ n: 0, total: 0 }) }, async () => { assert.equal(await T.recapPost(C, at('2026-12-01', '09:00')), 0); assert.equal(sent.length, 0); });
});

test('after a post went out, the ranking and recap queries are not run again; staff are never ranked', async () => {
  reset(); let n = 0; let sql = '';
  await withDb({ all: async (s) => { n++; sql = s; return ROWS; }, one: async () => { n++; return { n: 2, total: 100 }; } }, async () => {
    assert.equal(await T.leaderboardPost(C, at('2026-12-07', '09:00')), 1); const after = n;
    for (const hm of ['09:01', '09:30', '11:59']) assert.equal(await T.leaderboardPost(C, at('2026-12-07', hm)), 0);
    assert.equal(n, after, 'no query once the leaderboard is claimed');
    assert.match(sql, /u\.role='trader'/, 'only traders are ranked');
    assert.equal(await T.tomPost(C, at('2027-01-01', '10:00')), 1); n = 0; assert.equal(await T.tomPost(C, at('2027-01-01', '10:01')), 0); assert.equal(n, 0);
    assert.equal(await T.recapPost(C, at('2027-01-01', '09:00')), 1); n = 0; assert.equal(await T.recapPost(C, at('2027-01-01', '09:01')), 0); assert.equal(n, 0);
  });
});

test('clock runs all three and survives one failing', async () => {
  reset(); await withDb({ all: async () => { throw new Error('boom'); }, one: async () => ({ n: 1, total: 100 }) }, async () => {
    assert.equal(await P.clock(C, at('2026-12-01', '10:30')), 1, 'the recap still posts when the ranking query fails');
  });
});

test('milestone messages: Title Case titles, a mention, blue, no amount', () => {
  for (const k of Object.keys(T.MILESTONES)) {
    const m = T.milestoneMessage(k, '500000000000000009'); const e = m.json.embeds[0];
    assert.match(e.description, /<@500000000000000009>/); assert.equal(e.color, 0x7CC4FF); assert.deepEqual(m.mentions, ['500000000000000009']);
    assert.ok(e.title.split(' ').every((w) => /^[A-Z0-9$🏆]/.test(w)), 'Title Case: ' + e.title);
  }
});

test('stats counters: renamed only when different, once a day, voice channels only, retried after a failure', async () => {
  reset(); Object.assign(CHANS, { [CH.paid]: { type: 2, name: 'old' }, [CH.members]: { type: 2, name: '👥 Members: 1,234' }, [CH.text]: { type: 0, name: 'general' } });
  await withDb({ one: async () => ({ t: 1669008.29 }) }, async () => {
    assert.equal(await T.statPosts(C, at('2026-12-03', '06:00')), 2);
    const patches = calls.filter((x) => x.method === 'PATCH'); assert.equal(patches.length, 1, 'members name already right: not renamed');
    assert.equal(patches[0].path, '/channels/' + CH.paid); assert.equal(CHANS[CH.paid].name, '💸 Paid Out: $1,669,008');
    calls.length = 0; assert.equal(await T.statPosts(C, at('2026-12-03', '18:00')), 0); assert.equal(calls.length, 0, 'once a day: no calls at all');
    // The next day, a failed rename is given back and tried again on the next tick
    SD.members = 1300; SD.patchStatus = 500; calls.length = 0;
    await T.statPosts(C, at('2026-12-04', '06:00')); assert.equal(CHANS[CH.members].name, '👥 Members: 1,234');
    SD.patchStatus = 200; await T.statPosts(C, at('2026-12-04', '06:15')); assert.equal(CHANS[CH.members].name, '👥 Members: 1,300');
    // A text channel is never renamed
    calls.length = 0; await T.statPosts({ botToken: 'x', guildId: C.guildId, ch_stats_paid: CH.text }, at('2026-12-05', '06:00'));
    assert.equal(calls.filter((x) => x.method === 'PATCH').length, 0); assert.equal(CHANS[CH.text].name, 'general');
    calls.length = 0; assert.equal(await T.statPosts({ botToken: 'x', guildId: C.guildId }, at('2026-12-06', '06:00')), 0); assert.equal(calls.length, 0, 'unset: nothing');
  });
});

// ---- tests that need the lane database ----
const dbTest = DB_OK ? test : test.skip;
const TAG = 'dcr' + Date.now().toString(36);
let did = 600000000000000000n + BigInt(Date.now() % 1000000) * 1000n;
async function mkUser(kind, o = {}) {
  const share = o.share !== false; const linked = o.linked !== false;
  const u = await dbm.one("INSERT INTO users(tid, email, pass_hash, settings, status, discord_id, discord_share_wins, role) VALUES($1,$2,'x',$3,$4,$5,$6,$7) RETURNING id, discord_id", [TAG + kind + (o.x || ''), `${TAG}${kind}${o.x || ''}@${kind === 'test' ? 'x.fundedsky.test' : 'example.com'}`, JSON.stringify(kind === 'mock' ? { mock: 'true' } : {}), o.status || 'active', linked ? String(++did) : null, linked && share, o.role || 'trader']);
  return u;
}
async function mkAcct(uid, id, o = {}) {
  await dbm.q("INSERT INTO accounts(id, user_id, plan, size, kind, phase, start_bal, balance, peak_eod, floor, comp, passed_at, funded_at, parent_id) VALUES($1,$2,'prime',$3::int,$4,'active',$3::int,$3::int,$3::int,0,$5,$6::timestamptz,$7::timestamptz,$8)", [TAG + id, uid, o.size || 50000, o.kind || 'evaluation', o.comp || null, o.passed || null, o.funded || null, o.parent || null]);
}
const day = (acct, d, pnl, n = 3) => dbm.q('INSERT INTO days(account_id, day, pnl, n_trades, eod_balance, floor) VALUES($1,$2,$3,$4,0,0)', [TAG + acct, d, pnl, n]);
const pay = (uid, acct, code, amt, ts, st = 'paid') => dbm.q("INSERT INTO payouts(code, account_id, user_id, number, gross, split, amount, status, paid_at) VALUES($1,$2,$3,1,$4,90,$4,$5,$6)", [TAG + code, TAG + acct, uid, amt, st, ts]);
const cleanup = async () => {
  await dbm.q('DELETE FROM payouts WHERE code LIKE $1', [TAG + '%']); await dbm.q('DELETE FROM days_reset WHERE account_id LIKE $1', [TAG + '%']); await dbm.q('DELETE FROM days WHERE account_id LIKE $1', [TAG + '%']);
  await dbm.q('DELETE FROM accounts WHERE id LIKE $1', [TAG + '%']); await dbm.q('DELETE FROM orders WHERE code LIKE $1', [TAG + '%']);
  await dbm.q("DELETE FROM auto_sent WHERE key LIKE 'dc:recog:ms:%' AND split_part(key, ':', 5)::int IN (SELECT id FROM users WHERE tid LIKE $1)", [TAG + '%']);
  await dbm.q('DELETE FROM users WHERE tid LIKE $1', [TAG + '%']);
};

dbTest('ranking SQL: opted-in active real traders only (never staff), competition accounts out, resets in, positive only, % across accounts', async () => {
  try {
    const a = await mkUser('real', { x: 'a' }), b = await mkUser('real', { x: 'b' }), noshare = await mkUser('real', { x: 'ns', share: false }), unlinked = await mkUser('real', { x: 'ul', linked: false });
    const ban = await mkUser('real', { x: 'ban', status: 'banned' }), susp = await mkUser('real', { x: 'sus', status: 'suspended' }), mock = await mkUser('mock'), tst = await mkUser('test'), loser = await mkUser('real', { x: 'lose' });
    const staff = await mkUser('real', { x: 'staff', role: 'support' });
    // a: two accounts (50K +2,000 and 100K +1,000 over two days) = 3,000 / 150,000 = 2.00%; a competition account never counts
    await mkAcct(a.id, 'a1'); await mkAcct(a.id, 'a2', { size: 100000, kind: 'funded' }); await mkAcct(a.id, 'ac', { comp: 'C-1' });
    await day('a1', '2031-03-03', 1500); await day('a1', '2031-03-07', 500); await day('a2', '2031-03-04', 1000); await day('ac', '2031-03-05', 90000);
    await day('a1', '2031-03-08', 300); await day('a1', '2031-02-28', 99999);
    // b: 50K, +1,000 now and +1,500 in an attempt reset since = 5.00%
    await mkAcct(b.id, 'b1'); await day('b1', '2031-03-06', 1000);
    await dbm.q('INSERT INTO days_reset(account_id, attempt, day, pnl, n_trades, eod_balance, floor) VALUES($1,1,$2,1500,2,0,0)', [TAG + 'b1', '2031-03-03']);
    for (const [u, k] of [[noshare, 'ns'], [unlinked, 'ul'], [ban, 'bn'], [susp, 'su'], [mock, 'mk'], [tst, 'ts'], [staff, 'sf']]) { await mkAcct(u.id, k); await day(k, '2031-03-04', 20000); }
    await mkAcct(loser.id, 'lo'); await day('lo', '2031-03-04', -500);
    const mine = new Set([a.id, b.id, noshare.id, unlinked.id, ban.id, susp.id, mock.id, tst.id, loser.id, staff.id]);
    const r = (await T.ranking('2031-03-03', '2031-03-07', 50)).filter((x) => mine.has(x.uid));
    assert.deepEqual(r.map((x) => [x.uid, x.pct]), [[b.id, 5], [a.id, 2]]);
    assert.equal(r[0].discordId, b.discord_id);
    // Trader of the Month gate: a has a funded account; b has neither a payout nor a funded account until paid
    const tomGate = async () => (await T.ranking('2031-03-01', '2031-03-31', 50, "(EXISTS (SELECT 1 FROM payouts p WHERE p.user_id=u.id AND p.status='paid') OR EXISTS (SELECT 1 FROM accounts f WHERE f.user_id=u.id AND f.kind='funded' AND f.comp IS NULL))")).filter((x) => mine.has(x.uid)).map((x) => x.uid);
    assert.deepEqual(await tomGate(), [a.id]);
    await pay(b.id, 'b1', 'bp', 100, '2031-03-20T15:00:00Z', 'approved'); assert.deepEqual(await tomGate(), [a.id], 'an approved payout is not paid');
    await dbm.q("UPDATE payouts SET status='paid' WHERE code=$1", [TAG + 'bp']); assert.deepEqual(await tomGate(), [b.id, a.id]);
    // The real post (the gate in the module): b wins March
    reset(); const keepAll = dbm.all;
    await withDb({ all: async (s, args) => (await keepAll(s, args)).filter((x) => mine.has(x.uid)) }, async () => { assert.equal(await T.tomPost(C, at('2031-04-01', '10:05')), 1); });
    assert.match(to(CH.payouts)[0].body.embeds[0].description, new RegExp(`<@${b.discord_id}>.*March 2031`));
  } finally { await cleanup(); }
});

dbTest('milestones: once per trader, no backlog, sharing real traders only, the last 3 days', async () => {
  const keepSince = await dbm.one("SELECT v FROM kv WHERE k='discord.recog.since'");
  const keepClaim = DC.D.claim, keepRel = DC.D.release, keepTaken = DC.D.taken;
  DC.D.claim = (k) => require('../../server/automations').once(k); DC.D.release = (k) => dbm.q('DELETE FROM auto_sent WHERE key=$1', [k]).then(() => true);
  DC.D.taken = (k) => dbm.one('SELECT 1 FROM auto_sent WHERE key=$1', [k]).then((r) => !!r);
  try {
    await dbm.q("INSERT INTO kv(k,v) VALUES('discord.recog.since', to_jsonb('2031-05-10T00:00:00Z'::text)) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v");
    const now = new Date('2031-05-12T12:00:00Z');
    const a = await mkUser('real', { x: 'a' }), old = await mkUser('real', { x: 'old' }), ns = await mkUser('real', { x: 'ns', share: false }), mock = await mkUser('mock'), tst = await mkUser('test');
    await mkAcct(a.id, 'af', { kind: 'funded' }); await mkAcct(a.id, 'ae', { passed: '2031-05-11T10:00:00Z' }); await mkAcct(a.id, 'ae2', { passed: '2031-05-11T11:00:00Z' });
    // a: first payout 6,000 then 5,000 (crosses $10K), all after since; the first order a year ago
    await pay(a.id, 'af', 'a1', 6000, '2031-05-10T15:00:00Z'); await pay(a.id, 'af', 'a2', 5000, '2031-05-11T15:00:00Z'); await pay(a.id, 'af', 'a3', 99999, '2031-05-11T16:00:00Z', 'approved');
    await dbm.q("INSERT INTO orders(code, user_id, kind, total, status, paid_at) VALUES($1,$2,'evaluation',99,'paid','2030-05-11T09:00:00Z'), ($3,$2,'evaluation',0,'paid','2030-05-01T09:00:00Z')", [TAG + 'o1', a.id, TAG + 'o0']);
    // old: first payout before since (no backlog), then 50K crossed after it
    await mkAcct(old.id, 'of', { kind: 'funded' }); await pay(old.id, 'of', 'o1', 8000, '2031-05-01T15:00:00Z'); await pay(old.id, 'of', 'o2', 45000, '2031-05-11T15:00:00Z');
    // Not shared, mock, test: never
    for (const [u, k] of [[ns, 'n'], [mock, 'm'], [tst, 't']]) { await mkAcct(u.id, k + 'f', { kind: 'funded' }); await pay(u.id, k + 'f', k + 'p', 60000, '2031-05-11T15:00:00Z'); }
    const mine = new Set([a.id, old.id, ns.id, mock.id, tst.id]);
    const got = (await T.milestones('2031-05-10T00:00:00Z', now)).filter((x) => mine.has(x.uid)).map((x) => `${x.uid === a.id ? 'a' : 'old'}:${x.kind}`).sort();
    assert.deepEqual(got, ['a:paid10k', 'a:passed', 'a:payout1', 'a:year1', 'old:paid10k', 'old:paid50k'], 'old crossed $10K and $50K with one payout after the first run; its first payout was before it');
    // Posting: only mine reach the channel (the query is filtered to them)
    reset(); DC.D.claim = (k) => require('../../server/automations').once(k);
    const keepAll = dbm.all;
    await withDb({ all: async (s, args) => (await keepAll(s, args)).filter((x) => x.uid == null || mine.has(x.uid)) }, async () => {
      assert.equal(await T.milestonePosts(C, now), 6); assert.equal(await T.milestonePosts(C, now), 0, 'once');
      assert.equal(await T.milestonePosts(C, new Date('2031-05-12T13:00:00Z')), 0, 'still once later');
    });
    const posts = to(CH.payouts).map((s) => s.body.embeds[0]); assert.equal(posts.length, 6);
    assert.ok(posts.some((e) => e.title === 'First Payout' && e.description.includes(`<@${a.discord_id}>`)));
    assert.ok(!posts.some((e) => e.title === 'First Payout' && e.description.includes(`<@${old.discord_id}>`)), 'no backlog');
    assert.ok(posts.some((e) => e.title === '$50K Paid Out' && e.description.includes(`<@${old.discord_id}>`)));
    assert.ok(!JSON.stringify(posts).match(/6,000|5,000|11,000/), 'no amounts');
    // Older than 3 days: nothing
    assert.equal((await T.milestones('2031-05-10T00:00:00Z', new Date('2031-05-20T00:00:00Z'))).filter((x) => mine.has(x.uid)).length, 0);
  } finally {
    DC.D.claim = keepClaim; DC.D.release = keepRel; DC.D.taken = keepTaken;
    if (keepSince) await dbm.q("UPDATE kv SET v=$1 WHERE k='discord.recog.since'", [JSON.stringify(keepSince.v)]); else await dbm.q("DELETE FROM kv WHERE k='discord.recog.since'");
    await cleanup();
  }
});

dbTest('since: set once on the first run, never moved', async () => {
  const keep = await dbm.one("SELECT v FROM kv WHERE k='discord.recog.since'");
  try {
    await dbm.q("DELETE FROM kv WHERE k='discord.recog.since'"); const s1 = await T.since(); await new Promise((r) => setTimeout(r, 20)); const s2 = await T.since();
    assert.equal(s1.getTime(), s2.getTime()); assert.ok(Math.abs(s1 - Date.now()) < 60000);
  } finally { if (keep) await dbm.q("INSERT INTO kv(k,v) VALUES('discord.recog.since',$1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [JSON.stringify(keep.v)]); else await dbm.q("DELETE FROM kv WHERE k='discord.recog.since'"); }
});

dbTest('month totals and Paid Out total: real traders only, paid only, the UTC month', async () => {
  try {
    const before = await T.paidTotal();
    const real = await mkUser('real', { x: 'r', linked: false }), mock = await mkUser('mock'), tst = await mkUser('test'), ban = await mkUser('real', { x: 'b', status: 'banned', linked: false });
    for (const u of [real, mock, tst, ban]) await mkAcct(u.id, 'f' + u.id, { kind: 'funded' });
    await pay(real.id, 'f' + real.id, 'p1', 1000, '2031-03-01T00:00:00Z'); await pay(real.id, 'f' + real.id, 'p2', 250.5, '2031-03-31T23:00:00Z'); await pay(real.id, 'f' + real.id, 'p3', 7000, '2031-02-28T23:59:00Z');
    await pay(real.id, 'f' + real.id, 'p4', 9000, '2031-03-10T12:00:00Z', 'approved'); await pay(ban.id, 'f' + ban.id, 'p5', 100, '2031-03-10T12:00:00Z');
    await pay(mock.id, 'f' + mock.id, 'p6', 5000, '2031-03-10T12:00:00Z'); await pay(tst.id, 'f' + tst.id, 'p7', 5000, '2031-03-10T12:00:00Z');
    await mkAcct(real.id, 'e1', { passed: '2031-03-05T12:00:00Z' }); await mkAcct(real.id, 'fx', { kind: 'funded', funded: '2031-03-06T12:00:00Z', parent: TAG + 'e1' }); await mkAcct(mock.id, 'e2', { passed: '2031-03-05T12:00:00Z' });
    const t = await T.monthTotals('2031-03-01T00:00:00.000Z', '2031-04-01T00:00:00.000Z');
    assert.deepEqual(t, { payouts: 3, paid: 1350.5, funded: 1, passed: 1 });
    assert.equal(Math.round((await T.paidTotal() - before) * 100) / 100, 1000 + 250.5 + 7000 + 100, 'Paid Out: real paid payouts only (banned traders included: really paid)');
  } finally { await cleanup(); }
});
