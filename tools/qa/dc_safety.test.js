#!/usr/bin/env node
// Tests for the Discord safety plugin (server/dc_safety.js, lane dc-safety). Discord is a local stand-in (DISCORD_API_BASE); nothing
// here reaches real Discord. Needs the lane database:
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_safety.test.js
// Covers: confusable folding, staff skipped, no duplicate flags, dismiss then re-flag on a name change, banned links surviving data
// deletion, the 403 (intent missing) path, admin action roles, the Dismiss button's roles, and the pagination cursor and page cap.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

let MEM = [], sent = [], listCalls = [], mode = 'ok';
const G = '111111111111111111', MOD = '300000000000000005';
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    let m;
    if ((m = /^(?:\/api\/v10)?\/channels\/(\d+)\/messages/.exec(req.url))) { sent.push({ ch: m[1], body: JSON.parse(b || '{}') }); return res.end('{"id":"1"}'); }
    if ((m = /^(?:\/api\/v10)?\/guilds\/\d+\/members\?limit=(\d+)&after=(\d+)$/.exec(req.url))) {
      listCalls.push(m[2]);
      if (mode === '403') { res.statusCode = 403; return res.end('{"message":"Missing Access","code":50001}'); }
      const rows = MEM.filter((x) => BigInt(x.user.id) > BigInt(m[2])).sort((a, c) => (BigInt(a.user.id) < BigInt(c.user.id) ? -1 : 1)).slice(0, Number(m[1]));
      return res.end(JSON.stringify(rows));
    }
    if ((m = /^(?:\/api\/v10)?\/guilds\/\d+\/members\/(\d+)$/.exec(req.url))) { const x = MEM.find((y) => y.user.id === m[1]); if (!x) { res.statusCode = 404; return res.end('{"message":"Unknown Member"}'); } return res.end(JSON.stringify(x)); }
    res.statusCode = 404; res.end('{}');
  });
});
let DC, P, T, dbm; const mails = [];
test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + srv.address().port;
  DC = require('../../server/discord'); P = require('../../server/dc_safety'); T = P._t; dbm = require('../../server/db');
  require('../../server/integrations').seen = async () => {};
  const H = require('../../server/hooks'); const keepStored = H.stored; H.stored = async (k) => (k === 'discord' ? { botToken: 'unit-test-token' } : keepStored(k));
  const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k);
  if (DB_OK) await clean();
});
test.after(async () => { if (DB_OK) await clean(); srv.close(); setTimeout(() => process.exit(0), 50).unref(); });

const C = { botToken: 'unit-test-token', guildId: G, clientId: '999999999999999999', ch_mod_log: MOD, role_moderator: '700000000000000001', role_admin: '700000000000000002' };
const U = (id, username, extra) => Object.assign({ user: { id, username, global_name: null }, nick: null, roles: [] }, extra || {});
const nid = (n) => String(400000000000000000n + BigInt(n));
async function clean() {
  await dbm.q("DELETE FROM discord_flags"); await dbm.q("DELETE FROM kv WHERE k LIKE 'dc.safety.%'"); await dbm.q("DELETE FROM audit WHERE target IN (SELECT tid FROM users WHERE email LIKE 'dcs-%@%.fundedsky.test')"); await dbm.q("DELETE FROM users WHERE email LIKE 'dcs-%@%.fundedsky.test'");
}
async function user(tag, o) {
  return dbm.one("INSERT INTO users(tid, email, role, status, discord_id, discord_username, first, pass_hash) VALUES('DCS'||substr(md5($1),1,8),$1,$2,$3,$4,$5,'T','x') RETURNING id", [`dcs-${tag}@x.fundedsky.test`, (o && o.role) || 'trader', (o && o.status) || 'active', (o && o.discord_id) || null, (o && o.name) || null]);
}
// What the back office writes when it changes a status (core.audit 'user.update' with the body): 'Banned...' sets banned, anything else active
const note = (u, body) => dbm.q("INSERT INTO audit(actor_id, action, target, meta) SELECT NULL, 'user.update', tid, $2::jsonb FROM users WHERE id=$1", [u.id, JSON.stringify({ status: /^Banned/.test(body) ? 'banned' : 'active' })]);
const reset = async () => { await DC.D.claim('dc:safety:backfill:1'); MEM = []; sent.length = 0; listCalls = []; mode = 'ok'; await clean(); };
const run = () => T.scan(C, { force: true });
const modPosts = () => sent.filter((s) => s.ch === MOD);

