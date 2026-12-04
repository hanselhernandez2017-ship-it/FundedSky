#!/usr/bin/env node
// Tests for the phase-2 auto roles in server/discord.js (lane dc-roles). fetch is mocked: nothing here ever reaches Discord.
//
//   node --test tools/qa/dc_roles.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_roles.test.js   also ROLE_SQL on the database
//
// Covers: decide() for each role (size, Paid Out / 5x / 10x highest only, Champion, Veteran), Share My Wins off taking the
// milestone and Champion roles off, an unset role key skipped, a size role whose size left the catalog taken off (and never given),
// banned and suspended traders, mock or test traders, unlink taking every managed role off, the role-order check in Test, the
// "Staff never DM you first" text, and the batched SQL (one query per run, no query per trader). The database test runs inside a
// transaction that is always rolled back, only against a local database (localhost, named fs or fs_<lane>).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
delete process.env.DISCORD_API_BASE;

const DC = require('../../server/discord');
const I = require('../../server/integrations');
const core = require('../../server/core');
const dbm = require('../../server/db');
I.seen = async () => {};
core.audit = async () => {};
DC.D.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20)));
const KEEP_CAT = require('../../server/catalog').DEFAULT_CATALOG;
const catOf = (sizes) => ({ plans: [{ id: 'prime', sizes: sizes.map((size) => ({ size })) }] });

