#!/usr/bin/env node
// Tests for the Discord DM alerts plugin (server/dc_alerts.js, lane dc-alerts). Discord is a local stand-in HTTP server reached
// through DISCORD_API_BASE (http://127.0.0.1:<port>): nothing here reaches Discord.
//
//   node --test tools/qa/dc_alerts.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_alerts.test.js   also the SQL on the database
//
// Covers: the email-to-type mapping (every allowlisted email, nothing else), the DM (email name as a Title Case title, brand blue,
// the email's own values only, a dashboard link), the opt-out switches (respected, saved and audited), the once-per-account-per-day-per-email
// claim (per email), the 50007 back-off (7 days, then tried again, cleared by a DM that goes through), mock and test traders skipped, unlinked
// traders skipped, the KYC reminder (sent once, 3 days after eligibility, still unverified), forTrader, and forget.
// Database tests run only against a local database (localhost, named fs or fs_<lane>), never in production or on Railway. They add
// their own users and account (removed at the end, with their auto_sent rows).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

// ---------- the stand-in Discord ----------
// POST /users/@me/channels opens a DM channel; POST /channels/<id>/messages sends. ST.refuse: Discord ids that get 50007.
// ST.down: answer 503. Every request is recorded.
const ST = { calls: [], refuse: new Set(), down: false };
const stand = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
    let j = null; try { j = body ? JSON.parse(body) : null; } catch (e) { j = null; }
    ST.calls.push({ method: req.method, path: req.url, auth: req.headers.authorization, json: j });
    const out = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (ST.down) return out(503, { message: 'down' });
    if (req.method === 'POST' && req.url === '/users/@me/channels') return out(200, { id: 'dm' + j.recipient_id, type: 1 });
    const m = /^\/channels\/dm(\d+)\/messages$/.exec(req.url);
    if (req.method === 'POST' && m) { if (ST.refuse.has(m[1])) return out(403, { message: 'Cannot send messages to this user', code: 50007 }); return out(200, { id: '1', channel_id: 'dm' + m[1] }); }
    out(404, { message: 'Unknown', code: 0 });
  });
});
const dms = () => ST.calls.filter((c) => /^\/channels\/dm\d+\/messages$/.test(c.path));

const DC = require('../../server/discord');
const AL = require('../../server/dc_alerts');
const T = AL._t;
const I = require('../../server/integrations');
const core = require('../../server/core');
const hooks = require('../../server/hooks');
const mail = require('../../server/mail');
const dbm = require('../../server/db');
const seen = []; I.seen = async (...a) => { seen.push(a); };
const audits = []; const realAudit = core.audit; const stubAudit = async (...a) => { audits.push(a); }; core.audit = stubAudit;
// The bot token the REST client reads (a placeholder for the stand-in; no real token anywhere)
hooks.stored = async () => ({ botToken: 'stand-in-token', guildId: '111111111111111111' });
DC.D.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)));
// Email templates as shipped (no Emails board edits read from a database)
mail.cfg = async () => ({ tpl: {}, state: {}, rules: {}, brand: {} });
const realClaim = DC.D.claim; const realRelease = DC.D.release; const realSince = DC.since;
const useMem = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); return S; };
const NOW = new Date('2026-12-03T15:00:00Z');
T.A.now = () => NOW;