test('confusable folding and lookalikes', () => {
  const f = T.fold;
  assert.equal(f('FundedSky'), f('Funded Sky')); assert.equal(f('Funded_Sky'), f('f.u.n.d.e.d s.k.y'));
  assert.equal(f('FundedSky'), f('Fundedsky')); assert.equal(f('Fund3d$ky'), f('fundedsky'));
  assert.equal(f('Fundеd Skу'), f('fundedsky'), 'Cyrillic е and у');
  assert.equal(f('Fυndedsκy'), f('fundedsky'), 'Greek υ and κ');
  assert.equal(f('Fundéd Sky'), f('fundedsky'), 'accents');
  assert.equal(f('Adrnin'), f('Admin'), 'rn looks like m');
  assert.equal(f('Adm1n'), f('Admln'), '1 = l = I'); assert.equal(f('AdmIn'), f('Adm1n')); assert.equal(f('Supp0rt'), f('support'));
  assert.equal(f('Ｆｕｎｄｅｄ'), f('funded'), 'fullwidth'); assert.equal(f('F​unded'), f('funded'), 'zero width');
});

test('suspect: brand, staff titles, staff names', () => {
  const staff = [{ id: '1', names: [T.fold('Jordan Reyes')] }];
  assert.ok(T.suspect(['FundedSky Support'], staff, 'x')); assert.ok(T.suspect(['Fundеd Skу'], staff, 'x'));
  assert.ok(T.suspect(['Support'], staff, 'x')); assert.ok(T.suspect(['M0derator'], staff, 'x'));
  assert.ok(T.suspect(['jordan_reyes'], staff, 'x')); assert.ok(T.suspect(['J0rdan Reyes Official'], staff, 'x'));
  assert.equal(T.suspect(['Supporter of Trading'], staff, 'x'), null); assert.equal(T.suspect(['Jordan Smith', 'trader99'], staff, 'x'), null);
  assert.ok(T.suspect(['ok', 'fine'].concat(['Funded-Sky-Team']), staff, 'x'), 'any of the three names');
});

test('flags, one post, no duplicates, staff and bot skipped', { skip: !DB_OK }, async () => {
  await reset(); const st = await user('staff', { role: 'support', discord_id: nid(1), name: 'Jordan Reyes' });
  MEM = [U(nid(1), 'jordanreyes', { nick: 'Jordan Reyes' }), U(nid(2), 'jordan_reyes'), U(nid(3), 'FundedSky Support'), U(nid(4), 'honest_trader'), U('999999999999999999', 'FundedSky Bot', { user: { id: '999999999999999999', username: 'FundedSky Bot', bot: true } }), U(nid(5), 'Mia Thornton', { roles: [C.role_moderator] }), U(nid(7), 'M1a Th0rnton')];
  assert.equal(await run(), 3, 'jordan_reyes, FundedSky Support, mia lookalike: not the staff, bot, mod or honest trader');
  const rows = await dbm.all('SELECT * FROM discord_flags ORDER BY id'); assert.deepEqual(rows.map((r) => r.discord_id).sort(), [nid(2), nid(3), nid(7)].sort());
  assert.ok(rows.every((r) => r.kind === 'impersonation' && r.dkey === DC.idKey(r.discord_id) && r.posted_at && r.status === 'open'));
  assert.equal(modPosts().length, 3);
  const msg = modPosts()[0].body; assert.match(msg.embeds[0].description, /<@\d+>/); assert.equal(msg.components[0].components[0].custom_id, 'safety:dismiss:' + rows.find((r) => r.discord_id === nid(2)).id);
  assert.equal(msg.components[0].components[0].label, 'Dismiss'); assert.deepEqual(msg.allowed_mentions.users, []);
  assert.equal(await run(), 0, 'second run: nothing new'); assert.equal(modPosts().length, 3); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 3);
  assert.ok(st);
});

test('dismiss, then re-flag only when the name changes', { skip: !DB_OK }, async () => {
  await reset(); MEM = [U(nid(2), 'FundedSky Help')]; await run();
  const f = await dbm.one('SELECT * FROM discord_flags'); await dbm.q("UPDATE discord_flags SET status='dismissed' WHERE id=$1", [f.id]);
  assert.equal(await run(), 0, 'same name after dismissal'); assert.equal(modPosts().length, 1);
  MEM = [U(nid(2), 'FundedSky Help', { nick: 'Official FundedSky' })]; assert.equal(await run(), 1, 'name changed');
  const g = await dbm.one('SELECT * FROM discord_flags'); assert.equal(g.id, f.id); assert.equal(g.status, 'open'); assert.equal(modPosts().length, 2);
  assert.equal(await run(), 0); assert.equal(modPosts().length, 2);
});

test('403 (Server Members intent missing): one mod log note a day, no crash', { skip: !DB_OK }, async () => {
  await reset(); mode = '403';
  assert.equal(await run(), 0); assert.equal(await run(), 0);
  assert.equal(modPosts().length, 1); assert.match(modPosts()[0].body.embeds[0].description, /Server Members/);
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 0);
});

