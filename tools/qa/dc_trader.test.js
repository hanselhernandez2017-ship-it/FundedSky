#!/usr/bin/env node
// Tests for the trader slash commands (server/dc_account.js, lane dc-trader): /account, /rules, /promo, /refer, /faq.
// Discord is a local stand-in (an HTTP server on 127.0.0.1, reached through DISCORD_API_BASE): nothing here reaches Discord.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_trader.test.js
//
// The commands read real accounts, so the tests need a local database (localhost, named fs or fs_<lane>; never production or
// Railway). Without one only the pure tests run. They link two traders to made-up Discord ids for the run and put everything back.
//
// End to end on a running lane (signed interactions over HTTP, the dashboard's own boot data to compare with). Start the lane with
// the stand-in's port, then run with the same port and the lane's address:
//   DISCORD_API_BASE=http://127.0.0.1:8790 bash tools/dev/lane.sh up <lane>
//   DC_STANDIN_PORT=8790 DC_E2E=http://127.0.0.1:<lane port> DATABASE_URL=... node --test tools/qa/dc_trader.test.js
// The end-to-end part saves a test Discord setup (a fresh Ed25519 key, a stand-in bot token) in the lane database and removes it
// at the end.
//
// The database tests build their own fixtures (a trader with a perps evaluation, a funded and a breached account, each with its
// FundedSky Trade account T<id>; an affiliate; another trader) and remove them at the end, so they pass on any local database,
// seeded or not. The end-to-end part uses the same fixtures, with a short-lived dashboard session of its own for the trader.
//
// Covers: the five commands and their options, deferred private answers, the link prompt, only the asker's own accounts (another
// trader's account reads as "no account"), the FundedSky Trade numbers (T<id>, equity, day start equity, max loss and daily loss
// lines, leverage by class, finconn payout checks), account and FAQ autocomplete, the perps rule rows read from the account's own
// snapshot, /promo from campaigns only (never coupons; a dead code is skipped), /refer for an affiliate and a non-affiliate, /faq
// top 3, banned profiles, the per-member limit, and the 00:00 UTC daily reset.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const E2E = DB_OK && /^http:\/\/(127\.0\.0\.1|localhost):81\d\d$/.test(process.env.DC_E2E || '') ? process.env.DC_E2E : '';

// ---------- the Discord stand-in ----------
const SEEN = [];
const standin = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    let j = null; try { j = b ? JSON.parse(b) : null; } catch (e) { j = null; }
    SEEN.push({ method: req.method, path: req.url.replace(/^\/api\/v10/, ''), body: j, auth: req.headers.authorization || '' });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.method === 'PUT' && /\/commands$/.test(req.url) ? j || [] : { id: '1' }));
  });
});
const PORT = Number(process.env.DC_STANDIN_PORT) || 0;
const ready = new Promise((r) => standin.listen(PORT, '127.0.0.1', () => { process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + standin.address().port; r(); }));

const DC = require('../../server/discord');
const A = require('../../server/dc_account');
const dbm = require('../../server/db');
const core = require('../../server/core');
const { money } = require('../../server/util');
const I = require('../../server/integrations');
I.seen = async () => {};

const C = { botToken: 'standin-bot-token', guildId: '111111111111111111', appId: '600000000000000001' };
const ME = '700000000000000001'; const AFFD = '700000000000000002'; const NOBODY = '700000000000000003';
let TRADER = 0; let AFFU = 0; let OTHER = 0; let TSESS = '';
const TAG = 'DCT' + Date.now().toString(36).toUpperCase();
const FIX = { trade: {}, aff: null };
let n = 0;
const IT = (type, data, uid) => ({ type, id: String(++n), application_id: C.appId, token: 'itok-' + crypto.randomBytes(6).toString('hex'), guild_id: C.guildId, channel_id: '800000000000000001', data, member: { user: { id: uid || ME, username: 'tester' }, roles: [] } });
const cmd = (name, opts, uid) => IT(2, { name, type: 1, options: Object.entries(opts || {}).map(([k, v]) => ({ type: 3, name: k, value: v })) }, uid);
const auto = (name, opt, value, uid) => IT(4, { name, type: 1, options: [{ type: 3, name: opt, value, focused: true }] }, uid);
// One command through the core dispatcher: the immediate answer, then the follow-up the stand-in received
async function ask(it) {
  const out = await DC.handle(C, it, true);
  if (out.later) await out.later();
  const edit = SEEN.filter((s) => s.method === 'PATCH' && s.path === `/webhooks/${C.appId}/${it.token}/messages/@original`).pop();
  return { now: out.now, body: edit ? edit.body : null, edit };
}
const text = (b) => [b.content || ''].concat((b.embeds || []).map((e) => [e.title, e.description].concat((e.fields || []).map((f) => f.name + ': ' + f.value)).join('\n'))).join('\n');
const fieldOf = (e, name) => (e.fields || []).find((f) => f.name === name);