// A small stand-in for the users table in unit tests: the plugin's queries by their shape
function fakeUsers(rows) {
  const U = new Map(rows.map((r) => [r.id, Object.assign({ tid: 'T' + r.id, settings: {} }, r)]));
  const linked = (u) => u && u.discord_id && !u.left && u.role !== 'staff' && u.status !== 'banned' && !u.mock;
  return { U, db: {
    one: async (sql, p) => {
      if (/FROM users u WHERE u\.id=\$1 AND u\.discord_id IS NOT NULL/.test(sql)) { const u = U.get(p[0]); return linked(u) ? { id: u.id, tid: u.tid, discord_id: u.discord_id, settings: u.settings } : null; }
      if (/^SELECT settings FROM users WHERE id=\$1/.test(sql)) { const u = U.get(p[0]); return u ? { settings: u.settings } : null; }
      if (/^SELECT id, tid, discord_id, settings FROM users WHERE id=\$1/.test(sql)) { const u = U.get(p[0]); return u ? { id: u.id, tid: u.tid, discord_id: u.discord_id || null, settings: u.settings } : null; }
      return null;
    },
    q: async (sql, p) => {
      const u = U.get(p && p[0]); if (!u) return { rowCount: 0 };
      if (/jsonb_build_object\('dcDmBlocked'/.test(sql)) u.settings = Object.assign({}, u.settings, { dcDmBlocked: p[1] });
      else if (/settings - 'dcDmBlocked'/.test(sql) && !/dcAlerts/.test(sql)) { const s = Object.assign({}, u.settings); delete s.dcDmBlocked; u.settings = s; }
      else if (/'\{dcAlerts\}'/.test(sql)) { const a = Object.assign({}, u.settings.dcAlerts || {}); if (p[2]) delete a[p[1]]; else a[p[1]] = false; u.settings = Object.assign({}, u.settings, { dcAlerts: a }); }
      else if (/settings - 'dcAlerts' - 'dcDmBlocked'/.test(sql)) { const s = Object.assign({}, u.settings); delete s.dcAlerts; delete s.dcDmBlocked; u.settings = s; }
      return { rowCount: 1 };
    },
    all: async () => []
  } };
}
async function withDb(stubs, fn) { const keep = { one: dbm.one, q: dbm.q, all: dbm.all }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
const VARS = { ddwarn: { account: 'FS-50K-1001', left: '$420', floor: '$47,500', balance: '$47,920', dd_used: '$2,080', dd_limit: '$2,500', url: 'http://localhost:3000/app#account?acct=FS-50K-1001' } };

test.before(async () => { await new Promise((r) => stand.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + stand.address().port; });
test.beforeEach(() => { ST.calls.length = 0; ST.refuse.clear(); ST.down = false; audits.length = 0; T.A.now = () => NOW; });
test.after(async () => { delete process.env.DISCORD_API_BASE; stand.close(); try { await dbm.pool.end(); } catch (e) { /* no database */ } });

// ---------- mapping and message ----------
test('mapping: every allowlisted alert email has exactly one type, and nothing else does', () => {
  assert.deepEqual(Object.keys(T.TYPE_OF).sort(), [...DC.MAIL_KEYS].sort());
  assert.deepEqual(T.TYPES, { dd: ['ddwarn', 'dailywarn'], pass: ['passed'], breach: ['breach', 'fbreach'], payout: ['payok', 'paysent', 'payhold', 'paydeny'], kyc: ['kyc', 'kycmore'], followup: [] });
  assert.deepEqual(Object.keys(T.PARTS).sort(), [...DC.MAIL_KEYS].sort(), 'a DM shape for every email');
  const alerts = DC.plugins().get('alerts'); assert.ok(alerts && alerts.onMail && alerts.tick && alerts.forTrader && alerts.traderActions.set, 'the plugin loads with its hooks');
});
test('message: the email name as a Title Case title, brand blue, the email values only, the dashboard link', () => {
  const sample = mail.DEFS.SAMPLE;
  for (const key of DC.MAIL_KEYS) {
    const m = T.messageOf(key, Object.assign({}, sample, { payout: 'PO-1', url: 'http://localhost:3000/app#payouts' }), mail.tplOf({ tpl: {}, state: {} }, key));
    assert.ok(m, key); assert.equal(m.color, 0x7CC4FF, key);
    assert.match(m.title, /^[A-Z][^.]*$/, key + ' title'); assert.ok(m.title.split(' ').every((w) => /^([A-Z0-9$]|of|to|on|the|a|an|and|for|in|or|at|by)/.test(w)), key + ' Title Case: ' + m.title);
    assert.ok(m.description.includes('](http://localhost:3000/app#payouts)'), key + ' link'); assert.ok(!/\{\w+\}/.test(m.description), key + ' no unfilled value');
    assert.ok(m.description.length < 700, key + ' short');
  }
  const dd = T.messageOf('ddwarn', VARS.ddwarn, mail.tplOf({ tpl: {}, state: {} }, 'ddwarn'));
  assert.equal(dd.title, 'Close to Your Max Drawdown');
  assert.match(dd.description, /You are \$420 from your drawdown floor\.\nBalance \$47,920\. FS-50K-1001 closes if it falls below \$47,500, including open trades\./);
  assert.deepEqual(dd.fields, [{ name: 'Account', value: 'FS-50K-1001', inline: true }]);
  // A missing value drops its line: never a gap, never a made-up figure
  const part = T.messageOf('ddwarn', { account: 'FS-50K-1001', left: '$420' }, mail.tplOf({ tpl: {}, state: {} }, 'ddwarn'));
  assert.ok(part.description.startsWith('You are $420 from your drawdown floor.\n\n['), part.description);
  assert.equal(T.messageOf('ddwarn', {}, mail.tplOf({ tpl: {}, state: {} }, 'ddwarn')), null, 'nothing to say: no DM');
  // Staff text and values cannot format or link: Discord markdown is escaped
  const deny = T.messageOf('paydeny', { amount: '$10', returned: '$10', reason: '**[click](http://evil)**' }, mail.tplOf({ tpl: {}, state: {} }, 'paydeny'));
  assert.ok(deny.description.includes('\\*\\*\\[click\\](http://evil)\\*\\*'), deny.description);
  // A link that is not this site's falls back to the dashboard
  assert.ok(!T.linkOf({ url: 'https://evil.example/x' }).includes('evil'));
  // < is escaped too (no mention or timestamp tags), and a line starting with a heading, quote or list mark is escaped there
  assert.ok(T.md('<@123> <t:1:f>').startsWith('\\<@123\\> \\<t:1:f\\>'));
  assert.equal(T.lineSafe('# Big'), '\\# Big'); assert.equal(T.lineSafe('- item'), '\\- item'); assert.equal(T.lineSafe('1. one'), '1\\. one');
  assert.equal(T.lineSafe('$1,840.00 is on its way'), '$1,840.00 is on its way');
  const hd = T.messageOf('payok', { amount: '$5' }, Object.assign({}, mail.tplOf({ tpl: {}, state: {} }, 'payok'), { s: '# {amount} approved', p: '- sent today' }));
  assert.ok(hd.description.startsWith('\\# $5 approved.\n\\- sent today.'), hd.description);
  // {first_name} in an edited line is kept (onMail adds it, as the email does)
  const named = T.messageOf('payok', { amount: '$5', first_name: 'Jane' }, Object.assign({}, mail.tplOf({ tpl: {}, state: {} }, 'payok'), { p: '{first_name}, it goes out today' }));
  assert.match(named.description, /\nJane, it goes out today\./);
  // Edits saved on the Emails board are used (the template comes from mail.tplOf)
  const edited = T.messageOf('payok', { amount: '$5' }, Object.assign({}, mail.tplOf({ tpl: {}, state: {} }, 'payok'), { s: 'Good news: {amount} approved' }));
  assert.match(edited.description, /^Good news: \$5 approved\./);
});

// ---------- onMail ----------
test('onMail: a linked trader gets one DM per account, email and ET day', async () => {
  useMem(); const F = fakeUsers([{ id: 1, discord_id: '500000000000000001' }]);
  await withDb(F.db, async () => {
    assert.equal(await T.onMail('ddwarn', 1, VARS.ddwarn), 'sent');
    assert.equal(await T.onMail('ddwarn', 1, VARS.ddwarn), 'dup', 'same account, same day');
    assert.equal(await T.onMail('dailywarn', 1, { account: 'FS-50K-1001', lost: '$880', limit: '$1,100', left: '$220' }), 'sent', 'another email of the same type: its own claim');
    assert.equal(await T.onMail('dailywarn', 1, { account: 'FS-50K-1001', lost: '$880', limit: '$1,100', left: '$220' }), 'dup');
    assert.equal(await T.onMail('payok', 1, { amount: '$100', method: 'Rise' }), 'sent');
    assert.equal(await T.onMail('paysent', 1, { amount: '$100', method: 'Rise', ref: 'R1' }), 'sent', 'approved then sent on the same day: both go');
    assert.equal(await T.onMail('paysent', 1, { amount: '$100', method: 'Rise', ref: 'R1' }), 'dup', 'the same payout');
    assert.equal(await T.onMail('paysent', 1, { amount: '$200', method: 'Rise', ref: 'R2' }), 'sent', 'a second payout the same day: its own claim');
    assert.equal(await T.onMail('payok', 1, { amount: '$200', method: 'Rise' }), 'dup', 'payok names no payout: per trader per day');
    assert.equal(await T.onMail('payhold', 1, { payout: 'PO-9', amount: '$50', account: 'FS-50K-1001' }), 'sent');
    assert.equal(await T.onMail('ddwarn', 1, Object.assign({}, VARS.ddwarn, { account: 'FS-50K-1002' })), 'sent', 'another account');
    assert.equal(await T.onMail('passed', 1, { account: 'FS-50K-1001', size: '$50K' }), 'sent', 'another type');
    T.A.now = () => new Date(NOW.getTime() + 86400e3);
    assert.equal(await T.onMail('ddwarn', 1, VARS.ddwarn), 'sent', 'the next ET day');
  });
  await DC._idle();
  assert.equal(dms().length, 9);
  assert.ok(seen.some((a) => a[0] === 'discord' && a[1] === true), 'a DM that went through marks Discord healthy');
  const first = dms()[0]; assert.equal(first.auth, 'Bot stand-in-token'); assert.deepEqual(first.json.allowed_mentions, { parse: [] });
  assert.equal(first.json.embeds[0].title, 'Close to Your Max Drawdown');
  assert.ok(ST.calls.some((c) => c.path === '/users/@me/channels' && c.json.recipient_id === '500000000000000001'));
});
test('onMail: the claim key is per email, account (or trader) and ET day, and holds no Discord id', async () => {
  const S = useMem(); const F = fakeUsers([{ id: 7, discord_id: '500000000000000007' }]);
  await withDb(F.db, async () => { await T.onMail('ddwarn', 7, VARS.ddwarn); await T.onMail('paysent', 7, { amount: '$100', method: 'Rise', ref: 'R1' }); await T.onMail('payok', 7, { amount: '$100', method: 'Rise' }); await T.onMail('kyc', 7, { account: 'FS-X', url: '' }); });
  assert.deepEqual([...S].sort(), ['dc:al:ddwarn:FS-50K-1001:2026-12-03', 'dc:al:kyc:u7:2026-12-03', 'dc:al:payok:u7:2026-12-03', 'dc:al:paysent:pR1']);
  // 03:00 UTC on Dec 4 is still Dec 3 in New York
  T.A.now = () => new Date('2026-12-04T03:00:00Z'); assert.equal(T.dayKey('ddwarn', 'A'), 'dc:al:ddwarn:A:2026-12-03');
});
test('onMail: an alert switched off is not sent; the others still are', async () => {
  useMem(); const F = fakeUsers([{ id: 2, discord_id: '500000000000000002', settings: { dcAlerts: { dd: false, payout: false } } }]);
  await withDb(F.db, async () => {
    assert.equal(await T.onMail('ddwarn', 2, VARS.ddwarn), 'off');
    assert.equal(await T.onMail('dailywarn', 2, { account: 'FS-1', lost: '$1', limit: '$2', left: '$1' }), 'off');
    assert.equal(await T.onMail('paysent', 2, { amount: '$100', method: 'Rise', ref: 'R1' }), 'off');
    assert.equal(await T.onMail('breach', 2, { account: 'FS-1', size: '$50K', rule: 'Max Loss' }), 'sent');
  });
  await DC._idle(); assert.equal(dms().length, 1);
});
test('onMail: unlinked, banned, left the server, mock and test traders, and unknown emails get nothing', async () => {
  useMem(); const F = fakeUsers([{ id: 3 }, { id: 4, discord_id: '500000000000000004', status: 'banned' }, { id: 5, discord_id: '500000000000000005', left: true }, { id: 6, discord_id: '500000000000000006', mock: true }]);
  await withDb(F.db, async () => {
    for (const id of [3, 4, 5, 6, 99]) assert.equal(await T.onMail('passed', id, { account: 'FS-1', size: '$50K' }), 'skip', 'user ' + id);
    assert.equal(await T.onMail('welcome', 3, {}), 'skip');
  });
  await DC._idle(); assert.equal(ST.calls.length, 0);
  // The SQL itself: linked, real (REAL_USER: no mock flag, no .fundedsky.test address), traders only, not banned, still in the server
  const src = require('fs').readFileSync(require.resolve('../../server/dc_alerts'), 'utf8');
  assert.ok(src.includes('${DC.REAL_USER}') && /u\.discord_id IS NOT NULL AND u\.discord_left_at IS NULL AND u\.role='trader' AND u\.status <> 'banned'/.test(src));
});
test('onMail: 50007 backs the trader off for 7 days, then tries again; a DM that goes through clears it', async () => {
  useMem(); const F = fakeUsers([{ id: 8, discord_id: '500000000000000008' }]); ST.refuse.add('500000000000000008');
  await withDb(F.db, async () => {
    assert.equal(await T.onMail('passed', 8, { account: 'FS-1', size: '$50K' }), 'blocked');
    assert.equal(F.U.get(8).settings.dcDmBlocked, NOW.toISOString());
    assert.equal(audits.length, 1); assert.equal(audits[0][1], 'discord.alerts.blocked'); assert.equal(audits[0][2], 'T8'); assert.equal(audits[0][3].until, new Date(NOW.getTime() + 7 * 86400e3).toISOString());
    const before = ST.calls.length;
    T.A.now = () => new Date(NOW.getTime() + 6.9 * 86400e3);
    assert.equal(await T.onMail('ddwarn', 8, VARS.ddwarn), 'blocked', 'within 7 days: not even tried');
    assert.equal(ST.calls.length, before);
    const ft = await AL.forTrader({ id: 8, discord_id: '500000000000000008' }); assert.equal(ft.blocked, true); assert.equal(ft.until, new Date(NOW.getTime() + 7 * 86400e3).toISOString());
    ST.refuse.clear(); T.A.now = () => new Date(NOW.getTime() + 7.1 * 86400e3);
    assert.equal(await T.onMail('ddwarn', 8, VARS.ddwarn), 'sent', 'after 7 days: tried again');
    assert.equal(F.U.get(8).settings.dcDmBlocked, undefined, 'cleared');
    assert.equal((await AL.forTrader({ id: 8, discord_id: '500000000000000008' })).blocked, false);
  });
});
test('onMail: Discord down gives the claim back (a later alert that day can go); a refusal keeps it', async () => {
  const S = useMem(); const F = fakeUsers([{ id: 9, discord_id: '500000000000000009' }]); ST.down = true;
  const keepErr = console.error; console.error = () => {};
  try { await withDb(F.db, async () => { assert.equal(await T.onMail('passed', 9, { account: 'FS-1', size: '$50K' }), 'failed'); }); } finally { console.error = keepErr; }
  assert.equal(S.size, 0, 'claim given back'); assert.equal(F.U.get(9).settings.dcDmBlocked, undefined, 'not backed off');
  ST.down = false; await withDb(F.db, async () => { assert.equal(await T.onMail('passed', 9, { account: 'FS-1', size: '$50K' }), 'sent'); });
  ST.refuse.add('500000000000000009'); await withDb(F.db, async () => { assert.equal(await T.onMail('breach', 9, { account: 'FS-1', size: '$50K', rule: 'Max Loss' }), 'blocked'); });
  assert.ok(S.has('dc:al:breach:FS-1:2026-12-03'), 'a refusal keeps the claim');
});
test('deliver: a database error after a DM went through keeps the claim (no second DM)', async () => {
  const S = useMem(); const F = fakeUsers([{ id: 12, discord_id: '500000000000000012', settings: { dcDmBlocked: new Date(NOW.getTime() - 8 * 86400e3).toISOString() } }]);
  const q0 = F.db.q; F.db.q = async (sql, p) => { if (/settings - 'dcDmBlocked'/.test(sql)) throw new Error('database gone'); return q0(sql, p); };
  const keepErr = console.error; console.error = () => {};
  try { await withDb(F.db, async () => { assert.equal(await T.onMail('passed', 12, { account: 'FS-12', size: '$50K' }), 'sent'); assert.equal(await T.onMail('passed', 12, { account: 'FS-12', size: '$50K' }), 'dup'); }); } finally { console.error = keepErr; }
  assert.ok(S.has('dc:al:passed:FS-12:2026-12-03')); await DC._idle(); assert.equal(dms().length, 1);
});
test('core onMail hook: only allowlisted emails reach the plugin', async () => {
  let got = []; DC._reset(); DC._use('dc_zz', { onMail: async (k) => { got.push(k); } });
  await withDb({ one: async () => ({ x: 1 }), q: async () => ({}), all: async () => [] }, async () => {
    const keepCfg = I.cfg; I.cfg = async () => ({ botToken: 'stand-in-token', guildId: '111111111111111111' });
    try { DC.onMail('welcome', 1, {}); DC.onMail('order', 1, {}); await new Promise((r) => setTimeout(r, 30)); assert.deepEqual(got, []); } finally { I.cfg = keepCfg; }
  });
  DC._reset();
});

// ---------- Settings ----------
test('switches: forTrader shows every type on by default, linked traders only; set saves only opt-outs and audits a change', async () => {
  const F = fakeUsers([{ id: 10, discord_id: '500000000000000010' }, { id: 11 }]);
  await withDb(F.db, async () => {
    assert.equal(await AL.forTrader({ id: 11 }), null, 'not linked: nothing');
    assert.deepEqual(await AL.forTrader({ id: 10, discord_id: '500000000000000010' }), { types: { dd: true, pass: true, breach: true, payout: true, kyc: true, paywin: true, idle: true, evalend: true }, blocked: false, until: null });
    assert.deepEqual(await AL.forTrader({ id: 10, discord_id: '500000000000000010' }), { types: { dd: true, pass: true, breach: true, payout: true, kyc: true, followup: true }, blocked: false, until: null });
    const set = AL.traderActions.set.run;
    assert.deepEqual(await set({ id: 10 }, { type: 'dd', on: false }), { ok: true, type: 'dd', on: false });
    assert.deepEqual(F.U.get(10).settings.dcAlerts, { dd: false });
    assert.equal(audits.length, 1); assert.deepEqual(audits[0].slice(0, 4), [10, 'discord.alerts', 'T10', { type: 'dd', from: true, to: false }]);
    await set({ id: 10 }, { type: 'dd', on: false }); assert.equal(audits.length, 1, 'no change, no audit');
    assert.equal((await AL.forTrader({ id: 10, discord_id: '500000000000000010' })).types.dd, false);
    await set({ id: 10 }, { type: 'dd', on: true }); assert.deepEqual(F.U.get(10).settings.dcAlerts, {}, 'on removes the opt-out');
    await assert.rejects(set({ id: 10 }, { type: 'nope', on: true }), /Choose one of the Discord alerts/);
    await assert.rejects(set({ id: 10 }, { type: 'dd', on: 'false' }), /Choose on or off/);
    await assert.rejects(set({ id: 11 }, { type: 'dd', on: false }), /Link your Discord account first/);
    // Personal data deleted: the switches and the back-off go
    F.U.get(10).settings = { dcAlerts: { kyc: false }, dcDmBlocked: NOW.toISOString(), other: 1 }; await AL.forget(10, '500000000000000010');
    assert.deepEqual(F.U.get(10).settings, { other: 1 });
  });
  const a = DC.action('trader', 'alerts', 'set'); assert.equal(a.method, 'POST'); assert.equal(a.readOnly, false);
});

// ---------- the KYC reminder ----------
test('KYC reminder (unit): sent once per trader, also takes that day\'s KYC claim, respects the switch and the back-off', async () => {
  const S = useMem(); DC.since = async () => new Date(0);
  const rows = [{ id: 20, tid: 'T20', discord_id: '500000000000000020', settings: {} }, { id: 21, tid: 'T21', discord_id: '500000000000000021', settings: { dcAlerts: { kyc: false } } }, { id: 22, tid: 'T22', discord_id: '500000000000000022', settings: { dcDmBlocked: NOW.toISOString() } }];
  try {
    await withDb({ one: async () => null, q: async () => ({}), all: async (sql) => (sql === T.KYC_DUE ? rows : []) }, async () => {
      assert.equal(await AL.tick(), 1); assert.equal(await AL.tick(), 0, 'only once');
    });
  } finally { DC.since = realSince; }
  assert.ok(S.has('dc:al:kycrem:20') && S.has('dc:al:kyc:u20:2026-12-03'));
  await DC._idle(); assert.equal(dms().length, 1);
  const e = dms()[0].json.embeds[0]; assert.equal(e.title, 'Reminder: Verify Your Identity'); assert.match(e.description, /Verify your identity to get paid\./); assert.match(e.url, /\/settings\?tab=identity$/);
  // A KYC DM already went out today (kycmore): the reminder waits for tomorrow, without spending its once-only claim
  const S2 = useMem(); S2.add('dc:al:kyc:u20:2026-12-03'); ST.calls.length = 0; DC.since = async () => new Date(0);
  try { await withDb({ one: async () => null, q: async () => ({}), all: async () => [rows[0]] }, async () => { assert.equal(await AL.tick(), 0); }); } finally { DC.since = realSince; }
  assert.ok(!S2.has('dc:al:kycrem:20'), 'once-only claim given back'); assert.equal(dms().length, 0);
});

// ---------- database ----------
const dbTest = DB_OK ? test : test.skip;
dbTest('database: the real queries pick linked, real, unverified traders only, and the reminder goes once', async () => {
  // The real audit log here, so its rows are checked and then removed
  DC.D.claim = realClaim; DC.D.release = realRelease; DC.since = async () => new Date('2026-01-01T00:00:00Z'); core.audit = realAudit;
  const tag = 'dcal' + Date.now().toString(36); const ids = [];
  const mk = async (n, o) => { const r = await dbm.one(`INSERT INTO users(tid, email, pass_hash, first, role, kyc_status, status, settings, discord_id) VALUES($1, $2, 'x', 'Test', 'trader', $3, $4, $5, $6) RETURNING id`, [`${tag}-${n}`, o.email || `${tag}-${n}@example.invalid`, o.kyc || 'none', o.status || 'active', JSON.stringify(o.settings || {}), o.discord || null]); ids.push(r.id); return r.id; };
  const acct = async (uid, n) => { const id = `FS-${tag}-${n}`.toUpperCase(); await dbm.q("INSERT INTO accounts(id, user_id, plan, size, kind, phase, start_bal, balance, peak_eod, floor) VALUES($1, $2, 'essential', 50000, 'funded', 'active', 50000, 51000, 51000, 47500)", [id, uid]); await dbm.q("INSERT INTO auto_sent(key, at) VALUES($1, $2)", ['eligible:' + id, new Date(NOW.getTime() - 4 * 86400e3)]); return id; };
  const real = await mk('real', { discord: '59' + String(Date.now()) + '123' });
  const mock = await mk('mock', { discord: '58' + String(Date.now()) + '123', settings: { mock: true } });
  const testU = await mk('test', { discord: '57' + String(Date.now()) + '123', email: `${tag}@x.fundedsky.test` });
  const unl = await mk('unlinked', {});
  const verified = await mk('verified', { discord: '56' + String(Date.now()) + '123', kyc: 'verified' });
  const optedOut = await mk('optout', { discord: '55' + String(Date.now()) + '123', settings: { dcAlerts: { kyc: false } } });
  const backedOff = await mk('backoff', { discord: '54' + String(Date.now()) + '123', settings: { dcDmBlocked: new Date(NOW.getTime() - 86400e3).toISOString() } });
  const backedOld = await mk('backold', { discord: '53' + String(Date.now()) + '123', settings: { dcDmBlocked: new Date(NOW.getTime() - 8 * 86400e3).toISOString() } });
  const accts = []; for (const [u, n] of [[real, 1], [mock, 2], [testU, 3], [unl, 4], [verified, 5], [optedOut, 6], [backedOff, 7], [backedOld, 8]]) accts.push(await acct(u, n));
  try {
    for (const u of [mock, testU, unl]) assert.equal(await T.onMail('passed', u, { account: 'FS-1', size: '$50K' }), 'skip', 'user ' + u);
    assert.equal(await T.onMail('passed', real, { account: accts[0], size: '$50K' }), 'sent');
    const due = (await dbm.all(T.KYC_DUE, [NOW.toISOString(), (await DC.since()).toISOString()])).map((r) => r.id).filter((id) => ids.includes(id));
    assert.deepEqual(due.sort(), [real, backedOld].sort(), 'linked, real, unverified, not switched off, not backed off (a back-off over 7 days old has ended)');
    await dbm.q("UPDATE users SET discord_id=NULL WHERE id=$1", [backedOld]);
    // 2 days after eligibility: not yet
    assert.equal((await dbm.all(T.KYC_DUE, [new Date(NOW.getTime() - 2 * 86400e3).toISOString(), '2026-01-01T00:00:00Z'])).filter((r) => ids.includes(r.id)).length, 0);
    // The run sends to every due trader in the database; count only ours (the KYC step only: tick also runs the phase 3 steps, tested in dc_dms.test.js)
    const realDc = (await dbm.one('SELECT discord_id FROM users WHERE id=$1', [real])).discord_id;
    ST.calls.length = 0; await T.kycTick(); await T.kycTick(); await DC._idle();
    assert.equal(dms().filter((c) => c.path === `/channels/dm${realDc}/messages`).length, 1, 'one reminder, once');
    assert.ok(await dbm.one('SELECT 1 FROM auto_sent WHERE key=$1', ['dc:al:kycrem:' + real]));
    // The switch through the real SQL
    await AL.traderActions.set.run({ id: real }, { type: 'pass', on: false });
    assert.deepEqual((await dbm.one('SELECT settings FROM users WHERE id=$1', [real])).settings.dcAlerts, { pass: false });
    assert.equal((await AL.forTrader({ id: real, discord_id: '1' })).types.pass, false);
    ST.refuse.add(realDc);
    assert.equal(await T.onMail('breach', real, { account: accts[0], size: '$50K', rule: 'Max Loss' }), 'blocked');
    assert.ok((await dbm.one('SELECT settings FROM users WHERE id=$1', [real])).settings.dcDmBlocked);
    await AL.onLink(real); assert.equal((await dbm.one('SELECT settings FROM users WHERE id=$1', [real])).settings.dcDmBlocked, undefined, 're-link tries again');
    await AL.forget(real); assert.equal((await dbm.one('SELECT settings FROM users WHERE id=$1', [real])).settings.dcAlerts, undefined);
    assert.deepEqual((await dbm.all('SELECT action FROM audit WHERE target=$1 ORDER BY id', [`${tag}-real`])).map((r) => r.action), ['discord.alerts', 'discord.alerts.blocked'], 'switch and back-off audited');
  } finally {
    await dbm.q("DELETE FROM auto_sent WHERE key = ANY($1) OR key LIKE ANY($2)", [accts.map((a) => 'eligible:' + a), ids.map((i) => 'dc:al:kycrem:' + i).concat(ids.map((i) => 'dc:al:%:u' + i + ':%'), accts.map((a) => 'dc:al:%:' + a + ':%'))]);
    await dbm.q('DELETE FROM audit WHERE target LIKE $1', [tag + '-%']);
    await dbm.q('DELETE FROM accounts WHERE id = ANY($1)', [accts]); await dbm.q('DELETE FROM users WHERE id = ANY($1)', [ids]);
    DC.since = realSince; core.audit = stubAudit;
  }
  assert.equal((await dbm.one('SELECT count(*)::int n FROM audit WHERE target LIKE $1', [tag + '-%'])).n, 0, 'audit rows removed');
  assert.equal((await dbm.one('SELECT count(*)::int n FROM users WHERE tid LIKE $1', [tag + '-%'])).n, 0, 'users removed');
});
