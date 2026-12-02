// Help Center: help.fundedsky.com (Intercom) is the one source of help articles. The trader dashboard's Support > Help Center
// shows the same collections and articles, read from a copy kept in kv 'cache.helpcenter'.
// - sync() reads every collection and published article from the Intercom REST API (the access token saved in Back Office >
//   Settings > Integrations > Intercom; it needs permission to read articles and the Help Center). The token is read through
//   I.cfg() at call time and is never logged, stored here or returned.
// - Article bodies are sanitized here (sanitize(), strict allowlist) before they are stored, so the copy never holds unsafe HTML.
// - The copy is refreshed in the background at most every 15 minutes (start()), and on demand from Back Office > Support > Help
//   Center (Refresh Now). When Intercom fails or is switched off, the last good copy keeps being served. No trader page waits on it.
// - FS_HELP_FIXTURE=<dir>: local copies only (never in production or on Railway). Reads <dir>/collections.json and articles.json
//   (the API's own shape) instead of calling Intercom. Example: tools/dev/fixtures/intercom-help.
const fs = require('fs');
const path = require('path');
const db = require('./db');
const I = require('./integrations');
const IC = require('./intercom');

const HOME = 'https://help.fundedsky.com/en/';
const KEY = 'cache.helpcenter';
const EVERY = 15 * 60 * 1000;
const isProd = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const fixtureDir = () => (!isProd() && process.env.FS_HELP_FIXTURE ? String(process.env.FS_HELP_FIXTURE) : '');