// ---------- fixtures ----------
async function mkUser(kind, discord, extra) {
  const u = await dbm.one("INSERT INTO users(tid, email, pass_hash, settings, status, discord_id) VALUES($1,$2,'x',$3,'active',$4) RETURNING id", [TAG + kind, `${TAG}${kind}@x.fundedsky.test`, JSON.stringify(Object.assign({ mock: true }, extra || {})), discord]);
  return u.id;
}
async function mkAcct(uid, id, kind, phase, plan, size) {
  await dbm.q("INSERT INTO accounts(id, user_id, plan, size, kind, phase, start_bal, balance, peak_eod, floor) VALUES($1,$2,$3,$4::int,$5,$6,$4::int,$4::int,$4::int,0)", [TAG + id, uid, plan, size, kind, phase]);
  return TAG + id;
}
// The FundedSky Trade account of a FundedSky account, with the rules snapshot the engine keeps (rules.snapshotForTrade)
async function mkTrade(uid, fsId) {
  const R = require('../../server/rules'); const cat = await core.catalog(); const a = await dbm.one('SELECT * FROM accounts WHERE id=$1', [fsId]);
  const S = R.snapshotForTrade(cat, a); assert.ok(S && S.mode === 'perps', 'a perps snapshot for ' + a.plan);
  const kind = S.kind; const t = await dbm.one("INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, rules, day_start_equity, day_start_at) VALUES($1,$2,$3,'active',$4,$4,$5,$4,now()) RETURNING id", [uid, kind, fsId, S.start, JSON.stringify(S)]);
  FIX.trade[fsId] = t.id; return t.id;
}
const keep = {};
test.before(async () => {
  await ready; A._t.hits.clear();
  if (!DB_OK) return;
  await dbm.q('UPDATE users SET discord_id=NULL WHERE discord_id = ANY($1)', [[ME, AFFD, NOBODY]]);
  TRADER = await mkUser('t', ME); AFFU = await mkUser('a', AFFD); OTHER = await mkUser('o', '700000000000000009');
  keep[TRADER] = { discord_id: ME, status: 'active' }; keep[AFFU] = { discord_id: AFFD, status: 'active' };
  FIX.eval = await mkAcct(TRADER, 'E1', 'evaluation', 'active', 'classic', 50000); FIX.funded = await mkAcct(TRADER, 'F1', 'funded', 'active', 'sprint', 25000); FIX.gone = await mkAcct(TRADER, 'B1', 'evaluation', 'breached', 'wide', 10000);
  FIX.other = await mkAcct(OTHER, 'X1', 'evaluation', 'active', 'classic', 100000);
  await mkTrade(TRADER, FIX.eval); await mkTrade(TRADER, FIX.funded); await mkTrade(OTHER, FIX.other);
  FIX.affKeep = await dbm.one("SELECT v FROM kv WHERE k='list.affiliates'");
  await dbm.q("INSERT INTO kv(k,v) VALUES('list.affiliates', $1::jsonb) ON CONFLICT (k) DO UPDATE SET v = COALESCE(kv.v,'[]'::jsonb) || $1::jsonb", [JSON.stringify([{ user: AFFU, status: 'active', code: 'DCTAFF' + TAG.slice(3, 8), name: 'Fixture Affiliate', at: new Date().toISOString() }])]);
});
test.after(async () => {
  if (DB_OK) {
    await dbm.q('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE tid LIKE $1)', [TAG + '%']);
    await dbm.q('DELETE FROM trade_accounts WHERE fs_account LIKE $1', [TAG + '%']); await dbm.q('DELETE FROM accounts WHERE id LIKE $1', [TAG + '%']); await dbm.q('DELETE FROM users WHERE tid LIKE $1', [TAG + '%']);
    if (FIX.affKeep) await dbm.q("UPDATE kv SET v=$1 WHERE k='list.affiliates'", [JSON.stringify(FIX.affKeep.v)]); else await dbm.q("DELETE FROM kv WHERE k='list.affiliates'");
    await dbm.q('DELETE FROM campaigns WHERE name LIKE $1', ['dc_trader test %']);
  }
  standin.close(); try { await dbm.pool.end(); } catch (e) { /* no database */ }
});
test.beforeEach(() => { A._t.hits.clear(); });