test('admin actions: roles, list, dismiss, action', { skip: !DB_OK }, async () => {
  await reset(); MEM = [U(nid(2), 'FundedSky A'), U(nid(3), 'FundedSky B'), U(nid(4), 'FundedSky C')]; await run();
  const a = DC.action('admin', 'safety', 'list'), d = DC.action('admin', 'safety', 'dismiss'), x = DC.action('admin', 'safety', 'action');
  assert.equal(a.method, 'GET'); assert.equal(a.readOnly, true); assert.deepEqual(a.roles, ['support']); assert.deepEqual(d.roles, ['support']); assert.equal(d.method, 'POST'); assert.deepEqual(x.roles, ['support']);
  const staff = await user('adm', { role: 'support' });
  let l = await a.run(staff, {}); assert.equal(l.flags.length, 3); assert.equal(l.open, 3);
  const ids = l.flags.map((f) => f.id);
  assert.equal((await d.run(staff, { id: ids[0], note: 'friend of the team' })).flag.status, 'dismissed');
  const r = await x.run(staff, { id: ids[1], note: 'banned by hand' }); assert.equal(r.flag.status, 'actioned'); assert.equal(r.flag.note, 'banned by hand');
  await assert.rejects(d.run(staff, { id: ids[0] }), /already dismissed/); await assert.rejects(d.run(staff, { id: 99999999 }), /No such flag/); await assert.rejects(d.run(staff, {}), /Choose a flag/);
  l = await a.run(staff, { status: 'open' }); assert.equal(l.flags.length, 1); assert.equal(l.open, 1);
  assert.equal((await dbm.one('SELECT resolved_by FROM discord_flags WHERE id=$1', [ids[0]])).resolved_by, staff.id);
  // a dismissed-by-staff flag is not raised again with the same name
  assert.equal(await run(), 0);
});

test('Dismiss button: Moderator or Admin role only', { skip: !DB_OK }, async () => {
  await reset(); MEM = [U(nid(2), 'FundedSky A')]; await run(); const f = await dbm.one('SELECT * FROM discord_flags');
  const comp = P.components['safety:dismiss:']; assert.ok(comp);
  const ctx = (roles, perms) => ({ c: C, roles, uid: nid(77), member: { roles, permissions: perms || '0' }, args: String(f.id), it: { message: { embeds: [{ title: 'Possible Impersonation' }] } } });
  let r = await comp(ctx(['123'])); assert.equal(r.now.data.embeds, undefined); assert.equal((await dbm.one('SELECT status FROM discord_flags')).status, 'open');
  r = await comp(ctx([C.role_moderator])); assert.equal(r.now.type, 7); assert.deepEqual(r.now.data.components, []); assert.equal((await dbm.one('SELECT status FROM discord_flags')).status, 'dismissed');
  await dbm.q("UPDATE discord_flags SET status='open'"); r = await comp(ctx([C.role_admin])); assert.equal((await dbm.one('SELECT status FROM discord_flags')).status, 'dismissed');
});

test('plugin loads in the registry', () => { assert.ok(DC.plugins().get('safety')); assert.ok(DC.plugins().get('safety').clock); });

test('pagination: 1000 a page, cursor continues, 10-page cap', { skip: !DB_OK }, async () => {
  await reset(); MEM = []; for (let i = 100; i < 100 + 10500; i++) MEM.push(U(nid(i), 'trader' + i));
  MEM.push(U(nid(20000), 'FundedSky Late'));
  assert.equal(await run(), 0); assert.equal(listCalls.length, 10, 'at most 10 pages');
  assert.equal(listCalls[0], '0'); assert.equal(listCalls[1], nid(1099)); const cur = (await dbm.one("SELECT v FROM kv WHERE k='dc.safety.cursor'")).v; assert.equal(cur.after, nid(10099));
  listCalls = []; assert.equal(await run(), 1, 'the next run carries on and finds the last member'); assert.equal(listCalls[0], nid(10099)); assert.equal(listCalls.length, 1);
  assert.equal((await dbm.one("SELECT v FROM kv WHERE k='dc.safety.cursor'")).v.after, '0', 'full pass: start over');
});

test('clock: runs detached (returns at once), one scan at a time, throttled to once every 5 minutes', { skip: !DB_OK }, async () => {
  await reset(); MEM = [U(nid(2), 'FundedSky A')]; assert.equal(P.clock(C, {}), 0); assert.equal(P.clock(C, {}), 0, 'a second call while running does nothing'); await T.idle();
  assert.equal(modPosts().length, 1); assert.equal(listCalls.length, 1); listCalls = []; P.clock(C, {}); await T.idle(); assert.equal(listCalls.length, 0, 'throttled');
  await dbm.q("UPDATE kv SET v=jsonb_build_object('at',(now()-interval '6 minutes')::text) WHERE k='dc.safety.run'"); P.clock(C, {}); await T.idle(); assert.equal(listCalls.length, 1);
});

