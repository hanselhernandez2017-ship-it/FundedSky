// Offline IP to place lookup for web analytics (docs/plans/web-analytics.md, section 1).
// Data: DB-IP "IP to City Lite" (https://db-ip.com), licensed CC BY 4.0, from the npm package @ip-location-db/dbip-city-mmdb
// (an optional dependency, pinned). The attribution is on the Credits page (/attributions) and must also show wherever the
// back office displays places (Traffic › Audience).
// The two files (IPv4 about 63 MB, IPv6 about 71 MB) are read into memory in the background (warm(), called when the server
// starts, or by the first lookup); lookups never wait for them and answer null until a file is in. Then each lookup takes a few
// microseconds. WA_GEO_DIR can point at a folder holding newer dbip-city-ipv4.mmdb and
// dbip-city-ipv6.mmdb files. WA_GEO=off turns lookups off. When the data is missing, every lookup answers null and the
// collector keeps working without places. The address is never stored: only country, region and city come out of here.
const fs = require('fs');
const path = require('path');

// One copy per process, even if this file were loaded twice (kept on a process-wide symbol). mmdb-lib reads straight from the
// file's buffer, so the buffer is the only copy of the data (nothing is parsed into a second structure).
const STORE = global[Symbol.for('fundedsky.wa.geo')] || (global[Symbol.for('fundedsky.wa.geo')] = { R: { v4: undefined, v6: undefined }, LOADING: {} });
const R = STORE.R; const LOADING = STORE.LOADING;
let warned = false;
function dir() {
  if (process.env.WA_GEO_DIR) return process.env.WA_GEO_DIR;
  try { return path.dirname(require.resolve('@ip-location-db/dbip-city-mmdb/package.json')); } catch (e) { return null; }
}
// Starts reading one file (once); a file that is missing or broken leaves lookups of that kind off (null)
function load(kind) {
  if (R[kind] !== undefined || LOADING[kind]) return LOADING[kind] || Promise.resolve(R[kind]);
  LOADING[kind] = (async () => {
    try {
      const d = dir(); if (!d) throw new Error('the DB-IP package is not installed');
      const { Reader } = require('mmdb-lib');
      R[kind] = new Reader(await fs.promises.readFile(path.join(d, `dbip-city-${kind === 'v4' ? 'ipv4' : 'ipv6'}.mmdb`)));
    } catch (e) { R[kind] = null; if (!warned) { warned = true; console.error('[wa] geo lookup off:', e.message); } }
    LOADING[kind] = null; return R[kind];
  })();
  return LOADING[kind];
}
function reader(kind) { if (R[kind] === undefined) load(kind); return R[kind] || null; }
const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
// private, loopback and link-local addresses have no place
const privateV4 = (ip) => { const m = V4.exec(ip); if (!m) return true; const a = +m[1]; const b = +m[2]; return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a >= 224 || (a === 100 && b >= 64 && b <= 127); };
const privateV6 = (ip) => /^(::1?|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i.test(ip);
const txt = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

// ip: req.ip. Returns { country: 'US', region: 'California', city: 'Mountain View' } or null.
function lookup(ip) {
  if (process.env.WA_GEO === 'off') return null;
  let a = String(ip || '').trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (/^::ffff:/i.test(a) && V4.test(a.slice(7))) a = a.slice(7);
  let r = null;
  try {
    if (V4.test(a)) { if (privateV4(a)) return null; const db = reader('v4'); r = db && db.get(a); }
    else if (a.includes(':')) { if (privateV6(a)) return null; const db = reader('v6'); r = db && db.get(a); }
  } catch (e) { return null; }
  if (!r) return null;
  const country = txt(r.country_code, 2); if (!country || !/^[A-Z]{2}$/.test(country) || country === 'ZZ') return null;
  return { country, region: txt(r.state1, 80), city: txt(r.city, 80) };
}
// Reads both files in the background (the worker calls this when the server starts). Resolves when both are in (or failed).
const warm = () => (process.env.WA_GEO === 'off' ? Promise.resolve() : Promise.all([load('v4'), load('v6')]).then(() => undefined));
const info = () => ({ source: 'DB-IP IP to City Lite', licence: 'CC BY 4.0', url: 'https://db-ip.com', loaded: { v4: !!R.v4, v6: !!R.v6 } });

module.exports = { lookup, warm, info };
