#!/usr/bin/env node
// Packs after the perps conversion (server/packs.js; owner decision Dec 2026): futures-only cards retired (reset, reset discount,
// fewer trading days, rule removals, news pass) and free-account cards for plans no longer on sale; the split card is 90% and
// no split goes above 90%; pack odds still add up and every rarity a pack can draw has a card; the one-time config update
// (migratePerps) replaces untouched defaults and keeps staff edits; owned retired cards are refused on FundedSky Trade accounts.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/packs_perps.test.js
//
// The pure part always runs. The database part needs a local database (localhost, named fs or fs_<lane>; never production or
// Railway) and skips without one. It puts kv packs.config and kv migr.packsperps.v1 back and removes the users it made.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const PK = require('../../server/packs');
const R = require('../../server/rules');
const C = require('../../server/catalog');
const OLD = require('../../server/perps-olddefaults.json').packs;
const cat = C.DEFAULT_CATALOG;
const clone = (x) => JSON.parse(JSON.stringify(x));
const RETIRED_IDS = ['cday', 'crs', 'cnews', 'ucons', 'rreset', 'rcons'];
const OFFSALE_IDS = ['e25', 'l50', 'm150'];

// ---------- pure ----------
test('defaults: futures cards and free accounts for retired plans are off; the split card is 90%', () => {
  const cfg = PK.withCatalog(PK.normalize(null), cat);
  for (const id of RETIRED_IDS) { const c = cfg.cards.find((x) => x.id === id); assert.equal(c.active, false, id); assert.equal(c.retired, true, id); }
  for (const id of OFFSALE_IDS) assert.equal(cfg.cards.find((x) => x.id === id).active, false, id);
  const l100 = cfg.cards.find((x) => x.id === 'l100'); assert.deepEqual(l100.fx, { t: 'split', to: 90 }); assert.equal(l100.name, '90% Split');
  assert.ok(cfg.cards.filter((c) => c.active).every((c) => !PK.RETIRED_FX.includes(c.fx.t)));
  assert.ok(!cfg.packs.some((p) => /reset|day skip|rule removal|free \$/i.test(p.tag)), 'pack blurbs no longer promise retired cards');
  assert.deepEqual(cfg.ladder.plans, { sprint: true, classic: true, wide: true });
});

test('a saved config cannot bring a retired card back or set a split above 90%', () => {
  const saved = clone(OLD); const cfg = PK.withCatalog(PK.normalize({ cards: saved.cards.map((c) => Object.assign({}, c, { active: true })).concat([{ id: 'x1', r: 'Epic', name: 'Big Split', fx: { t: 'split', to: 100 }, on: 'funded', active: true }]) }), cat);
  for (const id of RETIRED_IDS.concat(OFFSALE_IDS)) assert.equal(cfg.cards.find((x) => x.id === id).active, false, id);
  assert.equal(cfg.cards.find((x) => x.id === 'l100').fx.to, 90, 'an old Full Split (100%) is capped at 90');
  assert.equal(cfg.cards.find((x) => x.id === 'x1').fx.to, 90);
});

test('odds: every pack adds up to 100% and every rarity it can draw has an active card; draws never give a retired card', () => {
  const cfg = PK.withCatalog(PK.normalize(null), cat);
  for (const p of cfg.packs) {
    assert.ok(Math.abs(p.odds.reduce((a, b) => a + b, 0) - 100) < 0.01, p.id + ' odds');
    p.odds.forEach((o, i) => { if (o > 0) assert.ok(cfg.cards.some((c) => c.active && c.r === PK.RN[i]), `${p.id}: an active ${PK.RN[i]} card`); });
  }
  const bad = new Set(RETIRED_IDS.concat(OFFSALE_IDS));
  for (let i = 0; i < 4000; i++) { const p = cfg.packs[i % cfg.packs.length]; const c = PK.drawOne(cfg, p.odds); assert.ok(!bad.has(c.id), 'drew ' + c.id); }
  // the rarest odds too: a Mythic-only pack draws the Founding Trader status card (launch, Dec 23 2026: the $500 Balance Card is held)
  assert.equal(PK.drawOne(cfg, [0, 0, 0, 0, 0, 100]).id, 's_found');
});

