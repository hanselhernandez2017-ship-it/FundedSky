'use strict';
// Which trading engine a new prop account opens on: 'fs' (server/trade/engine.js) or 'pte' (the Paper Trading Engine, server/pte).
// Plan: /tmp/team/pte/plan.md, section 3, Option A (side by side). Called by bridge.openFor inside the purchase transaction.
//
// kv pte.mode = { mode: 'off' | 'staff' | 'all', reason, by, byName, at }, written only by the Back Office engine page
// (server/pte/adminapi.js POST /pte/mode, audited there) and read through its readMode() (a bare string is read too):
//   off    (default, and anything unreadable) nobody starts a new journey on PTE.
//   staff  only accounts of staff users (auth.STAFF roles).
//   all    every new prop account bought through an order.
// Rules, in order (pick):
//   0. A funded account always opens on our engine, also when its evaluation was on the engine and whatever the mode (owner decision 6,
//      plan section 5; owner Dec 29 and Dec 31 2026: funded stays on our engine until the owner says). Platform API v1 can trail the
//      closed balance (CLOSED_BALANCE_TRAILING; config.js builds it), but config.js blocks it with fundedOnEngine (kv pte.funded, off)
//      and payoutFloor (a payout adjustment would lower the line). Any snapshot whose engine config has a rule marked block (config.js)
//      stays on our engine too.
//      Lifting this is the owner's call once the engine can trail the closed balance.
//      The one exception (owner Dec 31 2026, built behind the switch): kv pte.funded is exactly { on: true }, the evaluation it comes
//      from ran on the engine, and no engine-config rule blocks the funded snapshot (blockedBy with fundedOnEngine on; today
//      config.js's payoutFloor still blocks, so this answers 'fs' until that one block is lifted). Then the funded account opens as a
//      NEW engine account (its own accountId fs-<funded id> and purchaseId; the evaluation's engine account is never reset or reused).
//   1. A Phase 2 account (parent_id) inherits the engine of the account it comes from, whatever the mode: one journey stays
//      on one engine from purchase to the pass, and turning the mode off (rollback) never strands a PTE journey half way.
//   2. Competition accounts stay on our engine (owner decision 4), and so does anything not opened from an order (packs, staff
//      seeding, prizes, mock data): their flows still write trade_accounts directly (lanes 17 / later).
//   3. The mode, then the user (staff mode), then the integration: with no saved key, secret and gateway, a new journey stays on our
//      engine (a queued account would wait forever).
// Never throws for a fresh journey: anything unexpected answers 'fs' with the reason, so a paid order is always fulfilled.

const db = require('../db');

// The integration is usable: key, secret and a gateway the client accepts (PTE_BASE outside production). Tests swap it (setConfigured).
let configured = async () => {
  const c = await require('../integrations').cfg('pte').catch(() => null);
  return !!(c && c.apiKey && c.apiSecret && require('./client').baseUrl(c));
};
function setConfigured(fn) { configured = typeof fn === 'function' ? fn : configured; }

// 'off' | 'staff' | 'all' from the Back Office setting; 'off' when it cannot be read
async function modeOf(q) { try { return (await require('./adminapi').readMode(q)).mode; } catch (e) { console.error('[pte] engine mode unreadable, treated as off:', e.message); return 'off'; } }

// The engine of the account a Phase 2 / funded account comes from: its trade account first, then accounts.engine. null: unknown.
async function parentEngine(q, parentId) {
  const r = await q.one('SELECT (SELECT t.engine FROM trade_accounts t WHERE t.fs_account=a.id) AS te, a.engine AS ae FROM accounts a WHERE a.id=$1', [String(parentId)]);
  if (!r) return null; return r.te || r.ae || 'fs';
}

