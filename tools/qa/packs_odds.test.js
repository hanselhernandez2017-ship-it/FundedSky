#!/usr/bin/env node
// Pack odds after the owner's Dec 2026 decision (server/packs.js migrateOdds, DEF): the Mythic chance is halved on every pack and the
// freed share goes to the lowest rarity the pack draws; the top Mythic card is the $500 Balance Card live has used since the launch
// plans (server/plans2026.js). The one-time step (kv migr.packsodds.v1) changes only saved packs still on a known old default,
// keeps staff-set odds and lists them, bumps the pack version, writes audit 'packs.odds', and does nothing the second time.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/packs_odds.test.js
//
// The pure part always runs. The database part needs a local database (localhost, named fs or fs_<lane>; never production or
// Railway) and skips without one. It puts kv packs.config and kv migr.packsodds.v1 back and removes the audit rows it made.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const PK = require('../../server/packs');
const P26 = require('../../server/plans2026');
const OLD = require('../../server/perps-olddefaults.json').packs;
const clone = (x) => JSON.parse(JSON.stringify(x));
// exactly 100: the odds carry at most six decimals, so their sum in millionths is a whole number
const micro = (odds) => odds.reduce((a, x) => a + Math.round(x * 1e6), 0);
// The halved odds were the built-in odds until the launch lineup (Dec 23 2026); they are kept in server/packs-prelaunch.json, which
// packs_launch.migrate compares a saved config with. DEF holds the launch odds now (tools/qa/packs_launch.test.js).
const PRE = require('../../server/packs-prelaunch.json');
const defOdds = (id) => PRE.packs.find((p) => p.id === id).odds;

// The futures-era saved config as plans2026 left it on live: origin/main's DEF (odds, blurbs, cards) through buildPacks
function plans2026Saved() {
  const old = { packs: PK.DEF.packs.map((p) => Object.assign({}, p, { tag: OLD.tags[p.id], odds: PK.OLD_ODDS[p.id][0].slice(), ver: 1 })), cards: clone(OLD.cards), bundles: clone(PK.DEF.bundles), ladder: Object.assign({}, clone(PK.DEF.ladder), { plans: OLD.ladderPlans }), rules: clone(PK.DEF.rules) };
  return P26.buildPacks(old);
}

// ---------- pure ----------
test('the old defaults are the ones on origin/main and in plans2026', () => {
  const saved = plans2026Saved();
  assert.deepEqual(saved.packs.find((p) => p.id === 'orbit').odds, [0, 0, 84, 12, 3, 1], 'plans2026 Mastermind odds');
  assert.deepEqual(saved.packs.find((p) => p.id === 'takeoff').odds, [60, 30, 7.5, 2, 0.45, 0.05]);
});

test('halving: Mythic is half, the lowest drawn rarity takes the rest, the six add up to exactly 100', () => {
  for (const [id, list] of Object.entries(PK.OLD_ODDS)) for (const o of list) {
    const h = PK.halveMythic(o); const lo = o.findIndex((x) => x > 0);
    assert.equal(micro(h), 100e6, id + ' sums to 100');
    assert.equal(Math.round(h[5] * 1e6) * 2, Math.round(o[5] * 1e6), id + ' Mythic halved');
    h.forEach((x, i) => { if (i !== lo && i !== 5) assert.equal(x, o[i], `${id}: ${PK.RN[i]} unchanged`); });
    assert.equal(Math.round((h[lo] - o[lo]) * 1e6), Math.round((o[5] - h[5]) * 1e6), id + ': the freed share goes to the lowest rarity');
  }
  assert.deepEqual(PK.halveMythic([0, 0, 84, 12, 3, 1]), [0, 0, 84.5, 12, 3, 0.5]);
});

