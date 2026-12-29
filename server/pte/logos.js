'use strict';
// Market logos from the Paper Trading Engine's instrument list (GET /v1/instruments), served to browsers from our own server.
//
// The engine's field name is not in the spec we have, so a logo is taken from the first of FIELDS present on an instrument that
// holds a usable value: a string, or an object { url }. Usable means one of:
//   - an https address on port 443 to a public host name (no localhost, .local, .internal, private or reserved IP, user name or
//     password): read with the public guarded fetch below, with no credentials
//   - a path on the engine (/v1/instruments/AAPL-PERP/icon; the engine's iconUrl is this shape): an ENGINE address, resolved against
//     the configured engine base (with its path prefix) and read only through the PTE client's own transport (client.asset): the
//     configured, already trusted engine host and port, with the platform token when the path is under the API (/v1/...), with
//     no credentials otherwise. A redirect from the engine is read with the public guarded fetch, with no credentials.
//   - a data:image/png|svg+xml|webp;base64 address under DATA_MAX bytes server/pte/market.js passes each listed instrument here (setList) with our market id; browsers only ever
// see url(id) = /api/trade/logo/<our id>?v=<hash of the source>, never the engine's address.
//
// serve(id) (GET /api/trade/logo/:id, server/trade/api.js) reads the image once and keeps it in memory for TTL_MS (failures for
// FAIL_MS):
//   - the connection's own DNS lookup refuses any name with a private, loopback, link-local or reserved address
//     (netguard.guardedLookup: no DNS rebinding window); IP literals are checked before connecting
//   - at most MAX_REDIRECTS redirects, each address checked again the same way (https only)
//   - TIMEOUT_MS for the whole read, at most MAX_BYTES (refused while streaming), at most CONCURRENCY reads at once
//   - the content type must be png, jpeg, webp or svg+xml AND the bytes must look like that type (served with the type we sniffed)
//   - an SVG with script, event handlers, foreignObject, entities, javascript: or any outside reference is refused; the route also
//     sends Content-Security-Policy default-src 'none' with sandbox and X-Content-Type-Options nosniff
// No key, token or header of ours is ever sent to a logo host other than the configured engine host.
//
// Since Dec 28 2026 the engine's AAPL-PERP is our XYZ-AAPL-PERP (server/pte/instruments.js), the same id our own feed uses, so a
// stock, index or commodity finds its logo under its own id. Two fallbacks stay, harmless: a dex market with no logo of its own
// uses <SYM>-PERP's when <SYM> is a stock, index or commodity of that dex (a list set with old ids), and an old id (an
// /api/trade/logo/AAPL-PERP address a browser kept) finds the logo of its current id. Crypto never aliases.
const https = require('https');
const crypto = require('crypto');
const NG = require('../netguard');
const PI = require('./instruments');
const INS = require('../trade/instruments');

const FIELDS = ['logoUrl', 'logo', 'iconUrl', 'icon', 'image', 'imageUrl'];
const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const DATA_TYPES = ['image/png', 'image/svg+xml', 'image/webp'];
const MAX_BYTES = 256 * 1024;
const DATA_MAX = 64 * 1024;
const URL_MAX = 2048;
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;
const TTL_MS = 24 * 3600e3;
const FAIL_MS = 10 * 60e3;
const CACHE_MAX = 32 * 1024 * 1024;
const CONCURRENCY = 4;
// a path on the engine (the same shape server/pte/client.js assetPath reads)
const ENGINE_PATH_RE = /^\/[A-Za-z0-9._~%:@+,=-][A-Za-z0-9._~%:@+,=/-]*(\?[A-Za-z0-9._~%:@+,=&/-]*)?$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const refuse = (why) => Object.assign(new Error(why), { code: 'LOGO_REFUSED' });

// A field's value as a string, or null when it has no usable shape (a string, or { url })
function valueOf(v) {
  if (typeof v === 'string') return v.trim() || null;
  if (isObj(v) && typeof v.url === 'string') return v.url.trim() || null;
  return null;
}

