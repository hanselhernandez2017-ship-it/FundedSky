// SkyX Copy Trading launch switch (owner, Dec 29 2026: deploy switched off; the owner turns it on once his lawyer approves the Terms).
//
//   kv trade.copy  { mode: 'off' | 'staff' | 'all', by?, at? }   (no row, or an unknown mode = 'off')
//   off:   nobody can start copying
//   staff: only traders whose login is staff (auth.STAFF: admin, support, risk, finance; not suspended or banned), so the owner can
//          try it on live with his own accounts
//   all:   everyone
// Written by GET/POST /api/admin/trade/copy-switch (server/trade/adminapi.js, admins only, reason + confirm, audit trade.copy.mode).
//
// Who reads it:
//   - copyapi.js: GET /api/trade/copy answers enabled (false: no Copy Trading in SkyX). Routes that start or extend copying (new group,
//     add a follower, switch one back on, resume) refuse with 403 { code: 'copy_off' }. Pause, switch off, remove and stop stay
//     open, so a trader who still has a group when it is switched off can always wind it down.
//   - copyfan.js: for a group whose owner isn't allowed, new opening orders (and the opening part of a flip, and a size increase on a
//     copied pending order) are skipped with code copy_off ("Copying Unavailable"); closes, reduce-only orders, cancels, TP / SL and
//     price moves are still copied, so followers are never left holding copied positions the leader closed.
// Read on every request and every copied action, so it is kept for a few seconds; the admin route calls clear() after a change.
'use strict';

const { HttpError } = require('../util');

const KEY = 'trade.copy';
const MODES = ['off', 'staff', 'all'];
const TTL = 3000;
const OFF_MSG = 'Copy Trading isn\'t available yet.';

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const norm = (v) => ({ mode: MODES.includes(obj(v).mode) ? obj(v).mode : 'off' });

let cache = null;
async function read(db) {
  if (cache && Date.now() - cache.at < TTL) return cache.v;
  const r = await (db || require('../db')).one('SELECT v FROM kv WHERE k=$1', [KEY]);
  const v = Object.assign(norm(r && r.v), r && r.v && r.v.at ? { by: r.v.by || null, at: r.v.at } : {});
  cache = { at: Date.now(), v }; users.clear(); return v;
}
const isStaff = (u) => !!(u && u.id && require('../auth').STAFF.includes(u.role) && u.status !== 'suspended' && u.status !== 'banned');
// may this user use Copy Trading under this mode (u: a users row with role and status)
const byMode = (mode, u) => mode === 'all' || (mode === 'staff' && isStaff(u));
// for a signed-in request (req.user has role and status). A setting that can't be read counts as off.
async function allowed(u, db) {
  let s; try { s = await read(db); } catch (e) { console.error('[copy] switch read', e && e.message); return false; }
  return byMode(s.mode, u);
}
// for the fan-out, which has only the group's owner id: the owner's role and status, kept as long as the mode
const users = new Map();
async function allowedFor(userId, db) {
  let s; try { s = await read(db); } catch (e) { console.error('[copy] switch read', e && e.message); return false; }
  if (s.mode !== 'staff') return s.mode === 'all';
  const k = +userId; const hit = users.get(k);
  if (hit && Date.now() - hit.at < TTL) return hit.ok;
  let u = null; try { u = await (db || require('../db')).one('SELECT id, role, status FROM users WHERE id=$1', [k]); } catch (e) { console.error('[copy] switch user', e && e.message); return false; }
  const ok = byMode(s.mode, u); users.set(k, { at: Date.now(), ok }); return ok;
}
const clear = () => { cache = null; users.clear(); };
// the refusal of a route that starts or extends copying
const refuse = () => { const e = new HttpError(403, OFF_MSG); e.apiCode = 'copy_off'; throw e; };

module.exports = { KEY, MODES, TTL, OFF_MSG, norm, read, clear, isStaff, byMode, allowed, allowedFor, refuse };