test('pre-launch defaults: every pack was the halved old odds (Mastermind as live), and the Mythic card was the $500 Balance Card', () => {
  for (const id of ['takeoff', 'climb', 'jet', 'strato']) assert.deepEqual(defOdds(id), PK.halveMythic(PK.OLD_ODDS[id][0]), id);
  assert.deepEqual(defOdds('orbit'), PK.halveMythic([0, 0, 84, 12, 3, 1]));
  PRE.packs.forEach((p) => assert.equal(micro(p.odds), 100e6, p.id)); PK.DEF.packs.forEach((p) => assert.equal(micro(p.odds), 100e6, p.id));
  const m = PRE.cards.find((c) => c.id === 'mcash'); const live = plans2026Saved().cards.find((c) => c.id === 'mcash');
  assert.deepEqual(m, Object.assign({}, live, { active: true }), 'the pre-launch mcash equals the card plans2026 saved on live');
  assert.deepEqual(m.fx, { t: 'balance', amt: 500 }); assert.equal(m.name, '$500 Balance Card'); assert.equal(m.cost, 450);
  // launch (owner, Dec 23 2026): the $500 Balance Card is held, so it is never drawn
  assert.equal(PK.DEF.cards.find((c) => c.id === 'mcash').active, false);
  assert.ok(!PK.DEF.cards.some((c) => /1,000/.test(c.name + c.big + c.desc)));
});

// ---------- database ----------
let db; let kvBack = []; let auditFrom = 0;
if (DB_OK) {
  test.before(async () => { db = require('../../server/db'); kvBack = await db.all("SELECT k, v FROM kv WHERE k IN ('packs.config', $1)", [PK.ODDS_MIGR]); auditFrom = Number((await db.one('SELECT coalesce(max(id),0) AS m FROM audit')).m); });
  test.after(async () => {
    await db.q("DELETE FROM audit WHERE id > $1 AND action = 'packs.odds'", [auditFrom]);
    await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1)", [PK.ODDS_MIGR]);
    for (const r of kvBack) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
    await db.end();
  });
}
const reset = async (cfg) => { await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1)", [PK.ODDS_MIGR]); if (cfg) await db.q("INSERT INTO kv(k,v) VALUES('packs.config',$1)", [JSON.stringify(cfg)]); };

T2('migrateOdds: a plans2026-era config is halved; staff odds and staff packs are kept and listed; versions bump; runs once', async () => {
  const saved = plans2026Saved();
  saved.packs.find((p) => p.id === 'jet').odds = [40, 38, 15, 5, 1.6, 0.4];
  saved.packs.push({ id: 'staff1', name: 'Staff Pack', short: 'Staff', price: 3000, tag: 'Made by staff.', odds: [70, 20, 6, 3, 0.9, 0.1], on: true, limit: 0, ver: 3 });
  await reset(saved);
  const r = await PK.migrateOdds();
  assert.equal(r.result, 'partial');
  assert.deepEqual(r.halved.map((x) => x.id).sort(), ['climb', 'orbit', 'strato', 'takeoff']);
  assert.deepEqual(r.kept.map((x) => x.id).sort(), ['jet', 'staff1']);
  const v = (await db.one("SELECT v FROM kv WHERE k='packs.config'")).v; const by = (id) => v.packs.find((p) => p.id === id);
  assert.deepEqual(by('orbit').odds, [0, 0, 84.5, 12, 3, 0.5]);
  assert.deepEqual(by('takeoff').odds, [60.025, 30, 7.5, 2, 0.45, 0.025]);
  assert.deepEqual(by('strato').odds, [0, 62.4, 28, 7, 2.2, 0.4]);
  ['takeoff', 'climb', 'strato', 'orbit'].forEach((id) => { assert.equal(micro(by(id).odds), 100e6, id); assert.equal(by(id).ver, 2, id + ' new version'); });
  assert.deepEqual(by('jet').odds, [40, 38, 15, 5, 1.6, 0.4], 'staff odds untouched'); assert.equal(by('jet').ver, 1);
  assert.deepEqual(by('staff1').odds, [70, 20, 6, 3, 0.9, 0.1]); assert.equal(by('staff1').ver, 3);
  assert.equal(v.cards.find((c) => c.id === 'mcash').name, '$500 Balance Card', 'live keeps its $500 card');
  const cfg = await PK.config(true); assert.ok(cfg.packs.every((p) => Math.abs(p.odds.reduce((a, b) => a + b, 0) - 100) < 1e-9));
  assert.equal(cfg.packs.find((p) => p.id === 'orbit').g, 'Rare or better on all three');
  const au = await db.one("SELECT meta FROM audit WHERE action='packs.odds' AND id > $1 ORDER BY id DESC LIMIT 1", [auditFrom]);
  assert.equal(au.meta.result, 'partial'); assert.deepEqual(au.meta.kept.map((x) => x.id).sort(), ['jet', 'staff1']);
  const k = (await db.one('SELECT v FROM kv WHERE k=$1', [PK.ODDS_MIGR])).v; assert.equal(k.state, 'done'); assert.equal(k.result, 'partial');
  assert.equal(await PK.migrateOdds(), null, 'second run does nothing');
  assert.deepEqual((await db.one("SELECT v FROM kv WHERE k='packs.config'")).v, v, 'config unchanged by the second run');
});