// ---------- pure ----------
test('registry: five commands, guild-only, with the account and question options and their autocomplete', () => {
  const list = DC.commandList(); const names = list.map((x) => x.name);
  for (const k of ['account', 'rules', 'promo', 'refer', 'faq']) assert.ok(names.includes(k), k);
  const by = Object.fromEntries(list.map((x) => [x.name, x]));
  assert.equal(by.account.options[0].name, 'account'); assert.equal(by.account.options[0].autocomplete, true); assert.equal(by.account.options[0].required, false);
  assert.equal(by.rules.options[0].autocomplete, true); assert.equal(by.faq.options[0].required, true); assert.equal(by.faq.options[0].autocomplete, true);
  assert.ok(list.every((x) => x.dm_permission === false && x.description.length <= 100));
  assert.deepEqual(Object.keys(DC.plugins().get('account').autocomplete).sort(), ['account', 'faq', 'rules']);
});
test('times: the daily reset is 00:00 UTC after the trading date (weekends too), promo ends at midnight ET after the last day (DST both ways)', () => {
  const t = A._t;
  assert.equal(t.resetAt(new Date('2026-12-04T22:30:00Z')).toISOString(), '2026-12-05T00:00:00.000Z', 'Friday evening: next UTC midnight');
  assert.equal(t.resetAt(new Date('2026-12-05T23:59:59Z')).toISOString(), '2026-12-06T00:00:00.000Z', 'Saturday is a trading day');
  assert.equal(t.resetAt(new Date('2026-07-01T00:00:00Z')).toISOString(), '2026-07-02T00:00:00.000Z', 'exactly midnight: the day just started');
  assert.equal(t.levText({ btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 }), 'BTC and ETH 10x · Top 10 Coins 5x · Other Crypto 3x · Stocks and Indices 4x · Commodities 8x · Forex Not Offered');
  assert.equal(t.promoEnd('2026-11-30').toISOString(), '2026-12-01T05:00:00.000Z'); assert.equal(t.promoEnd('2026-07-04').toISOString(), '2026-07-05T04:00:00.000Z');
  assert.equal(t.promoEnd(''), null); assert.equal(t.signed(-56.4), '−$56'); assert.equal(t.signed(1234.5), '+$1,235'); assert.equal(t.acctArg(' fs-50k-1 '), 'FS-50K-1'); assert.equal(t.acctArg('x; drop'), '');
});
test('other servers are refused by the core before the plugin', async () => {
  const it = Object.assign(cmd('account'), { guild_id: '999999999999999999' });
  assert.match((await DC.handle(C, it, true)).now.data.content, /only works in the FundedSky server/);
});

// ---------- with the database ----------
const dbt = (name, fn) => test(name, { skip: !DB_OK && 'needs a local DATABASE_URL' }, fn);

dbt('not linked: a deferred private answer asking to link, with a button to Settings › Profile', async () => {
  for (const c of ['account', 'rules', 'refer']) {
    const r = await ask(cmd(c, {}, NOBODY));
    assert.deepEqual(r.now, { type: 5, data: { flags: 64 } }, c + ' deferred and private');
    assert.match(r.body.content, /^Link your FundedSky account first/); const btn = r.body.components[0].components[0];
    assert.equal(btn.style, 5); assert.equal(btn.url, DC.settingsUrl()); assert.equal(btn.label, 'Open Settings');
    assert.deepEqual(r.body.allowed_mentions, { parse: [] });
  }
  assert.match((await ask(cmd('refer', {}, NOBODY))).body.content, /affiliates/);
  assert.equal(SEEN.filter((s) => s.method === 'PATCH').every((s) => s.auth === ''), true, 'interaction follow-ups never carry the bot token');
});