// ---------- banned traders ----------
test('banned link: flagged quietly, posted only when the account is in the server, again on a rejoin, closed on unban', { skip: !DB_OK }, async () => {
  await reset(); const b = await user('ban', { status: 'banned', discord_id: nid(9), name: 'badguy' }); await note(b, 'Banned: chargebacks'); const ok = await user('ok', { discord_id: nid(10) });
  assert.equal(await run(), 1, 'flag made'); assert.equal(modPosts().length, 0, 'not in the server: nothing posted'); assert.equal(await run(), 0);
  let f = await dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link'"); assert.equal(f.dkey, DC.idKey(nid(9))); assert.equal(f.user_id, b.id);
  MEM = [U(nid(9), 'badguy2'), U(nid(10), 'fine')]; assert.equal(await run(), 1, 'joined'); assert.equal(modPosts().length, 1); assert.match(modPosts()[0].body.embeds[0].title, /Banned Trader Joined/); assert.match(modPosts()[0].body.embeds[0].description, new RegExp('<@' + nid(9) + '>'));
  assert.equal(await run(), 0); assert.equal(modPosts().length, 1, 'still there: once');
  MEM = [U(nid(10), 'fine')]; await run(); assert.equal((await dbm.one("SELECT detail->>'in' i FROM discord_flags")).i, 'false', 'left');
  await dbm.q("UPDATE discord_flags SET status='dismissed'"); MEM = [U(nid(9), 'badguy2')]; assert.equal(await run(), 1, 'rejoin is flagged again'); assert.equal(modPosts().length, 2); assert.equal((await dbm.one('SELECT status FROM discord_flags')).status, 'open');
  // the ban is lifted: the open flag closes
  await dbm.q("UPDATE users SET status='active' WHERE id=$1", [b.id]); await note(b, 'Ban lifted'); await run(); f = await dbm.one('SELECT * FROM discord_flags'); assert.equal(f.status, 'dismissed'); assert.equal(f.note, 'Ban lifted');
  // banned again: the flag opens again
  await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [b.id]); await note(b, 'Banned: again'); MEM = []; assert.equal(await run(), 1); assert.equal((await dbm.one('SELECT status FROM discord_flags')).status, 'open');
  assert.ok(ok);
});

test('anonymize of a normal trader: all their flags are deleted, and no ban flag is made (status is banned only because anonymize set it)', { skip: !DB_OK }, async () => {
  await reset(); const u = await user('norm', { discord_id: nid(20), name: 'plain' }); MEM = [U(nid(20), 'FundedSky Support Desk'), U(nid(21), 'FundedSky Other')]; await run();
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags WHERE user_id=$1', [u.id])).n, 1);
  // anonymize step 1: status banned, no staff ban note; the 5-minute run may happen now (a 409 stops anonymize here)
  await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [u.id]); await run();
  assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE kind='banned_link'")).n, 0, '409 mid-anonymize: no ban flag');
  await P.forget(u.id, nid(20), { wasBanned: false });
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags WHERE discord_id=$1 OR user_id=$2', [nid(20), u.id])).n, 0); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 1, 'someone else is untouched');
  // even when the status says banned, without wasBanned there is no ban flag
  await P.forget(u.id, nid(20), {}); assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE kind='banned_link'")).n, 0);
});

test('anonymize of a banned trader: the ban flag survives with its dkey and no id or name, and the account still matches', { skip: !DB_OK }, async () => {
  await reset(); const b = await user('ban3', { status: 'banned', discord_id: nid(30), name: 'badguy' }); await note(b, 'Banned: fraud'); await run();
  await dbm.q('UPDATE users SET discord_id=NULL, discord_username=NULL WHERE id=$1', [b.id]); await P.forget(b.id, nid(30), { wasBanned: true });
  let f = await dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link'"); assert.equal(f.dkey, DC.idKey(nid(30))); assert.equal(f.discord_id, null); assert.equal(f.username, null); assert.equal(f.detail.name, undefined);
  assert.equal(await run(), 0); assert.equal(modPosts().length, 0);
  MEM = [U(nid(30), 'back_again')]; assert.equal(await run(), 1); assert.equal(modPosts().length, 1); assert.match(modPosts()[0].body.embeds[0].description, new RegExp('<@' + nid(30) + '>'));
  // banned and deleted before any run saw the flag: forget makes it
  await reset(); const b2 = await user('ban4', { status: 'banned', discord_id: nid(31) }); await note(b2, 'Banned: x'); await dbm.q('UPDATE users SET discord_id=NULL WHERE id=$1', [b2.id]); await P.forget(b2.id, nid(31), { wasBanned: true });
  f = await dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link'"); assert.equal(f.dkey, DC.idKey(nid(31))); assert.equal(f.discord_id, null);
  MEM = [U(nid(31), 'returning_user')]; assert.equal(await run(), 1); assert.equal(modPosts().length, 1);
  // impersonation flags of a banned trader are deleted, not kept
  await reset(); const b3 = await user('ban5', { status: 'banned', discord_id: nid(32) }); await note(b3, 'Banned: x'); MEM = [U(nid(32), 'FundedSky Admin')]; await run(); assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE kind='impersonation'")).n, 1);
  await P.forget(b3.id, nid(32), { wasBanned: true }); assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE kind='impersonation'")).n, 0);
});

