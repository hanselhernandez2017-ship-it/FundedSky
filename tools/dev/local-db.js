// Is this DATABASE_URL a database on this machine? Used by dev tools and tests that write to (or lock) a database.
// The URL is read the way pg itself reads it (pg-connection-string), so ?host= and ?hostaddr= count, and an empty host falls back
// to PGHOST like pg does. Allowed: localhost, 127.0.0.1, ::1, or a Unix socket directory (a path starting with /). Never on Railway.
'use strict';
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const okHost = (h) => typeof h === 'string' && h !== '' && !h.includes(',') && (LOCAL.has(h.toLowerCase()) || h.startsWith('/'));
function check(url, env = process.env) {
  if (Object.keys(env).some((k) => /^RAILWAY_/.test(k))) return { ok: false, why: 'running on Railway' };
  if (env.NODE_ENV === 'production') return { ok: false, why: 'NODE_ENV is production' };
  let c; try { c = require('pg-connection-string').parse(String(url || '')); } catch (e) { return { ok: false, why: 'DATABASE_URL could not be read' }; }
  if (!url) return { ok: false, why: 'DATABASE_URL is not set' };
  const host = c.host || env.PGHOST || 'localhost';
  if (!okHost(host)) return { ok: false, why: `host ${host} is not local` };
  if (c.hostaddr != null && c.hostaddr !== '' && !okHost(c.hostaddr)) return { ok: false, why: `hostaddr ${c.hostaddr} is not local` };
  return { ok: true, host, database: c.database || '' };
}
module.exports = { check };