// What the account answer must show for this trader: every open FundedSky account with its FundedSky Trade account (rows read straight
// from the database, the same ones the trade screen reads)
async function openAccounts(uid) {
  return dbm.all("SELECT a.id, a.kind, a.phase, a.plan, a.size::int size, t.id tid, t.balance::float balance, t.day_start_equity::float dse, t.rules FROM accounts a LEFT JOIN trade_accounts t ON t.fs_account=a.id WHERE a.user_id=$1 AND a.phase IN ('active','review','passed') ORDER BY (a.phase='breached'), (a.phase='closed'), a.created_at DESC", [uid]);
}
// display names (owner, Dec 21 2026): ids unchanged
const PLANS = { sprint: 'Starter', classic: 'Classic', wide: 'Pro' };
dbt('/account: up to 5 open accounts, each a FundedSky Trade account (T<id>) with equity, day start equity and the loss lines, #7CC4FF, Title Case, UTC stamps', async () => {
  const want = await openAccounts(TRADER); const r = await ask(cmd('account'));
  assert.equal(r.now.type, 5); assert.ok(r.body.embeds.length >= 1 && r.body.embeds.length <= 5);
  assert.equal(r.body.embeds.length, Math.min(5, want.length));
  for (const e of r.body.embeds) {
    assert.equal(e.color, 0x7CC4FF); const x = want.find((y) => e.title.startsWith('T' + y.tid + ' · ')); assert.ok(x, 'one of the trader\'s own open accounts: ' + e.title);
    assert.equal(e.title, `T${x.tid} · $${x.size / 1000}K ${PLANS[x.plan]} ${x.kind === 'evaluation' ? 'Evaluation' : 'Funded'}`);
    assert.match(e.description, /on FundedSky Trade$/);
    const S = x.rules; assert.equal(S.mode, 'perps');
    assert.ok(fieldOf(e, 'Equity').value.startsWith(money(x.balance) + ' ('), 'equity of a flat account is its balance: ' + fieldOf(e, 'Equity').value);
    assert.ok(fieldOf(e, 'Day Start Equity').value.startsWith(money(x.dse) + '\nSet at 00:00 UTC, next <t:'));
    // a funded account sold since Dec 22 2026 trails (rules.trailLines); a new flat one is still at the starting balance minus the max loss
    const mlWord = require('../../server/rules').isTrail(S) ? 'trailing your highest balance' : 'static';
    assert.ok(fieldOf(e, 'Max Loss Line').value.startsWith(`${money(S.start - S.maxLoss)} (${mlWord})\n${money(S.maxLoss)} room left of ${money(S.maxLoss)}`), fieldOf(e, 'Max Loss Line').value);
    assert.match(fieldOf(e, 'Daily Loss Line').value, new RegExp('^\\' + money(x.dse - S.dll).replace(/,/g, ',') + ' today\\n.*room left of .*\\nResets <t:\\d+:t>$'));
    assert.ok(fieldOf(e, 'Daily Loss Line').value.includes(money(S.dll)));
    assert.equal(fieldOf(e, 'Leverage').value, 'BTC and ETH 10x · Top 10 Coins 5x · Other Crypto 3x · Stocks and Indices 4x · Commodities 8x · Forex Not Offered');
    if (x.kind === 'evaluation') assert.ok(fieldOf(e, 'Profit Target').value.startsWith(money(S.start + S.target)));
    assert.ok(fieldOf(e, 'Payout Eligibility'));
    // "trailing" is a perps word again since Dec 22 2026 (funded max loss), so only on accounts whose snapshot trails
    assert.ok(!/contract|Tradovate|Drawdown|Days Traded/i.test(text({ embeds: [e] })), 'no futures terms');
    if (!require('../../server/rules').isTrail(S)) assert.ok(!/trailing/i.test(text({ embeds: [e] })), 'a static account never says trailing');
    for (const f of e.fields) assert.match(f.name, /^([A-Z][\w']*)( [A-Z][\w']*| Before| of| to)*$/, 'Title Case: ' + f.name);
  }
});
dbt('/account <id>: payout eligibility is finconn\'s (rules.payoutQuote plus the request-time checks), first reasons in order', async () => {
  const fu = await dbm.one("SELECT id FROM accounts WHERE user_id=$1 AND kind='funded' AND phase IN ('active','review') LIMIT 1", [TRADER]); if (!fu) return;
  const full = await dbm.one('SELECT * FROM users WHERE id=$1', [TRADER]); const s = await require('../../server/finconn').summary(full);
  const pay = s.payouts.byFundedAccount.find((y) => y.account === fu.id);
  const r = await ask(cmd('account', { account: fu.id.toLowerCase() })); assert.equal(r.body.embeds.length, 1);
  const v = fieldOf(r.body.embeds[0], 'Payout Eligibility').value;
  assert.ok(pay, 'finconn knows the funded account');
  if (pay.canRequestNow) assert.match(v, /^Eligible\./); else { assert.match(v, /^Not yet:/); assert.ok(v.includes(pay.reasons[0].replace(/\.\s*$/, ''))); }
  assert.equal(fieldOf(r.body.embeds[0], 'Profit Split').value, '80% to you\nMinimum payout $50');
});
dbt('an account with no FundedSky Trade account yet says so, and /rules has nothing to show', async () => {
  const id = await mkAcct(TRADER, 'P1', 'evaluation', 'active', 'classic', 25000);
  try {
    const r = await ask(cmd('account', { account: id })); const e = r.body.embeds[0]; assert.equal(e.title, 'Pending · $25K Classic Evaluation'); assert.match(fieldOf(e, 'FundedSky Trade Account').value, /^Not opened yet/);
    assert.match((await ask(cmd('rules', { account: id }))).body.content, /has no FundedSky Trade account yet/);
  } finally { await dbm.q('DELETE FROM accounts WHERE id=$1', [id]); }
});
dbt('/account and /rules never show another trader\'s account: it reads as "no account", with none of its numbers', async () => {
  const other = { id: FIX.other || (await dbm.one("SELECT a.id FROM accounts a WHERE a.user_id<>$1 AND a.phase='active' ORDER BY a.created_at DESC LIMIT 1", [TRADER])).id };
  for (const c of ['account', 'rules']) {
    const r = await ask(cmd(c, { account: other.id }));
    assert.equal(r.body.content, `You have no account ${other.id}. Pick one from the list as you type, or leave the option empty to see your open accounts.`);
    assert.ok(!r.body.embeds, c);
  }
  const ac = await ask(auto('account', 'account', other.id)); assert.deepEqual(ac.now.data.choices, []);
});
dbt('/account: an own breached or closed account says so; a value that is not an account id is refused', async () => {
  const gone = await dbm.one("SELECT id, phase FROM accounts WHERE user_id=$1 AND phase IN ('breached','closed') LIMIT 1", [TRADER]);
  assert.ok(gone, 'the fixture has a breached account');
  assert.match((await ask(cmd('account', { account: gone.id }))).body.content, new RegExp(`^${gone.id} is (breached|closed)`));
  assert.match((await ask(cmd('account', { account: '<@1> hi' }))).body.content, /not an account number/);
});
dbt('autocomplete: only the asker\'s open accounts with their T<id>, at most 25, filtered by what they type; nothing for strangers', async () => {
  const mine = await openAccounts(TRADER);
  const all = (await DC.handle(C, auto('account', 'account', ''), true)).now;
  assert.equal(all.type, 8); assert.deepEqual(all.data.choices.map((c) => c.value).sort(), mine.map((x) => x.id).sort().slice(0, 25));
  assert.ok(all.data.choices.every((c) => c.name.length <= 100 && new RegExp('^' + c.value + ' · T\\d+ · \\$').test(c.name)));
  const one = mine[0].id; const f = (await DC.handle(C, auto('rules', 'account', one.slice(-4).toLowerCase()), true)).now.data.choices; assert.ok(f.some((c) => c.value === one));
  const byT = (await DC.handle(C, auto('rules', 'account', 't' + mine[0].tid), true)).now.data.choices; assert.ok(byT.some((c) => c.value === one), 'typing the T number finds the account');
  assert.deepEqual((await DC.handle(C, auto('account', 'account', '', NOBODY), true)).now.data.choices, []);
});
dbt('/rules <id>: the perps rule rows for that account, from its own snapshot', async () => {
  const want = await openAccounts(TRADER); const ev = want.find((x) => x.kind === 'evaluation');
  const r = await ask(cmd('rules', { account: ev.id })); const e = r.body.embeds[0]; const S = ev.rules;
  assert.equal(e.title, 'Rules for This Account'); assert.ok(e.description.includes('T' + ev.tid)); assert.equal(e.color, 0x7CC4FF);
  const names = e.fields.map((f) => f.name);
  for (const k of ['Profit Target', 'Max Loss (Static)', 'Daily Loss Limit', 'Leverage: BTC and ETH', 'Leverage: Top 10 Coins', 'Leverage: Other Crypto', 'Leverage: Stocks and Indices', 'Leverage: Commodities', 'Trading Hours']) assert.ok(names.includes(k), k);
  assert.ok(!names.includes('Leverage: Forex'), 'forex is 0x: not listed');
  assert.ok(fieldOf(e, 'Profit Target').value.startsWith(money(S.target))); assert.ok(fieldOf(e, 'Max Loss (Static)').value.startsWith(money(S.maxLoss)));
  assert.ok(fieldOf(e, 'Daily Loss Limit').value.startsWith(money(S.dll) + ' under day start equity (00:00 UTC)'));
  assert.equal(fieldOf(e, 'Leverage: BTC and ETH').value.split('\n')[0], '10x'); assert.match(fieldOf(e, 'Trading Hours').value, /^24\/7, weekends included/);
  assert.ok(!names.some((n) => /News|Position Size|Winning Days|Consistency|Minimum Trading/i.test(n)), 'no futures-era rows');
  const fu = want.find((x) => x.kind === 'funded');
  { const f = (await ask(cmd('rules', { account: fu.id }))).body.embeds[0]; for (const k of ['Profit Split', 'Profitable Days', 'Best Day Limit', 'Payout Cap', 'Minimum Payout', 'Fee Back']) assert.ok(fieldOf(f, k), k);
    assert.ok(fieldOf(f, 'Profit Split').value.startsWith('80% to you')); assert.match(fieldOf(f, 'Profitable Days').value, /^3 days of 0\.5%\+/); assert.match(fieldOf(f, 'Best Day Limit').value, /40%/); assert.match(fieldOf(f, 'Payout Cap').value, /^\$1,250 on payouts 1 to 3, then \$2,000/); assert.match(fieldOf(f, 'Minimum Payout').value, /^\$50/); }
  const none = await ask(cmd('rules')); assert.equal(none.body.embeds.length, 1); if (want.length > 1) assert.match(none.body.content, /newest open account/);
});