test('anonymize route passes the pre-deletion status: forget(id, discordId, { wasBanned, pastIds })', () => {
  const src = require('fs').readFileSync(__dirname + '/../../server/admin.js', 'utf8'); assert.ok(src.includes("forget(id, u.discord_id || null, { wasBanned, pastIds: dcPast })")); assert.ok(src.includes("const wasBanned = u.status === 'banned' && (await require('./discord').lastStatus(u.tid)) === 'banned';"));
  const seen = []; DC._use('dc_wb', { forget: async (uid, did, o) => { seen.push(o); } });
  return DC.forget(5, nid(1), { wasBanned: true }).then(() => DC.forget(6, null, undefined)).then(() => { DC._reset(); assert.deepEqual(seen, [{ wasBanned: true, pastIds: [] }, { wasBanned: false, pastIds: [] }]); });
});

test('anonymize after Unlink: flags on Discord accounts linked before are deleted, a ban keeps theirs blanked, and no new ban flag is made for them', { skip: !DB_OK }, async () => {
  // a normal trader: impersonation and ban flags on an old account go, someone else's stay
  await reset(); const u = await user('past1', {}); await dbm.q("INSERT INTO discord_flags(kind, dkey, discord_id, username) VALUES('impersonation',$1,$2,'old'),('impersonation',$3,$4,'other')", [DC.idKey(nid(80)), nid(80), DC.idKey(nid(81)), nid(81)]);
  await P.forget(u.id, null, { wasBanned: false, pastIds: [nid(80)] });
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags WHERE dkey=$1', [DC.idKey(nid(80))])).n, 0); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 1, 'someone else is untouched');
  // a banned trader: the ban flag of the old account keeps its dkey without the id; its impersonation flag goes; the current link gets
  // its ban flag as before, the old account none it did not have
  await reset(); const b = await user('past2', { status: 'banned' }); await note(b, 'Banned: fraud');
  await dbm.q("INSERT INTO discord_flags(kind, dkey, discord_id, username, detail) VALUES('banned_link',$1,$2,'old','{\"name\":\"old\"}'),('impersonation',$1,$2,'old','{}')", [DC.idKey(nid(82)), nid(82)]);
  await P.forget(b.id, nid(84), { wasBanned: true, pastIds: [nid(82), nid(83)] });
  const f = await dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link' AND dkey=$1", [DC.idKey(nid(82))]); assert.equal(f.discord_id, null); assert.equal(f.username, null); assert.equal(f.detail.name, undefined);
  assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE kind='impersonation'")).n, 0);
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags WHERE dkey=$1', [DC.idKey(nid(83))])).n, 0, 'no ban flag made for an old account');
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags WHERE dkey=$1', [DC.idKey(nid(84))])).n, 1, 'the current link: as before');
  // not banned: the old ban flag goes too
  await reset(); const n2 = await user('past3', { status: 'banned' }); await dbm.q("INSERT INTO discord_flags(kind, dkey, discord_id) VALUES('banned_link',$1,$2)", [DC.idKey(nid(85)), nid(85)]);
  await P.forget(n2.id, null, { wasBanned: false, pastIds: [nid(85)] }); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 0);
});

test("another user's ban flag on the same Discord account survives a deletion: past link and current link, banned or not", { skip: !DB_OK }, async () => {
  const X = nid(90); const K = DC.idKey(X);
  const setup = async (tag) => { await reset(); const c = await user(tag + 'c', { status: 'banned' }); await note(c, 'Banned: fraud'); const a = await user(tag + 'a', {});
    await dbm.q("INSERT INTO discord_flags(kind, dkey, discord_id, username, user_id, detail) VALUES('banned_link',$1,$2,'cname',$3,'{\"name\":\"cname\"}'),('impersonation',$1,$2,'x',$4,'{}')", [K, X, c.id, a.id]); return { c, a }; };
  const cFlag = (c) => dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link' AND user_id=$1", [c.id]);
  const imp = async () => (await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE kind='impersonation'")).n;
  for (const [label, run] of [
    ['past, not banned', (a) => P.forget(a.id, null, { wasBanned: false, pastIds: [X] })],
    ['past, banned', (a) => P.forget(a.id, null, { wasBanned: true, pastIds: [X] })],
    ['current, not banned', (a) => P.forget(a.id, X, { wasBanned: false, pastIds: [] })],
    ['current, banned', (a) => P.forget(a.id, X, { wasBanned: true, pastIds: [] })]]) {
    const { c, a } = await setup(label.replace(/\W/g, '').slice(0, 10)); await run(a);
    const f = await cFlag(c); assert.ok(f, label + ': kept'); assert.equal(f.dkey, K); assert.equal(f.discord_id, X, label + ': keeps its id'); assert.equal(f.username, 'cname'); assert.equal(f.detail.name, 'cname');
    assert.equal(await imp(), 0, label + ': their own flag on the account still goes');
    assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE kind='banned_link'")).n, 1, label + ': no second ban flag');
  }
  // an ownerless ban flag (the owner row gone) on their account is still theirs to clear, as before
  await reset(); const a2 = await user('own0', {}); await dbm.q("INSERT INTO discord_flags(kind, dkey, discord_id) VALUES('banned_link',$1,$2)", [K, X]);
  await P.forget(a2.id, null, { wasBanned: false, pastIds: [X] }); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 0);
});