// Is this a logo address we may use? -> { ok: true, kind: 'https' | 'data', url } or { ok: false, why }
function check(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return { ok: false, why: 'empty' };
  if (/^data:/i.test(s)) {
    const m = /^data:(image\/(?:png|svg\+xml|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(s);
    if (!m) return { ok: false, why: 'data address not png, svg or webp base64' };
    if (Math.floor(m[2].length * 3 / 4) > DATA_MAX) return { ok: false, why: 'data address too large' };
    return { ok: true, kind: 'data', url: s };
  }
  if (s.length > URL_MAX) return { ok: false, why: 'address too long' };
  if (/[\s\x00-\x1f\x7f\\]/.test(s)) return { ok: false, why: 'address has spaces or control characters' };
  if (s.startsWith('/') && !s.startsWith('//')) {
    const bare = s.split('?')[0];
    if (!ENGINE_PATH_RE.test(s) || /\/\/|(^|\/)\.\.?(\/|$)/.test(bare) || /%2e|%2f|%5c/i.test(bare)) return { ok: false, why: 'relative path with characters we do not read' };
    return { ok: true, kind: 'engine', url: s };
  }
  let u; try { u = new URL(s); } catch (e) { return { ok: false, why: 'not an address' }; }
  if (u.protocol !== 'https:') return { ok: false, why: 'not https' };
  if (u.username || u.password) return { ok: false, why: 'address has a user name or password' };
  if (u.port !== '' && u.port !== '443') return { ok: false, why: 'port other than 443' };
  if (!NG.publicHost(u.hostname.toLowerCase())) return { ok: false, why: 'private or local host' };
  return { ok: true, kind: 'https', url: u.href };
}

// The logo of one engine instrument: { field, url, kind } for the first field that is present and usable, or
// { field, why } naming the first field present when none is usable, or null when the instrument has none of FIELDS.
function pick(x) {
  if (!isObj(x)) return null;
  let first = null;
  for (const f of FIELDS) {
    if (x[f] == null || x[f] === '') continue;
    const v = valueOf(x[f]); const c = v ? check(v) : { ok: false, why: 'not a string or { url }' };
    if (c.ok) return { field: f, url: c.url, kind: c.kind };
    if (!first) first = { field: f, why: c.why };
  }
  return first;
}

// sources in describe(): how each usable logo is read
const SOURCE = { engine: 'relative path, resolved against engine base', https: 'https address (public fetch, no credentials)', data: 'data address' };
// For Back Office › Trading Engine › Run Diagnostics: the field names of the first instrument, which logo field was found and for
// how many instruments, and why the others were refused. Never an address (it could carry a signed query).
function describe(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(isObj);
  const fields = list.length ? Object.keys(list[0]).slice(0, 60).map((k) => String(k).slice(0, 40)) : [];
  const logoFields = {}; const refused = {}; const sources = {}; let withLogo = 0;
  for (const x of list) {
    const p = pick(x); if (!p) continue;
    logoFields[p.field] = (logoFields[p.field] || 0) + 1;
    if (p.url) { withLogo++; sources[SOURCE[p.kind]] = (sources[SOURCE[p.kind]] || 0) + 1; } else refused[p.why] = (refused[p.why] || 0) + 1;
  }
  const top = Object.keys(logoFields).sort((a, b) => logoFields[b] - logoFields[a])[0] || null;
  return { fields, checked: FIELDS, logoField: top, logoFields, withLogo, sources, refused, total: list.length };
}

// The image type the bytes really are, or null
function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  const head = buf.slice(0, 1024).toString('utf8').replace(/^\uFEFF/, '').replace(/^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>[]*>\s*)?/i, '');
  return /^<svg[\s>]/i.test(head) ? 'image/svg+xml' : null;
}

