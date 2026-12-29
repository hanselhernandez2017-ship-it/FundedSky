// Quiet polling of public feeds (server/trade/news.js and econ.js): one GET at a time per source, with backoff. A source that
// cannot be reached is tried less and less often and never throws to its caller; the items already held stay.
//   - Only the https addresses written in the source lists are read. Redirects are followed by hand, at most 3, and only to the
//     same host (or a subdomain of the source's own domain). Answers over 2 MB or slower than 8 s are dropped.
//   - Production fetches by itself (FEEDS_OFF=1 stops it). Anywhere else nothing is fetched unless FEEDS_FETCH=1, or FEEDS_BASE
//     points at a stand-in on this machine (http://127.0.0.1:<port>/<source id>), so tests never reach a real site.
//   - FEEDS_USER_AGENT: what we call ourselves. Some agencies ask automated readers to give a contact address there; the owner
//     sets it in the server settings (no address is written in the code).
'use strict';

const { isProd } = require('../prodcheck');

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const MAX_WAIT_MS = 60 * 60 * 1000;

const standIn = () => { const s = String(process.env.FEEDS_BASE || '').replace(/\/+$/, ''); return !isProd() && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(s) ? s : ''; };
const enabled = () => (isProd() ? process.env.FEEDS_OFF !== '1' : !!standIn() || process.env.FEEDS_FETCH === '1');

const hostOk = (host, domain) => host === domain || host.endsWith('.' + domain);

// how long to wait after a try: the source's own pace (with 10% jitter) after a success, doubled per failure in a row after that
// (at most an hour), or longer when the answer asked for it (Retry-After, at most an hour)
function waitAfter(fails, everyMs, retryAfterMs = 0, rnd = Math.random) {
  if (!fails) return Math.round(everyMs * (0.9 + rnd() * 0.2));
  return Math.max(Math.min(MAX_WAIT_MS, everyMs * 2 ** Math.min(fails, 10)), Math.min(MAX_WAIT_MS, retryAfterMs || 0));
}

async function readCapped(res) {
  const parts = []; let n = 0;
  for await (const c of res.body) { n += c.length; if (n > MAX_BYTES) throw new Error('answer too large'); parts.push(Buffer.from(c)); }
  return Buffer.concat(parts).toString('utf8');
}

// source: { id, url, domain }. prev: { etag, modified }. Answers { status: 200, text, etag, modified } or { status: 304 };
// throws (with .retryAfterMs when the site asked us to wait) on anything else.
async function get(source, prev = {}, { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const base = standIn();
  let url = base ? base + '/' + source.id : source.url;
  const headers = { 'user-agent': String(process.env.FEEDS_USER_AGENT || 'SkyX-Feeds/1.0').slice(0, 200), accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/calendar, */*' };
  if (prev.etag) headers['if-none-match'] = prev.etag;
  if (prev.modified) headers['if-modified-since'] = prev.modified;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetchImpl(url, { headers, redirect: 'manual', signal });
    if (res.status === 304) return { status: 304 };
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      const next = new URL(res.headers.get('location'), url);
      const same = base ? next.origin === base : next.protocol === 'https:' && !next.port && !next.username && hostOk(next.hostname, source.domain);
      if (!same) throw new Error('redirected to another site');
      url = next.href;
      continue;
    }
    if (res.status !== 200) {
      const after = Number(res.headers.get('retry-after'));
      throw Object.assign(new Error('answered ' + res.status), { retryAfterMs: after > 0 ? after * 1000 : 0 });
    }
    return { status: 200, text: await readCapped(res), etag: res.headers.get('etag') || null, modified: res.headers.get('last-modified') || null };
  }
  throw new Error('too many redirects');
}

// Runs every source that is due, one after another. state: Map id -> { nextAt, fails, etag, modified }. onBody(source, text)
// returns false when the answer held nothing readable (counted as a failure, so a changed or blocked page backs off).
async function runDue(sources, state, { everyMs, onBody, now = Date.now, log = console.log, fetchImpl, rnd } = {}) {
  let changed = 0;
  for (const src of sources) {
    const st = state.get(src.id) || { nextAt: 0, fails: 0 };
    state.set(src.id, st);
    if (st.nextAt > now()) continue;
    try {
      const r = await get(src, st, fetchImpl ? { fetchImpl } : {});
      if (r.status === 200) {
        if (onBody(src, r.text) === false) throw new Error('nothing readable in the answer');
        st.etag = r.etag; st.modified = r.modified; changed++;
      }
      st.okAt = now();
      if (st.fails) log(`[feeds] ${src.id}: answering again`);
      st.fails = 0;
      st.nextAt = now() + waitAfter(0, everyMs, 0, rnd);
    } catch (e) {
      st.fails++;
      st.nextAt = now() + waitAfter(st.fails, everyMs, e.retryAfterMs, rnd);
      // one line when a source starts failing, not one a try
      if (st.fails === 1) log(`[feeds] ${src.id}: ${String((e && e.message) || e).slice(0, 120)} (trying less often)`);
    }
  }
  return changed;
}

module.exports = { get, runDue, waitAfter, enabled, hostOk, standIn, MAX_WAIT_MS };