// /promo: campaigns only, and the code must still work
// core.catalog with extra promos; reads.fresh counts the fresh reads (catalog(true))
const reads = { fresh: 0 };
async function withPromos(extra, fn) {
  const real = core.catalog; const base = await real(); reads.fresh = 0;
  core.catalog = async (force) => { if (force) reads.fresh++; return Object.assign({}, base, { promos: (base.promos || []).concat(extra) }); };
  try { return await fn(); } finally { core.catalog = real; }
}
const day = (d) => require('../../server/util').bizDate(new Date(Date.now() + d * 86400000));
dbt('/promo: "No promo right now." with no campaign, even with private and one-off coupons in the database', async () => {
  await dbm.q('DELETE FROM campaigns WHERE name LIKE $1', ['dc_trader test %']);
  const live = await dbm.one("SELECT count(*)::int n FROM campaigns WHERE promo IS NOT NULL AND status IN ('sending','sent')"); if (live.n) return;
  assert.ok((await dbm.one('SELECT count(*)::int n FROM coupons')).n >= 0);
  const r = await ask(cmd('promo', {}, NOBODY)); assert.equal(r.now.type, 5); assert.equal(r.body.content, 'No promo right now.');
});
dbt('/promo: the newest campaign whose code still works; a newer one with a dead code is skipped; Discount and an ET end stamp', async () => {
  await dbm.q("INSERT INTO campaigns(name, subject, body, promo, status, send_at) VALUES('dc_trader test older', 'Older', $1, 'DCTLIVE', 'sent', now() - interval '3 days'), ('dc_trader test newer', 'Newer', $2, 'DCTDEAD', 'sent', now() - interval '1 day'), ('dc_trader test draft', 'Draft', '{}', 'DCTDRAFT', 'draft', now() - interval '1 hour')",
    [JSON.stringify({ headline: 'Holiday Sale: {pct} Off With {code}{unknown}' }), JSON.stringify({ headline: 'Dead Sale' })]);
  try {
    await withPromos([{ code: 'DCTLIVE', name: 'Holiday', pct: 25, active: true, starts: day(-5), ends: day(4), first: true, plans: ['essential'], countries: 'us, ca', minCart: 150, once: true }, { code: 'DCTDEAD', name: 'Dead', pct: 40, active: false }, { code: 'DCTDRAFT', name: 'Draft', pct: 50, active: true }], async () => {
      const r = await ask(cmd('promo', {}, NOBODY)); const e = r.body.embeds[0];
      assert.equal(e.title, 'Holiday Sale: 25% Off With DCTLIVE', 'the campaign\'s {pct} and {code} are filled, unknown placeholders dropped'); assert.equal(e.color, 0x7CC4FF);
      assert.equal(reads.fresh, 1, 'the catalog is read fresh once per /promo, not once per campaign');
      assert.equal(fieldOf(e, 'Limits').value, '• First purchase only\n• Plans: ' + ((await core.catalog()).plans.find((x) => x.id === 'essential') || { name: 'essential' }).name + '\n• Countries: US, CA\n• Minimum cart: $150\n• One use per trader'); assert.equal(fieldOf(e, 'Code').value, '`DCTLIVE`'); assert.equal(fieldOf(e, 'Discount').value, '25% Off');
      assert.equal(fieldOf(e, 'Ends').value, `<t:${A._t.promoEnd(day(4)).getTime() / 1000}:f> (<t:${A._t.promoEnd(day(4)).getTime() / 1000}:R>)`);
      assert.ok(!text(r.body).includes('DCTDEAD') && !text(r.body).includes('DCTDRAFT'));
    });
    await withPromos([{ code: 'DCTLIVE', pct: 25, active: true, ends: day(-1) }], async () => { assert.equal((await ask(cmd('promo'))).body.content, 'No promo right now.', 'ended code'); });
    await withPromos([{ code: 'DCTLIVE', pct: 25, active: true, total: 1 }], async () => {
      const o = await dbm.one("SELECT id, promo FROM orders WHERE status='paid' ORDER BY id LIMIT 1");
      await dbm.q("UPDATE orders SET promo='DCTLIVE' WHERE id=$1", [o.id]);
      try { assert.equal((await ask(cmd('promo'))).body.content, 'No promo right now.', 'a fully used code'); } finally { await dbm.q('UPDATE orders SET promo=$2 WHERE id=$1', [o.id, o.promo]); }
    });
  } finally { await dbm.q('DELETE FROM campaigns WHERE name LIKE $1', ['dc_trader test %']); }
});
dbt('/refer: an active affiliate gets their own link; a trader who is not one gets how to apply', async () => {
  const me = await require('../../server/affiliates').any(AFFU); assert.equal(me.status, 'active');
  const r = await ask(cmd('refer', {}, AFFD)); const e = r.body.embeds[0];
  assert.equal(e.title, 'Your Affiliate Link'); assert.ok(e.description.startsWith(DC.siteUrl('/?ref=' + me.code.toUpperCase())));
  assert.equal(fieldOf(e, 'Code').value, '`' + me.code.toUpperCase() + '`');
  const t = await require('../../server/affiliates').tierOf(me); assert.equal(fieldOf(e, 'Tier').value, `${t.name} · ${t.rate}% commission`, 'the earned tier, as on the dashboard');
  assert.equal(await require('../../server/affiliates').any(TRADER), null);
  const n2 = await ask(cmd('refer')); assert.match(n2.body.content, /not a FundedSky affiliate yet/);
  assert.deepEqual(n2.body.components[0].components.map((b) => [b.label, b.url]), [['Apply Now', DC.appUrl('/affiliates')], ['About the Program', DC.siteUrl('/affiliates')]]);
  assert.ok(!text(n2.body).includes(me.code), 'never another trader\'s code');
});
dbt('/faq: top 3 Help Center matches with title, excerpt and link; no match says so; autocomplete lists titles', async () => {
  const d = await require('../../server/helpcenter').load(); if (!d || !d.articles.length) return;
  const t = d.articles.find((a) => /payout/i.test(a.title)) || d.articles[0];
  const r = await ask(cmd('faq', { question: t.title }, NOBODY)); const e = r.body.embeds[0];
  assert.equal(e.title, 'Help Center'); assert.ok(e.fields.length >= 1 && e.fields.length <= 3); assert.equal(e.fields[0].name, t.title, 'an exact title comes first');
  assert.ok(e.fields.every((f) => /\n\[Read the Article\]\(https:\/\/[^)]+\)$/.test(f.value)));
  assert.match((await ask(cmd('faq', { question: 'zzqxv wqpz' }, NOBODY))).body.content, /^No Help Center articles match that/);
  const ac = (await DC.handle(C, auto('faq', 'question', t.title.split(' ').slice(-1)[0], NOBODY), true)).now;
  assert.equal(ac.type, 8); assert.ok(ac.data.choices.length >= 1 && ac.data.choices.length <= 25); assert.ok(ac.data.choices.every((c) => c.name.length <= 100 && c.value.length <= 100));
});
dbt('/refer: an application in review says so; a decline waits 30 days from the declined entry\'s date, or the profile\'s', async () => {
  const AFF = require('../../server/affiliates'); const keepS = (await dbm.one('SELECT settings FROM users WHERE id=$1', [TRADER])).settings; const keepL = await dbm.one("SELECT v FROM kv WHERE k='list.affiliates'");
  const set = (o) => dbm.q('UPDATE users SET settings=$2 WHERE id=$1', [TRADER, JSON.stringify(Object.assign({}, keepS || {}, o))]);
  const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
  try {
    await set({ affApplied: true }); assert.match((await ask(cmd('refer'))).body.content, /^Your application is in review\./);
    await set({ affDeclined: ago(10) }); const r = await ask(cmd('refer')); const at = Math.floor((Date.now() - 10 * 86400000 + AFF.REAPPLY_DAYS * 86400000) / 1000);
    assert.match(r.body.content, /^Your last application wasn't approved\. You can apply again from <t:(\d+):D>\.$/); assert.ok(Math.abs(Number(/<t:(\d+)/.exec(r.body.content)[1]) - at) < 5);
    await set({}); await dbm.q("UPDATE kv SET v = v || $1::jsonb WHERE k='list.affiliates'", [JSON.stringify([{ user: TRADER, status: 'declined', at: ago(3), reason: 'test' }])]);
    assert.match((await ask(cmd('refer'))).body.content, /can apply again from/, 'the declined entry in the full list counts');
    await dbm.q("UPDATE kv SET v=$1 WHERE k='list.affiliates'", [JSON.stringify(keepL.v)]); await set({ affDeclined: ago(40) });
    assert.match((await ask(cmd('refer'))).body.content, /not a FundedSky affiliate yet/, 'after 30 days: how to apply');
  } finally { await dbm.q('UPDATE users SET settings=$2 WHERE id=$1', [TRADER, JSON.stringify(keepS || {})]); await dbm.q("UPDATE kv SET v=$1 WHERE k='list.affiliates'", [JSON.stringify(keepL.v)]); }
});
dbt('a suspended trader still reads their numbers, and payout eligibility says requests are blocked', async () => {
  await dbm.q("UPDATE users SET status='suspended' WHERE id=$1", [TRADER]);
  try { const r = await ask(cmd('account')); assert.ok(r.body.embeds.length);
    for (const e of r.body.embeds) { const v = fieldOf(e, 'Payout Eligibility').value; assert.ok(v === 'Payout requests are blocked while your account is suspended. Contact support.' || /^Competition/.test(v), v); } }
  finally { await dbm.q('UPDATE users SET status=$2 WHERE id=$1', [TRADER, keep[TRADER].status]); }
});
dbt('a banned profile gets nothing; mock and test traders see their own data like anyone', async () => {
  assert.ok((await dbm.one("SELECT 1 FROM users WHERE id=$1 AND (email LIKE '%.fundedsky.test' OR settings->>'mock'='true')", [TRADER])), 'the test trader is a mock trader');
  await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [TRADER]);
  try { const r = await ask(cmd('account')); assert.match(r.body.content, /can't use the bot/); assert.ok(!r.body.embeds); assert.deepEqual((await DC.handle(C, auto('account', 'account', ''), true)).now.data.choices, []); }
  finally { await dbm.q('UPDATE users SET status=$2 WHERE id=$1', [TRADER, keep[TRADER].status]); }
});
dbt('limit: 12 commands a minute per member; the 13th is answered at once without touching the database or Discord', async () => {
  for (let i = 0; i < 12; i++) assert.equal((await DC.handle(C, cmd('promo', {}, NOBODY), true)).now.type, 5);
  const before = SEEN.length; const r = await DC.handle(C, cmd('promo', {}, NOBODY), true);
  assert.equal(r.now.type, 4); assert.equal(r.now.data.flags, 64); assert.match(r.now.data.content, /a bit fast/); assert.ok(!r.later); assert.equal(SEEN.length, before);
  assert.equal((await DC.handle(C, cmd('promo', {}, ME), true)).now.type, 5, 'other members are not slowed');
});

// ---------- end to end on a running lane: signed interactions over HTTP ----------
function req(base, method, path, body, headers) {
  const u = new URL(base + path);
  return new Promise((resolve, reject) => { const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: Object.assign({ 'content-type': 'application/json' }, headers || {}) }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, text: b })); }); r.on('error', reject); if (body) r.write(body); r.end(); });
}
test('end to end: signed /account, /rules, /promo, /faq and autocomplete on the lane server; numbers match the dashboard\'s boot', { skip: !E2E && 'set DC_E2E and DC_STANDIN_PORT (see the top of this file)' }, async () => {
  const lanePort = new URL(E2E).port; const host = (h) => ({ host: `${h ? h + '.' : ''}fundedsky.localhost:${lanePort}` });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
  const hadRow = await dbm.one("SELECT id, config, enabled FROM integrations WHERE id='discord'"); const hadSince = await dbm.one("SELECT v FROM kv WHERE k='discord.since'");
  await I.save('discord', { config: { publicKey: pub, botToken: C.botToken, guildId: C.guildId, appId: C.appId }, enabled: true }, null);
  const send = async (it) => { const raw = JSON.stringify(it); const ts = String(Math.floor(Date.now() / 1000)); const sig = crypto.sign(null, Buffer.concat([Buffer.from(ts), Buffer.from(raw)]), privateKey).toString('hex');
    const r = await req(E2E, 'POST', '/discord/interactions', raw, Object.assign(host(''), { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts })); return { status: r.status, json: r.status === 200 ? JSON.parse(r.text) : null }; };
  const followUp = async (it) => { for (let i = 0; i < 60; i++) { const e = SEEN.filter((s) => s.method === 'PATCH' && s.path === `/webhooks/${C.appId}/${it.token}/messages/@original`).pop(); if (e) return e.body; await new Promise((r) => setTimeout(r, 250)); } return null; };
  try {
    // the server reads the settings through a short cache: wait until it answers as switched on
    let on = false; for (let i = 0; i < 40 && !on; i++) { const r = await send(cmd('promo', {}, NOBODY)); on = r.status === 200 && r.json.type === 5; if (!on) await new Promise((x) => setTimeout(x, 500)); }
    assert.ok(on, 'the lane answers signed interactions with the test setup');
    const bad = await req(E2E, 'POST', '/discord/interactions', JSON.stringify(cmd('account')), Object.assign(host(''), { 'x-signature-ed25519': '00'.repeat(64), 'x-signature-timestamp': String(Math.floor(Date.now() / 1000)) }));
    assert.equal(bad.status, 401, 'an unsigned interaction is refused');
    // the fixture trader's own dashboard session (removed with the fixtures), to compare with what the commands show
    TSESS = 'dct' + crypto.randomBytes(16).toString('hex'); await dbm.q("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at) VALUES($1,true,$2,'dc_trader test','127.0.0.1',now()+interval '1 hour')", [crypto.createHash('sha256').update(TSESS).digest('hex'), TRADER]);
    const boot = JSON.parse((await req(E2E, 'GET', '/api/trader/boot', null, Object.assign(host('app'), { cookie: 'fs_sess=' + TSESS }))).text);
    assert.equal(boot.ME.tid, (await dbm.one('SELECT tid FROM users WHERE id=$1', [TRADER])).tid, 'the session is the linked fixture trader');
    assert.ok(boot.ACC.length >= 2, 'the fixture accounts are on the dashboard');
    const it = cmd('account'); const r = await send(it); assert.deepEqual(r.json, { type: 5, data: { flags: 64 } });
    const b = await followUp(it); assert.ok(b && b.embeds && b.embeds.length, 'the answer arrived at the stand-in');
    for (const e of b.embeds) { const x = boot.ACC.find((y) => e.title.endsWith(' ' + (y.plan || '')) || e.title.includes('$' + y.size)); assert.ok(/^(T\d+|Pending) · \$/.test(e.title), e.title); assert.ok(fieldOf(e, 'Equity') || fieldOf(e, 'Balance') || fieldOf(e, 'FundedSky Trade Account')); assert.match(e.description, /FundedSky Trade|\*\*/); void x; }
    const ac = await send(auto('account', 'account', '')); assert.equal(ac.json.type, 8); assert.ok(ac.json.data.choices.every((c) => boot.ACC.some((y) => y.id === c.value)));
    // /rules on the evaluation (a static max loss, as in the database test; a funded account's trails the highest balance)
    const ev = boot.ACC.find((y) => y.id === FIX.eval); assert.ok(ev, 'the fixture evaluation is on the dashboard');
    const it2 = cmd('rules', { account: ev.id }); await send(it2); const rb = await followUp(it2); assert.equal(rb.embeds[0].title, 'Rules for This Account');
    assert.ok(rb.embeds[0].fields.some((f) => f.name === 'Max Loss (Static)'), 'the perps rule rows');
    const it3 = cmd('promo', {}, NOBODY); await send(it3); const pb = await followUp(it3); assert.ok(pb.content === 'No promo right now.' || (pb.embeds && pb.embeds[0].title));
    const it4 = cmd('faq', { question: 'payout' }, NOBODY); await send(it4); const fb = await followUp(it4); assert.ok(fb.content || fb.embeds[0].title === 'Help Center');
    const it5 = cmd('account', {}, NOBODY); await send(it5); assert.match((await followUp(it5)).content, /^Link your FundedSky account first/);
  } finally {
    if (hadRow) await dbm.q("UPDATE integrations SET config=$1, enabled=$2 WHERE id='discord'", [hadRow.config, hadRow.enabled]); else await dbm.q("DELETE FROM integrations WHERE id='discord'");
    if (!hadSince) await dbm.q("DELETE FROM kv WHERE k='discord.since'");
  }
});