// True when an SVG has nothing that runs or reaches outside: no script, event handler, foreignObject, embedded document,
// entity, javascript: or outside reference (href / xlink:href only to #ids or data:image/png|jpeg|webp; url() only to #ids)
function svgSafe(text) {
  const s = String(text);
  if (/<script|<foreignObject|<iframe|<embed|<object|<!ENTITY|<\?xml-stylesheet|<style[^>]*>[^<]*@import|javascript:|vbscript:/i.test(s)) return false;
  if (/\son[a-z]+\s*=/i.test(s)) return false;
  const refs = s.match(/\b(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi) || [];
  for (const r of refs) { const v = r.replace(/^[^=]*=\s*/, '').replace(/^["']|["']$/g, '').trim(); if (!/^#[\w.-]*$/.test(v) && !/^data:image\/(?:png|jpeg|webp);base64,/i.test(v)) return false; }
  const urls = s.match(/url\(\s*([^)]*)\)/gi) || [];
  for (const r of urls) { const v = r.replace(/^url\(\s*/i, '').replace(/\)$/, '').replace(/^["']|["']$/g, '').trim(); if (!/^#[\w.-]*$/.test(v)) return false; }
  return true;
}

// Check fetched or decoded bytes: -> { type, body } or throws LOGO_REFUSED
function accept(body, declared) {
  if (!Buffer.isBuffer(body) || !body.length) throw refuse('empty image');
  if (body.length > MAX_BYTES) throw refuse('image too large');
  const d = String(declared || '').split(';')[0].trim().toLowerCase();
  if (!TYPES.includes(d)) throw refuse('content type ' + (d || 'none').slice(0, 40) + ' is not png, jpeg, webp or svg');
  const real = sniff(body);
  if (!real || real !== d) throw refuse('the bytes are not a ' + d);
  if (real === 'image/svg+xml' && !svgSafe(body.toString('utf8'))) throw refuse('svg with script or outside references');
  return { type: real, body };
}

function fromData(url) {
  const m = /^data:(image\/(?:png|svg\+xml|webp));base64,(.+)$/i.exec(url);
  if (!m || !DATA_TYPES.includes(m[1].toLowerCase())) throw refuse('bad data address');
  const body = Buffer.from(m[2], 'base64'); if (body.length > DATA_MAX) throw refuse('data address too large');
  return accept(body, m[1].toLowerCase());
}

// GET an https image with the guards above. opts.request / opts.lookup are for tests (defaults: https.request and
// netguard.guardedLookup). Resolves to { status, type, body } for a 200, rejects LOGO_REFUSED for anything else.
function fetchImage(url, opts = {}) {
  const request = opts.request || https.request; const lookup = opts.lookup || NG.guardedLookup;
  const maxBytes = opts.maxBytes || MAX_BYTES; const deadline = Date.now() + (opts.timeoutMs || TIMEOUT_MS);
  const hop = (addr, left) => new Promise((resolve, reject) => {
    const c = check(addr); if (!c.ok || c.kind !== 'https') return reject(refuse(c.ok ? 'not https' : c.why));
    let u; try { u = NG.hookUrl(c.url); } catch (e) { return reject(refuse('private or local host')); }
    const host = u.hostname.replace(/^\[|\]$/g, '');
    let done = false; let req = null;
    const fin = (fn, v) => { if (done) return; done = true; clearTimeout(tm); if (fn === reject && req) req.destroy(); fn(v); };
    const tm = setTimeout(() => fin(reject, refuse('timed out')), Math.max(1, deadline - Date.now()));
    try {
      req = request({ host, servername: require('net').isIP(host) ? undefined : host, port: 443, path: u.pathname + u.search, method: 'GET', agent: false, lookup,
        headers: { 'User-Agent': 'SkyX-logo/1', Accept: TYPES.join(', ') } }, (res) => {
        const st = res.statusCode;
        if ([301, 302, 303, 307, 308].includes(st)) {
          res.resume(); const loc = res.headers.location;
          if (!loc || left <= 0) return fin(reject, refuse(loc ? 'too many redirects' : 'redirect without an address'));
          let next; try { next = new URL(String(loc), c.url).href; } catch (e) { return fin(reject, refuse('bad redirect address')); }
          clearTimeout(tm); done = true; return hop(next, left - 1).then(resolve, reject);
        }
        if (st !== 200) { res.resume(); return fin(reject, refuse('answered ' + st)); }
        const len = Number(res.headers['content-length']);
        if (len > maxBytes) { res.resume(); return fin(reject, refuse('image too large')); }
        const parts = []; let n = 0;
        res.on('data', (b) => { n += b.length; if (n > maxBytes) { fin(reject, refuse('image too large')); return; } parts.push(b); });
        res.on('end', () => fin(resolve, { status: st, type: String(res.headers['content-type'] || ''), body: Buffer.concat(parts) }));
        res.on('error', (e) => fin(reject, refuse('read failed: ' + (e.code || e.message))));
      });
      req.on('error', (e) => fin(reject, e && e.code === 'FS_REFUSED' ? refuse('private or local host') : refuse('connection failed: ' + String((e && (e.code || e.message)) || '').slice(0, 60))));
      req.end();
    } catch (e) { fin(reject, refuse('request failed')); }
  });
  return hop(url, MAX_REDIRECTS);
}

// Read an engine path (check() kind 'engine') through the PTE client's own transport (client.asset: configured engine host only;
// the platform token for /v1/... paths, none otherwise). A redirect goes to publicFetch (the guarded public read, no credentials):
// credentials never follow a redirect, and a redirect back to a private or plain-http address is refused there.
// Engine failures that may pass (not connected, timeout, network, rate limit) are marked transient.
const REDIRECTS = [301, 302, 303, 307, 308];
async function fromEngine(path, engineFetch, publicFetch) {
  let g;
  try { g = await engineFetch(path, { maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS }); } catch (e) {
    const code = String((e && e.code) || 'ERROR');
    const why = code === 'TOO_LARGE' ? 'image too large' : code === 'BAD_PATH' ? 'not a path we read from the engine' : 'engine ' + code.toLowerCase().replace(/_/g, ' ');
    throw Object.assign(refuse(why), { transient: ['NOT_CONFIGURED', 'TIMEOUT', 'NETWORK', 'RATE_LIMITED'].includes(code) });
  }
  if (REDIRECTS.includes(g.status)) {
    let next; try { next = new URL(String(g.location || ''), g.url).href; } catch (e) { throw refuse('engine redirect without a usable address'); }
    if (!g.location) throw refuse('engine redirect without a usable address');
    return publicFetch(next);
  }
  if (g.status !== 200) throw Object.assign(refuse('engine answered ' + g.status), { transient: g.status >= 500 });
  return g;
}

const hashOf = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);

function create(deps) {
  const o = Object.assign({ fetch: (u) => fetchImage(u), engineFetch: (p, lim) => require('./client').asset(p, lim), transientMs: 60e3, now: () => Date.now(), ttlMs: TTL_MS, failMs: FAIL_MS, cacheMax: CACHE_MAX, concurrency: CONCURRENCY, log: (s) => console.error(s) }, deps || {});
  let src = new Map(); // our id -> { url, kind, field, v }
  const cache = new Map(); // our id -> { url, ok, type, body, exp, why }
  const inflight = new Map(); // our id -> promise
  let bytes = 0; let running = 0; const queue = [];
  const slot = () => new Promise((res) => { if (running < o.concurrency) { running++; res(); } else queue.push(res); });
  const free = () => { const n = queue.shift(); if (n) n(); else running--; };
  const drop = (id) => { const c = cache.get(id); if (c) { bytes -= c.body ? c.body.length : 0; cache.delete(id); } };
  const keep = (id, e) => {
    drop(id); cache.set(id, e); bytes += e.body ? e.body.length : 0;
    // oldest first until the cache fits
    for (const k of cache.keys()) { if (bytes <= o.cacheMax) break; if (k !== id) drop(k); }
  };

  // { our id: ?v hash } of the current map (what server/trade/offered.js keeps in kv; no address, no image)
  const snapshot = () => Object.fromEntries([...src].map(([id, s]) => [id, s.v]));
  // a saved snapshot after a restart: listed at once, readable only after the next list read gives the addresses
  function restore(map) {
    if (src.size || !isObj(map)) return;
    for (const [id, v] of Object.entries(map)) if (INS.ID_RE.test(id) && /^[0-9a-f]{12}$/.test(v)) src.set(id, { url: null, v });
  }
  // true for a restored logo whose address is not known yet
  const pending = (mid) => { const id = keyOf(mid); return !!id && !src.get(id).url; };

  // pairs: [[our id, engine instrument], ...] for every instrument that became a market of ours
  function setList(pairs) {
    const next = new Map();
    for (const [id, x] of Array.isArray(pairs) ? pairs : []) { const p = pick(x); if (p && p.url) next.set(id, { url: p.url, kind: p.kind, field: p.field, v: hashOf(p.url) }); }
    for (const id of [...cache.keys()]) { const n = next.get(id); if (!n || n.url !== cache.get(id).url) drop(id); }
    src = next;
    if (Array.isArray(pairs) && pairs.length && api.onList) api.onList(snapshot());
  }
  // the id whose logo a market shows: its own, or for a stock / index / commodity on a dex (XYZ-AAPL-PERP) its symbol's (AAPL-PERP)
  const keyOf = (id) => {
    if (src.has(id)) return id;
    const c = PI.canon(id); if (c !== id && src.has(c)) return c;
    const p = PI.parseOurs(id); if (!p || !p.dex || !INS.catOf(p.dex.toLowerCase(), p.sym)) return null;
    return src.has(p.sym + '-PERP') ? p.sym + '-PERP' : null;
  };
  const has = (id) => !!keyOf(id);
  // the address browsers use, or null; ?v changes when the engine's address does, so browsers may keep the image for a day
  // (null while a read of this address has just failed, so browsers stop asking until it is tried again after failMs)
  const url = (mid) => { const id = keyOf(mid); if (!id) return null; const s = src.get(id); if (!s) return null; const c = cache.get(id); if (c && !c.ok && c.url === s.url && o.now() < c.exp) return null; return '/api/trade/logo/' + encodeURIComponent(id) + '?v=' + s.v; };
  // -> { type, body, v } or null (no logo, or the image could not be used; the reason is logged once per address)
  async function serve(mid) {
    const id = keyOf(mid); if (!id) return null;
    const s = src.get(id); if (!s || !s.url) return null;
    const c = cache.get(id);
    if (c && c.url === s.url && o.now() < c.exp) return c.ok ? { type: c.type, body: c.body, v: s.v } : null;
    if (inflight.has(id)) return inflight.get(id);
    const p = (async () => {
      let e;
      try {
        let r;
        if (s.kind === 'data') r = fromData(s.url);
        else { await slot(); try { const g = s.kind === 'engine' ? await fromEngine(s.url, o.engineFetch, o.fetch) : await o.fetch(s.url); r = accept(g.body, g.type); } finally { free(); } }
        e = { url: s.url, ok: true, type: r.type, body: r.body, exp: o.now() + o.ttlMs };
      } catch (err) {
        const why = err && err.code === 'LOGO_REFUSED' ? err.message : 'failed';
        if (!c || c.why !== why || c.url !== s.url) o.log('[pte] logo ' + id + ' (' + s.field + '): ' + why);
        e = { url: s.url, ok: false, why, exp: o.now() + (err && err.transient ? Math.min(o.transientMs, o.failMs) : o.failMs) };
      }
      // the list may have changed while reading: keep the answer only for the address it was read from
      if (src.get(id) && src.get(id).url === s.url) keep(id, e);
      return e.ok ? { type: e.type, body: e.body, v: s.v } : null;
    })().finally(() => inflight.delete(id));
    inflight.set(id, p);
    return p;
  }
  const stats = () => ({ logos: src.size, cached: [...cache.values()].filter((c) => c.ok).length, failed: [...cache.values()].filter((c) => !c.ok).length, bytes });
  function clear() { src = new Map(); cache.clear(); inflight.clear(); bytes = 0; }
  const api = { setList, has, url, serve, stats, clear, snapshot, restore, pending, onList: null };
  return api;
}

// the shared instance is the object create() returns (onList is set on it)
module.exports = Object.assign(create(), { create, FIELDS, TYPES, MAX_BYTES, DATA_MAX, pick, check, describe, sniff, svgSafe, accept, fetchImage });