// ---------- retention ----------
test('retention: names go NAME_DAYS after resolution or last sighting, the dkey and sig stay; banned rows go after BANNED_DAYS', { skip: !DB_OK }, async () => {
  await reset(); assert.equal(T.consts.NAME_DAYS, 90); assert.equal(T.consts.BANNED_DAYS, 730);
  MEM = [U(nid(2), 'FundedSky A'), U(nid(3), 'FundedSky B'), U(nid(4), 'FundedSky C')]; await run(); const rows = await dbm.all('SELECT id, discord_id FROM discord_flags ORDER BY id');
  const sig = (await dbm.one('SELECT detail->>\'sig\' s FROM discord_flags WHERE id=$1', [rows[0].id])).s;
  await dbm.q("UPDATE discord_flags SET status='dismissed', resolved_at=now()-interval '91 days' WHERE id=$1", [rows[0].id]);
  await dbm.q("UPDATE discord_flags SET seen_at=now()-interval '91 days' WHERE id=$1", [rows[1].id]);
  await dbm.q("UPDATE discord_flags SET status='dismissed', resolved_at=now()-interval '10 days' WHERE id=$1", [rows[2].id]);
  await P.tick();
  const a = await dbm.all('SELECT * FROM discord_flags ORDER BY id'); assert.equal(a[0].discord_id, null); assert.equal(a[0].username, null); assert.equal(a[0].detail.name, undefined); assert.equal(a[0].detail.sig, sig); assert.equal(a[0].dkey, DC.idKey(rows[0].discord_id));
  assert.equal(a[1].discord_id, null, 'open and not seen for 90 days'); assert.ok(a[2].discord_id, 'resolved 10 days ago: kept');
  await dbm.q("INSERT INTO discord_flags(kind,dkey,detail,created_at) VALUES('banned_link','old','{}'::jsonb, now()-interval '731 days'), ('banned_link','new','{}'::jsonb, now()-interval '729 days')"); await P.tick();
  assert.deepEqual((await dbm.all("SELECT dkey FROM discord_flags WHERE kind='banned_link'")).map((r) => r.dkey), ['new']);
});

// ---------- staff exemptions, titles, escaping ----------
test('staff set is rebuilt each full pass: someone no longer staff is flagged', { skip: !DB_OK }, async () => {
  await reset(); const st = await user('st', { role: 'support', discord_id: nid(1), name: 'Jordan Reyes' });
  MEM = [U(nid(1), 'jordanreyes', { nick: 'Jordan Reyes' }), U(nid(2), 'jordan_reyes'), U(nid(5), 'Mia Thornton', { roles: [C.role_moderator] }), U(nid(6), 'mia_thornton')];
  assert.equal(await run(), 2, 'both lookalikes (of staff by account and of the role holder)'); await dbm.q('DELETE FROM discord_flags');
  // Mia loses the Moderator role and Jordan stops being staff
  MEM[2].roles = []; await dbm.q("UPDATE users SET role='trader' WHERE id=$1", [st.id]);
  await run(); await dbm.q('DELETE FROM discord_flags'); const n = await run();
  assert.equal(n, 0, 'jordan_reyes and mia_thornton are no longer lookalikes of staff'); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 0);
});

test('titles with decoration, brand-only names and short staff names', () => {
  const none = [];
  for (const n of ['Support Team', 'Official Support', 'The Real Admin', 'Moderator Team', 'Mod Team', 'Mod', 'Official Mod', 'Support Mod', 'Staff', 'S u p p 0 r t', 'Funded Skywalker', 'ＦｕｎｄｅｄＳｋｙ']) assert.ok(T.suspect([n], none, 'x'), n);
  for (const n of ['Moda', 'Amod', 'Modat', 'Modal Trader', 'Supporter Joe', 'Administrator Bob', 'Team Alpha', 'Moderate Trader']) assert.equal(T.suspect([n], none, 'x'), null, n);
  const staff = [{ id: '1', names: [T.fold('Joe')] }, { id: '2', names: [T.fold('Maria')] }]; staff[0].names = staff[0].names.filter((x) => x.length >= 5);
  assert.equal(T.suspect(['Joe'], staff, 'x'), null); assert.ok(T.suspect(['Maria'], [{ id: '2', names: [T.fold('Maria')] }], 'x'));
  assert.ok(T.fold('ɑdmɪn') === T.fold('admin') && T.fold('ᴀᴅᴍɪɴ') === T.fold('admin'));
});