test('rules: a perps funded split never goes above 90% whatever the perks say', () => {
  const acct = (perks) => ({ id: 'FS-QA', plan: 'classic', size: 50000, kind: 'funded', phase: 'active', perks, addons: [] });
  assert.equal(R.rulesFor(cat, acct({})).split, 80);
  assert.equal(R.rulesFor(cat, acct({ splitAdd: 5 })).split, 85);
  assert.equal(R.rulesFor(cat, acct({ splitTo: 100 })).split, 90);
  assert.equal(R.rulesFor(cat, acct({ splitAdd: 25 })).split, 90);
  assert.equal(R.rulesFor(cat, acct({ splitOnce: 95 })).split, 90);
  assert.equal(R.rulesFor(cat, Object.assign(acct({}), { addons: ['split90'] })).split, 90);
});

// ---------- database ----------
let db, core; const USERS = []; const FSIDS = []; let kvBack = [];
if (DB_OK) {
  test.before(async () => { db = require('../../server/db'); core = require('../../server/core'); kvBack = await db.all("SELECT k, v FROM kv WHERE k IN ('packs.config', $1, 'settings.flags')", [PK.PACKS_MIGR]);
    // packs must be on for cards to be used
    await db.q("INSERT INTO kv(k,v) VALUES('settings.flags', '{\"packs\": true}') ON CONFLICT (k) DO UPDATE SET v = kv.v || '{\"packs\": true}'"); });
  test.after(async () => {
    await db.q('DELETE FROM audit WHERE target = ANY($1) OR actor_id = ANY($2)', [FSIDS, USERS]);
    await db.q('DELETE FROM user_cards WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]); await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
    await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1, 'settings.flags')", [PK.PACKS_MIGR]);
    for (const r of kvBack) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
    await db.end();
  });
}
async function mkUser() {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,status) VALUES($1,$2,'x','Packs','Test','trader',true,'active') RETURNING *", ['T-PK' + tag, 'packs-' + tag + '@qa.fundedsky.test']);
  USERS.push(u.id); return u;
}
// an account row as the catalog sees it (perps for a perps plan, futures for an old plan): no trade account is needed for these checks
async function acct(uid, o) {
  const id = 'FS-QAP' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform) VALUES($1,$2,$3,50000,$4,$5,50000,50000,50000,47000,$6)", [id, uid, o.plan, o.kind || 'evaluation', o.phase || 'active', o.plan === 'classic' ? 'FundedSky Trade' : 'Tradovate']);
  FSIDS.push(id); return id;
}
const card = async (uid, d) => (await db.one("INSERT INTO user_cards(user_id,card,rarity,data,status,revealed_at) VALUES($1,$2,$3,$4,'ready',now()) RETURNING id", [uid, d.id, d.r || 'Common', JSON.stringify(d)])).id;
const status = async (id) => (await db.one('SELECT status FROM user_cards WHERE id=$1', [id])).status;