async function withDb(stubs, fn) { const keep = { one: dbm.one, q: dbm.q, all: dbm.all }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
function mockFetch(handler) {
  const calls = [];
  global.fetch = async (url, init = {}) => {
    assert.ok(String(url).startsWith('https://discord.com/api/v10/'), 'only Discord API addresses: ' + url);
    calls.push({ url: String(url), method: init.method, body: init.body ? String(init.body) : '' });
    const r = await handler(String(url).replace('https://discord.com/api/v10', ''), init);
    const st = r.status || 200;
    return new Response(st === 204 ? null : JSON.stringify(r.json === undefined ? {} : r.json), { status: st, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}
const G = '111111111111111111';
const C = { botToken: 'unit-test-token', guildId: G, appId: '600000000000000001', role_member: '400000000000000001', role_evaluation: '400000000000000002', role_funded: '400000000000000003', role_moderator: '400000000000000004',
  role_paid1: '400000000000000011', role_paid5: '400000000000000015', role_paid10: '400000000000000020', role_champion: '400000000000000030', role_veteran: '400000000000000040', role_live_ping: '400000000000000050',
  role_size_25000: '400000000000025000', role_size_50000: '400000000000050000' };
const RID = Object.fromEntries(Object.entries(C).filter(([k]) => k.startsWith('role_')).map(([k, v]) => [v, k.slice(5)]));
// What the calls did, as 'PUT paid1' / 'DELETE champion' (role keys, sorted)
const acts = (calls) => calls.filter((x) => /\/roles\/\d+$/.test(x.url)).map((x) => `${x.method} ${RID[x.url.split('/').pop()] || x.url.split('/').pop()}`).sort();
// Runs the 15-minute sync (force false) or the nightly one over rows, recording the SQL and the discord_roles written
async function runSync(rows, opt = {}) {
  const cfgKeep = I.cfg; const catKeep = core.catalog; I.cfg = async () => opt.c || C; core.catalog = async () => (opt.cat === undefined ? catOf([25000, 50000]) : opt.cat);
  const seen = { all: [], one: [], q: [], saved: {} };
  const stubs = { all: async (s, p) => { seen.all.push([s, p]); return rows; }, one: async (s, p) => { seen.one.push([s, p]); return null; },
    q: async (s, p) => { seen.q.push([s, p]); if (/^UPDATE users SET discord_roles=\$2/.test(s)) seen.saved[p[0]] = JSON.parse(p[1]); return { rowCount: 1 }; } };
  await DC._idle(); const calls = mockFetch(opt.fetch || (() => ({ status: 204 })));
  try { seen.n = await withDb(stubs, () => DC.syncAll(!!opt.force)); } finally { I.cfg = cfgKeep; core.catalog = catKeep; }
  return Object.assign(seen, { calls, acts: acts(calls) });
}
const row = (o) => Object.assign({ id: 1, tid: 'T-1', discord_id: '500000000000000001', status: 'active', real: true, discord_roles: ['member'], discord_left_at: null, ev: false, fu: false, sizes: [], paid: 0, champ: false, vet: false, share: false }, o);

test.before(() => { I.dcSizesFrom(catOf([25000, 50000]), {}); });
test.after(() => { I.dcSizesFrom(KEEP_CAT, {}); });

// ---------- decide ----------
test('decide: a size role for each size among the open accounts', () => {
  const k = DC.MANAGED(); assert.deepEqual(k.filter((x) => /^size_/.test(x)), ['size_25000', 'size_50000']);
  const w = DC.decide(row({ fu: true, sizes: [50000] }), k);
  assert.equal(w.size_50000, true); assert.equal(w.size_25000, false); assert.equal(w.funded, true);
  const two = DC.decide(row({ ev: true, fu: true, sizes: [25000, 50000] }), k); assert.equal(two.size_25000, true); assert.equal(two.size_50000, true);
  assert.equal(DC.decide(row({ sizes: [] }), k).size_50000, false, 'no open account, no size role');
  assert.deepEqual(Object.keys(w).sort(), k.slice().sort(), 'one answer for every key asked about');
});
test('decide: payout milestones give only the highest reached, and only with Share My Wins on', () => {
  const k = DC.MANAGED(); const ms = (paid, share = true, keys = k) => ['paid1', 'paid5', 'paid10'].filter((x) => DC.decide(row({ paid, share }), keys)[x]);
  assert.deepEqual(ms(0), []); assert.deepEqual(ms(1), ['paid1']); assert.deepEqual(ms(4), ['paid1']);
  assert.deepEqual(ms(5), ['paid5']); assert.deepEqual(ms(9), ['paid5']); assert.deepEqual(ms(10), ['paid10']); assert.deepEqual(ms(37), ['paid10']);
  assert.deepEqual(ms(12, false), [], 'Share My Wins off: none');
  assert.deepEqual(ms(12, true, k.filter((x) => x !== 'paid10')), ['paid5'], 'Paid 10x not picked in Settings: the highest picked one reached');
});
test('decide: Competition Champion only with Share My Wins on; Veteran by the first paid order', () => {
  const k = DC.MANAGED();
  assert.equal(DC.decide(row({ champ: true, share: true }), k).champion, true);
  assert.equal(DC.decide(row({ champ: true, share: false }), k).champion, false);
  assert.equal(DC.decide(row({ champ: false, share: true }), k).champion, false);
  assert.equal(DC.decide(row({ vet: true }), k).veteran, true, 'Veteran does not need Share My Wins');
  assert.equal(DC.decide(row({ vet: false }), k).veteran, false);
  const off = DC.decide(row({ share: false, paid: 12, champ: true, vet: true, sizes: [25000] }), k);
  assert.equal(off.veteran, true); assert.equal(off.size_25000, true); assert.equal(off.paid10, false); assert.equal(off.champion, false);
});
test('decide: banned keeps nothing, suspended keeps Member only, mock or test traders get no phase-2 role', () => {
  const k = DC.MANAGED(); const full = { ev: true, fu: true, sizes: [25000, 50000], paid: 12, champ: true, vet: true, share: true };
  const on = (w) => Object.keys(w).filter((x) => w[x]).sort();
  assert.deepEqual(on(DC.decide(row(full), k)), ['champion', 'evaluation', 'funded', 'member', 'paid10', 'size_25000', 'size_50000', 'veteran']);
  assert.deepEqual(on(DC.decide(row(Object.assign({ status: 'banned' }, full)), k)), []);
  assert.deepEqual(on(DC.decide(row(Object.assign({ status: 'suspended' }, full)), k)), ['member']);
  assert.deepEqual(on(DC.decide(row(Object.assign({ real: false }, full)), k)), ['evaluation', 'funded', 'member'], 'phase-1 roles unchanged for them');
  assert.deepEqual(on(DC.decide(null, k)), []);
});

// ---------- sync ----------
test('sync: Share My Wins off takes the milestone and Champion roles off, and nothing else', async () => {
  const r = await runSync([row({ fu: true, sizes: [50000], paid: 6, champ: true, vet: true, share: false, discord_roles: ['member', 'funded', 'size_50000', 'veteran', 'paid5', 'champion'] })]);
  assert.deepEqual(r.acts, ['DELETE champion', 'DELETE paid5']);
  assert.deepEqual(r.saved[1].sort(), ['funded', 'member', 'size_50000', 'veteran']);
});
test('sync: Share My Wins on gives the highest milestone and takes the lower one off', async () => {
  const r = await runSync([row({ fu: true, sizes: [50000], paid: 5, share: true, discord_roles: ['member', 'funded', 'size_50000', 'paid1'] })]);
  assert.deepEqual(r.acts, ['DELETE paid1', 'PUT paid5']);
});
test('sync: a role key not picked in Settings is skipped (never sent, never recorded)', async () => {
  const c = Object.assign({}, C); delete c.role_veteran; delete c.role_paid10; c.role_size_25000 = '';
  const r = await runSync([row({ ev: true, sizes: [25000], paid: 11, share: true, vet: true, discord_roles: ['member'] })], { c });
  assert.deepEqual(r.acts, ['PUT evaluation', 'PUT paid5']);
  assert.deepEqual(r.saved[1].sort(), ['evaluation', 'member', 'paid5']);
  const again = await runSync([row({ ev: true, sizes: [25000], paid: 11, share: true, vet: true, discord_roles: ['evaluation', 'member', 'paid5'] })], { c });
  assert.equal(again.calls.length, 0, 'the 15-minute run leaves a settled trader alone'); assert.equal(again.n, 0);
});
test('sync: a size role whose size left the catalog (role ID still saved) is taken off, never given', async () => {
  I.dcSizesFrom(catOf([25000]), { role_size_50000: C.role_size_50000 });
  try {
    assert.ok(DC.MANAGED().includes('size_50000'), 'still managed while its role ID is saved');
    const K = DC.roleKeys(C, new Set([25000])); assert.ok(K.manage.includes('size_50000')); assert.ok(!K.give.includes('size_50000')); assert.ok(K.give.includes('size_25000'));
    const r = await runSync([row({ fu: true, sizes: [50000], discord_roles: ['member', 'funded', 'size_50000'] }), row({ id: 2, discord_id: '500000000000000002', fu: true, sizes: [50000], discord_roles: ['member', 'funded'] })], { cat: catOf([25000]) });
    assert.deepEqual(r.acts, ['DELETE size_50000']); assert.deepEqual(r.saved[1].sort(), ['funded', 'member']); assert.equal(r.saved[2], undefined, 'trader 2 already right');
    // the nightly check finds it on a member who was never recorded with it and takes it off
    const n = await runSync([row({ fu: true, sizes: [50000], discord_roles: ['member', 'funded'] })], { cat: catOf([25000]), force: true, fetch: (p, init) => (init.method === 'GET' ? { status: 200, json: { roles: [C.role_member, C.role_funded, C.role_size_50000] } } : { status: 204 }) });
    assert.deepEqual(n.acts, ['DELETE size_50000']);
    // a catalog that cannot be read: size roles still follow the open accounts
    const u = await runSync([row({ fu: true, sizes: [50000], discord_roles: ['member', 'funded'] })], { cat: null });
    assert.deepEqual(u.acts, ['PUT size_50000']);
  } finally { I.dcSizesFrom(catOf([25000, 50000]), {}); }
});
test('sync: a banned trader gets no role and loses every one; a mock trader gets no phase-2 role', async () => {
  const b = await runSync([row({ status: 'banned', fu: true, sizes: [25000], paid: 3, champ: true, vet: true, share: true, discord_roles: ['member', 'funded', 'size_25000', 'paid1', 'champion', 'veteran'] })]);
  assert.deepEqual(b.acts, ['DELETE champion', 'DELETE funded', 'DELETE member', 'DELETE paid1', 'DELETE size_25000', 'DELETE veteran']);
  const nb = await runSync([row({ status: 'banned', fu: true, sizes: [25000], paid: 3, vet: true, share: true })], { force: true, fetch: (p, init) => (init.method === 'GET' ? { status: 200, json: { roles: [] } } : { status: 204 }) });
  assert.ok(!nb.calls.some((x) => x.method === 'PUT'), 'nothing given'); assert.deepEqual(nb.saved[1], []);
  const m = await runSync([row({ real: false, fu: true, sizes: [25000], paid: 3, vet: true, share: true, discord_roles: ['member'] })]);
  assert.deepEqual(m.acts, ['PUT funded']);
});
test('sync: batched SQL, one query for every linked trader and no read per trader', async () => {
  const rows = Array.from({ length: 40 }, (_, i) => row({ id: i + 1, tid: 'T-' + (i + 1), discord_id: String(500000000000000100 + i), fu: true, sizes: [i % 2 ? 25000 : 50000], paid: i % 12, share: i % 3 === 0, vet: i % 5 === 0, champ: i === 7, discord_roles: ['member'] }));
  const r = await runSync(rows);
  assert.equal(r.all.length, 1, 'one SELECT for the whole run'); assert.equal(r.all[0][0], DC.ROLE_SQL); assert.equal(r.all[0][1], undefined);
  assert.equal(r.one.length, 0, 'no read per trader'); assert.ok(r.q.every(([s]) => /^UPDATE users SET discord_roles=\$2/.test(s)), 'only the writes of what changed'); assert.equal(r.q.length, 40);
  // One statement: users read once, the per-trader parts are subqueries on user_id inside it, and ' AND u.id=$1' can be added
  const S = DC.ROLE_SQL;
  assert.equal((S.match(/FROM users u\b/g) || []).length, 1); assert.ok(!/;/.test(S)); assert.ok(!/\$\d/.test(S), 'no parameters of its own');
  assert.match(S, /WHERE u\.discord_id IS NOT NULL$/); for (const t of ['accounts a', 'payouts p', 'orders o']) assert.match(S, new RegExp(`FROM ${t} WHERE \\w\\.user_id=u\\.id`));
  for (const col of ['sizes', 'paid', 'champ', 'vet', 'share', '"real"', 'ev', 'fu']) assert.match(S, new RegExp(`\\s${col}(,|\\s)`), col);
});

// ---------- unlink, re-link, data deletion ----------
test('dropRoles (unlink, re-link, data deletion): every managed role with a role picked, saved size roles included', async () => {
  I.dcSizesFrom(catOf([25000]), { role_size_50000: C.role_size_50000 });
  try {
    await DC._idle(); const calls = mockFetch(() => ({ status: 204 }));
    const left = await withDb({ one: async () => null }, () => DC.dropRoles(C, '500000000000000001', 'Unlinked', true, true));
    assert.deepEqual(left, []);
    assert.deepEqual(acts(calls), ['DELETE champion', 'DELETE evaluation', 'DELETE funded', 'DELETE member', 'DELETE paid1', 'DELETE paid10', 'DELETE paid5', 'DELETE size_25000', 'DELETE size_50000', 'DELETE veteran']);
    assert.ok(!acts(calls).some((x) => /moderator|live_ping/.test(x)), 'Moderator and Live Ping are not role sync roles');
    // Member stays for someone who clicked I Agree to the Rules themselves
    calls.length = 0; await withDb({ one: async () => ({ '?column?': 1 }) }, () => DC.dropRoles(C, '500000000000000001', 'Unlinked', true, true));
    assert.ok(!acts(calls).includes('DELETE member')); assert.equal(acts(calls).length, 9);
  } finally { I.dcSizesFrom(catOf([25000, 50000]), {}); }
});

test('dropRoles: reads the member once and removes only the managed roles they hold; 404 removes nothing; a failed read removes all', async () => {
  I.dcSizesFrom(catOf([25000]), { role_size_50000: C.role_size_50000 });
  const run = async (onGet) => { await DC._idle(); const calls = mockFetch((p, init) => (init.method === 'GET' ? onGet() : { status: 204 })); const left = await withDb({ one: async () => null }, () => DC.dropRoles(C, '500000000000000001', 'Unlinked', true, true)); return { calls, left, acts: acts(calls) }; };
  try {
    const h = await run(() => ({ status: 200, json: { roles: [C.role_funded, C.role_size_50000, C.role_moderator, C.role_live_ping, '999999999999999999'] } }));
    assert.equal(h.calls[0].method, 'GET'); assert.equal(h.calls.filter((x) => x.method === 'GET').length, 1, 'read once');
    assert.deepEqual(h.acts, ['DELETE funded', 'DELETE size_50000'], 'only managed roles they hold: Moderator, Live Ping and other roles stay');
    const gone = await run(() => ({ status: 404, json: { message: 'Unknown Member', code: 10007 } }));
    assert.equal(gone.calls.length, 1); assert.deepEqual(gone.left, []);
    const down = await run(() => ({ status: 500, json: { message: 'oops' } }));
    assert.equal(down.acts.length, 10, 'Discord could not be read: every managed role is removed, as before');
  } finally { I.dcSizesFrom(catOf([25000, 50000]), {}); }
});

// ---------- Settings › Test ----------
test('Test: the bot role must sit above every role it gives, the new ones included', async () => {
  await DC._idle();
  const roles = [{ id: 'botrole0000000000', position: 10 }].concat(Object.entries(C).filter(([k]) => k.startsWith('role_')).map(([k, id], i) => ({ id, position: k === 'role_size_50000' || k === 'role_champion' ? 20 + i : 1 + (i % 5) })));
  mockFetch((p) => { if (p === '/users/@me') return { json: { id: '700000000000000001', username: 'fsbot' } }; if (p === `/guilds/${G}`) return { json: { name: 'FundedSky' } }; if (p === `/guilds/${G}/roles`) return { json: roles };
    if (p === `/guilds/${G}/members/700000000000000001`) return { json: { roles: ['botrole0000000000'] } }; return { json: { guild_id: G } }; });
  await assert.rejects(DC.test(C), (e) => { assert.match(e.message, /move the bot's role above Competition Champion, \$50K Account in Server Settings/); assert.doesNotMatch(e.message, /Member|Moderator/); return true; });
  roles.forEach((r) => { if (r.id !== 'botrole0000000000') r.position = 1; });
  assert.match(await DC.test(C), /^Connected as fsbot to FundedSky\./);
});

// ---------- text ----------
test('rules panel and I Agree reply: "Staff never DM you first"', async () => {
  assert.match(DC.PANELS.rules.text, /Staff never DM you first\.$/);
  await DC._idle(); const saved = { claim: DC.D.claim }; DC.D.claim = async () => true;
  const calls = mockFetch(() => ({ status: 204 }));
  try {
    const out = await withDb({ q: async () => ({ rowCount: 0 }), one: async () => null }, async () => { const o = await DC.handle(C, { type: 3, application_id: C.appId, token: 'itok', guild_id: G, data: { custom_id: 'fs:rules' }, member: { user: { id: '500000000000000009' }, roles: [] } }, true); await o.later(); return o; });
    assert.equal(out.now.type, 5);
  } finally { DC.D.claim = saved.claim; }
  const patch = calls.find((x) => x.method === 'PATCH'); assert.equal(JSON.parse(patch.body).content, "You're in. Welcome to FundedSky. Staff never DM you first — report anyone who does.");
});

// ---------- ROLE_SQL on the database (rolled back) ----------
test('ROLE_SQL on the database: sizes, paid payouts, Champion, Veteran and the real flag', { skip: !DB_OK && 'no local database' }, async () => {
  const STOP = new Error('rollback');
  await assert.rejects(dbm.tx(async (t) => {
    const mk = async (email, settings) => (await t.one("INSERT INTO users(tid, email, pass_hash, settings, discord_id, discord_share_wins) VALUES($1, $2, 'x', $3, $4, true) RETURNING id", ['T-DCR' + Math.random().toString(36).slice(2, 8), email, settings, String(590000000000000000 + Math.floor(Math.random() * 1e8))])).id;
    const a = await mk('dcroles-a@example.com', {}); const b = await mk('dcroles-b@example.com', {}); const m = await mk('dcroles-m@x.fundedsky.test', {});
    const acct = (id, uid, size, kind, phase, comp) => t.q("INSERT INTO accounts(id, user_id, plan, size, kind, phase, start_bal, balance, peak_eod, floor, comp) VALUES($1, $2, 'prime', $3::int, $4, $5, $3::numeric, $3::numeric, $3::numeric, 0, $6)", [id, uid, size, kind, phase, comp || null]);
    await acct('DCR-A1', a, 50000, 'funded', 'active'); await acct('DCR-A2', a, 25000, 'evaluation', 'passed'); await acct('DCR-A3', a, 100000, 'evaluation', 'breached'); await acct('DCR-A4', a, 150000, 'evaluation', 'active', 'C-x');
    await acct('DCR-B1', b, 50000, 'funded', 'closed');
    for (let i = 1; i <= 6; i++) await t.q("INSERT INTO payouts(code, account_id, user_id, number, gross, split, amount, status) VALUES($1, 'DCR-A1', $2, $3, 100, 80, 80, $4)", ['DCR-P' + i, a, i, i === 6 ? 'denied' : 'paid']);
    const ord = (uid, ago, status, total) => t.q("INSERT INTO orders(code, user_id, kind, status, total, paid_at) VALUES($1, $2, 'evaluation', $3, $4, now() - $5::interval)", ['DCR-O' + Math.random().toString(36).slice(2, 10), uid, status, total, ago]);
    await ord(a, '7 months', 'paid', 99); await ord(b, '8 months', 'refunded', 99); await ord(b, '9 months', 'paid', 0); await ord(b, '1 month', 'paid', 99);
    await t.q("INSERT INTO kv(k, v) VALUES('store.competitions.winners', $1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [JSON.stringify({ 'C-1': [{ uid: a, pos: 1, place: '1st' }, { uid: b, pos: 2, place: '2nd' }], 'M-9': [{ uid: b, pos: 1 }] })]);
    const R = new Map((await t.all(DC.ROLE_SQL + ' AND u.id = ANY($1)', [[a, b, m]])).map((r) => [r.id, r]));
    const ra = R.get(a), rb = R.get(b), rm = R.get(m);
    assert.deepEqual(ra.sizes, [25000, 50000], 'open accounts only, competition accounts left out'); assert.equal(ra.ev, true); assert.equal(ra.fu, true);
    assert.equal(ra.paid, 5, 'paid payouts only'); assert.equal(ra.champ, true); assert.equal(ra.vet, true); assert.equal(ra.share, true); assert.equal(ra.real, true);
    assert.deepEqual(rb.sizes, []); assert.equal(rb.paid, 0); assert.equal(rb.champ, false, '2nd place, and a mock competition, do not count'); assert.equal(rb.vet, false, 'refunded and free orders do not count');
    assert.equal(rm.real, false);
    const one = await t.one(DC.ROLE_SQL + ' AND u.id=$1', [a]); assert.equal(one.id, a);
    const on = (w) => Object.keys(w).filter((x) => w[x]).sort();
    assert.deepEqual(on(DC.decide(ra, DC.MANAGED())), ['champion', 'evaluation', 'funded', 'member', 'size_25000', 'size_50000', 'veteran', 'paid5'].sort());
    throw STOP;
  }), (e) => e === STOP);
});
test.after(async () => { try { await dbm.pool.end(); } catch (e) { /* closed */ } });
