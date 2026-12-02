// Marketing board API: /api/admin/mk/* (docs/plans/marketing-board.md, sections 2.2 and 2.3).
// Mounted by mk_track.mount() behind auth.needStaff, before the main /api/admin router. Each marketing module adds its own
// routes through routes(r, ctx); a module that is not there yet (another lane) is skipped.
//
// ctx = { h, need, bad, clean, audit }
//   h(fn)                 the server's route wrapper (JSON answer, plain-English errors)
//   need(user, ...roles)  admin always passes; otherwise the user's role must be one of roles, or 403.
//                         The last argument may be { msg } to choose the 403 wording,
//                         e.g. need(req.user, { msg: 'Only admins can see marketing journeys.' })
//   bad(msg, status)      throw a plain-English error (util.bad)
//   clean(value, max)     trim and cap a text input (util.clean)
//   audit(actorId, action, target, meta)   core.audit; actions are named 'mk.*'
const express = require('express');
const core = require('./core');
const { bad, clean } = require('./util');

const MODULES = ['mk_track', 'mk_attr', 'mk_insights', 'mk_send', 'mk_spend'];
const ROLE_LABEL = { finance: 'finance', support: 'support', risk: 'risk' };

function need(u, ...roles) {
  const last = roles[roles.length - 1]; const opt = last && typeof last === 'object' ? roles.pop() : {};
  if (u && (u.role === 'admin' || roles.includes(u.role))) return;
  const who = ['admins'].concat(roles.map((r) => ROLE_LABEL[r] || r)).join(' and ');
  bad(opt.msg || `Only ${who} can use this part of the Marketing board.`, 403);
}
const audit = (actorId, action, target, meta) => core.audit(actorId, action, target, meta);

// Loads each marketing module that exists. A missing file is normal while lanes are being built; a file that exists but fails
// to load (a syntax error) or whose routes() throws is logged, and the rest of the board keeps working.
function load(r, ctx) {
  const loaded = [];
  for (const name of MODULES) {
    try { require.resolve('./' + name); } catch (e) { continue; }
    try {
      const m = require('./' + name);
      if (!m || typeof m.routes !== 'function') continue;
      m.routes(r, ctx); loaded.push(name);
    } catch (e) { console.error('[mk] ' + name + ' routes not loaded:', e && e.message); }
  }
  return loaded;
}

function router(h) {
  const r = express.Router();
  const ctx = { h, need, bad, clean, audit };
  let loaded = [];
  // Which marketing modules are loaded (admin only)
  r.get('/ping', h(async (req) => { need(req.user, { msg: 'Only admins can see the Marketing board status.' }); return { ok: true, modules: loaded }; }));
  loaded = load(r, ctx);
  return r;
}

module.exports = { router, need, MODULES };