T2('migratePerps: untouched cards, blurbs and plans move to the perps defaults; staff edits kept and listed; runs once', async () => {
  await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1)", [PK.PACKS_MIGR]);
  const old = { packs: PK.DEF.packs.map((p) => Object.assign({}, p, { tag: OLD.tags[p.id], ver: 1 })), cards: clone(OLD.cards), bundles: PK.DEF.bundles, ladder: Object.assign({}, PK.DEF.ladder, { plans: OLD.ladderPlans }), rules: PK.DEF.rules };
  old.cards.find((c) => c.id === 'l100').name = 'Full Split (staff)';
  old.packs.find((p) => p.id === 'jet').tag = 'Staff blurb.';
  await db.q("INSERT INTO kv(k,v) VALUES('packs.config',$1)", [JSON.stringify(old)]);
  const r = await PK.migratePerps();
  assert.equal(r.result, 'partial');
  // mcash: an untouched futures-era $1,000 card moves to the $500 Balance Card default (owner, Dec 2026: live's top card stays $500)
  // c5, u10 and r15: the futures-era % cards move straight to their lineup A+ text and caps (server/packs.js DEF)
  assert.deepEqual(r.replaced.sort(), ['c5', 'esplit', 'mcash', 'r15', 'u10']); assert.deepEqual(r.kept.map((x) => x.id), ['l100']);
  assert.deepEqual(r.packs.sort(), ['climb', 'strato', 'takeoff']); assert.deepEqual(r.keptPacks.map((x) => x.id), ['jet']); assert.equal(r.ladder, true);
  const cfg = await PK.config(true);
  assert.equal(cfg.cards.find((c) => c.id === 'esplit').desc, PK.DEF.cards.find((c) => c.id === 'esplit').desc);
  const l100 = cfg.cards.find((c) => c.id === 'l100'); assert.equal(l100.name, 'Full Split (staff)'); assert.equal(l100.fx.to, 90, 'kept, but capped');
  assert.ok(RETIRED_IDS.concat(OFFSALE_IDS).every((id) => cfg.cards.find((c) => c.id === id).active === false));
  assert.equal(cfg.packs.find((p) => p.id === 'jet').tag, 'Staff blurb.');
  assert.deepEqual(cfg.ladder.plans, PK.DEF.ladder.plans);
  const au = await db.one("SELECT meta FROM audit WHERE action='packs.perps' ORDER BY id DESC LIMIT 1"); assert.equal(au.meta.result, 'partial');
  assert.equal(await PK.migratePerps(), null, 'second run does nothing');
});

T2('saveConfig: retired cards stay off, splits above 90% and free accounts for retired plans are refused; a round trip saves', async () => {
  const admin = { id: null, role: 'admin' };
  await assert.rejects(PK.saveConfig({ cards: [{ id: 'cday', name: 'One Less Trading Day', fx: { t: 'minDays', n: 1 }, active: true }] }, null), /retired/);
  await assert.rejects(PK.saveConfig({ cards: [{ id: 'l100', name: 'Full Split', fx: { t: 'split', to: 100 }, active: true }] }, null), /from 1% to 90%/);
  await assert.rejects(PK.saveConfig({ cards: [{ id: 'e25', name: 'Free', fx: { t: 'account', plan: 'essential', size: 25000 }, active: true }] }, null), /not on sale/);
  // the saved perps config from the test above has no launch cards (packs_launch.migrate adds them on a real start): round-trip the built-in one
  await db.q("DELETE FROM kv WHERE k='packs.config'");
  const cfg = await PK.config(true); const out = await PK.saveConfig(clone(cfg), admin.id);
  assert.ok(out.cards.filter((c) => c.active).every((c) => !PK.RETIRED_FX.includes(c.fx.t)));
});

T2('grant: staff cannot grant a retired card or a free account for a retired plan', async () => {
  const u = await mkUser(); const staff = { id: null, role: 'admin' };
  await assert.rejects(PK.grant(staff, u.id, { type: 'card', card: 'rreset', reason: 'qa' }), /retired/);
  await assert.rejects(PK.grant(staff, u.id, { type: 'card', card: 'm150', reason: 'qa' }), /not on sale/);
});