// ---------- sanitizer ----------
// Allowed tags and their attributes. Anything else is dropped (its text kept), except DROP tags, which go with everything inside.
const ALLOW = { p: [], br: [], h1: [], h2: [], h3: [], h4: [], ul: [], ol: [], li: [], b: [], strong: [], i: [], em: [], u: [], a: ['href'], img: ['src', 'alt', 'width', 'height'], table: [], thead: [], tbody: [], tr: [], th: [], td: [], blockquote: [], code: [], pre: [], hr: [], div: ['class'], span: [] };
const VOID = new Set(['br', 'hr', 'img']);
const DROP = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'noembed', 'template', 'svg', 'math', 'form', 'textarea', 'select', 'option', 'button', 'title', 'head', 'xmp', 'plaintext', 'noframes']);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':', tab: '\t', newline: '\n', sol: '/', lpar: '(', rpar: ')', period: '.', comma: ',' };
const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e) => { const k = e.toLowerCase(); if (k[0] === '#') { const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); try { return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; } catch (x) { return ''; } } return ENT[k] != null ? ENT[k] : m; });
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Text between tags: < and > are escaped; entities already in the text stay as they are (they can only ever show as text)
const escText = (s) => String(s).replace(/&(?!(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// A link to an article or collection on the Help Center: its id (and kind), from any language path
const HC_LINK = /^https?:\/\/help\.fundedsky\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(articles|collections)\/(\d+)/i;
function cleanUrl(v) { return decode(v).replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, ''); }
function attrsOf(s) { const out = {}; const re = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g; let m; while ((m = re.exec(s))) { const k = m[1].toLowerCase(); if (!(k in out)) out[k] = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] != null ? m[4] : ''; } return out; }
// ctx: { arts: Set of published article ids, cols: Set of collection ids } so Help Center links open inside the dashboard
function openTag(name, raw, ctx) {
  const a = attrsOf(raw); const keep = ALLOW[name]; const out = [];
  if (name === 'a') {
    const href = cleanUrl(a.href || '');
    if (/^mailto:[^\s<>"]+$/i.test(href)) out.push(['href', href]);
    else if (/^https?:\/\/[^\s<>"]+$/i.test(href)) {
      const hc = href.match(HC_LINK); const id = hc && hc[2]; const kind = hc && hc[1].toLowerCase();
      if (id && kind === 'articles' && ctx.arts && ctx.arts.has(id)) out.push(['href', '#support?art=' + id]);
      else if (id && kind === 'collections' && ctx.cols && ctx.cols.has(id)) out.push(['href', '#support?col=' + id]);
      else out.push(['href', href], ['target', '_blank'], ['rel', 'noopener']);
    }
  } else if (name === 'img') {
    const src = cleanUrl(a.src || ''); if (!/^https:\/\/[^\s<>"]+$/i.test(src)) return null;
    out.push(['src', src]); if (a.alt != null) out.push(['alt', decode(a.alt).slice(0, 300)]);
    for (const d of ['width', 'height']) if (/^\d{1,5}$/.test(String(a[d] || '').trim())) out.push([d, String(a[d]).trim()]);
    out.push(['loading', 'lazy']);
  } else if (name === 'div' && keep.includes('class')) { const c = String(a.class || '').replace(/[^A-Za-z0-9 _-]/g, ' ').split(/\s+/).filter((x) => /^intercom-/.test(x)).join(' ').slice(0, 80); if (c) out.push(['class', c]); }
  return (name === 'table' ? '<div class="hc-tw">' : '') + '<' + name + out.map(([k, v]) => ' ' + k + '="' + escAttr(v) + '"').join('') + '>';
}
// Tables sit in a scroll box (div.hc-tw) so a wide one never stretches a phone screen
const closeOf = (name) => (name === 'table' ? '</table></div>' : '</' + name + '>');
function sanitize(html, ctx) {
  ctx = ctx || {}; const s = String(html || ''); const res = []; const stack = [];
  const re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>?|<\?[^>]*>?|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<|[^<]+/g;
  let m;
  while ((m = re.exec(s))) {
    const tok = m[0];
    if (!m[2]) { if (tok[0] === '<' && tok.length > 1) continue; res.push(escText(tok)); continue; }
    const close = !!m[1]; const name = m[2].toLowerCase();
    if (DROP.has(name)) {
      // drop the element and everything up to its own closing tag (all of the rest when it is never closed)
      if (close) continue; const end = new RegExp('</' + name + '\\s*>', 'ig'); end.lastIndex = re.lastIndex; const e = end.exec(s); re.lastIndex = e ? end.lastIndex : s.length; continue;
    }
    if (!ALLOW[name]) continue;
    if (close) { const at = stack.lastIndexOf(name); if (at < 0) continue; while (stack.length > at) res.push(closeOf(stack.pop())); continue; }
    // a new list item, cell, row or paragraph ends the open one of the same kind, as browsers do
    if (['li', 'td', 'th', 'tr', 'p'].includes(name) && stack[stack.length - 1] === name) res.push(closeOf(stack.pop()));
    const t = openTag(name, m[3] || '', ctx); if (!t) continue; res.push(t);
    if (!VOID.has(name)) stack.push(name);
  }
  while (stack.length) res.push(closeOf(stack.pop()));
  // runs of empty paragraphs become one, and none at the start or the end
  const EMPTY = '<p>(?:\\s|&nbsp;|&#160;|<br>)*</p>';
  return res.join('').replace(new RegExp('(?:' + EMPTY + '\\s*){2,}', 'g'), '<p><br></p>').replace(new RegExp('^\\s*(?:' + EMPTY + '\\s*)+'), '').replace(new RegExp('(?:\\s*' + EMPTY + ')+\\s*$'), '').trim();
}
// Plain text of a sanitized body, for search
const textOf = (h) => decode(String(h || '').replace(/<(br|\/p|\/li|\/h\d|\/td|\/th|\/tr|\/div)>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

// ---------- reading Intercom ----------
async function apiGet(c, p) {
  let r; try { r = await fetch(IC.urlFor(c, p), { headers: { Authorization: 'Bearer ' + c.accessToken, Accept: 'application/json', 'Intercom-Version': IC.IC_VERSION }, signal: AbortSignal.timeout(15000) }); }
  catch (e) { throw new Error(`Could not reach Intercom (${(e && e.cause && e.cause.code) || (e && e.name === 'TimeoutError' ? 'timed out' : 'no answer')})`); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const first = (j.errors && j.errors[0]) || {};
    throw new Error(r.status === 401 ? 'Intercom rejected the access token. Check it in Settings > Integrations > Intercom.'
      : r.status === 403 ? 'The Intercom access token cannot read the Help Center. In the Intercom Developer Hub, give the app permission to read articles and Help Center collections.'
        : 'Intercom did not answer the Help Center request (' + String(first.message || first.code || r.status).slice(0, 160) + ').');
  }
  return j;
}
// Every page of a list endpoint (page-numbered: pages.page / pages.total_pages)
async function allPages(c, p) {
  const out = []; for (let page = 1; page <= 40; page++) {
    const j = await apiGet(c, `${p}?page=${page}&per_page=50`); const d = Array.isArray(j.data) ? j.data : []; out.push(...d);
    const pg = j.pages || {}; if (!d.length || !(Number(pg.total_pages) > page)) break;
  }
  return out;
}
async function fetchRaw() {
  const dir = fixtureDir();
  if (dir) { const rd = (f) => { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return Array.isArray(j) ? j : j.data || []; }; return { source: 'fixture', collections: rd('collections.json'), articles: rd('articles.json') }; }
  const c = await I.cfg('intercom'); if (!c || !c.accessToken) return null;
  const collections = await allPages(c, '/help_center/collections'); const articles = await allPages(c, '/articles');
  return { source: 'intercom', collections, articles };
}
// The copy the dashboard reads: top-level collections by order (articles in a sub-collection count under its top collection),
// published articles in the order the API returned them, bodies sanitized
function build(raw) {
  const cols = (raw.collections || []).filter((c) => c && c.id != null).map((c) => ({ id: String(c.id), parent: c.parent_id == null ? null : String(c.parent_id), name: decode(String(c.name || '')).slice(0, 200), description: decode(String(c.description || '')).slice(0, 500), url: String(c.url || ''), order: Number(c.order) || 0 }));
  const byId = new Map(cols.map((c) => [c.id, c]));
  const topOf = (id) => { let c = byId.get(id); for (let i = 0; c && c.parent && byId.has(c.parent) && i < 10; i++) c = byId.get(c.parent); return c || null; };
  const tops = cols.filter((c) => !c.parent || !byId.has(c.parent)).sort((a, b) => a.order - b.order);
  // The list endpoint can leave parent_id empty and give the collections only in parent_ids
  const parentOf = (a) => { const ids = [a.parent_id].concat(Array.isArray(a.parent_ids) ? a.parent_ids : []).filter((x) => x != null).map(String); return ids.find((x) => byId.has(x)) || null; };
  const pub = (raw.articles || []).filter((a) => a && a.state === 'published' && a.id != null && (a.parent_type == null || a.parent_type === 'collection') && parentOf(a)).map((a) => Object.assign({}, a, { parent_id: parentOf(a) }));
  const ctx = { arts: new Set(pub.map((a) => String(a.id))), cols: new Set(tops.map((c) => c.id)) };
  const articles = pub.map((a) => { const html = sanitize(a.body, ctx); const top = topOf(String(a.parent_id));
    return { id: String(a.id), title: decode(String(a.title || '')).slice(0, 300), description: decode(String(a.description || '')).slice(0, 600), collectionId: top.id, url: /^https:\/\//.test(String(a.url || '')) ? String(a.url) : HOME, updatedAt: Number.isFinite(Number(a.updated_at)) && Number(a.updated_at) > 0 ? new Date(Number(a.updated_at) * 1000).toISOString() : null, html, text: textOf(html).slice(0, 20000) }; });
  const collections = tops.map((c) => ({ id: c.id, name: c.name, description: c.description, url: /^https:\/\//.test(c.url) ? c.url : HOME, count: articles.filter((a) => a.collectionId === c.id).length })).filter((c) => c.count > 0);
  return { collections, articles };
}

// ---------- the copy ----------
let mem = null; let memAt = 0; let running = null;
const st = { lastTry: 0, error: '' };
async function load() {
  if (mem && Date.now() - memAt < 60000) return mem;
  const r = await db.one('SELECT v FROM kv WHERE k=$1', [KEY]).catch(() => null);
  mem = r && r.v && Array.isArray(r.v.articles) ? r.v : null; memAt = Date.now(); return mem;
}
// Reads Intercom (or the fixture) and saves the copy. A failure keeps the last good copy. One run at a time.
function sync(why) {
  if (running) return running;
  running = (async () => {
    st.lastTry = Date.now();
    try {
      const raw = await fetchRaw();
      if (!raw) { st.error = 'Intercom is switched off or has no access token, so the last copy is kept.'; return; }
      const b = build(raw); const old = await load();
      { const tally = (arr, f) => arr.reduce((o, x) => { const k = String(f(x)); o[k] = (o[k] || 0) + 1; return o; }, {}); const A = raw.articles || []; const C = raw.collections || []; const cids = new Set(C.map((c) => String(c.id)));
        st.raw = { collections: C.length, articles: A.length, states: tally(A, (x) => x && x.state), parentTypes: tally(A, (x) => x && x.parent_type), parentInCollections: A.filter((x) => x && cids.has(String(x.parent_id))).length, parentIdsInCollections: A.filter((x) => x && Array.isArray(x.parent_ids) && x.parent_ids.some((y) => cids.has(String(y)))).length, collectionParents: tally(C, (x) => (x && x.parent_id == null ? 'top' : 'child')), orderField: tally(C, (x) => (x && x.order != null ? 'set' : 'missing')) }; }
      if (!b.articles.length) throw new Error('Intercom answered but no published article matched a Help Center collection (see raw counts).');
      if (!b.articles.length && old && old.articles.length) throw new Error('Intercom returned no published articles, so the last copy is kept.');
      const v = { fetchedAt: new Date().toISOString(), source: raw.source, collections: b.collections, articles: b.articles };
      await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [KEY, JSON.stringify(v)]);
      mem = v; memAt = Date.now(); st.error = '';
      if (why !== 'timer') console.log(`[help] synced ${v.articles.length} articles in ${v.collections.length} collections (${v.source})`);
    } catch (e) {
      st.error = String((e && e.message) || 'Could not read the Help Center').slice(0, 300);
      console.error('[help] sync failed:', st.error);
    }
  })().finally(() => { running = null; }).then(() => status());
  return running;
}
// Background refresh: shortly after start, then every 15 minutes
let timer = null; let first = null;
function start() { if (timer) return; first = setTimeout(() => sync('timer').catch(() => {}), 15000); first.unref(); timer = setInterval(() => sync('timer').catch(() => {}), EVERY); timer.unref(); }
function stop() { clearTimeout(first); clearInterval(timer); timer = null; }

// ---------- what the app reads ----------
// Trader boot: the list only, no bodies
async function light() {
  const d = await load().catch(() => null);
  if (!d) return { home: HOME, at: null, collections: [], articles: [] };
  return { home: HOME, at: d.fetchedAt, collections: d.collections, articles: d.articles.map((a) => ({ id: a.id, title: a.title, description: a.description, collectionId: a.collectionId, url: a.url })) };
}
async function article(id) {
  const d = await load(); const a = d && d.articles.find((x) => x.id === String(id));
  return a ? { id: a.id, title: a.title, description: a.description, collectionId: a.collectionId, url: a.url, updatedAt: a.updatedAt, html: a.html } : null;
}
// Body-text search: ids of articles whose text has every word of the query
async function search(q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8); if (!words.length) return [];
  const d = await load(); if (!d) return [];
  return d.articles.filter((a) => { const t = (a.title + ' ' + a.description + ' ' + a.text).toLowerCase(); return words.every((w) => t.includes(w)); }).slice(0, 50).map((a) => a.id);
}
async function has(id) { const d = await load(); return !!(d && d.articles.some((a) => a.id === String(id))); }
// Back Office: when the copy was made, how many articles it has and whether the last refresh worked (no keys)
async function status() {
  const d = await load().catch(() => null); const on = !!fixtureDir() || !!(await I.cfg('intercom').then((c) => c && c.accessToken).catch(() => null));
  return { home: HOME, on, source: d ? d.source : null, at: d ? d.fetchedAt : null, articles: d ? d.articles.length : 0, collections: d ? d.collections.length : 0, lastTry: st.lastTry ? new Date(st.lastTry).toISOString() : null, error: st.error || '', raw: st.raw || null, running: !!running, order: d ? d.collections.map((c) => c.name) : [],
    list: d ? d.articles.map((a) => ({ id: a.id, title: a.title, collection: (d.collections.find((c) => c.id === a.collectionId) || {}).name || '', url: a.url })) : [] };
}

module.exports = { HOME, KEY, sanitize, textOf, build, sync, start, stop, light, article, search, has, status, load };
