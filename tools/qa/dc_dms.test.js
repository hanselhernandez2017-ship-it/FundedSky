#!/usr/bin/env node
// Tests for the phase 3 Discord DMs in server/dc_alerts.js (lane dc-dms): the welcome series, Payout Window Open, the inactivity
// warning and Evaluation Ended. Discord is a local stand-in HTTP server reached through DISCORD_API_BASE (http://127.0.0.1:<port>):
// nothing here reaches Discord.
//
//   node --test tools/qa/dc_dms.test.js                                                            unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_dms.test.js     also the SQL on the database
//
// Database tests run only against a local database (localhost, named fs or fs_<lane>), never in production or on Railway. They add
// their own users and accounts and remove them at the end, with every auto_sent row the run added.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

// ---------- the stand-in Discord ----------
// DMs as in dc_alerts.test.js, plus GET /guilds/<id>/members (ST.members, paged by after and limit; ST.membersStatus answers that
// status instead). ST.refuse: Discord ids that get 50007. ST.down: answer 503.
const ST = { calls: [], refuse: new Set(), down: false, members: [], membersStatus: 0 };
const stand = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
    let j = null; try { j = body ? JSON.parse(body) : null; } catch (e) { j = null; }
    ST.calls.push({ method: req.method, path: req.url, json: j });
    const out = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (ST.down) return out(503, { message: 'down' });
    const g = /^\/guilds\/(\d+)\/members\?limit=(\d+)&after=(\d+)$/.exec(req.url);
    if (req.method === 'GET' && g) {
      if (ST.membersStatus) return out(ST.membersStatus, { message: 'Missing Access', code: 50001 });
      const after = BigInt(g[3]); const lim = Number(g[2]);
      return out(200, ST.members.filter((m) => BigInt(m.user.id) > after).sort((a, b) => (BigInt(a.user.id) < BigInt(b.user.id) ? -1 : 1)).slice(0, lim));
    }
    if (ST.downDm && req.method === 'POST') return out(503, { message: 'down' });
    if (req.method === 'POST' && req.url === '/users/@me/channels') return out(200, { id: 'dm' + j.recipient_id, type: 1 });
    const m = /^\/channels\/dm(\d+)\/messages$/.exec(req.url);
    if (req.method === 'POST' && m) { if (ST.refuse.has(m[1])) return out(403, { message: 'Cannot send messages to this user', code: 50007 }); return out(200, { id: '1', channel_id: 'dm' + m[1] }); }
    out(404, { message: 'Unknown', code: 0 });
  });
});
const dms = () => ST.calls.filter((c) => /^\/channels\/dm\d+\/messages$/.test(c.path));
const dmTo = (id) => dms().filter((c) => c.path === `/channels/dm${id}/messages`);

const DC = require('../../server/discord');
const AL = require('../../server/dc_alerts');
const T = AL._t;
const I = require('../../server/integrations');
const core = require('../../server/core');
const hooks = require('../../server/hooks');
const mail = require('../../server/mail');
const dbm = require('../../server/db');
I.seen = async () => {};
const audits = []; const realAudit = core.audit; const stubAudit = async (...a) => { audits.push(a); }; core.audit = stubAudit;
hooks.stored = async () => ({ botToken: 'stand-in-token', guildId: '111111111111111111' });
DC.D.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2)));
mail.cfg = async () => ({ tpl: {}, state: {}, rules: {}, brand: {} });
const realClaim = DC.D.claim; const realRelease = DC.D.release; const realSince = DC.since;
const useMem = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); return S; };
const NOW = new Date('2026-12-03T15:00:00Z');
const C = { botToken: 'stand-in-token', guildId: '111111111111111111', clientId: '999999999999999999', role_moderator: '222222222222222222', role_admin: '333333333333333333' };
async function withDb(stubs, fn) { const keep = { one: dbm.one, q: dbm.q, all: dbm.all }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
const quiet = async (fn) => { const k = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = k; } };
// A Title Case heading: every word capitalised apart from short joining words
const titleCase = (t) => t.split(' ').every((w) => /^([A-Z0-9$]|of|to|on|the|a|an|and|for|in|or|at|by|has)/.test(w));