T2('useCard: owned retired cards are refused on FundedSky Trade accounts and stay unused; split cards cap at 90%', async () => {
  const u = await mkUser(); const ev = await acct(u.id, { plan: 'classic' }); const fu = await acct(u.id, { plan: 'classic', kind: 'funded' });
  const tries = [['cday', 'eval', { t: 'minDays', n: 1 }, ev, /minimum trading days/], ['ucons', 'eval', { t: 'evalCons' }, ev, /rules cannot be removed/], ['rcons', 'funded', { t: 'payCons' }, fu, /rules cannot be removed/], ['cnews', 'funded', { t: 'news', days: 1 }, fu, /no news rule/]];
  for (const [id, on, fx, a, re] of tries) { const c = await card(u.id, { id, name: id, on, fx }); await assert.rejects(PK.useCard(u, c, { account: a }), (e) => re.test(e.message) && /stays in your collection/.test(e.message), id); assert.equal(await status(c), 'ready', id); }
  // a reset discount with no old futures evaluation to reset: refused, no coupon made
  const crs = await card(u.id, { id: 'crs', name: '10% Off a Reset', on: 'checkout', fx: { t: 'resetCoupon', pct: 10 } });
  await assert.rejects(PK.useCard(u, crs, {}), /cannot be reset/); assert.equal(await status(crs), 'ready');
  assert.equal((await db.one('SELECT count(*)::int n FROM coupons WHERE user_id=$1', [u.id])).n, 0);
  // the Free Reset card keeps the words every reset refusal uses
  await db.q("UPDATE accounts SET phase='breached' WHERE id=$1", [ev]);
  const rr = await card(u.id, { id: 'rreset', name: 'Free Reset', on: 'failed', fx: { t: 'reset' } });
  await assert.rejects(PK.useCard(u, rr, { account: ev }), (e) => e.message === require('../../server/perpsw').NO_RESET); assert.equal(await status(rr), 'ready');
  // split: +5% (80 -> 85), an old Full Split (100%) sets 90, then anything more is refused and stays unused. Payout cards work on
  // funded accounts from a paid order only (lineup A+, owner Dec 2026), so this account is given one
  const o = await db.one("INSERT INTO orders(code,user_id,kind,subtotal,total,status) VALUES($1,$2,'account',399,399,'paid') RETURNING id", ['FS-ORD-QAP' + crypto.randomBytes(3).toString('hex'), u.id]);
  await db.q('UPDATE accounts SET order_id=$2 WHERE id=$1', [fu, o.id]);
  const s1 = await card(u.id, { id: 'esplit', name: 'Split Boost', on: 'funded', fx: { t: 'split', add: 5 } });
  assert.match((await PK.useCard(u, s1, { account: fu })).msg, /pays you 85%/);
  // launch (Dec 23 2026): one split card at a time on an account, so its dollar limit is clear; the second is refused and kept
  const s2 = await card(u.id, { id: 'l100', name: 'Full Split', on: 'funded', fx: { t: 'split', to: 100 } });
  await assert.rejects(PK.useCard(u, s2, { account: fu }), /already has a split card/); assert.equal(await status(s2), 'ready');
  const fu2 = await acct(u.id, { plan: 'classic', kind: 'funded' }); await db.q('UPDATE accounts SET order_id=$2 WHERE id=$1', [fu2, o.id]);
  assert.match((await PK.useCard(u, s2, { account: fu2 })).msg, /pays you 90%/);
  const a = await db.one('SELECT * FROM accounts WHERE id=$1', [fu2]); assert.equal(a.perks.splitTo, 90); assert.equal(R.rulesFor(await core.catalog(), a).split, 90);
  // an account already at 90% (the 90% Split add-on) refuses another split card, which stays unused
  const fu3 = await acct(u.id, { plan: 'classic', kind: 'funded' }); await db.q(`UPDATE accounts SET order_id=$2, addons='["split90"]' WHERE id=$1`, [fu3, o.id]);
  const s3 = await card(u.id, { id: 'esplit', name: 'Split Boost', on: 'funded', fx: { t: 'split', add: 5 } });
  await assert.rejects(PK.useCard(u, s3, { account: fu3 }), /highest split/); assert.equal(await status(s3), 'ready');
});

T2('useCard: an old futures account keeps its cards working (only perps refuses)', async () => {
  const u = await mkUser(); const fut = await acct(u.id, { plan: 'essential', kind: 'funded' });
  const futCat = await core.catalog();
  // the local catalog may not have the futures plan any more: then the account is not perps by catalog either, which is what counts
  if (require('../../server/perpsw').isPerps && await require('../../server/perpsw').isPerps(await db.one('SELECT * FROM accounts WHERE id=$1', [fut]), futCat)) return;
  const c = await card(u.id, { id: 'esplit', name: 'Split Boost', on: 'funded', fx: { t: 'split', add: 5 } });
  const r = await PK.useCard(u, c, { account: fut }).catch((e) => e);
  assert.ok(!(r instanceof Error) || !/retired|FundedSky Trade/.test(r.message), 'not refused for perps reasons: ' + (r && r.message));
});
