#!/usr/bin/env node
// Tests for Discord giveaways (server/dc_giveaway.js, lane dc-giveaway). Discord is a local stand-in HTTP server reached through
// DISCORD_API_BASE (netguard): nothing here reaches Discord. The database tests need a lane database and clean up after themselves.
//
//   node --test tools/qa/dc_giveaway.test.js                                                          pure tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_giveaway.test.js   everything
//
// Covers: the limits (prize cap, plan and size in the catalog, 1-3 winners, 2 live, 6 codes a month with redraws), who can enter
// (a paid order too, on Enter and at the draw) and the private replies, the code locked to the prize plan at checkout (core.priceCart), one entry per account, a fair pick (crypto.randomInt, uniform, order-independent), the draw being
// idempotent (twice, at once, clock and admin) and all-or-nothing, the code's fields (free_eval, single use, bound to the winner,
// 30 days, visible in the dashboard), a DM refused (50007), opted-in vs anonymous announcements with no code in public, cancel,
// redraw, admin-only actions (in the action and through the real back-office route), the hard monthly cap at the draw,
// never-posted giveaways, and forget.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const needDb = { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database (never fs or production)' };

const DC = require('../../server/discord');
const GW = require('../../server/dc_giveaway'); const G = GW._t;
const I = require('../../server/integrations');
const hooks = require('../../server/hooks');
const dbm = require('../../server/db');
I.seen = async () => {};
DC.D.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20)));
const quiet = async (fn) => { const keep = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = keep; } };

// ---------- the stand-in Discord ----------
const SD = { calls: [], dmFail: new Set(), postFail: 0, n: 0 };
const C = { botToken: 'stand-in-not-a-token', guildId: '111111111111111111', appId: '600000000000000001', ch_giveaways: '300000000000000021', ch_mod_log: '300000000000000010' };
const standIn = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
    const j = body ? (() => { try { return JSON.parse(body); } catch (e) { return body; } })() : null; const p = req.url.replace(/^\/api\/v10/, '');
    SD.calls.push({ method: req.method, path: p, body: j, auth: req.headers.authorization });
    const send = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(st === 204 ? '' : JSON.stringify(o || {})); };
    if (req.method === 'POST' && p === '/users/@me/channels') return send(200, { id: '7' + String(j.recipient_id).slice(1) });
    const m = /^\/channels\/(\d+)\/messages(?:\/(\d+))?$/.exec(p);
    if (m && m[1].startsWith('7')) { const who = '5' + m[1].slice(1); return SD.dmFail.has(who) ? send(403, { code: 50007, message: 'Cannot send messages to this user' }) : send(200, { id: '9' + String(++SD.n).padStart(17, '0') }); }
    if (m && req.method === 'POST') { if (SD.postFail) return send(SD.postFail, { code: 50013, message: 'Missing Permissions' }); return send(200, { id: '8' + String(++SD.n).padStart(17, '0'), channel_id: m[1] }); }
    if (m && req.method === 'PATCH') return send(200, { id: m[2] });
    if (/^\/webhooks\//.test(p)) return send(200, {});
    send(404, { code: 0, message: 'stand-in: unknown ' + p });
  });
});
const sdCalls = (re, method) => SD.calls.filter((x) => re.test(x.path) && (!method || x.method === method));
const reset = () => { SD.calls = []; SD.dmFail = new Set(); SD.postFail = 0; };

// ---------- people ----------
const TAG = 'QAGW' + crypto.randomBytes(3).toString('hex').toUpperCase();
const P = {}; const ADMIN = { id: null, role: 'admin' }; const SUPPORT = { id: null, role: 'support' }; const FINANCE = { id: null, role: 'finance' };
let seq = 0;
const did = () => '5' + String(Date.now() % 1e9).padStart(9, '0') + String(++seq).padStart(8, '0');
async function person(key, o = {}) {
  const tid = `T-${TAG}${key.toUpperCase()}`; const email = o.email || `${tid.toLowerCase()}@example.com`;
  const r = await dbm.one('INSERT INTO users(tid,email,pass_hash,first,last,role,status,settings,discord_id,discord_share_wins) VALUES($1,$2,\'x\',$3,\'Tester\',$4,$5,$6,$7,$8) RETURNING id, tid, discord_id',
    [tid, email, key, o.role || 'trader', o.status || 'active', JSON.stringify(o.settings || {}), o.linked === false ? null : did(), !!o.share]);
  if (o.paid !== false && (o.role || 'trader') === 'trader') await buy(r.id, o.total == null ? 99 : o.total, o.order || 'paid');
  P[key] = r; return r;
}
// An order for a test trader: status 'paid' with a total, or 'refunded'
const buy = (uid, total, status = 'paid') => dbm.q("INSERT INTO orders(code,user_id,kind,status,total,subtotal,paid_at,refunded_at) VALUES($1,$2,'evaluation',$3,$4,$4,now(),$5)", [`QAGW-${TAG}-${uid}-${crypto.randomBytes(3).toString('hex')}`, uid, status, total, status === 'refunded' ? new Date() : null]);
const cfg = async () => C;
let keepCfg, keepStored;

test.before(async () => {
  await new Promise((r) => standIn.listen(0, '127.0.0.1', r));
  process.env.DISCORD_API_BASE = `http://127.0.0.1:${standIn.address().port}`;
  keepCfg = I.cfg; keepStored = hooks.stored; I.cfg = async (id) => (id === 'discord' ? C : keepCfg(id)); hooks.stored = async (id) => (id === 'discord' ? C : keepStored(id));
  if (!DB_OK) return;
  const left = await dbm.one("SELECT count(*)::int n FROM discord_giveaways WHERE status IN ('scheduled','live') OR drawn_at > date_trunc('month', now() - interval '1 month')");
  assert.equal(left.n, 0, 'the lane database has no giveaways of its own (the limits are counted across all of them)');
  for (const k of ['ann', 'bob', 'cat', 'dan', 'eve', 'fay']) await person(k, { share: k === 'ann' });
  await person('staff', { role: 'support' }); await person('mock', { settings: { mock: 'true' } }); await person('testmail', { email: `qa-${TAG.toLowerCase()}@demo.fundedsky.test` });
  await person('banned', { status: 'banned' }); await person('susp', { status: 'suspended' }); await person('nolink', { linked: false });
  await person('nobuy', { paid: false }); await person('freebie', { total: 0 }); await person('refund', { order: 'refunded' }); await person('charged');
  await dbm.q("UPDATE orders SET meta = meta || '{\"chargeback\":\"open\"}'::jsonb WHERE user_id=$1", [P.charged.id]);
  const a = await person('boss', { role: 'admin', linked: false }); ADMIN.id = a.id; SUPPORT.id = P.staff.id; FINANCE.id = a.id;
});
async function wipe() {
  if (!DB_OK) return;
  const ids = (await dbm.all("SELECT id FROM discord_giveaways WHERE title LIKE 'QA %'")).map((r) => r.id);
  const uids = Object.values(P).map((p) => p.id);
  await dbm.q("DELETE FROM coupons WHERE source='giveaway' AND user_id = ANY($1)", [uids]);
  await dbm.q('DELETE FROM discord_giveaways WHERE id = ANY($1)', [ids]);
  for (const id of ids) await dbm.q("DELETE FROM auto_sent WHERE key LIKE $1 OR key LIKE $2", [`dc:gw:%:${id}`, `dc:gw:%:${id}:%`]);
  await dbm.q("DELETE FROM audit WHERE target = ANY($1) OR target = ANY($2)", [ids.map((i) => 'giveaway:' + i), Object.values(P).map((p) => p.tid)]);
  await dbm.q('DELETE FROM notifications WHERE user_id = ANY($1)', [uids]);
}
test.afterEach(async () => { reset(); G.T.rand = (n) => crypto.randomInt(n); await wipe(); });
test.after(async () => {
  await wipe().catch(() => {});
  if (DB_OK) { await dbm.q('DELETE FROM accounts WHERE user_id IN (SELECT id FROM users WHERE tid LIKE $1)', [`T-${TAG}%`]).catch((e) => console.error('cleanup', e.message)); await dbm.q('DELETE FROM orders WHERE code LIKE $1 OR user_id IN (SELECT id FROM users WHERE tid LIKE $2)', [`QAGW-${TAG}-%`, `T-${TAG}%`]).catch((e) => console.error('cleanup', e.message)); await dbm.q('DELETE FROM users WHERE tid LIKE $1', [`T-${TAG}%`]).catch((e) => console.error('cleanup', e.message));
    // background work started by the tests (paid orders, notifications) can land after the first pass: once more, then check
    await new Promise((r) => setTimeout(r, 600)); await dbm.q('DELETE FROM accounts WHERE user_id IN (SELECT id FROM users WHERE tid LIKE $1)', [`T-${TAG}%`]).catch(() => {}); await dbm.q('DELETE FROM orders WHERE code LIKE $1 OR user_id IN (SELECT id FROM users WHERE tid LIKE $2)', [`QAGW-${TAG}-%`, `T-${TAG}%`]).catch((e) => console.error('cleanup', e.message)); await dbm.q('DELETE FROM users WHERE tid LIKE $1', [`T-${TAG}%`]).catch((e) => console.error('cleanup', e.message)); }
  I.cfg = keepCfg; hooks.stored = keepStored; standIn.close(); try { await dbm.pool.end(); } catch (e) { /* no database */ }
});