test('embeds escape Markdown in names', { skip: !DB_OK }, async () => {
  await reset(); MEM = [U(nid(2), '[click](http://x.test) *bold* `code` FundedSky _u_ ~s~ |sp| >q')]; await run();
  const e = modPosts()[0].body.embeds[0]; const nm = e.fields.find((f) => f.name === 'Name').value;
  assert.match(nm, /\\\[click\\\]\\\(http/); assert.match(nm, /\\\*bold\\\*/); assert.match(nm, /\\`code\\`/); assert.match(nm, /\\_u\\_/); assert.match(nm, /\\~s\\~/); assert.match(nm, /\\\|sp\\\|/); assert.match(nm, /\\>q/);
});

test('Dismiss audit: only when a row changed, with the moderator Discord id', { skip: !DB_OK }, async () => {
  await reset(); MEM = [U(nid(2), 'FundedSky A')]; await run(); const f = await dbm.one('SELECT id FROM discord_flags');
  const core = require('../../server/core'); const keep = core.audit; const got = []; core.audit = async (...a) => { got.push(a); };
  try {
    const comp = P.components['safety:dismiss:']; const ctx = { c: C, roles: [C.role_moderator], uid: nid(77), member: { roles: [C.role_moderator] }, args: String(f.id), it: { message: { embeds: [{}] } } };
    await comp(ctx); await comp(ctx); await comp(Object.assign({}, ctx, { args: '99999' }));
    assert.equal(got.length, 1); assert.equal(got[0][1], 'discord.safety_dismiss'); assert.equal(got[0][3].discord, nid(77));
  } finally { core.audit = keep; }
});

test('anonymize race: with no audit entry left at forget time, wasBanned from before the deletion still keeps the flag', { skip: !DB_OK }, async () => {
  await reset(); const b = await user('race', { status: 'banned', discord_id: nid(40) }); await note(b, 'Banned: x'); await run();
  assert.equal(await DC.lastStatus((await dbm.one('SELECT tid FROM users WHERE id=$1', [b.id])).tid), 'banned');
  await dbm.q("DELETE FROM audit WHERE target IN (SELECT tid FROM users WHERE id=$1)", [b.id]); await dbm.q('UPDATE users SET discord_id=NULL WHERE id=$1', [b.id]);
  await P.forget(b.id, nid(40), { wasBanned: true });
  const f = await dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link'"); assert.equal(f.dkey, DC.idKey(nid(40))); assert.equal(f.discord_id, null);
  const n = await user('race2', { discord_id: nid(41) }); await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [n.id]); await P.forget(n.id, nid(41), { wasBanned: false });
  assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE dkey=$1", [DC.idKey(nid(41))])).n, 0);
});

test('lastStatus reads the latest status entry; unban closes, lifted statuses are not bans', { skip: !DB_OK }, async () => {
  await reset(); const u = await user('ls', { discord_id: nid(42) }); const tid = (await dbm.one('SELECT tid FROM users WHERE id=$1', [u.id])).tid;
  assert.equal(await DC.lastStatus(tid), null); await note(u, 'Banned: a'); assert.equal(await DC.lastStatus(tid), 'banned'); await note(u, 'Ban lifted'); assert.equal(await DC.lastStatus(tid), 'active');
  await dbm.q("INSERT INTO audit(action,target,meta) VALUES('user.update',$1,'{\"kyc_status\":\"x\"}')", [tid]); assert.equal(await DC.lastStatus(tid), 'active', 'entries without a status are ignored');
  await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [u.id]); await run(); assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags")).n, 0, 'status banned but the last audit status is active: no flag');
});

test('legacy bans (no audit status) are flagged by a one-off backfill, claimed once, and survive deletion', { skip: !DB_OK }, async () => {
  await reset(); const b = await user('leg', { status: 'banned', discord_id: nid(50), name: 'old' }); await DC.D.release('dc:safety:backfill:1');
  assert.equal(await run(), 0, 'the backfill is not a new ban'); const f = await dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link'"); assert.equal(f.user_id, b.id); assert.equal(f.detail.legacy, true); assert.ok(f.detail.banned_at); assert.equal(f.dkey, DC.idKey(nid(50)));
  const c2 = await user('leg2', { status: 'banned', discord_id: nid(51) }); await run(); assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE user_id=$1", [c2.id])).n, 0, 'claimed once');
  await dbm.q('UPDATE users SET discord_id=NULL WHERE id=$1', [b.id]); await P.forget(b.id, nid(50), { wasBanned: false });
  const g = await dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link'"); assert.equal(g.discord_id, null); assert.equal(g.dkey, DC.idKey(nid(50)));
  MEM = [U(nid(50), 'x')]; await run(); assert.equal(modPosts().length, 1);
});

