// SkyX extras around the market: how FundedSky's own traders are positioned in a market, the position cap per market for the
// market list, and the footer's system status and online count. Mounted by server/trade/api.js. Totals only: no answer here names or
// describes a single trader.
//
//   GET /api/trade/positioning?m=BTC-PERP   signed in only (401). { market, funded, eval }, each { enough: false } or
//                                           { enough: true, traders: { long, short }, notional: { long, short } | null }
//   GET /api/trade/caps?acct=123            { caps: { marketId: usd | null } } (signed out, or no acct: the practice figures)
//   GET /api/trade/status                   { system: 'ok' | 'degraded' | null, online: number | null }
'use strict';

const INS = require('./instruments');
const { clean, bad, realUserSql } = require('../util');

// a side with fewer traders than this is never shown (nor the other side, which would give it away)
const MIN_TRADERS = 10;
// under this many, the footer shows no count
const MIN_ONLINE = 10;
const POS_MS = 45000;
const STATUS_MS = 30000;
const CAPS_MS = 60000;
const ONLINE_MS = 60000;
const GROUPS = ['funded', 'eval'];

const db = () => require('../db');
const sig3 = (v) => (v > 0 ? +v.toPrecision(3) : 0);

// real customers only: no staff, no test, demo or mock logins (alias u)
const REAL = `u.role = 'trader' AND ${realUserSql('u')}`;

// Signed open size per trader and account type in one market (any of its ids), on both engines. Our engine keeps the positions
// (trade_positions). The external engine's positions are not copied into our tables, but every one of its fills is (trade_fills,
// server/pte/ingest.js), so an account's position is the sum of its signed fills.
async function positionsOf(ids, q = db()) {
  const open = `t.kind IN ('funded', 'eval') AND t.status IN ('active', 'paused') AND ${REAL}`;
  return q.all(`SELECT kind, user_id, sum(sz)::float AS sz FROM (
      SELECT t.kind, t.user_id, p.sz FROM trade_positions p JOIN trade_accounts t ON t.id = p.acct_id JOIN users u ON u.id = t.user_id
        WHERE p.market = ANY($1::text[]) AND t.engine = 'fs' AND ${open}
      UNION ALL
      SELECT t.kind, t.user_id, CASE WHEN f.side = 'buy' THEN f.sz ELSE -f.sz END AS sz FROM trade_accounts t JOIN users u ON u.id = t.user_id
        JOIN trade_fills f ON f.acct_id = t.id AND f.epoch = t.epoch
        WHERE t.engine = 'pte' AND f.market = ANY($1::text[]) AND ${open}
    ) x GROUP BY kind, user_id`, [ids]);
}

// rows from positionsOf -> the two groups. A trader counts once per group, on the side of their net size there.
// px: the market's price for the dollar figures (null: trader counts only). Dollar totals keep three figures.
function summarise(rows, px) {
  const out = {};
  for (const g of GROUPS) {
    const n = { long: 0, short: 0 }; const sz = { long: 0, short: 0 };
    for (const r of rows) {
      const v = Number(r.sz);
      if (r.kind !== g || !(Math.abs(v) > 1e-9)) continue;
      const side = v > 0 ? 'long' : 'short'; n[side]++; sz[side] += Math.abs(v);
    }
    out[g] = n.long >= MIN_TRADERS && n.short >= MIN_TRADERS
      ? { enough: true, traders: n, notional: px > 0 ? { long: sig3(sz.long * px), short: sig3(sz.short * px) } : null }
      : { enough: false };
  }
  return out;
}

// one value per key, kept ms; callers that arrive while it is being worked out share that one read
function cached(ms, max = 500) {
  const m = new Map();
  return (key, make) => {
    const now = Date.now(); const had = m.get(key);
    if (had && (had.p || now - had.at < ms)) return had.p || Promise.resolve(had.v);
    if (m.size >= max) m.clear();
    const e = { at: now };
    e.p = Promise.resolve().then(make).then((v) => { e.v = v; e.at = Date.now(); e.p = null; return v; }, (err) => { m.delete(key); throw err; });
    m.set(key, e);
    return e.p;
  };
}