// Starts a live giveaway through the create action (posted to the stand-in). o: overrides of the input.
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString();
async function start(o = {}) { const r = await G.create(ADMIN, Object.assign({ title: 'QA Giveaway', body: 'Test', plan: 'classic', size: 50000, winners: 2, endsAt: inHours(24) }, o)); return r.id; }
const enter = (id, key) => G.enterFor(id, P[key].discord_id);
const endNow = (id) => dbm.q("UPDATE discord_giveaways SET ends_at = now() - interval '1 second' WHERE id=$1", [id]);
const row = (id) => dbm.one('SELECT * FROM discord_giveaways WHERE id=$1', [id]);
const codesOf = (id) => dbm.all("SELECT c.* FROM coupons c WHERE c.source='giveaway' AND (c.meta->>'giveaway')::int=$1 ORDER BY (c.meta->>'place')::int, c.created_at", [id]);
const rejects = (p, status, re) => assert.rejects(p, (e) => { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return true; });

// ---------- pure ----------
test('pick: uniform over the pool with crypto.randomInt, distinct winners, never more than the pool', () => {
  const N = 60000; const hits = new Map(); for (let i = 0; i < N; i++) { const [w] = G.pick([10, 20, 30, 40, 50], 1); hits.set(w, (hits.get(w) || 0) + 1); }
  // chi-square with 4 degrees of freedom: 18.47 is p = 0.001
  const chi = [...hits.values()].reduce((s, o) => s + ((o - N / 5) ** 2) / (N / 5), 0); assert.equal(hits.size, 5); assert.ok(chi < 18.47, 'chi-square ' + chi.toFixed(2));
  for (let i = 0; i < 200; i++) { const w = G.pick([1, 2, 3, 4], 3); assert.equal(new Set(w).size, 3); }
  assert.deepEqual(G.pick([7, 8], 3).sort(), [7, 8]); assert.deepEqual(G.pick([], 2), []);
});
test('pick: the order entries come in never changes the result (a stable order: ascending user id)', () => {
  const seqRand = () => { const s = [2, 0, 1]; let i = 0; return () => s[i++]; };
  assert.deepEqual(G.pick([5, 3, 9, 1], 3, seqRand()), G.pick([9, 1, 5, 3], 3, seqRand()));
  assert.deepEqual(G.pick([5, 3, 9, 1], 3, seqRand()), [5, 1, 9]);
});
test('hashIds: SHA-256 of the ids ascending, joined by commas, whatever order they come in', () => {
  const want = crypto.createHash('sha256').update('3,12,100').digest('hex');
  assert.equal(G.hashIds([100, 3, 12]), want); assert.equal(G.hashIds(['12', '100', '3']), want);
});
test('prize: a free evaluation of $50K or less, for an evaluation plan and a size on sale', async () => {
  const cat = { plans: [{ id: 'classic', short: 'Classic', kind: 'evaluation', sizes: [{ size: 25000 }, { size: 50000 }, { size: 100000 }] }, { id: 'old', kind: 'evaluation', active: false, sizes: [{ size: 50000 }] }, { id: 'instant', kind: 'funded', sizes: [{ size: 25000 }] }] };
  assert.deepEqual(G.prizeOf(cat, 'classic', 50000), { plan: 'classic', size: 50000, planName: 'Classic', name: 'Free $50K Classic Evaluation' });
  assert.throws(() => G.prizeOf(cat, 'classic', 100000), /\$50K or less/);
  assert.throws(() => G.prizeOf(cat, 'classic', 40000), /no \$40K size/);
  assert.throws(() => G.prizeOf(cat, 'instant', 25000), /evaluation plan/);
  assert.throws(() => G.prizeOf(cat, 'old', 50000), /evaluation plan/);
  assert.throws(() => G.prizeOf(cat, 'nope', 25000), /evaluation plan/);
});
test('messages: the post has the Enter button; Ended shows the entry count; public posts never carry a code', () => {
  const g = { id: 42, title: 'Holiday Giveaway', body: 'Happy holidays', winners: 2, prize_size: 50000, ends_at: '2026-12-24T22:00:00Z', entry_count: 17, meta: { prize: 'Free $50K Classic Evaluation', planName: 'Classic' } };
  const live = G.postMessage(g, 'live'); assert.equal(live.components[0].components[0].custom_id, 'give:enter:42'); assert.equal(live.components[0].components[0].label, 'Enter Giveaway');
  assert.match(live.embeds[0].description, /<t:\d+:F>/); assert.match(live.embeds[0].description, /No one from FundedSky will ever ask for your password/); assert.doesNotMatch(live.embeds[0].description, /GW-/);
  const end = G.postMessage(g, 'ended'); assert.match(end.embeds[0].title, /^Ended: /); assert.match(end.embeds[0].description, /\*\*17 entries\*\*/); assert.equal(end.components[0].components[0].disabled, true);
  assert.match(G.postMessage(Object.assign({}, g, { entry_count: 1 }), 'ended').embeds[0].description, /\*\*1 entry\*\*/);
  assert.match(G.postMessage(Object.assign({}, g, { entry_count: 0 }), 'ended').embeds[0].description, /No one entered/);
  assert.match(G.postMessage(Object.assign({}, g, { entry_count: 2, meta: Object.assign({}, g.meta, { mints: [], eligible: 0 }) }), 'ended').embeds[0].description, /\*\*2 entries\*\*\. No eligible entries, so there are no winners\./);
  assert.match(G.postMessage(Object.assign({}, g, { meta: Object.assign({}, g.meta, { mints: [{ place: 1 }] }) }), 'ended').embeds[0].description, /winners are announced below/);
  const can = G.postMessage(g, 'cancelled'); assert.match(can.embeds[0].title, /^Cancelled: /); assert.equal(can.components[0].components[0].disabled, true);
  const opted = new Map([[1, '500000000000000001']]);
  const m = G.winnersMessage(g, [{ place: 1, user_id: 1, coupon_code: 'GW-SECRET1' }, { place: 2, user_id: 2, coupon_code: 'GW-SECRET2' }], opted);
  assert.match(m.json.embeds[0].description, /\*\*1st Place:\*\* <@500000000000000001>/); assert.match(m.json.embeds[0].description, /\*\*2nd Place:\*\* Winner #2/);
  assert.deepEqual(m.mentions, ['500000000000000001']); assert.doesNotMatch(JSON.stringify(m.json), /GW-/);
  assert.match(m.json.embeds[0].description, /in Rewards/); assert.match(live.embeds[0].description, /in Rewards/);
  const offW = G.winnersMessage(g, [{ place: 1, user_id: 1 }], opted, false).json.embeds[0].description; const offL = G.postMessage(g, 'live', false).embeds[0].description;
  assert.doesNotMatch(offW, /Rewards/); assert.match(offW, /Type it at checkout/); assert.doesNotMatch(offL, /Rewards/); assert.match(offL, /type it at checkout/);
  const r = G.redrawMessage(g, { place: 2, user_id: 2 }, opted); assert.match(r.json.embeds[0].description, /Winner #2/); assert.deepEqual(r.mentions, []);
  const dm = G.dmMessage(g, { place: 1, coupon_code: 'GW-ABCDEFGHJK', expires_at: '2027-01-23T00:00:00Z' }); assert.match(dm.embeds[0].description, /GW-ABCDEFGHJK/); assert.match(dm.embeds[0].description, /\$50K Classic evaluation/);
  assert.match(dm.embeds[0].description, /also in Rewards/); assert.doesNotMatch(G.dmMessage(g, { place: 1, coupon_code: 'GW-ABCDEFGHJK', expires_at: '2027-01-23T00:00:00Z' }, false).embeds[0].description, /Rewards/, 'Rewards switched off');
});
test('registry: the plugin loads with its Enter button, clock, tick, forget and five back-office actions', () => {
  DC._reset(); const p = DC.plugins().get('giveaway'); assert.ok(p, 'loaded');
  assert.deepEqual(Object.keys(p.components), ['give:enter:']); assert.equal(typeof p.clock, 'function'); assert.equal(typeof p.tick, 'function'); assert.equal(typeof p.forget, 'function');
  assert.deepEqual(Object.keys(p.adminActions).sort(), ['cancel', 'create', 'draw', 'list', 'redraw']);
  for (const a of ['create', 'cancel', 'draw', 'redraw']) assert.deepEqual(DC.action('admin', 'giveaway', a), Object.assign({ roles: [], method: 'POST', readOnly: false, plugin: 'giveaway' }, { run: p.adminActions[a].run }), a + ': admins only');
  assert.deepEqual(DC.action('admin', 'giveaway', 'list').roles, ['support']); assert.equal(DC.action('admin', 'giveaway', 'list').method, 'GET');
  assert.equal(DC.action('trader', 'giveaway', 'list'), null, 'no trader actions');
});

// ---------- create and the limits ----------
test('create: admins only; checks title, winners, prize, times; posts at once with the Enter button', needDb, async () => {
  for (const u of [SUPPORT, FINANCE, { id: P.ann.id, role: 'trader' }, null]) await rejects(G.create(u, { title: 'QA x', plan: 'classic', size: 50000, endsAt: inHours(2) }), 403, /Only admins/);
  const base = { title: 'QA Limits', plan: 'classic', size: 50000, endsAt: inHours(2) };
  await rejects(G.create(ADMIN, Object.assign({}, base, { title: '' })), 400, /title/);
  for (const w of [0, 4, 1.5, 'two']) await rejects(G.create(ADMIN, Object.assign({}, base, { winners: w })), 400, /1, 2 or 3 winners/);
  await rejects(G.create(ADMIN, Object.assign({}, base, { size: 100000 })), 400, /\$50K or less/);
  await rejects(G.create(ADMIN, Object.assign({}, base, { plan: 'instant', size: 25000 })), 400, /evaluation plan/);
  await rejects(G.create(ADMIN, Object.assign({}, base, { size: 30000 })), 400, /no \$30K size/);
  await rejects(G.create(ADMIN, Object.assign({}, base, { endsAt: inHours(0.1) })), 400, /at least 10 minutes/);
  await rejects(G.create(ADMIN, Object.assign({}, base, { endsAt: inHours(24 * 61) })), 400, /within 60 days/);
  await rejects(G.create(ADMIN, Object.assign({}, base, { endsAt: 'next friday' })), 400, /date and time/);
  await rejects(G.create(ADMIN, Object.assign({}, base, { startsAt: inHours(-1) })), 400, /start time has passed/);
  assert.equal(sdCalls(/messages$/).length, 0, 'nothing posted for a refused giveaway');
  const r = await G.create(ADMIN, Object.assign({}, base, { winners: 3 })); assert.equal(r.status, 'live');
  const g = await row(r.id); assert.equal(g.status, 'live'); assert.match(g.message_id, /^8\d{17}$/); assert.equal(g.channel_id, C.ch_giveaways); assert.equal(g.prize_kind, 'free_eval'); assert.equal(g.winners, 3);
  const posted = sdCalls(new RegExp(`^/channels/${C.ch_giveaways}/messages$`), 'POST'); assert.equal(posted.length, 1);
  assert.equal(posted[0].body.components[0].components[0].custom_id, 'give:enter:' + r.id); assert.deepEqual(posted[0].body.allowed_mentions.parse, []);
  assert.ok(await dbm.one("SELECT 1 FROM audit WHERE action='discord.giveaway.create' AND target=$1 AND actor_id=$2", ['giveaway:' + r.id, ADMIN.id]));
  // A later start is posted by the clock, not now
  const s = await G.create(ADMIN, Object.assign({}, base, { title: 'QA Later', winners: 1, startsAt: inHours(1), endsAt: inHours(3) })); assert.equal(s.status, 'scheduled');
  assert.equal(sdCalls(/messages$/).length, 1); assert.equal((await row(s.id)).message_id, null);
  await dbm.q("UPDATE discord_giveaways SET starts_at = now() - interval '1 second' WHERE id=$1", [s.id]); await GW.clock(C);
  assert.equal((await row(s.id)).status, 'live'); assert.equal(sdCalls(/messages$/).length, 2);
});
test('limits: at most 2 giveaways scheduled or live at once', needDb, async () => {
  await start({ winners: 1 }); await start({ winners: 1, title: 'QA Second' });
  await rejects(start({ winners: 1, title: 'QA Third' }), 409, /already 2 giveaways/);
});
test('limits: at most 6 codes a month: running giveaways hold their winners, and minted codes (redraws too) count', needDb, async () => {
  // 3 + 3 is exactly the cap: allowed
  await start({ winners: 3 }); await start({ winners: 3, title: 'QA Second' });
  // Codes already given this month count, wherever they came from (meta.mints, redraws included)
  await wipe(); const at = new Date().toISOString();
  await dbm.one("INSERT INTO discord_giveaways(title,prize_plan,prize_size,winners,status,ends_at,meta) VALUES('QA Past','classic',50000,3,'drawn',now(),$1) RETURNING id", [JSON.stringify({ mints: [{ place: 1, at }, { place: 2, at }, { place: 1, at, redraw: true }] })]);
  assert.ok(await start({ winners: 3, title: 'QA Big' }), '3 given + 3 held = 6');
  await rejects(start({ winners: 1, title: 'QA One' }), 409, /room for 0 more giveaway codes \(3 given, 3 held/);
  await wipe();
  await dbm.one("INSERT INTO discord_giveaways(title,prize_plan,prize_size,winners,status,ends_at,meta) VALUES('QA Past','classic',50000,3,'drawn',now(),$1) RETURNING id", [JSON.stringify({ mints: [1, 2, 3, 1].map((p) => ({ place: p, at })) })]);
  await rejects(start({ winners: 3 }), 409, /room for 2 more giveaway codes \(4 given, 0 held/);
  const id = await start({ winners: 2 }); assert.ok(id, '4 + 2 = 6: allowed');
  await G.cancel(ADMIN, { id, reason: 'test' });
  // A giveaway ending next month holds its winners in next month, not this one
  const next = new Date(); next.setUTCDate(15); next.setUTCMonth(next.getUTCMonth() + 1);
  assert.ok(await start({ winners: 3, endsAt: next.toISOString() }));
  assert.ok(await start({ winners: 2, title: 'QA This Month' }));
});
test('create: Discord refusing the post cancels it (nothing running, no codes) and says why', needDb, async () => {
  SD.postFail = 403;
  await quiet(() => rejects(start(), 502, /Missing Permissions/));
  const g = await dbm.one("SELECT * FROM discord_giveaways WHERE title='QA Giveaway' ORDER BY id DESC LIMIT 1"); assert.equal(g.status, 'cancelled'); assert.equal(g.message_id, null);
  SD.postFail = 0; assert.ok(await start(), 'it does not hold a live slot');
});

// ---------- entering ----------
test('enter: linked, active, real, non-staff traders only, once per account; each reply says why', needDb, async () => {
  const id = await start();
  assert.match(await enter(id, 'ann'), /^You're in! Your entry for \*\*QA Giveaway\*\* is saved/);
  assert.match(await enter(id, 'ann'), /already entered/);
  assert.match(await G.enterFor(id, '599999999999999999'), /Link your Discord to your FundedSky account first/);
  assert.match(await enter(id, 'staff'), /staff can't enter/);
  assert.match(await enter(id, 'mock'), /Test accounts can't enter/);
  assert.match(await enter(id, 'testmail'), /Test accounts can't enter/);
  assert.match(await enter(id, 'banned'), /can't enter giveaways right now/);
  assert.match(await enter(id, 'susp'), /can't enter giveaways right now/);
  const NOBUY = 'Giveaways are open to traders who have made a purchase.';
  assert.equal(await enter(id, 'nobuy'), NOBUY, 'no order'); assert.equal(await enter(id, 'freebie'), NOBUY, 'only a free order'); assert.equal(await enter(id, 'refund'), NOBUY, 'only a refunded order'); assert.equal(await enter(id, 'charged'), NOBUY, 'only an order with a chargeback');
  assert.match(await G.enterFor(999999999, P.bob.discord_id), /no longer running/);
  const n = await dbm.one('SELECT count(*)::int n FROM discord_giveaway_entries WHERE giveaway_id=$1', [id]); assert.equal(n.n, 1, 'one entry: ann');
  // At once from two clicks: still one entry
  const both = await Promise.all([enter(id, 'bob'), enter(id, 'bob')]); assert.equal(both.filter((x) => /You're in/.test(x)).length, 1);
  await endNow(id); assert.match(await enter(id, 'cat'), /has ended/);
});
test('enter: the button goes through the interaction route: deferred, then the private answer', needDb, async () => {
  const id = await start(); DC._reset();
  const it = { type: 3, id: '1', application_id: C.appId, token: 'itok-' + crypto.randomBytes(4).toString('hex'), guild_id: C.guildId, channel_id: C.ch_giveaways, data: { custom_id: 'give:enter:' + id }, member: { user: { id: P.cat.discord_id, username: 'cat' }, roles: [] } };
  const out = await DC.handle(C, it, true); assert.deepEqual(out.now, { type: 5, data: { flags: 64 } }); await out.later();
  const fin = sdCalls(/^\/webhooks\//, 'PATCH'); assert.equal(fin.length, 1); assert.match(fin[0].body.content, /You're in!/); assert.deepEqual(fin[0].body.allowed_mentions, { parse: [] });
  assert.equal(fin[0].auth, undefined, 'interaction follow-ups use the interaction token, not the bot token');
  assert.match((await DC.handle(C, Object.assign({}, it, { data: { custom_id: 'give:enter:abc' } }), true)).now.data.content, /no longer in use/);
});

// ---------- the draw ----------
test('draw at ends_at: fair pick from eligible entries, codes minted in the same transaction, audit with count and SHA-256', needDb, async () => {
  const id = await start({ winners: 2 });
  for (const k of ['ann', 'bob', 'cat', 'dan']) assert.match(await enter(id, k), /You're in/);
  // dan is banned after entering, and fay's only order is refunded after entering: still entries (counted and hashed), not drawn from
  assert.match(await enter(id, 'fay'), /You're in/);
  await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [P.dan.id]);
  await dbm.q("UPDATE orders SET status='refunded', refunded_at=now() WHERE user_id=$1", [P.fay.id]);
  await G.draw(id, null).then((r) => assert.deepEqual(r, { skip: 'early' }), 'not before ends_at');
  await endNow(id);
  const picks = []; G.T.rand = (n) => { picks.push(n); return n - 1; };
  assert.equal(await GW.clock(C), 1);
  assert.deepEqual(picks, [3, 2], 'crypto.randomInt-style picks over 3 eligible, then 2');
  const g = await row(id); assert.equal(g.status, 'drawn'); assert.equal(g.entry_count, 5); assert.equal(g.drawn_by, null);
  const all = [P.ann.id, P.bob.id, P.cat.id, P.dan.id, P.fay.id]; const elig = [P.ann.id, P.bob.id, P.cat.id].sort((a, b) => a - b);
  assert.equal(g.entries_sha256, G.hashIds(all)); assert.equal(g.meta.eligible, 3);
  const W = await dbm.all('SELECT user_id, place, coupon_code FROM discord_giveaway_entries WHERE giveaway_id=$1 AND place IS NOT NULL ORDER BY place', [id]);
  assert.deepEqual(W.map((w) => w.user_id), [elig[2], elig[1]], 'the last of the sorted pool each time (rand = n - 1)');
  const a = await dbm.one("SELECT * FROM audit WHERE action='discord.giveaway.draw' AND target=$1", ['giveaway:' + id]);
  assert.equal(a.meta.entries, 5); assert.equal(a.meta.sha256, G.hashIds(all)); assert.equal(a.meta.drawnFrom, 3); assert.equal(a.meta.drawnFromSha256, G.hashIds(elig)); assert.equal(a.meta.winners.length, 2);
  assert.equal(a.actor_id, null, 'drawn by the clock');
  // The codes: free_eval, single use, bound to the winner, 30 days, the prize size
  const cs = await codesOf(id); assert.equal(cs.length, 2);
  for (const [i, c] of cs.entries()) {
    assert.equal(c.code, W[i].coupon_code); assert.equal(c.user_id, W[i].user_id); assert.equal(c.kind, 'free_eval'); assert.equal(c.source, 'giveaway'); assert.equal(c.used, false); assert.equal(c.size, 50000); assert.equal(c.order_id, null);
    assert.match(c.code, /^GW-[A-HJ-NP-Z2-9]{10}$/); assert.equal(c.meta.plan, 'classic'); assert.equal(c.meta.place, i + 1);
    const days = (new Date(c.expires_at) - new Date(c.created_at)) / 86400000; assert.ok(Math.abs(days - 30) < 0.01, 'expires in 30 days: ' + days);
  }
  assert.ok(await dbm.one('SELECT 1 FROM auto_sent WHERE key=$1', ['dc:gw:draw:' + id]));
  // The code is in the winner's dashboard (Rewards: Your Reward Codes) and the bell
  const mine = await require('../../server/trader').myCodes(W[0].user_id); const x = mine.find((m) => m.code === W[0].coupon_code);
  assert.ok(x && x.co && !x.used && x.kind === 'free_eval' && x.size === 50000, 'listed as a checkout code');
  assert.ok(await dbm.one("SELECT 1 FROM notifications WHERE user_id=$1 AND title='You Won a Giveaway' AND body LIKE $2", [W[0].user_id, `%${W[0].coupon_code}%`]));
  // Not anyone else's: priced only for its owner
  await assert.rejects(require('../../server/core').priceCart([{ plan: 'classic', size: 50000, qty: 1 }], { userId: P.eve.id, coupon: W[0].coupon_code }), /not valid/);
  await dbm.q("UPDATE users SET status='active' WHERE id=$1", [P.dan.id]); await dbm.q("UPDATE orders SET status='paid', refunded_at=NULL WHERE user_id=$1", [P.fay.id]);
});
test('draw: idempotent: twice, at once from the clock and an admin, and again from tick, gives one set of codes', needDb, async () => {
  const id = await start({ winners: 2 }); for (const k of ['ann', 'bob', 'cat']) await enter(id, k); await endNow(id);
  const rs = await Promise.all([G.draw(id, null), G.draw(id, null), G.drawNow(ADMIN, { id })]);
  assert.equal(rs.filter((r) => r.drawn || (r.winners && !r.already)).length, 1, JSON.stringify(rs));
  assert.equal((await codesOf(id)).length, 2);
  assert.deepEqual(await G.draw(id, null), { already: true }); assert.deepEqual(await G.drawNow(ADMIN, { id }), { ok: true, id, already: true });
  await GW.tick(C); await GW.clock(C);
  assert.equal((await codesOf(id)).length, 2); assert.equal((await dbm.one("SELECT count(*)::int n FROM audit WHERE action='discord.giveaway.draw' AND target=$1", ['giveaway:' + id])).n, 1);
  assert.equal(sdCalls(new RegExp(`^/channels/${C.ch_giveaways}/messages$`), 'POST').length, 2, 'the post and one winners post');
});
test('draw: all or nothing: a failure mid-draw leaves no code, no claim and the giveaway still live', needDb, async () => {
  const id = await start({ winners: 2 }); for (const k of ['ann', 'bob', 'cat']) await enter(id, k); await endNow(id);
  let k = 0; G.T.rand = (n) => { if (++k === 2) throw new Error('boom'); return 0; };
  await quiet(() => GW.clock(C));
  assert.equal((await row(id)).status, 'live'); assert.equal((await codesOf(id)).length, 0);
  assert.equal(await dbm.one('SELECT 1 FROM auto_sent WHERE key=$1', ['dc:gw:draw:' + id]), null);
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_giveaway_entries WHERE giveaway_id=$1 AND place IS NOT NULL', [id])).n, 0);
  G.T.rand = (n) => crypto.randomInt(n); await GW.clock(C); assert.equal((await codesOf(id)).length, 2, 'drawn on the next minute');
});
test('after the draw: post edited to Ended with the count; winners named only with Share My Wins; codes only by DM; a refused DM is recorded', needDb, async () => {
  const id = await start({ winners: 3 }); for (const k of ['ann', 'bob']) await enter(id, k);
  SD.dmFail.add(P.bob.discord_id); await endNow(id);
  const r = await quiet(() => G.drawNow(ADMIN, { id })); assert.equal(r.winners, 2, 'fewer entries than winners: two codes'); assert.equal(r.entries, 2);
  const g = await row(id); assert.equal(g.drawn_by, ADMIN.id);
  const edit = sdCalls(new RegExp(`^/channels/${C.ch_giveaways}/messages/${g.message_id}$`), 'PATCH'); assert.equal(edit.length, 1);
  assert.match(edit[0].body.embeds[0].title, /^Ended: /); assert.match(edit[0].body.embeds[0].description, /\*\*2 entries\*\*/); assert.equal(edit[0].body.components[0].components[0].disabled, true);
  const ann = sdCalls(new RegExp(`^/channels/${C.ch_giveaways}/messages$`), 'POST').slice(1); assert.equal(ann.length, 1);
  const W = await dbm.all('SELECT e.place, e.user_id, e.coupon_code, e.dm_at FROM discord_giveaway_entries e WHERE giveaway_id=$1 AND place IS NOT NULL ORDER BY place', [id]);
  const d = ann[0].body.embeds[0].description; const annPlace = W.find((w) => w.user_id === P.ann.id).place; const bobPlace = W.find((w) => w.user_id === P.bob.id).place;
  assert.match(d, new RegExp(`\\*\\*${['1st', '2nd'][annPlace - 1]} Place:\\*\\* <@${P.ann.discord_id}>`), 'ann opted in: @mention');
  assert.match(d, new RegExp(`\\*\\*${['1st', '2nd'][bobPlace - 1]} Place:\\*\\* Winner #${bobPlace}`), 'bob did not: Winner #n'); assert.doesNotMatch(d, new RegExp(P.bob.discord_id));
  assert.deepEqual(ann[0].body.allowed_mentions.users, [P.ann.discord_id]);
  for (const c of await codesOf(id)) assert.ok(!SD.calls.some((x) => !/^\/channels\/7/.test(x.path) && JSON.stringify(x.body || '').includes(c.code)), 'a code only ever goes to a DM channel');
  const dms = sdCalls(/^\/channels\/7\d+\/messages$/, 'POST'); assert.equal(dms.length, 2);
  const annDm = dms.find((x) => x.path.includes(P.ann.discord_id.slice(1))); assert.ok(annDm.body.embeds[0].description.includes(W.find((w) => w.user_id === P.ann.id).coupon_code));
  assert.ok(W.find((w) => w.user_id === P.ann.id).dm_at, 'ann: DM sent'); assert.equal(W.find((w) => w.user_id === P.bob.id).dm_at, null, 'bob: DMs closed');
  assert.equal((await row(id)).meta.dmFailed[String(bobPlace)], 'Their DMs are closed');
  assert.ok(await dbm.one("SELECT 1 FROM audit WHERE action='discord.giveaway.dm' AND target=$1 AND meta->>'sent'='false'", [P.bob.tid]));
  // Not tried again (Discord said no), and nothing posted twice
  const before = SD.calls.length; await GW.tick(C); assert.equal(SD.calls.length, before, 'tick sends nothing more');
  // bob still has the code in the dashboard
  assert.ok((await require('../../server/trader').myCodes(P.bob.id)).some((c) => c.code === W.find((w) => w.user_id === P.bob.id).coupon_code));
});
test('draw: no entries ends it with no codes and no winners post', needDb, async () => {
  const id = await start(); await endNow(id); await GW.clock(C);
  const g = await row(id); assert.equal(g.status, 'drawn'); assert.equal(g.entry_count, 0); assert.equal((await codesOf(id)).length, 0);
  assert.match(sdCalls(/messages\/\d+$/, 'PATCH')[0].body.embeds[0].description, /No one entered/);
  assert.equal(sdCalls(new RegExp(`^/channels/${C.ch_giveaways}/messages$`), 'POST').length, 1, 'the post only');
});
test('draw: the monthly cap is checked again at the draw: over it, the giveaway waits and admins are told once', needDb, async () => {
  const id = await start({ winners: 2 }); for (const k of ['ann', 'bob']) await enter(id, k); await endNow(id);
  const at = new Date().toISOString();
  await dbm.one("INSERT INTO discord_giveaways(title,prize_plan,prize_size,winners,status,ends_at,meta) VALUES('QA Past','classic',50000,3,'drawn',now(),$1) RETURNING id", [JSON.stringify({ mints: [1, 2, 3, 1, 2].map((p) => ({ place: p, at })) })]);
  await GW.clock(C); await GW.clock(C);
  assert.equal((await row(id)).status, 'live'); assert.equal((await codesOf(id)).length, 0);
  assert.equal((await dbm.one("SELECT count(*)::int n FROM audit WHERE action='discord.giveaway.held' AND target=$1", ['giveaway:' + id])).n, 1);
  assert.equal(sdCalls(new RegExp(`^/channels/${C.ch_mod_log}/messages$`), 'POST').length, 1);
  await rejects(G.drawNow(ADMIN, { id }), 409, /would go over 6 giveaway codes/);
});
test('draw: a giveaway that never got posted is cancelled at its end, not drawn', needDb, async () => {
  const s = await G.create(ADMIN, { title: 'QA Unposted', plan: 'sprint', size: 25000, startsAt: inHours(1), endsAt: inHours(2) });
  await rejects(G.drawNow(ADMIN, { id: s.id }), 400, /never posted/);
  await dbm.q("UPDATE discord_giveaways SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' WHERE id=$1", [s.id]); await GW.clock(C);
  const g = await row(s.id); assert.equal(g.status, 'cancelled'); assert.equal(g.meta.cancelReason, 'The post never went out'); assert.equal((await codesOf(s.id)).length, 0);
});

// ---------- cancel and redraw ----------
test('cancel: admins only, before the draw; the post is edited to Cancelled; no codes; no entries after', needDb, async () => {
  const id = await start(); await enter(id, 'ann');
  await rejects(G.cancel(SUPPORT, { id }), 403);
  const r = await G.cancel(ADMIN, { id, reason: 'Wrong prize' }); assert.equal(r.post, 'edited');
  const g = await row(id); assert.equal(g.status, 'cancelled'); assert.equal(g.cancelled_by, ADMIN.id); assert.equal(g.meta.cancelReason, 'Wrong prize');
  const e = sdCalls(/messages\/\d+$/, 'PATCH'); assert.equal(e.length, 1); assert.match(e[0].body.embeds[0].title, /^Cancelled: /);
  assert.match(await enter(id, 'bob'), /cancelled/);
  await rejects(G.cancel(ADMIN, { id }), 409, /already cancelled/); await rejects(G.drawNow(ADMIN, { id }), 400, /cancelled/);
  await endNow(id); await GW.clock(C); await GW.tick(C); assert.equal((await codesOf(id)).length, 0); assert.equal((await row(id)).status, 'cancelled');
  const d = await start({ title: 'QA Drawn' }); await enter(d, 'ann'); await G.drawNow(ADMIN, { id: d });
  await rejects(G.cancel(ADMIN, { id: d }), 409, /already drawn/);
});
test('redraw: admins only, one place, by hand; the old unused code stops working; a new eligible winner; counted in the cap', needDb, async () => {
  const id = await start({ winners: 1 }); for (const k of ['ann', 'bob', 'cat']) await enter(id, k);
  G.T.rand = () => 0; await G.drawNow(ADMIN, { id }); G.T.rand = (n) => crypto.randomInt(n);
  const first = await dbm.one('SELECT e.user_id, e.coupon_code, u.tid FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE giveaway_id=$1 AND place=1', [id]);
  assert.equal(first.user_id, Math.min(P.ann.id, P.bob.id, P.cat.id));
  await rejects(G.redraw(SUPPORT, { id, place: 1, winner: first.tid, reason: 'x' }), 403);
  await rejects(G.redraw(ADMIN, { id, place: 1, winner: first.tid }), 400, /Say why/);
  await rejects(G.redraw(ADMIN, { id, place: 2, winner: first.tid, reason: 'x' }), 400, /Pick a place/);
  await rejects(G.redraw(ADMIN, { id, place: 1, winner: 'T-SOMEONE', reason: 'x' }), 409, /different winner/);
  // A used code can't be taken back
  await dbm.q('UPDATE coupons SET used=true WHERE code=$1', [first.coupon_code]);
  await rejects(G.redraw(ADMIN, { id, place: 1, winner: first.tid, reason: 'x' }), 409, /already used/);
  await dbm.q('UPDATE coupons SET used=false WHERE code=$1', [first.coupon_code]);
  const before = SD.calls.length;
  const r = await G.redraw(ADMIN, { id, place: 1, winner: first.tid, reason: 'Did not reply' }); assert.notEqual(r.winner, first.tid);
  const old = await dbm.one('SELECT * FROM coupons WHERE code=$1', [first.coupon_code]); assert.ok(new Date(old.expires_at) <= new Date(), 'old code expired'); assert.ok(old.meta.revoked);
  await assert.rejects(require('../../server/core').priceCart([{ plan: 'classic', size: 50000, qty: 1 }], { userId: first.user_id, coupon: first.coupon_code }), /expired|not valid/);
  const now1 = await dbm.one('SELECT e.user_id, e.coupon_code FROM discord_giveaway_entries e WHERE giveaway_id=$1 AND place=1', [id]); assert.notEqual(now1.user_id, first.user_id);
  const nc = await dbm.one('SELECT * FROM coupons WHERE code=$1', [now1.coupon_code]); assert.equal(nc.user_id, now1.user_id); assert.equal(nc.kind, 'free_eval'); assert.equal(nc.used, false);
  const g = await row(id); assert.equal(g.meta.mints.length, 2, 'the redraw counts toward the monthly cap'); assert.equal(g.meta.replaced[0].user_id, first.user_id);
  assert.ok(await dbm.one("SELECT 1 FROM audit WHERE action='discord.giveaway.redraw' AND target=$1 AND meta->>'reason'='Did not reply'", ['giveaway:' + id]));
  assert.ok(await dbm.one("SELECT 1 FROM audit WHERE action='discord.giveaway.revoked' AND target=$1", [first.tid]));
  assert.ok(await dbm.one("SELECT 1 FROM notifications WHERE user_id=$1 AND title='Giveaway Code Withdrawn' AND body NOT LIKE '%Did not reply%'", [first.user_id]), 'the old winner is told, without the staff reason');
  // Announced (the winners post was out already) and DMed; the old winner is not drawn again
  const after = SD.calls.slice(before); assert.equal(after.filter((x) => x.path === `/channels/${C.ch_giveaways}/messages` && /drawn again/.test(JSON.stringify(x.body))).length, 1);
  assert.ok(after.some((x) => /^\/channels\/7/.test(x.path) && JSON.stringify(x.body).includes(now1.coupon_code)));
  const cur = await dbm.one('SELECT u.tid FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE giveaway_id=$1 AND place=1', [id]);
  await G.redraw(ADMIN, { id, place: 1, winner: cur.tid, reason: 'Again' });
  const last = await dbm.one('SELECT u.tid FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE giveaway_id=$1 AND place=1', [id]);
  await rejects(G.redraw(ADMIN, { id, place: 1, winner: last.tid, reason: 'Again' }), 409, /no one left/);
  await rejects(G.redraw(ADMIN, { id: await start({ title: 'QA Live' }), place: 1, winner: 'x', reason: 'x' }), 409, /Only a drawn giveaway/);
});

// ---------- checkout: the code is locked to the prize plan (core.priceCart) ----------
test('checkout: a giveaway code makes the prize plan and size free, refuses any other plan, and old free_eval codes are unchanged', needDb, async () => {
  const core = require('../../server/core'); const id = await start({ winners: 1 }); await enter(id, 'ann'); await G.drawNow(ADMIN, { id });
  const [c] = await codesOf(id); assert.equal(c.meta.plan, 'classic');
  const price = (plan, size, coupon, uid = P.ann.id) => core.priceCart([{ plan, size, qty: 1 }], { userId: uid, coupon });
  const ok = await price('classic', 50000, c.code); assert.equal(ok.total, 0, 'the prize itself is free'); assert.equal(ok.applied.coupon, c.code);
  await assert.rejects(price('sprint', 50000, c.code), /This code is for the Free \$50K Classic Evaluation\./);
  await assert.rejects(price('classic', 25000, c.code), /This code is for the Free \$50K Classic Evaluation\./);
  // Both plans in the cart: the Classic line is the free one
  const two = await core.priceCart([{ plan: 'sprint', size: 50000, qty: 1 }, { plan: 'classic', size: 50000, qty: 1 }], { userId: P.ann.id, coupon: c.code });
  const solo = await core.priceCart([{ plan: 'sprint', size: 50000, qty: 1 }], { userId: P.ann.id }); assert.equal(two.total, solo.total, 'only the Sprint line is paid');
  // A free_eval code without a plan (rewards store, competitions, staff) still works on any evaluation plan of its size
  const old = 'QAGW-OLD-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  await dbm.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,meta,size) VALUES($1,$2,0,'Reward: Free $50K','free_eval','reward','{\"size\":50000}',50000)", [old, P.bob.id]);
  try {
    for (const plan of ['sprint', 'classic']) assert.equal((await price(plan, 50000, old, P.bob.id)).total, 0, plan);
    await assert.rejects(price('classic', 25000, old, P.bob.id), /This reward is for a \$50K evaluation/);
  } finally { await dbm.q('DELETE FROM coupons WHERE code=$1', [old]); }
});

// ---------- reviewer fixes ----------
test('audit: no audit row ever holds a full code (support can read the audit log); the last 4 characters at most', needDb, async () => {
  const since = new Date(); const id = await start({ winners: 1 }); for (const k of ['ann', 'bob', 'cat']) await enter(id, k);
  await G.drawNow(ADMIN, { id }); const w = await dbm.one('SELECT u.tid FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE giveaway_id=$1 AND place=1', [id]);
  SD.dmFail.add(P.bob.discord_id); await G.redraw(ADMIN, { id, place: 1, winner: w.tid, reason: 'Did not reply' });
  const codes = (await codesOf(id)).map((c) => c.code); assert.equal(codes.length, 2);
  const rows = await dbm.all('SELECT action, meta::text m FROM audit WHERE created_at >= $1', [since]); assert.ok(rows.length >= 6);
  for (const r of rows) for (const c of codes) assert.ok(!r.m.includes(c), `${r.action} holds ${c}`);
  const won = await dbm.all("SELECT meta FROM audit WHERE action='discord.giveaway.won' AND created_at >= $1", [since]);
  assert.deepEqual(won.map((x) => x.meta.codeEnd).sort(), codes.map((c) => '…' + c.slice(-4)).sort());
});
test('redraw: a code held by an abandoned checkout is cleared and redrawn; a real unpaid order still blocks it', needDb, async () => {
  const id = await start({ winners: 1 }); for (const k of ['ann', 'bob', 'cat']) await enter(id, k); await G.drawNow(ADMIN, { id });
  const cur = await dbm.one('SELECT e.coupon_code, u.tid, u.id FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE giveaway_id=$1 AND place=1', [id]);
  const ord = await dbm.one("INSERT INTO orders(code,user_id,kind,status,total,meta) VALUES($1,$2,'evaluation','pending',0,$3) RETURNING id", [`QAGW-${TAG}-HOLD-${id}`, cur.id, JSON.stringify({ coupon: cur.coupon_code })]);
  await dbm.q('UPDATE coupons SET order_id=$2 WHERE code=$1', [cur.coupon_code, ord.id]);
  await rejects(G.redraw(ADMIN, { id, place: 1, winner: cur.tid, reason: 'x' }), 409, /waiting for payment/);
  // the checkout was abandoned: the order is cancelled (or no longer carries the code), the hold on the code is left behind
  await dbm.q("UPDATE orders SET status='canceled' WHERE id=$1", [ord.id]);
  const r = await G.redraw(ADMIN, { id, place: 1, winner: cur.tid, reason: 'Did not reply' }); assert.notEqual(r.winner, cur.tid);
  const old = await dbm.one('SELECT order_id, meta FROM coupons WHERE code=$1', [cur.coupon_code]); assert.equal(old.order_id, null); assert.ok(old.meta.revoked);
  // a pending order that no longer carries the code does not block either
  const cur2 = await dbm.one('SELECT e.coupon_code, u.tid, u.id FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE giveaway_id=$1 AND place=1', [id]);
  const o2 = await dbm.one("INSERT INTO orders(code,user_id,kind,status,total,meta) VALUES($1,$2,'evaluation','pending',0,'{}') RETURNING id", [`QAGW-${TAG}-HOLD2-${id}`, cur2.id]);
  await dbm.q('UPDATE coupons SET order_id=$2 WHERE code=$1', [cur2.coupon_code, o2.id]);
  assert.ok(await G.redraw(ADMIN, { id, place: 1, winner: cur2.tid, reason: 'Again' }));
});
test('payments: a code withdrawn between pricing and payment gives no free account (hold refused; settle refuses or holds for review)', needDb, async () => {
  const pay = require('../../server/payments'); const core = require('../../server/core');
  const id = await start({ winners: 1 }); await enter(id, 'ann'); await G.drawNow(ADMIN, { id });
  const [c] = await codesOf(id); const user = await dbm.one('SELECT * FROM users WHERE id=$1', [P.ann.id]);
  const accounts = async () => (await dbm.one('SELECT count(*)::int n FROM accounts WHERE user_id=$1', [P.ann.id])).n;
  const revoke = () => dbm.q("UPDATE coupons SET expires_at=now(), meta = meta || '{\"revoked\":\"now\"}'::jsonb WHERE code=$1", [c.code]);
  const unrevoke = () => dbm.q("UPDATE coupons SET expires_at=now() + interval '30 days', order_id=NULL, used=false, meta = meta - 'revoked' WHERE code=$1", [c.code]);
  const n0 = await accounts();
  // 1. withdrawn just after the cart was priced: the order can't take the code (holdCoupon)
  const keepPrice = core.priceCart; core.priceCart = async (...a) => { const r = await keepPrice(...a); await revoke(); return r; };
  try { await assert.rejects(pay.createOrder(user, { items: [{ plan: 'classic', size: 50000, qty: 1 }], coupon: c.code }), /That code was withdrawn\./); } finally { core.priceCart = keepPrice; }
  assert.equal(await accounts(), n0, 'no account'); assert.equal((await dbm.one('SELECT used FROM coupons WHERE code=$1', [c.code])).used, false);
  assert.equal((await dbm.one("SELECT count(*)::int n FROM orders WHERE user_id=$1 AND status='pending' AND meta->>'coupon'=$2", [P.ann.id, c.code])).n, 0, 'the order that could not take the code was cancelled');
  // 2. withdrawn after the free order held the code, just before it is settled: refused, the order cancelled
  await unrevoke(); const keepTx = dbm.tx; dbm.tx = async (fn) => { dbm.tx = keepTx; await revoke(); return keepTx(fn); };
  try { await assert.rejects(pay.createOrder(user, { items: [{ plan: 'classic', size: 50000, qty: 1 }], coupon: c.code }), /was withdrawn/); } finally { dbm.tx = keepTx; }
  assert.equal(await accounts(), n0, 'no account'); assert.equal((await dbm.one('SELECT used FROM coupons WHERE code=$1', [c.code])).used, false);
  assert.equal((await dbm.one("SELECT count(*)::int n FROM orders WHERE user_id=$1 AND status='paid' AND meta->>'coupon'=$2", [P.ann.id, c.code])).n, 0);
  // 3. a paid order (prize plus another account) whose code is withdrawn before the payment lands: held for review, nothing opened
  await unrevoke();
  const o = await pay.createOrder(user, { items: [{ plan: 'classic', size: 50000, qty: 1 }, { plan: 'sprint', size: 25000, qty: 1 }], coupon: c.code }); assert.ok(o.total > 0);
  await revoke(); const row = await dbm.one('SELECT * FROM orders WHERE code=$1', [o.code]);
  const keepAlert = I.alert; I.alert = async () => {};
  try { assert.equal(await pay.markPaid(row, 'stripe', 'pi_qa_' + TAG, 'card', null, { amount: Math.round(o.total * 100), currency: 'usd' }), 'review'); } finally { I.alert = keepAlert; }
  const after = await dbm.one('SELECT status, meta FROM orders WHERE id=$1', [row.id]); assert.equal(after.status, 'pending'); assert.match(after.meta.payReview.why, /was withdrawn/);
  assert.equal(await accounts(), n0, 'no account opened');
  await dbm.q("DELETE FROM audit WHERE target IN (SELECT code FROM orders WHERE user_id=$1)", [P.ann.id]);
});
test('dashboard: a withdrawn code is not listed even before it expires; giveaway codes carry their plan for the checkout picker', needDb, async () => {
  const id = await start({ winners: 1 }); await enter(id, 'ann'); await G.drawNow(ADMIN, { id }); const [c] = await codesOf(id);
  const TR = require('../../server/trader'); const mine = (await TR.myCodes(P.ann.id)).find((x) => x.code === c.code); assert.equal(mine.plan, 'classic');
  await dbm.q("UPDATE coupons SET meta = meta || '{\"revoked\":\"now\"}'::jsonb WHERE code=$1", [c.code]);
  assert.ok(!(await TR.myCodes(P.ann.id)).some((x) => x.code === c.code));
  const idx = require('fs').readFileSync(require('path').join(__dirname, '../../server/index.js'), 'utf8'); assert.match(idx, /checkout\/codes[^\n]*plan: c\.plan \|\| undefined/);
});
test('Rewards switched off: the bell and DM tell winners to type the code at checkout, not to look in Rewards', needDb, async () => {
  const keep = await dbm.one("SELECT v FROM kv WHERE k='settings.flags'");
  await dbm.q("INSERT INTO kv(k,v) VALUES('settings.flags', $1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [JSON.stringify(Object.assign({}, (keep || {}).v || {}, { rewards: false }))]);
  try {
    const id = await start({ winners: 1 }); await enter(id, 'ann'); await G.drawNow(ADMIN, { id });
    const n = await dbm.one("SELECT body FROM notifications WHERE user_id=$1 AND title='You Won a Giveaway' ORDER BY id DESC LIMIT 1", [P.ann.id]);
    assert.doesNotMatch(n.body, /Rewards/); assert.match(n.body, /works once \(type it at checkout\)/);
    const dm = sdCalls(/^\/channels\/7\d+\/messages$/, 'POST'); assert.equal(dm.length, 1); assert.doesNotMatch(dm[0].body.embeds[0].description, /Rewards/);
    const pub = sdCalls(new RegExp(`^/channels/${C.ch_giveaways}/messages`)); assert.ok(pub.length >= 3, 'the post, its Ended edit and the winners post');
    for (const x of pub) assert.doesNotMatch(JSON.stringify(x.body), /Rewards/, x.method + ' ' + x.path);
  } finally { if (keep) await dbm.q("UPDATE kv SET v=$1 WHERE k='settings.flags'", [JSON.stringify(keep.v)]); else await dbm.q("DELETE FROM kv WHERE k='settings.flags'"); }
});
test('create: a post another server already claimed (dup) is not treated as a failure', needDb, async () => {
  const keep = DC.D.claim; DC.D.claim = async (k) => (/^dc:gw:post:/.test(k) ? false : keep(k));
  try { const r = await G.create(ADMIN, { title: 'QA Dup', plan: 'classic', size: 50000, winners: 1, endsAt: inHours(3) }); assert.equal(r.status, 'scheduled'); assert.equal((await row(r.id)).status, 'scheduled', 'not cancelled'); }
  finally { DC.D.claim = keep; }
});

// ---------- back office ----------
async function adminServer() {
  const express = require('express'); const admin = require('../../server/admin');
  const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out || { ok: true }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
  const app = express(); app.use(express.json()); app.use((req, res, next) => { req.user = { id: req.get('x-role') === 'admin' ? ADMIN.id : SUPPORT.id, role: req.get('x-role') }; next(); }); app.use('/api/admin', admin.router(h));
  const srv = http.createServer(app); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); return srv;
}
test('back-office route: support can list (no codes); only admins create, cancel, draw and redraw; finance and risk get nothing', needDb, async () => {
  DC._reset(); const id = await start({ winners: 1 }); await enter(id, 'ann'); await G.drawNow(ADMIN, { id });
  const srv = await adminServer(); const base = `http://127.0.0.1:${srv.address().port}/api/admin/discord/x/giveaway`;
  const go = (role, method, path, body) => fetch(base + path, { method, headers: Object.assign({ 'x-role': role }, body ? { 'content-type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined }).then(async (r) => [r.status, await r.json()]);
  try {
    const [s1, l1] = await go('support', 'GET', '/list'); assert.equal(s1, 200); assert.equal(l1.canEdit, false);
    const mine = l1.giveaways.find((g) => g.id === id); assert.equal(mine.places.length, 1); assert.equal(mine.places[0].code, undefined, 'support never sees codes'); assert.equal(mine.places[0].tid, P.ann.tid);
    const [s2, l2] = await go('admin', 'GET', '/list'); assert.equal(s2, 200); assert.match(l2.giveaways.find((g) => g.id === id).places[0].code, /^GW-/);
    assert.deepEqual(Object.keys(l2.limits).sort(), ['codeDays', 'codes', 'live', 'maxCodes', 'maxLive', 'maxSize', 'maxWinners', 'month', 'reserved']);
    assert.ok(l2.prizes.every((p) => p.plan !== 'instant' && p.sizes.every((z) => z <= 50000)));
    for (const r of ['finance', 'risk']) assert.equal((await go(r, 'GET', '/list'))[0], 403);
    for (const a of ['create', 'cancel', 'draw', 'redraw']) for (const r of ['support', 'finance', 'risk']) assert.deepEqual(await go(r, 'POST', '/' + a, { id }), [403, { error: 'Your role cannot do this.' }], r + ' ' + a);
    assert.equal((await go('admin', 'GET', '/create'))[0], 405);
    const [s3, c3] = await go('admin', 'POST', '/create', { title: 'QA Route', plan: 'sprint', size: 25000, winners: 1, endsAt: inHours(5) }); assert.equal(s3, 200, JSON.stringify(c3));
    assert.deepEqual(await go('admin', 'POST', '/cancel', { id: c3.id, reason: 'test' }), [200, { ok: true, id: c3.id, post: 'edited' }]);
  } finally { srv.close(); }
});

// ---------- personal data ----------
test('forget: entries in giveaways not drawn yet go; drawn giveaways keep theirs (the record of the draw)', needDb, async () => {
  const live = await start(); const done = await start({ title: 'QA Done' });
  await enter(live, 'eve'); await enter(done, 'eve'); await G.drawNow(ADMIN, { id: done });
  await GW.forget(P.eve.id, P.eve.discord_id);
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_giveaway_entries WHERE user_id=$1 AND giveaway_id=$2', [P.eve.id, live])).n, 0);
  assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_giveaway_entries WHERE user_id=$1 AND giveaway_id=$2', [P.eve.id, done])).n, 1);
});
