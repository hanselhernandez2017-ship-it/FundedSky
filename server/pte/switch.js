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
//   1. A Phase 2 or funded account (parent_id) inherits the engine of the account it comes from, whatever the mode: one journey stays
//      on one engine from purchase to payout, and turning the mode off (rollback) never strands a PTE journey half way.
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
// c: the purchase transaction; a: the accounts row being written; S: rules.snapshotForTrade(cat, a). -> { engine, why }
async function pick(c, a, S) {
  const q = c || db;
  if (a && a.parent_id) { const e = await parentEngine(q, a.parent_id); if (e) return { engine: e === 'pte' ? 'pte' : 'fs', why: 'inherit' }; }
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
  if (!ok) { if (!warned) { warned = true; console.warn(`[pte] engine mode is ${mode} but the Trading Engine integration is not set up; new accounts stay on FundedSky Trade`); } return { engine: 'fs', why: 'not_configured' }; }
  return { engine: 'pte', why: mode };
}

module.exports = { pick, modeOf, setConfigured };