test.before(async () => { await new Promise((r) => stand.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + stand.address().port; });
test.beforeEach(() => { T.cursor.clear(); ST.calls.length = 0; ST.refuse.clear(); ST.down = false; ST.downDm = false; ST.members = []; ST.membersStatus = 0; audits.length = 0; T.A.now = () => NOW; });
test.after(async () => { delete process.env.DISCORD_API_BASE; stand.close(); try { await dbm.pool.end(); } catch (e) { /* no database */ } });

// ---------- switches ----------
test('switches: the three new types are on by default, can be switched off, and the welcome series has none', async () => {
  assert.deepEqual(T.MORE, ['paywin', 'idle', 'evalend']);
  for (const t of T.MORE) { assert.ok(T.TYPE_KEYS.includes(t)); assert.equal(T.wants({}, t), true); assert.equal(T.wants({ dcAlerts: { [t]: false } }, t), false); }
  assert.ok(!T.TYPE_KEYS.includes('welcome'));
  assert.deepEqual(Object.keys(T.TYPE_OF).sort(), [...DC.MAIL_KEYS].sort(), 'onMail still maps only the alert emails');
  const U = { id: 1, tid: 'T1', discord_id: '500000000000000001', settings: {} };
  await withDb({ one: async () => U, q: async (sql, p) => { const a = Object.assign({}, U.settings.dcAlerts || {}); if (p[2]) delete a[p[1]]; else a[p[1]] = false; U.settings = { dcAlerts: a }; return {}; }, all: async () => [] }, async () => {
    assert.deepEqual(await T.setAlert({ id: 1 }, { type: 'paywin', on: false }), { ok: true, type: 'paywin', on: false });
    assert.deepEqual(U.settings.dcAlerts, { paywin: false });
    assert.deepEqual(audits[0].slice(1, 4), ['discord.alerts', 'T1', { type: 'paywin', from: true, to: false }]);
    await assert.rejects(T.setAlert({ id: 1 }, { type: 'welcome', on: false }), /Choose one of the Discord alerts/);
  });
});

// ---------- messages ----------
test('messages: Title Case titles, brand blue, plain copy, the right links, no discount or offer', () => {
  const pay = T.payMessage({ id: 'FS-50K-1001' }, { max: 1710, split: 90 });
  assert.equal(pay.title, 'Payout Window Open'); assert.equal(pay.color, 0x7CC4FF);
  assert.match(pay.description, /^FS-50K-1001 can request a payout now\. Up to \$1,710 is available at your 90% split\.\n\n\[Request Payout\]\(.+\/payouts\)$/);
  const edu = T.evalEndMessage({ first: 'Jane' }, { acct: 'FS-50K-1002', size: 50000 }, true);
  assert.equal(edu.title, 'Your Evaluation Has Ended');
  assert.match(edu.description, /^Hi Jane\. Your \$50K evaluation FS-50K-1002 has ended\./);
  assert.match(edu.description, /Education in your dashboard/); assert.match(edu.description, /\[Open Education\]\(.+\/education\)$/);
  const noEdu = T.evalEndMessage({ first: '' }, { acct: 'FS-50K-1002', size: 50000 }, false);
  assert.ok(!/Education/.test(noEdu.description), 'Education switched off: not mentioned'); assert.match(noEdu.description, /^Hi there\./); assert.match(noEdu.description, /\[Open Dashboard\]/);
  // A name cannot format the DM
  assert.ok(!/\*\*/.test(T.evalEndMessage({ first: '**Bo**' }, { acct: 'FS-1', size: 0 }, true).description.split('\n')[0]));
  assert.match(T.evalEndMessage({ first: 'Bo' }, { acct: 'FS-1', size: 0 }, true).description, /^Hi Bo\. Your evaluation FS-1 has ended\./, 'no size: left out');
  const w1 = T.welcomeMessage(1); const w3 = T.welcomeMessage(3);
  assert.equal(w1.title, 'Welcome to the FundedSky Community'); assert.equal(w3.title, 'Link Your FundedSky Account');
  assert.match(w1.footer.text, /1 of 2/); assert.match(w3.footer.text, /last welcome message/);
  for (const m of [w1, w3]) { assert.match(m.description, /Settings › Profile/); assert.match(m.description, /\[Link My Account\]\(.+\/settings\?tab=profile\)$/); }
  for (const m of [pay, edu, noEdu, w1, w3]) {
    assert.ok(titleCase(m.title), 'Title Case: ' + m.title);
    assert.ok(!/(discount|promo|coupon|code|% off|sale|offer)/i.test(m.description + ' ' + ((m.footer || {}).text || '')), 'no offer: ' + m.title);
    assert.ok(m.description.length < 700);
  }
  for (const m of [pay, edu]) assert.match(m.footer.text, /Settings › Profile › Discord Alerts/);
});

// ---------- Evaluation Ended ----------
test('Evaluation Ended: once per account, at most one a day per trader, respects the switch and the back-off', async () => {
  const S = useMem(); S.add('dc:al:evalend:seed'); DC.since = async () => new Date(0);
  const rows = [
    { acct: 'FS-50K-2001', size: 50000, id: 30, tid: 'T30', first: 'Ann', discord_id: '500000000000000030', settings: {} },
    { acct: 'FS-50K-2002', size: 50000, id: 30, tid: 'T30', first: 'Ann', discord_id: '500000000000000030', settings: {} },
    { acct: 'FS-50K-2003', size: 50000, id: 31, tid: 'T31', discord_id: '500000000000000031', settings: { dcAlerts: { evalend: false } } },
    { acct: 'FS-50K-2004', size: 50000, id: 32, tid: 'T32', discord_id: '500000000000000032', settings: { dcDmBlocked: NOW.toISOString() } }
  ];
  try {
    await withDb({ one: async () => null, q: async () => ({}), all: async (sql) => (sql === T.EVALEND_DUE ? rows : []) }, async () => {
      assert.equal(await T.evalEnded(T.pacer(20)), 1);
      assert.equal(await T.evalEnded(T.pacer(20)), 0, 'not again, and the second account waits for tomorrow');
      T.A.now = () => new Date(NOW.getTime() + 86400e3);
      assert.equal(await T.evalEnded(T.pacer(20)), 1, 'the next day: the second account');
    });
  } finally { DC.since = realSince; }
  assert.ok(S.has('dc:al:evalend:FS-50K-2001') && S.has('dc:al:evalend:FS-50K-2002') && !S.has('dc:al:evalend:FS-50K-2003') && !S.has('dc:al:evalend:FS-50K-2004'));
  await DC._idle(); assert.equal(dms().length, 2); assert.equal(dmTo('500000000000000030').length, 2);
  assert.equal(dms()[0].json.embeds[0].title, 'Your Evaluation Has Ended');
});

// ---------- first run after the deploy ----------
test('first run: inactivity warnings and failed evaluations from before the deploy are claimed without a DM', async () => {
  const S = useMem(); DC.since = async () => new Date(0);
  const due = [{ acct: 'FS-50K-2201', size: 50000, id: 50, tid: 'T50', first: 'Cy', discord_id: '500000000000000050', settings: {} }];
  const seedEval = [{ acct: 'FS-50K-2201' }, { acct: 'FS-50K-2202' }, { acct: 'not an account' }];
  const seedIdle = [{ acct: 'FS-50K-2301', day: '2026-11-04' }, { acct: 'FS-50K-2302', day: 'bad' }];
  let seedArgs = null;
  try {
    await withDb({ one: async () => null, q: async () => ({}), all: async (sql, p) => { if (sql === T.EVALEND_SEED || sql === T.IDLE_SEED) { seedArgs = p; return sql === T.EVALEND_SEED ? seedEval : seedIdle; } return sql === T.EVALEND_DUE ? due : []; } }, async () => {
      assert.equal(await T.evalEnded(T.pacer(20)), 0, 'first run: no DM');
      assert.deepEqual(seedArgs, [NOW.toISOString()]);
      assert.ok(S.has('dc:al:evalend:seed') && S.has('dc:al:evalend:FS-50K-2201') && S.has('dc:al:evalend:FS-50K-2202'));
      assert.ok(![...S].some((k) => /not an account/.test(k)));
      assert.equal(await T.evalEnded(T.pacer(20)), 0, 'the seeded account is never sent');
      assert.equal(await T.idleWarnings(T.pacer(20)), 0, 'first run: no DM');
      assert.ok(S.has('dc:al:idle:seed') && S.has('dc:al:idle:FS-50K-2301:2026-11-04') && ![...S].some((k) => /2302/.test(k)));
    });
  } finally { DC.since = realSince; }
  await DC._idle(); assert.equal(dms().length, 0);
  // A seed that fails gives its claim back, so the next run seeds again
  const S2 = useMem();
  await withDb({ one: async () => null, q: async () => ({}), all: async () => { throw new Error('db down'); } }, async () => {
    await assert.rejects(T.evalEnded(T.pacer(20)), /db down/); assert.ok(!S2.has('dc:al:evalend:seed'));
  });
});

// ---------- the welcome series ----------
const D = (h) => new Date(NOW.getTime() - h * 3600e3).toISOString();
const member = (id, joinedHoursAgo, o = {}) => ({ user: Object.assign({ id, username: 'm' + id }, o.user || {}), roles: o.roles || [], joined_at: D(joinedHoursAgo) });
function welcomeDb(state) {
  return {
    one: async (sql, p) => (/FROM kv WHERE k=\$1/.test(sql) ? (state.kv[p[0]] ? { v: state.kv[p[0]] } : null) : null),
    q: async (sql, p) => { if (/INSERT INTO kv/.test(sql)) state.kv[p[0]] = JSON.parse(p[1]); return {}; },
    all: async (sql, p) => {
      if (/FROM users WHERE discord_id = ANY/.test(sql)) return p[0].filter((x) => state.linked.includes(x)).map((x) => ({ discord_id: x }));
      if (/FROM audit WHERE action='discord.link'/.test(sql)) return p[0].filter((x) => state.everLinked.includes(x)).map((x) => ({ d: x, k: null })).concat(p[1].filter((k) => state.dkeys.includes(k)).map((k) => ({ d: null, k })));
      return [];
    }
  };
}
test('welcome: day 1 and day 3 only, after the series began; never bots, staff, the linked or the once-linked; at most 2 ever', async () => {
  const S = useMem(); const st = { kv: {}, linked: ['600000000000000004'], everLinked: ['600000000000000005'], dkeys: [DC.idKey('600000000000000011')] };
  await withDb(welcomeDb(st), async () => {
    // The first run only notes when the series began: nobody already in the server is messaged
    ST.members = [member('600000000000000001', 30)];
    assert.equal(await T.welcome(C, T.pacer(20)), 0); assert.equal(ST.calls.length, 0, 'not even the member list');
    assert.deepEqual(st.kv['dc.alerts.welcome'], { since: NOW.toISOString() }, 'only when the series began');
    // A week on
    st.kv['dc.alerts.welcome'].since = D(24 * 10);
    ST.members = [
      member('600000000000000001', 30), // day 1
      member('600000000000000002', 80), // day 3
      member('600000000000000003', 10), // too soon
      member('600000000000000004', 30), // linked now
      member('600000000000000005', 30), // linked before
      member('600000000000000011', 30), // linked before, data since deleted (keyed hash only)
      member('600000000000000006', 30, { user: { bot: true } }),
      member('600000000000000007', 30, { roles: ['222222222222222222'] }), // Moderator
      member('600000000000000008', 30, { roles: ['333333333333333333'] }), // Admin role
      member('600000000000000009', 24 * 8), // too late for day 3
      member('600000000000000010', 24 * 12), // joined before the series began
      member('999999999999999999', 30) // the bot itself
    ];
    assert.equal(await T.welcome(C, T.pacer(20)), 2);
    assert.equal(await T.welcome(C, T.pacer(20)), 0, 'the same run again: nothing');
    await DC._idle();
    assert.deepEqual(dms().map((c) => c.path).sort(), ['/channels/dm600000000000000001/messages', '/channels/dm600000000000000002/messages']);
    assert.equal(dmTo('600000000000000001')[0].json.embeds[0].title, 'Welcome to the FundedSky Community');
    assert.equal(dmTo('600000000000000002')[0].json.embeds[0].title, 'Link Your FundedSky Account');
    assert.deepEqual(dms()[0].json.allowed_mentions, { parse: [] });
    // Two days on: day 3 for the day 1 member, day 1 for the member who was too new; the day 3 member gets nothing more
    T.A.now = () => new Date(NOW.getTime() + 2 * 86400e3); ST.calls.length = 0;
    assert.equal(await T.welcome(C, T.pacer(20)), 2);
    await DC._idle(); assert.deepEqual(dms().map((c) => c.path).sort(), ['/channels/dm600000000000000001/messages', '/channels/dm600000000000000003/messages']);
    assert.equal(dmTo('600000000000000001')[0].json.embeds[0].title, 'Link Your FundedSky Account');
    // Four days on: the last one, day 3 for the newer member; then nothing for anyone, ever
    T.A.now = () => new Date(NOW.getTime() + 4 * 86400e3); ST.calls.length = 0;
    assert.equal(await T.welcome(C, T.pacer(20)), 1); await DC._idle(); assert.deepEqual(dms().map((c) => c.path), ['/channels/dm600000000000000003/messages']);
    for (const d of [5, 6]) { T.A.now = () => new Date(NOW.getTime() + d * 86400e3); assert.equal(await T.welcome(C, T.pacer(20)), 0); }
    // Linking stops the series
    T.A.now = () => NOW; ST.calls.length = 0; ST.members = [member('600000000000000020', 30)]; st.linked.push('600000000000000020');
    assert.equal(await T.welcome(C, T.pacer(20)), 0);
  });
  // The claims hold a keyed hash, never the Discord id
  assert.ok(S.has(T.welcomeKey(1, '600000000000000001')) && S.has(T.welcomeKey(3, '600000000000000001')) && S.has(T.welcomeKey(3, '600000000000000002')));
  assert.ok(![...S].some((k) => /6000000000000000/.test(k)));
});
test('welcome: DMs closed on day 1 means no day 3; Discord down gives the claim back; a 403 member list sends nothing', async () => {
  const S = useMem(); const st = { kv: { 'dc.alerts.welcome': { since: D(24 * 10), after: '0' } }, linked: [], everLinked: [], dkeys: [] };
  await withDb(welcomeDb(st), async () => {
    ST.members = [member('600000000000000031', 30)]; ST.refuse.add('600000000000000031');
    assert.equal(await T.welcome(C, T.pacer(20)), 0);
    assert.ok(S.has(T.welcomeKey(1, '600000000000000031')) && S.has(T.welcomeKey(3, '600000000000000031')), 'both used up');
    ST.refuse.clear(); T.A.now = () => new Date(NOW.getTime() + 2 * 86400e3); ST.calls.length = 0;
    assert.equal(await T.welcome(C, T.pacer(20)), 0); assert.equal(dms().length, 0);
    // Down: the claim goes back and the next run sends it
    T.A.now = () => NOW; ST.members = [member('600000000000000032', 30)];
    ST.downDm = true;
    try { assert.equal(await quiet(() => T.welcome(C, T.pacer(20))), 0); } finally { ST.downDm = false; }
    assert.ok(!S.has(T.welcomeKey(1, '600000000000000032')), 'claim given back');
    assert.equal(await T.welcome(C, T.pacer(20)), 1);
    // The Server Members intent off: nothing, quietly (dc_safety posts the Mod Log note)
    ST.membersStatus = 403; ST.members = [member('600000000000000033', 30)]; ST.calls.length = 0;
    assert.equal(await T.welcome(C, T.pacer(20)), 0); assert.equal(dms().length, 0);
  });
});
test('welcome: pages through the member list from its own cursor, and the budget caps a run', async () => {
  useMem(); const st = { kv: { 'dc.alerts.welcome': { since: D(24 * 10), after: '0' } }, linked: [], everLinked: [], dkeys: [] };
  // 2,500 members, 25 of them on day 1: three pages, all in one run
  ST.members = Array.from({ length: 2500 }, (_, i) => member(String(700000000000000000n + BigInt(i)), i % 100 === 0 ? 30 : 24 * 9));
  await withDb(welcomeDb(st), async () => {
    assert.equal(await T.welcome(C, T.pacer(20)), 20, 'at most 20 a run');
    assert.equal(ST.calls.filter((c) => c.method === 'GET').length, 3);
    assert.equal(T.cursor.get(C.guildId), '0', 'a full pass starts again next run');
    assert.deepEqual(st.kv['dc.alerts.welcome'], { since: D(24 * 10) }, 'the old stored cursor is dropped: no Discord id kept between runs');
    assert.equal(await T.welcome(C, T.pacer(20)), 5, 'the rest next run');
  });
  // The dc_safety scan is untouched: its own cursor and throttle keys are not this one
  assert.ok(!('dc.safety.cursor' in st.kv));
});

// ---------- tick ----------
test('tick: one step failing does not stop the others; mock data paths return quietly', async () => {
  const S = useMem(); S.add('dc:al:evalend:seed'); S.add('dc:al:idle:seed'); DC.since = async () => new Date(0);
  const rows = [{ acct: 'FS-50K-2101', size: 50000, id: 40, tid: 'T40', discord_id: '500000000000000040', settings: {} }];
  try {
    await withDb({ one: async () => null, q: async () => ({}), all: async (sql) => { if (sql === T.IDLE_DUE) throw new Error('boom'); return sql === T.EVALEND_DUE ? rows : []; } }, async () => {
      assert.equal(await quiet(() => AL.tick(C)), 1);
    });
  } finally { DC.since = realSince; }
});

// ---------- database ----------
const dbTest = DB_OK ? test : test.skip;
dbTest('database: payout window, inactivity and evaluation ended through the real SQL; mock, test and unlinked traders get nothing', async () => {
  DC.D.claim = realClaim; DC.D.release = realRelease; DC.since = async () => new Date('2026-01-01T00:00:00Z'); core.audit = realAudit;
  const t0 = (await dbm.one('SELECT now() AS t')).t; const realNow = new Date(); T.A.now = () => realNow;
  const tag = 'dcdm' + Date.now().toString(36); const ids = []; const accts = [];
  const did = (n) => String(BigInt('480000000000000000') + BigInt(Date.now() % 1e9) * 100n + BigInt(n));
  const mk = async (n, o) => { const r = await dbm.one(`INSERT INTO users(tid, email, pass_hash, first, role, kyc_status, status, settings, discord_id) VALUES($1, $2, 'x', 'Test', 'trader', 'verified', $3, $4, $5) RETURNING id`, [`${tag}-${n}`, o.email || `${tag}-${n}@example.invalid`, o.status || 'active', JSON.stringify(o.settings || {}), o.discord || null]); ids.push(r.id); return r.id; };
  const acct = async (uid, n, o) => {
    const id = `FS-${tag}-${n}`.toUpperCase(); accts.push(id);
    await dbm.q(`INSERT INTO accounts(id, user_id, plan, size, kind, phase, start_bal, balance, peak_eod, floor, cycle_profit_start, cycle_win_days, cycle_best, payout_count, last_trade_at, breached_at, sim, comp, created_at)
      VALUES($1, $2, 'essential', 50000, $3, $4, 50000, $5, $5, 47500, 50000, $6, $7, $8, $9, $10, $11::jsonb, $12, $13)`,
      [id, uid, o.kind || 'funded', o.phase || 'active', o.balance || 52000, o.win != null ? o.win : 5, o.best != null ? o.best : 500, o.count || 0, o.last || null, o.breached || null, JSON.stringify(o.sim || {}), o.comp || null, o.created || realNow]);
    return id;
  };
  const ago = (days) => new Date(realNow.getTime() - days * 86400e3);
  const ann = did(1), bob = did(2), mok = did(3), tst = did(4), off = did(5);
  const uAnn = await mk('ann', { discord: ann }); const uBob = await mk('bob', { discord: bob });
  const uMock = await mk('mock', { discord: mok, settings: { mock: true } }); const uTest = await mk('test', { discord: tst, email: `${tag}@x.fundedsky.test` });
  const uUnl = await mk('unlinked', {}); const uOff = await mk('off', { discord: off, settings: { dcAlerts: { paywin: false, idle: false, evalend: false } } });
  let seeded = false; const has = async (k) => !!(await dbm.one('SELECT 1 FROM auto_sent WHERE key=$1', [k]));
  try {
    // Payout window: eligible funded accounts (essential: 5 winning days, best day at or under 40%, $100 buffer)
    const pa = await acct(uAnn, 'p1', {}); const pNot = await acct(uAnn, 'p2', { win: 1 });
    const pMock = await acct(uMock, 'p3', {}); const pTest = await acct(uTest, 'p4', {}); const pUnl = await acct(uUnl, 'p5', {}); const pOff = await acct(uOff, 'p6', {});
    // A payout in review on Bob's account: not eligible while it is open
    const pBob = await acct(uBob, 'p7', {});
    // The first run ever (no seed yet in this database): every open window is used up without a DM
    if (!(await has('dc:al:paywin:seed'))) {
      seeded = true; ST.calls.length = 0; await T.payWindows(T.pacer(50)); await DC._idle();
      assert.equal(dms().length, 0, 'first run: no DMs'); assert.ok(await has('dc:al:paywin:seed') && await has(`dc:al:paywin:${pa}:0`));
      await dbm.q("DELETE FROM auto_sent WHERE key LIKE 'dc:al:paywin:%' AND key <> 'dc:al:paywin:seed' AND key LIKE ANY($1)", [accts.map((x) => '%' + x + '%')]);
    }
    await dbm.q("INSERT INTO payouts(code, user_id, account_id, number, amount, gross, split, status) VALUES($1, $2, $3, 1, 100, 111.11, 90, 'requested')", ['PO-' + tag.toUpperCase(), uBob, pBob]);
    ST.calls.length = 0;
    await T.payWindows(T.pacer(50)); await T.payWindows(T.pacer(50)); await DC._idle();
    assert.equal(dmTo(ann).length, 1, 'one DM for the eligible account, once'); assert.match(dmTo(ann)[0].json.embeds[0].description, new RegExp(pa + ' can request a payout now'));
    for (const x of [mok, tst, off]) assert.equal(dmTo(x).length, 0, x);
    assert.equal(dmTo(bob).length, 0, 'a payout already in review'); assert.ok(!(await has(`dc:al:paywin:${pBob}:0`)), 'not claimed: it can open once the payout is settled');
    assert.ok(await has(`dc:al:paywin:${pa}:0`)); assert.ok(!(await has(`dc:al:paywin:${pNot}:0`)), 'not eligible: no claim');
    assert.ok(await has(`dc:al:paywin:${pUnl}:0`) && await has(`dc:al:paywin:${pOff}:0`), 'unlinked and switched off: the window is used up quietly');
    assert.ok(!(await has(`dc:al:paywin:${pMock}:0`)) && !(await has(`dc:al:paywin:${pTest}:0`)), 'mock and test traders are never looked at');
    // The next window (a payout was paid): one more DM
    await dbm.q('UPDATE accounts SET payout_count=1 WHERE id=$1', [pa]); ST.calls.length = 0;
    await T.payWindows(T.pacer(50)); await DC._idle(); assert.equal(dmTo(ann).length, 1); assert.ok(await has(`dc:al:paywin:${pa}:1`));

    // The first run ever of the inactivity and Evaluation Ended DMs: what is already there is used up without a DM
    const lastDay = (id) => dbm.one('SELECT * FROM accounts WHERE id=$1', [id]).then((a) => require('../../server/automations').lastActive(a).toISOString().slice(0, 10));
    if (!(await has('dc:al:idle:seed'))) {
      const old = await acct(uAnn, 'i0', { kind: 'evaluation', last: ago(27), created: ago(40) }); await dbm.q('INSERT INTO auto_sent(key) VALUES($1)', [`idlewarn:${old}:${await lastDay(old)}`]);
      ST.calls.length = 0; await T.idleWarnings(T.pacer(50)); await T.idleWarnings(T.pacer(50)); await DC._idle();
      assert.equal(dmTo(ann).length, 0, 'first run: no inactivity DM'); assert.ok(await has('dc:al:idle:seed') && await has(`dc:al:idle:${old}:${await lastDay(old)}`));
    }
    if (!(await has('dc:al:evalend:seed'))) {
      const old = await acct(uAnn, 'e0', { kind: 'evaluation', phase: 'breached', breached: new Date(realNow.getTime() - 3 * 3600e3) });
      const soon = await acct(uAnn, 'e00', { kind: 'evaluation', phase: 'breached', breached: new Date(realNow.getTime() - 600e3) });
      ST.calls.length = 0; await T.evalEnded(T.pacer(50)); await T.evalEnded(T.pacer(50)); await DC._idle();
      assert.equal(dmTo(ann).length, 0, 'first run: no Evaluation Ended DM, and none later for the evaluations already failed');
      assert.ok(await has('dc:al:evalend:seed') && await has('dc:al:evalend:' + old) && await has('dc:al:evalend:' + soon));
    }
    // Inactivity: an evaluation with no trade for 27 days (essential: closes after 29), warned by automations.js
    const ia = await acct(uAnn, 'i1', { kind: 'evaluation', last: ago(27), created: ago(40) });
    const iTraded = await acct(uAnn, 'i2', { kind: 'evaluation', last: ago(1), created: ago(40) });
    const iMock = await acct(uMock, 'i3', { kind: 'evaluation', last: ago(27), created: ago(40) });
    const iOff = await acct(uOff, 'i4', { kind: 'evaluation', last: ago(27), created: ago(40) });
    for (const id of [ia, iMock, iOff]) await dbm.q('INSERT INTO auto_sent(key) VALUES($1)', [`idlewarn:${id}:${await lastDay(id)}`]);
    // The trader traded after the warning: the old stretch's warning does not count
    await dbm.q('INSERT INTO auto_sent(key) VALUES($1)', [`idlewarn:${iTraded}:${ago(27).toISOString().slice(0, 10)}`]);
    ST.calls.length = 0; await T.idleWarnings(T.pacer(50)); await T.idleWarnings(T.pacer(50)); await DC._idle();
    assert.equal(dmTo(ann).length, 1, 'one inactivity DM'); const e = dmTo(ann)[0].json.embeds[0];
    assert.equal(e.title, 'Account Closing for Inactivity'); assert.match(e.description, new RegExp(ia + ' closes in 2 days\\.')); assert.match(e.description, /No trades for 27 days\./);
    assert.ok(e.url.includes('/account?acct=' + ia));
    for (const x of [mok, off]) assert.equal(dmTo(x).length, 0);
    assert.ok(await has(`dc:al:idle:${ia}:${await lastDay(ia)}`));

    // Evaluation ended: 3 hours ago (sent); 1 hour ago (not yet); closed by staff; a competition; 3 days ago; mock
    const e1 = await acct(uAnn, 'e1', { kind: 'evaluation', phase: 'breached', breached: new Date(realNow.getTime() - 3 * 3600e3) });
    const eSoon = await acct(uBob, 'e2', { kind: 'evaluation', phase: 'breached', breached: new Date(realNow.getTime() - 3600e3) });
    const eStaff = await acct(uBob, 'e3', { kind: 'evaluation', phase: 'breached', breached: new Date(realNow.getTime() - 3 * 3600e3), sim: { staffClosed: true } });
    const eOld = await acct(uBob, 'e5', { kind: 'evaluation', phase: 'breached', breached: ago(3) });
    const eMock = await acct(uMock, 'e6', { kind: 'evaluation', phase: 'breached', breached: new Date(realNow.getTime() - 3 * 3600e3) });
    const due = (await dbm.all(T.EVALEND_DUE, [realNow.toISOString(), '2026-01-01T00:00:00Z'])).map((r) => r.acct).filter((x) => accts.includes(x));
    assert.deepEqual(due, [e1], 'only the failed evaluation 2 to 48 hours ago, by a real linked trader');
    ST.calls.length = 0; await T.evalEnded(T.pacer(50)); await T.evalEnded(T.pacer(50)); await DC._idle();
    assert.equal(dmTo(ann).length, 1); assert.equal(dmTo(ann)[0].json.embeds[0].title, 'Your Evaluation Has Ended');
    assert.equal(dmTo(bob).length + dmTo(mok).length, 0);
    void eSoon; void eStaff; void eOld; void eMock;

    // Back-off through the real SQL: Discord refuses Bob, then the window and the warning wait out the 7 days
    ST.refuse.add(bob);
    const pB2 = await acct(uBob, 'p8', {}); await T.payWindows(T.pacer(50));
    assert.ok((await dbm.one('SELECT settings FROM users WHERE id=$1', [uBob])).settings.dcDmBlocked, 'backed off');
    assert.ok(await has(`dc:al:paywin:${pB2}:0`), 'a refusal keeps the claim');
    assert.deepEqual((await dbm.all('SELECT action FROM audit WHERE target=$1', [`${tag}-bob`])).map((r) => r.action), ['discord.alerts.blocked']);
  } finally {
    await dbm.q('DELETE FROM payouts WHERE user_id = ANY($1)', [ids]);
    if (seeded) await dbm.q("DELETE FROM auto_sent WHERE key='dc:al:paywin:seed'");
    await dbm.q("DELETE FROM auto_sent WHERE at >= $1 AND (key LIKE 'dc:al:%' OR key LIKE 'idlewarn:%') AND key <> 'dc:al:paywin:seed'", [t0]);
    await dbm.q("DELETE FROM auto_sent WHERE key LIKE ANY($1)", [accts.map((a) => '%' + a + '%')]);
    await dbm.q('DELETE FROM audit WHERE target LIKE $1', [tag + '-%']);
    await dbm.q('DELETE FROM accounts WHERE id = ANY($1)', [accts]); await dbm.q('DELETE FROM users WHERE id = ANY($1)', [ids]);
    DC.since = realSince; core.audit = stubAudit; T.A.now = () => NOW;
  }
  assert.equal((await dbm.one('SELECT count(*)::int n FROM users WHERE tid LIKE $1', [tag + '-%'])).n, 0, 'users removed');
});
dbTest('database: the welcome series skips members linked now or before, through the real SQL', async () => {
  DC.D.claim = realClaim; DC.D.release = realRelease; T.A.now = () => NOW;
  const tag = 'dcwl' + Date.now().toString(36); const base = BigInt('470000000000000000') + BigInt(Date.now() % 1e9) * 100n;
  const now1 = String(base + 1n), before = String(base + 2n), fresh = String(base + 3n);
  const u = await dbm.one(`INSERT INTO users(tid, email, pass_hash, first, role, status, discord_id) VALUES($1, $2, 'x', 'Test', 'trader', 'active', $3) RETURNING id`, [`${tag}-a`, `${tag}-a@example.invalid`, now1]);
  await dbm.q("INSERT INTO audit(action, target, meta) VALUES('discord.link', $1, $2::jsonb)", [`${tag}-b`, JSON.stringify({ discord: before })]);
  const keep = await dbm.one("SELECT v FROM kv WHERE k='dc.alerts.welcome'");
  try {
    await dbm.q("INSERT INTO kv(k,v) VALUES('dc.alerts.welcome', $1::jsonb) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [JSON.stringify({ since: D(24 * 10), after: '0' })]);
    ST.members = [member(now1, 30), member(before, 30), member(fresh, 30)];
    assert.deepEqual(await T.welcomeDue(C), [{ id: fresh, n: 1 }]);
  } finally {
    await dbm.q("DELETE FROM kv WHERE k='dc.alerts.welcome'"); if (keep) await dbm.q("INSERT INTO kv(k,v) VALUES('dc.alerts.welcome', $1::jsonb)", [JSON.stringify(keep.v)]);
    await dbm.q('DELETE FROM audit WHERE target LIKE $1', [tag + '-%']); await dbm.q('DELETE FROM users WHERE id=$1', [u.id]);
  }
});