// Signed-in traders with a stream open now or within the last minute. ids only, in memory; never sent anywhere.
function presence(openUsers) {
  const seen = new Map();
  const mark = (id) => { if (id) seen.set(Number(id), Date.now()); };
  const recent = () => {
    for (const id of openUsers()) mark(id);
    const cut = Date.now() - ONLINE_MS;
    for (const [id, at] of seen) if (at < cut) seen.delete(id);
    return [...seen.keys()];
  };
  return { mark, recent };
}
const onlineShown = (n) => (n >= MIN_ONLINE ? n : null);

// limits(): engine.limits or the external engine's limits for one market. A prop account whose open-interest cap cannot be worked
// out has no figure (the engine refuses new exposure then), never the looser venue maximum.
function capFrom(l) {
  if (!l || (l.oiPct && !(l.oiCapUsd > 0))) return null;
  const L = [l.maxNotional, l.oiCapUsd].map(Number).filter((v) => v > 0);
  return L.length ? Math.round(Math.min(...L)) : null;
}

async function systemState() {
  const FD = require('./feed'); if (!FD.enabled()) return null;
  const hh = await require('../perpsw').health();
  const fresh = (x) => !!(x && x.at) && Date.now() - new Date(x.at).getTime() <= 60000;
  return fresh(hh.priceFeed) && fresh(hh.engine) ? 'ok' : 'degraded';
}

function mount(app, { h, limit, pick, acctParam, isPte, PTE, online }) {
  const FEED = () => require('./feed').get(); const ENG = () => require('./engine').get(); const OFF = () => require('./offered');
  const P = limit(60, 60000, 'trade-extra', 600);

  const posCache = cached(POS_MS);
  app.get('/api/trade/positioning', P, h(async (req, res) => {
    if (!req.user) bad('Sign in to see how FundedSky traders are positioned.', 401);
    const id = clean(req.query.m, 60);
    if (!INS.ID_RE.test(id) || !(FEED().instrument(id) || OFF().exact(id))) bad('That market is not available.', 404);
    res.set('Cache-Control', 'private, max-age=30');
    return posCache(id, async () => {
      const q = FEED().quote(id) || {};
      return Object.assign({ market: id }, summarise(await positionsOf(require('../pte/instruments').aliases(id)), +q.mark || +q.mid || null));
    });
  }));

  const capCache = cached(CAPS_MS);
  app.get('/api/trade/caps', P, h(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const a = req.user && req.user.status === 'active' && acctParam(req) !== null ? await pick(req.user.id, acctParam(req)) : null;
    return capCache(a ? 'a' + a.id : 'practice', async () => {
      await ENG().controls(); await OFF().ensure();
      const caps = {};
      for (const i of FEED().list().filter((x) => OFF().exact(x.id))) {
        try { caps[i.id] = capFrom(isPte(a) ? await PTE().limits(a, i.id) : await ENG().limits(a ? a.id : null, i.id, a)); } catch (e) { caps[i.id] = null; }
      }
      return { caps };
    });
  }));

  const statusCache = cached(STATUS_MS);
  app.get('/api/trade/status', P, h(async (req, res) => {
    res.set('Cache-Control', 'public, max-age=30');
    return statusCache('status', async () => {
      const system = await systemState().catch(() => 'degraded');
      const ids = online.recent();
      const n = ids.length >= MIN_ONLINE ? (await db().one(`SELECT count(*)::int AS n FROM users u WHERE u.id = ANY($1::int[]) AND ${REAL}`, [ids])).n : 0;
      return { system, online: onlineShown(n) };
    });
  }));
}

module.exports = { mount, positionsOf, summarise, presence, capFrom, onlineShown, cached, MIN_TRADERS, MIN_ONLINE, ONLINE_MS };