test('retention of banned rows counts from banned_at, and a re-ban resets it', { skip: !DB_OK }, async () => {
  await reset(); const b = await user('ret2', { status: 'banned', discord_id: nid(60) }); await note(b, 'Banned: x'); await run();
  const f = await dbm.one("SELECT * FROM discord_flags WHERE kind='banned_link'"); assert.ok(Math.abs(new Date(f.detail.banned_at) - Date.now()) < 60000);
  await dbm.q("UPDATE discord_flags SET detail=jsonb_set(detail,'{banned_at}', to_jsonb((now()-interval '729 days')::text))"); await P.tick(); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 1);
  await dbm.q("UPDATE discord_flags SET detail=jsonb_set(detail,'{banned_at}', to_jsonb((now()-interval '731 days')::text))"); await P.tick(); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 0, 'two years after the ban, though the row is new');
  await run(); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 1, 'still banned: flagged again with a fresh date');
  await dbm.q("UPDATE users SET status='active' WHERE id=$1", [b.id]); await note(b, 'Ban lifted'); await run(); await dbm.q("UPDATE discord_flags SET detail=jsonb_set(detail,'{banned_at}', to_jsonb((now()-interval '5 days')::text))");
  await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [b.id]); await note(b, 'Banned: again'); await run(); const g = await dbm.one('SELECT * FROM discord_flags'); assert.equal(g.status, 'open'); assert.ok(Math.abs(new Date(g.detail.banned_at) - Date.now()) < 60000, 'reset on reopen');
});

test('title check is not a regex: the worst case runs in well under 5 ms', () => {
  const worst = ['support', 'admin', 'staff', 'moderator', 'mod', 'team', 'official'].join('').repeat(3).slice(0, 63) + '!x'; T.isTitle(worst);
  for (const nm of [worst, 'mod'.repeat(21) + 'x', 'support'.repeat(9) + 'q', 'a'.repeat(5000), 'staffmoderatoradmin'.repeat(200)]) { const t = process.hrtime.bigint(); T.isTitle(T.fold(nm)); assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 5, nm.slice(0, 20)); }
  assert.equal(T.isTitle(T.fold('x'.repeat(100) + 'admin')), false);
});

test('stop: the detached scan is waited for (stopClock) and ends between pages', { skip: !DB_OK }, async () => {
  await reset(); MEM = []; for (let i = 100; i < 3200; i++) MEM.push(U(nid(i), 'trader' + i)); P.clock(C, {}); const st = DC.stopClock(); await st; await T.idle();
  assert.ok(listCalls.length <= 3, 'stopped early: ' + listCalls.length); assert.equal((await dbm.one("SELECT 1 x FROM kv WHERE k='dc.safety.cursor'")).x, 1);
  assert.equal(P.clock(C, {}), 0);
});

test('legacy ban lifted, then anonymized: the flag is deleted, the account seen again gives no flag or post', { skip: !DB_OK }, async () => {
  await reset(); const b = await user('leglift', { status: 'banned', discord_id: nid(70) }); await DC.D.release('dc:safety:backfill:1'); await run();
  assert.equal((await dbm.one("SELECT count(*)::int n FROM discord_flags WHERE kind='banned_link'")).n, 1);
  await dbm.q("UPDATE users SET status='active' WHERE id=$1", [b.id]); await note(b, 'Ban lifted');
  // anonymize: bans first, then forget (wasBanned false: the last audit status is active)
  await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [b.id]); await dbm.q('UPDATE users SET discord_id=NULL WHERE id=$1', [b.id]); await P.forget(b.id, nid(70), { wasBanned: false });
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 0);
  MEM = [U(nid(70), 'seen_again')]; assert.equal(await run(), 0); assert.equal(modPosts().length, 0); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 0);
  // the flag was closed as lifted by a scan first: also deleted, not kept
  await reset(); const c2 = await user('leglift2', { status: 'banned', discord_id: nid(71) }); await DC.D.release('dc:safety:backfill:1'); await run();
  await dbm.q("UPDATE users SET status='active' WHERE id=$1", [c2.id]); await note(c2, 'Ban lifted'); await run(); assert.equal((await dbm.one("SELECT note FROM discord_flags")).note, 'Ban lifted');
  await dbm.q("UPDATE users SET status='banned', discord_id=NULL WHERE id=$1", [c2.id]); await P.forget(c2.id, nid(71), { wasBanned: false }); assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags')).n, 0);
});

test('backfill gives its claim back when it throws', { skip: !DB_OK }, async () => {
  await reset(); await user('bf', { status: 'banned', discord_id: nid(72) }); await DC.D.release('dc:safety:backfill:1');
  const keep = dbm.all; dbm.all = async () => { throw new Error('db down'); };
  try { await assert.rejects(T.backfill(), /db down/); } finally { dbm.all = keep; }
  assert.equal(await DC.D.claim('dc:safety:backfill:1'), true, 'claim was released'); await DC.D.release('dc:safety:backfill:1'); assert.equal(await T.backfill(), 1);
});