let warned = false;
// the first engine-config rule that keeps this snapshot off the engine (config.js `block`), else null. A snapshot the config cannot
// be built for is left to bridge.openFor (a fresh journey opens on our engine with an alert; a Phase 2 refuses and is retried)
// opts: config.configFor options (fundedOnEngine for a funded snapshot). Rules listed by setTestUnblock are skipped (tests only).
function blockedBy(S, opts) {
  try { const m = require('./config').configFor(S, opts); const b = (m.unsupported || []).find((u) => u && u.block && !testUnblock.has(u.rule)); return b ? b.rule : null; } catch (e) { return null; }
}
// Tests only: engine-config blocks to skip (e.g. ['payoutFloor'] to run the funded flow on the fake engine). Refused in production.
let testUnblock = new Set();
function setTestUnblock(rules) {
  if (process.env.NODE_ENV === 'production') throw new Error('setTestUnblock is for tests only');
  testUnblock = new Set(Array.isArray(rules) ? rules.map(String) : []);
}
// The funded switch: kv pte.funded exactly { on: true } (owner Dec 29 / Dec 31 2026: off by default; anything else, or unreadable, is off)
async function fundedSwitchOn(q) {
  const r = await q.one("SELECT v FROM kv WHERE k='pte.funded'").catch(() => null); const v = r && r.v;
  return !!v && typeof v === 'object' && !Array.isArray(v) && v.on === true;
}
// c: the purchase transaction; a: the accounts row being written; S: rules.snapshotForTrade(cat, a). -> { engine, why }
async function pick(c, a, S) {
  const q = c || db;
  if (S && S.kind === 'funded') {
    const fromPte = !!(a && a.parent_id) && (await parentEngine(q, a.parent_id)) === 'pte';
    if (!fromPte) return { engine: 'fs', why: 'funded' };
    // the evaluation ran on the engine: a new engine account only with the switch on and nothing blocking the funded config
    const on = await fundedSwitchOn(q); const b = on ? blockedBy(S, { fundedOnEngine: true }) : 'fundedOnEngine';
    if (on && !b) return { engine: 'pte', why: 'funded' };
    // audited, so staff can see why the funded account is on SkyX
    await q.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['pte.funded_on_fs', String(a.id), JSON.stringify({ parent: String(a.parent_id), blocked: b, why: on ? `Funded accounts stay on SkyX while the engine config is blocked (${b})` : 'Funded accounts stay on SkyX until the owner turns funded on the engine on (owner decision 6)' })]);
    return { engine: 'fs', why: 'funded' };
  }
  if (a && a.parent_id) { const e = await parentEngine(q, a.parent_id); if (e === 'pte') { const b = blockedBy(S); return b ? { engine: 'fs', why: 'blocked:' + b } : { engine: 'pte', why: 'inherit' }; } if (e) return { engine: 'fs', why: 'inherit' }; }
  if (!a || !S || S.mode !== 'perps') return { engine: 'fs', why: 'not_perps' };
  if (S.kind === 'comp' || a.comp) return { engine: 'fs', why: 'comp' };
  if (S.kind !== 'eval' && S.kind !== 'funded') return { engine: 'fs', why: 'kind' };
  const mode = await modeOf(q);
  if (mode !== 'staff' && mode !== 'all') return { engine: 'fs', why: 'off' };
  if (!a.order_id) return { engine: 'fs', why: 'no_order' };
  if (mode === 'staff') {
    const u = await q.one('SELECT role FROM users WHERE id=$1', [a.user_id]);
    if (!u || !require('../auth').STAFF.includes(u.role)) return { engine: 'fs', why: 'not_staff' };
  }
  let ok = false; try { ok = await configured(); } catch (e) { ok = false; }
  if (!ok) { if (!warned) { warned = true; console.warn(`[pte] engine mode is ${mode} but the Trading Engine integration is not set up; new accounts stay on SkyX`); } return { engine: 'fs', why: 'not_configured' }; }
  const b = blockedBy(S); if (b) return { engine: 'fs', why: 'blocked:' + b };
  return { engine: 'pte', why: mode };
}

module.exports = { pick, modeOf, setConfigured, blockedBy, fundedSwitchOn, setTestUnblock };
