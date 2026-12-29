// SkyX News tab: headlines from public RSS / Atom feeds. We keep the title, the source, the link and the published time only:
// no article text, no summaries, no pictures; a click opens the publisher's own page.
// Sources are only those we are allowed to show (docs/areas/trade.md "News and calendar sources"). Add one by adding a row to
// SOURCES after its terms are cleared. The list is kept in kv 'trade.news' so a restart starts with headlines.
'use strict';

const PULL = require('./pull');

const SOURCES = [
  { id: 'fed', name: 'Federal Reserve', domain: 'federalreserve.gov', url: 'https://www.federalreserve.gov/feeds/press_all.xml' },
  { id: 'sec', name: 'SEC', domain: 'sec.gov', url: 'https://www.sec.gov/news/pressreleases.rss' },
  { id: 'cftc', name: 'CFTC', domain: 'cftc.gov', url: 'https://www.cftc.gov/RSS/RSSGP/rssgp.xml' },
  { id: 'bls', name: 'BLS', domain: 'bls.gov', url: 'https://www.bls.gov/feed/bls_latest.rss' },
  { id: 'bea', name: 'BEA', domain: 'bea.gov', url: 'https://apps.bea.gov/rss/rss.xml' },
  { id: 'eia', name: 'EIA', domain: 'eia.gov', url: 'https://www.eia.gov/rss/todayinenergy.xml' }
];

const KV = 'trade.news';
const EVERY_MS = 3 * 60 * 1000;
const KEEP_MS = 60 * 86400e3;
const PER_SOURCE = 60;
const MAX_OUT = 120;

// ---------- reading a feed ----------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '\u2013', mdash: '\u2014', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c', hellip: '\u2026' };
const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 31 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
});
const textOf = (s) => {
  const raw = String(s || '');
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  // entities first, then tags (an escaped "<b>" in a title is markup too), then what was escaped twice
  return decode(decode(cdata ? cdata[1] : raw).replace(/<\/?[a-z][^>]*>/gi, '')).replace(/[\s\u0000-\u001f]+/g, ' ').trim();
};
const tag = (block, name) => { const m = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i').exec(block); return m ? m[1] : ''; };
// RSS: <link>url</link>. Atom: <link rel="alternate" href="url"/> (or one with no rel).
function linkOf(block) {
  const atom = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map((m) => m[1]).filter((a) => /\bhref\s*=/.test(a));
  const pick = atom.find((a) => /\brel\s*=\s*["']alternate["']/i.test(a)) || atom.find((a) => !/\brel\s*=/i.test(a));
  if (pick) { const h = /\bhref\s*=\s*(["'])([\s\S]*?)\1/i.exec(pick); if (h) return decode(h[2]).trim(); }
  return textOf(tag(block, 'link'));
}
// the items of an RSS 2.0, RSS 1.0 or Atom feed as { title, link, date } (strings as written); no description is read
function parseFeed(xml) {
  const s = String(xml || '').replace(/<!--[\s\S]*?-->/g, '');
  const blocks = s.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) || [];
  return blocks.map((b) => ({ title: textOf(tag(b, 'title')), link: linkOf(b), date: textOf(tag(b, 'pubDate') || tag(b, 'dc:date') || tag(b, 'published') || tag(b, 'updated')) }));
}

// ---------- cleaning and de-duplicating ----------
// the link as an https address on the source's own domain, without tracking parameters; null otherwise
function cleanLink(link, source) {
  let u; try { u = new URL(String(link), source.url); } catch (e) { return null; }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !PULL.hostOk(u.hostname.toLowerCase(), source.domain)) return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_)/i.test(k)) u.searchParams.delete(k);
  return u.href.length <= 600 ? u.href : null;
}
function toItems(raw, source, now = Date.now()) {
  const out = [];
  for (const r of raw) {
    const url = cleanLink(r.link, source);
    const time = Date.parse(r.date);
    const title = r.title.length > 240 ? r.title.slice(0, 239) + '\u2026' : r.title;
    // no readable time, or one in the future (a scheduled release listed early): left out rather than shown with a made up time
    if (!url || !title || !Number.isFinite(time) || time > now + 10 * 60000 || time < now - KEEP_MS) continue;
    out.push({ source: source.id, title, url, time });
  }
  return out;
}
const titleKey = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// newest first; the same address, or the same headline within a day, once (the earliest published one is kept)
function dedupe(items) {
  const urls = new Set(); const titles = new Map(); const out = [];
  for (const it of items.slice().sort((a, b) => a.time - b.time)) {
    const t = titleKey(it.title);
    if (urls.has(it.url) || (titles.get(t) || []).some((x) => Math.abs(x - it.time) < 86400e3)) continue;
    urls.add(it.url); titles.set(t, (titles.get(t) || []).concat(it.time)); out.push(it);
  }
  return out.reverse();
}
// what is held for one source after a new answer: the new items and the older ones that fell off the feed, newest first
function merge(held, fresh, now = Date.now()) {
  const seen = new Set(fresh.map((x) => x.url));
  return dedupe(fresh.concat((held || []).filter((x) => !seen.has(x.url) && x.time >= now - KEEP_MS))).slice(0, PER_SOURCE);
}

// ---------- the service ----------
let held = {}; const state = new Map(); let timer = null; let busy = false; let loaded = null;
const db = () => require('../db');

const load = () => (loaded = loaded || db().one('SELECT v FROM kv WHERE k=$1', [KV]).then((r) => {
  const v = (r && r.v) || {};
  for (const s of SOURCES) if (Array.isArray(v.items && v.items[s.id])) held[s.id] = v.items[s.id].filter((x) => x && cleanLink(x.url, s));
}).catch((e) => { loaded = null; console.error('[feeds] news cache', e.message); }));

async function tick(opts = {}) {
  if (busy) return 0; busy = true;
  try {
    const changed = await PULL.runDue(SOURCES, state, {
      everyMs: EVERY_MS, ...opts,
      onBody: (src, text) => {
        const raw = parseFeed(text); if (!raw.length) return false;
        held[src.id] = merge(held[src.id], toItems(raw, src)); return true;
      }
    });
    if (changed && !opts.noSave) await db().q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [KV, JSON.stringify({ items: held, at: Date.now() })]).catch((e) => console.error('[feeds] news save', e.message));
    return changed;
  } finally { busy = false; }
}

async function list(source) {
  await load();
  const one = source && SOURCES.find((s) => s.id === source);
  const all = one ? (held[one.id] || []) : dedupe(SOURCES.flatMap((s) => held[s.id] || []));
  const names = Object.fromEntries(SOURCES.map((s) => [s.id, s.name]));
  return { sources: SOURCES.map((s) => ({ id: s.id, name: s.name })), items: all.slice(0, MAX_OUT).map((x) => ({ source: x.source, sourceName: names[x.source], title: x.title, url: x.url, time: x.time })) };
}

function start() {
  if (timer || !PULL.enabled()) return;
  const run = () => tick().catch((e) => console.error('[feeds] news', e.message));
  load().then(run);
  // each source keeps its own next time; this only looks at them
  timer = setInterval(run, 20000); timer.unref();
}
function stop() { clearInterval(timer); timer = null; }
const reset = () => { held = {}; state.clear(); loaded = Promise.resolve(); };

module.exports = { SOURCES, KV, EVERY_MS, parseFeed, toItems, dedupe, merge, cleanLink, list, tick, start, stop, _reset: reset, _state: state };