T2('migrateOdds: a config already on the new odds is left as it is; the old futures Mastermind default is halved too', async () => {
  // a config on the pre-launch built-in odds (the halved ones), as live had before the launch lineup
  const preCfg = () => { const c = PK.normalize(null); c.packs.forEach((p) => { p.odds = defOdds(p.id).slice(); }); return c; };
  const cfg = preCfg(); cfg.packs.find((p) => p.id === 'orbit').odds = [0, 0, 80, 14, 4.5, 1.5];
  await reset(cfg);
  const r = await PK.migrateOdds();
  assert.equal(r.result, 'halved'); assert.deepEqual(r.halved.map((x) => x.id), ['orbit']); assert.deepEqual(r.already.sort(), ['climb', 'jet', 'strato', 'takeoff']);
  assert.deepEqual((await db.one("SELECT v FROM kv WHERE k='packs.config'")).v.packs.find((p) => p.id === 'orbit').odds, [0, 0, 80.75, 14, 4.5, 0.75]);
  await reset(preCfg()); const r2 = await PK.migrateOdds(); assert.equal(r2.result, 'unchanged'); assert.equal(r2.already.length, 5);
});

T2('migrateOdds: no saved config means nothing to change and no audit entry; two starts at once change it once', async () => {
  await reset(null);
  const before = Number((await db.one("SELECT count(*) AS n FROM audit WHERE action='packs.odds'")).n);
  assert.equal((await PK.migrateOdds()).result, 'none');
  assert.equal(Number((await db.one("SELECT count(*) AS n FROM audit WHERE action='packs.odds'")).n), before);
  await reset(plans2026Saved());
  const both = await Promise.all([PK.migrateOdds(), PK.migrateOdds()]);
  assert.equal(both.filter(Boolean).length, 1, 'one run claims it');
  const v = (await db.one("SELECT v FROM kv WHERE k='packs.config'")).v; assert.deepEqual(v.packs.find((p) => p.id === 'orbit').odds, [0, 0, 84.5, 12, 3, 0.5]);
  assert.equal(v.packs.find((p) => p.id === 'orbit').ver, 2, 'bumped once');
});

T2('saveConfig accepts the migrated odds as they are (a back-office save after the step)', async () => {
  await reset(plans2026Saved()); await PK.migrateOdds();
  const cfg = await PK.config(true); const out = await PK.saveConfig(clone(cfg), null);
  assert.deepEqual(out.packs.find((p) => p.id === 'orbit').odds, [0, 0, 84.5, 12, 3, 0.5]);
  await db.q("DELETE FROM audit WHERE action='packs.config' AND id > $1 AND actor_id IS NULL", [auditFrom]);
});
