// Session tokens of the local test users, for suites that call a running lane server as a given role.
// FS_<ROLE>_TOKEN (FS_ADMIN_TOKEN, FS_SUPPORT_TOKEN, FS_RISK_TOKEN, FS_FINANCE_TOKEN, FS_TRADER_TOKEN, FS_TRADER2_TOKEN) wins;
// otherwise the table in tools/dev/test-sessions.local.md (git-ignored, made with the local database; the first trader row is
// "trader", the second "trader2"). No tokens are written in the tests: they change whenever the local database is made again.
'use strict';
const fs = require('fs');
const path = require('path');

function load() {
  const out = {}; let rows = [];
  try {
    rows = fs.readFileSync(path.join(__dirname, '..', '..', 'dev', 'test-sessions.local.md'), 'utf8').split('\n')
      .map((l) => l.split('|').map((c) => c.trim())).filter((c) => c.length >= 5 && /^[a-z]+$/.test(c[1]) && c[3] && c[3] !== 'Token');
  } catch (e) { rows = []; }
  let n = 0;
  for (const c of rows) { const k = c[1] === 'trader' ? (++n === 1 ? 'trader' : 'trader' + n) : c[1]; if (!out[k]) out[k] = c[3]; }
  for (const k of ['admin', 'support', 'risk', 'finance', 'trader', 'trader2']) { const v = process.env['FS_' + k.toUpperCase() + '_TOKEN']; if (v) out[k] = v; }
  return out;
}
const TOK = load();
// tok('admin'): the token, or an error naming what to set
function tok(role) {
  if (!TOK[role]) throw new Error(`No ${role} session: set FS_${role.toUpperCase()}_TOKEN or list one in tools/dev/test-sessions.local.md.`);
  return TOK[role];
}
module.exports = { tok, TOK };
