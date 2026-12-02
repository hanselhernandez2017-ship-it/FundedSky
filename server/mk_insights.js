// Marketing board: Insights (docs/plans/marketing-board.md, lane B). Plain-English findings from the attribution reports.
// compute(range) works them out and keeps them in kv mk.insights (one entry per range, newest few kept); the worker runs it
// nightly for the default range (last 30 days, ET). get(range) answers from that cache when it is under a day old and computes
// otherwise, and always says when the items were worked out (`at`).
//
// Rules (each item states how many orders, days or visits it rests on, and a 95% range):
//   scale    an ad whose ROAS is above break-even even at the low end of its range, from 5 or more orders
//   cut      an ad that spent 3x the target cost per customer with no orders, or whose ROAS stays under 1 even at the high end
//   ltv      a source whose 90-day value per customer is clearly above or below the average
//   refunds  a source whose refund and chargeback rate is clearly above the average
//   spike    a campaign's daily spend above its 14-day mean + 3 standard deviations, or twice the day before
//   gap      tracking problems: unattributed share rising, spend with no tracked clicks, failed sends to platforms,
//            consent rate falling
// Ranges: order counts use a Poisson range (Wilson-Hilferty), rates a Wilson score range, averages mean +/- 1.96 standard errors.
// ROAS ranges vary only the number of orders and assume the order values stay as they were.
const db = require('./db');
const A = require('./mk_attr');

const KEY = 'mk.insights';
const KEEP = 8;
const FRESH_MS = 26 * 3600000;
const Z = 1.96;
const { addDays, pname, r2 } = A._;

// ---------- statistics ----------
// 95% range for a count n (Poisson). Works for fractional n (credited orders under multi-touch models).
function poisson(n) {
  const lo = n <= 0 ? 0 : n * Math.pow(1 - 1 / (9 * n) - Z / (3 * Math.sqrt(n)), 3);
  const m = n + 1; const hi = m * Math.pow(1 - 1 / (9 * m) + Z / (3 * Math.sqrt(m)), 3);
  return [Math.max(0, lo), hi];
}
// 95% range of a count whose expected value is m (Poisson quantiles; normal approximation above 200)
function poissonRange(m) {
  if (!(m > 0)) return [0, 0]; if (m > 200) return [Math.max(0, Math.round(m - Z * Math.sqrt(m))), Math.round(m + Z * Math.sqrt(m))];
  let k = 0; let p = Math.exp(-m); let cum = p; let lo = null;
  while (cum < 0.975) { if (lo == null && cum >= 0.025) lo = k; k++; p *= m / k; cum += p; }
  return [lo == null ? k : lo, k];
}
// 95% range for a rate k / n (Wilson score)
function wilson(k, n) {
  if (!(n > 0)) return [0, 1]; const p = Math.min(1, Math.max(0, k / n)); const d = 1 + Z * Z / n; const c = (p + Z * Z / (2 * n)) / d; const w = (Z * Math.sqrt(p * (1 - p) / n + Z * Z / (4 * n * n))) / d;
  return [Math.max(0, c - w), Math.min(1, c + w)];
}
// ROAS range: scale the observed ROAS by the order count's range (order sizes assumed to stay as they were). Sorted, because a
// negative ROAS (refunds above sales) turns the pair around.
function roasRange(roas, orders) { if (roas == null) return [null, null]; if (!(orders > 0)) return [0, null]; const [lo, hi] = poisson(orders); const a = roas * lo / orders; const b = roas * hi / orders; return [Math.min(a, b), Math.max(a, b)]; }
function meanSd(xs) { const n = xs.length; if (!n) return { mean: 0, sd: 0 }; const mean = xs.reduce((a, b) => a + b, 0) / n; const v = n > 1 ? xs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1) : 0; return { mean, sd: Math.sqrt(v) }; }

// ---------- wording ----------
const money = (v) => (v == null ? '-' : (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: Math.abs(v) < 100 ? 2 : 0, maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 }));
const x2 = (v) => (v == null ? 'no limit' : (Math.round(v * 100) / 100).toFixed(2));
const pct = (v) => (v == null ? '-' : (Math.round(v * 1000) / 10) + '%');
const num = (v) => { const n = Math.round(v * 10) / 10; return Number.isInteger(n) ? String(n) : n.toFixed(1); };
const plural = (n, one, many) => num(n) + ' ' + (Math.round(n * 10) / 10 === 1 ? one : many);
const dLabel = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const span = (r) => dLabel(r.from) + ' to ' + dLabel(r.to);
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const linkOf = (area, p) => '#' + area + '?' + Object.entries(p).filter(([, v]) => v != null && v !== '').map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
const adName = (row) => `${pname(row.platform)} ad "${row.label}"`;

// ---------- the rules ----------
async function adItems(r, model, s) {
  const rep = await A.report({ from: r.from, to: r.to, model, by: 'ad' }); const items = [];
  const be = Number(s.breakEvenRoas) || 1;
  const target = Number(s.targetCac) > 0 ? Number(s.targetCac) : rep.totals.cac; const targetSaid = Number(s.targetCac) > 0 ? 'your target cost per customer' : 'the average cost per new customer';
  for (const row of rep.rows) {
    if (!(row.spend > 0)) continue;
    const link = linkOf('reports', { by: 'ad', model, from: r.from, to: r.to, platform: row.platform, campaign_id: row.ids.campaign, adset_id: row.ids.adset });
    const [lo, hi] = roasRange(row.roas, row.orders);
    const ev = { metric: 'roas', value: row.roas, baseline: be, n: r2(row.orders), low: lo == null ? null : r2(lo), high: hi == null ? null : r2(hi) };
    if (row.orders >= 5 && lo != null && lo > be) {
      items.push({ id: 'scale-' + hash(row.key), kind: 'scale', severity: lo > 2 * be ? 'hi' : 'md', score: lo / be, title: 'Room To Scale: ' + row.label,
        text: `${adName(row)} brought ${money(row.netRevenue)} net from ${money(row.spend)} of spend from ${span(r)}: a ROAS of ${x2(row.roas)} from ${plural(row.orders, 'order', 'orders')}. The likely range (95%, assuming order sizes stay the same) is ${x2(lo)} to ${x2(hi)}, so even at the low end it pays back more than the ${x2(be)} break-even. Consider raising its budget step by step.`,
        evidence: ev, link });
      continue;
    }
    if (target > 0 && row.orders === 0 && row.spend >= 3 * target) {
      items.push({ id: 'cut-' + hash(row.key), kind: 'cut', severity: 'hi', score: row.spend / target, title: 'No Sales Yet: ' + row.label,
        text: `${adName(row)} spent ${money(row.spend)} from ${span(r)}, over 3 times ${targetSaid} (${money(target)}), and no orders were credited to it (n = 0 orders; the likely range is 0 to ${num(poisson(0)[1])} orders). Consider pausing it or changing the creative.`,
        evidence: { metric: 'spend', value: r2(row.spend), baseline: r2(3 * target), n: 0, low: 0, high: r2(poisson(0)[1]) }, link });
    } else if (row.orders > 0 && hi != null && hi < 1) {
      items.push({ id: 'cut-' + hash(row.key), kind: 'cut', severity: 'md', score: 1 / Math.max(hi, 0.01), title: 'Losing Money: ' + row.label,
        text: `${adName(row)} returned ${money(row.netRevenue)} net on ${money(row.spend)} from ${span(r)}: a ROAS of ${x2(row.roas)} from ${plural(row.orders, 'order', 'orders')}. Even at the high end of the likely range (95%, assuming order sizes stay the same: ${x2(lo)} to ${x2(hi)}) it does not earn back its spend. Consider cutting its budget.`,
        evidence: ev, link });
    }
  }
  return items;
}

// 90-day value per new customer and refund and chargeback rate, by source
async function sourceItems(r, model) {
  const rows = await A.sourceStats(r, model); const items = []; if (!rows.length) return items;
  const all = rows.flatMap((x) => x.values); const allW = all.reduce((a, v) => a + v.w, 0); const allMean = allW ? all.reduce((a, v) => a + v.w * v.v, 0) / allW : 0;
  const totO = rows.reduce((a, x) => a + x.orders, 0); const totR = rows.reduce((a, x) => a + x.refunded, 0); const allRate = totO ? totR / totO : 0;
  for (const x of rows) {
    const link = linkOf('reports', { by: 'source', model, from: r.from, to: r.to, platform: x.platform });
    const W = x.values.reduce((a, v) => a + v.w, 0);
    if (W >= 5 && allMean > 0) {
      const mean = x.values.reduce((a, v) => a + v.w * v.v, 0) / W; const vr = x.values.reduce((a, v) => a + v.w * (v.v - mean) * (v.v - mean), 0) / Math.max(W - 1, 1); const se = Math.sqrt(vr / W);
      const lo = mean - Z * se; const hi = mean + Z * se; const rel = mean / allMean;
      if ((lo > allMean && rel >= 1.25) || (hi < allMean && rel <= 0.8)) {
        const up = lo > allMean;
        items.push({ id: 'ltv-' + hash(x.key), kind: 'ltv', severity: up ? 'md' : (rel <= 0.6 ? 'hi' : 'md'), score: up ? rel : 1 / Math.max(rel, 0.01), title: (up ? 'High-Value Customers: ' : 'Low-Value Customers: ') + x.label,
          text: `New customers from ${x.label} spent ${money(mean)} net on average in their first 90 days (${plural(W, 'customer', 'customers')}, first bought from ${span(r)}; 95% range ${money(Math.max(0, lo))} to ${money(hi)}), against ${money(allMean)} for all sources. ${up ? 'They are worth more than average, so a higher cost per customer can still pay off here.' : 'They are worth less than average, so judge this source against a lower cost per customer.'} Recent customers have had less than 90 days, so these figures can still rise.`,
          evidence: { metric: 'ltv90', value: r2(mean), baseline: r2(allMean), n: r2(W), low: r2(Math.max(0, lo)), high: r2(hi) }, link });
      }
    }
    if (x.orders >= 10 && totO > 0) {
      const [lo, hi] = wilson(x.refunded, x.orders); const rate = x.refunded / x.orders;
      if (lo > allRate && rate >= 1.5 * allRate && x.refunded >= 2) {
        items.push({ id: 'refunds-' + hash(x.key), kind: 'refunds', severity: rate >= 2 * allRate && x.refunded >= 3 ? 'hi' : 'md', score: rate / Math.max(allRate, 0.001), title: 'High Refunds: ' + x.label,
          text: `${num(x.refunded)} of ${plural(x.orders, 'order', 'orders')} from ${x.label} placed from ${span(r)} were refunded or charged back: ${pct(rate)} (95% range ${pct(lo)} to ${pct(hi)}), against ${pct(allRate)} for all sources. Check what these ads promise and who they reach.`,
          evidence: { metric: 'refundRate', value: r4(rate), baseline: r4(allRate), n: r2(x.orders), low: r4(lo), high: r4(hi) }, link });
      }
    }
  }
  return items;
}
const r4 = (x) => Math.round(x * 10000) / 10000;

// daily spend per campaign: the last 14 days of the range, each against the 14 days before it
async function spikeItems(r) {
  const start = addDays(r.to, -27); const rows = await db.all(`SELECT day d, platform, COALESCE(NULLIF(campaign_id,''), campaign, '') ck, max(campaign) name, SUM(spend)::float spend
    FROM mk_spend WHERE day BETWEEN $1 AND $2 GROUP BY 1, 2, 3`, [start, r.to]);
  const by = new Map(); rows.forEach((x) => { const k = x.platform + '|' + x.ck; if (!by.has(k)) by.set(k, { platform: x.platform, ck: x.ck, name: x.name, d: new Map() }); by.get(k).d.set(x.d, x.spend); });
  const items = [];
  for (const c of by.values()) {
    let best = null;
    for (let i = 0; i < 14; i++) {
      const day = addDays(r.to, -i); if (day < r.from) break; const v = c.d.get(day) || 0; if (v < 50) continue;
      const hist = []; for (let j = 1; j <= 14; j++) hist.push(c.d.get(addDays(day, -j)) || 0);
      const { mean, sd } = meanSd(hist); const prev = hist[0]; const top = mean + 3 * sd;
      const sigma = v > top && v - mean >= 25; const doubled = prev >= 10 && v > 2 * prev && v - prev >= 50;
      if (!sigma && !doubled) continue;
      const score = sigma ? (v - mean) / Math.max(sd, 1) : v / prev;
      if (!best || (sigma && !best.sigma) || (sigma === best.sigma && score > best.score)) best = { day, v, mean, sd, prev, top, sigma, score };
    }
    if (!best) continue;
    const b = best; const nm = `${pname(c.platform)} campaign "${c.name || c.ck}"`;
    items.push({ id: 'spike-' + hash(c.platform + c.ck + b.day), kind: 'spike', severity: b.sigma ? 'hi' : 'md', score: b.sigma ? 10 + b.score : b.score, title: 'Spend Spike: ' + (c.name || c.ck),
      text: b.sigma ? `${nm} spent ${money(b.v)} on ${dLabel(b.day)}. Over the 14 days before (n = 14 days) it averaged ${money(b.mean)} a day, so its usual range reaches about ${money(b.top)} (the average plus 3 standard deviations). Check its budget and bids in the ad account.`
        : `${nm} spent ${money(b.v)} on ${dLabel(b.day)}, more than twice the ${money(b.prev)} of the day before. Over the 14 days before it (n = 14 days) it averaged ${money(b.mean)} a day (usual range up to ${money(b.top)}). Check that the increase was planned.`,
      evidence: { metric: 'spend', value: r2(b.v), baseline: r2(b.mean), n: 14, low: r2(Math.max(0, b.mean - 3 * b.sd)), high: r2(b.top) },
      link: linkOf('spend', { platform: c.platform, from: addDays(b.day, -14), to: b.day }) });
  }
  return items.sort((a, b) => b.score - a.score).slice(0, 5);
}

async function gapItems(r, model) {
  const items = []; const recentFrom = addDays(r.to, -6) < r.from ? r.from : addDays(r.to, -6); const priorTo = addDays(recentFrom, -1); const priorFrom = addDays(recentFrom, -28);
  // unattributed share of orders: last 7 days against the 4 weeks before
  const un = await db.all(`SELECT e.day >= $3 recent, count(*)::int n, (count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM mk_credit c WHERE c.event_id = e.id AND c.model = $4 AND c.touch_id <> 0)))::int k
    FROM mk_events e WHERE e.kind = 'purchase' AND e.day BETWEEN $1 AND $2 GROUP BY 1`, [priorFrom, r.to, recentFrom, model]);
  const rec = un.find((x) => x.recent) || { n: 0, k: 0 }; const pri = un.find((x) => !x.recent) || { n: 0, k: 0 };
  if (rec.n >= 10 && pri.n >= 10) {
    const [lo, hi] = wilson(rec.k, rec.n); const [plo, phi] = wilson(pri.k, pri.n); const a = rec.k / rec.n; const b = pri.k / pri.n;
    if (lo > phi) items.push({ id: 'gap-unattributed-' + recentFrom, kind: 'gap', severity: a - b >= 0.15 ? 'hi' : 'md', score: 20 + (a - b) * 10, title: 'More Sales Without A Source',
      text: `${num(rec.k)} of ${plural(rec.n, 'order', 'orders')} from ${dLabel(recentFrom)} to ${dLabel(r.to)} could not be matched to a visit: ${pct(a)} (95% range ${pct(lo)} to ${pct(hi)}), up from ${pct(b)} in the 4 weeks before (${plural(pri.n, 'order', 'orders')}; ${pct(plo)} to ${pct(phi)}). Check that the tracking script loads and that links carry their campaign parameters.`,
      evidence: { metric: 'unattributedShare', value: r4(a), baseline: r4(b), n: rec.n, low: r4(lo), high: r4(hi) }, link: linkOf('overview', { from: recentFrom, to: r.to, model }) });
  }
  // campaigns with spend in the last 7 days but not one tracked click, when tracking that works would have caught some.
  // Expected tracked clicks = the campaign's reported clicks x the share of reported clicks that arrive tracked (its platform's
  // other campaigns over the same 7 days, or all ad platforms when those have under 100 clicks). Shown only when seeing none
  // by chance is under 5% (Poisson: e^-expected < 0.05, i.e. about 3 or more expected).
  const cs = await db.all(`WITH s AS (SELECT platform, COALESCE(NULLIF(campaign_id,''), campaign, '') ck, max(campaign) name, SUM(spend)::float spend, SUM(clicks)::float clicks, count(DISTINCT day)::int days
        FROM mk_spend WHERE day BETWEEN $1 AND $2 GROUP BY 1, 2),
      t AS (SELECT platform, COALESCE(NULLIF(campaign_id,''), campaign, '') ck, count(*)::int n FROM mk_touches WHERE day BETWEEN $1 AND $2 AND kind = 'click' GROUP BY 1, 2)
    SELECT s.*, COALESCE(t.n, 0) tracked FROM s LEFT JOIN t ON t.platform = s.platform AND t.ck = s.ck`, [recentFrom, r.to]);
  const rate = (rows) => { const rep = rows.reduce((a, x) => a + (x.clicks || 0), 0); const tr = rows.reduce((a, x) => a + Math.min(x.tracked, x.clicks || 0), 0); return { rep, rate: rep ? tr / rep : 0 }; };
  const allAds = rate(cs.filter((x) => x.tracked > 0));
  for (const c of cs.filter((x) => x.tracked === 0 && x.spend >= 50 && x.clicks > 0)) {
    const own = rate(cs.filter((x) => x.platform === c.platform && x.ck !== c.ck && x.tracked > 0)); const base = own.rep >= 100 ? own : allAds.rep >= 100 ? allAds : null;
    if (!base || !(base.rate > 0)) continue;
    const exp = c.clicks * base.rate; const p0 = Math.exp(-exp); if (p0 >= 0.05) continue;
    const [lo, hi] = poissonRange(exp); const from = own.rep >= 100 ? `its other ${pname(c.platform)} campaigns` : 'all ad platforms';
    items.push({ id: 'gap-noclicks-' + hash(c.platform + c.ck), kind: 'gap', severity: c.spend >= 200 ? 'hi' : 'md', score: 15 + c.spend / 100, title: 'Spend With No Tracked Clicks: ' + (c.name || c.ck),
      text: `${pname(c.platform)} campaign "${c.name || c.ck}" spent ${money(c.spend)} over ${plural(c.days, 'day', 'days')} from ${dLabel(recentFrom)} to ${dLabel(r.to)}, and the platform reports ${plural(c.clicks, 'click', 'clicks')}, but none reached the site with its campaign id. On ${from}, ${pct(base.rate)} of reported clicks arrive tracked (n = ${num(base.rep)} clicks), so about ${num(exp)} tracked clicks were expected (95% range ${num(lo)} to ${num(hi)}); the chance of seeing none if tracking worked is ${p0 < 0.001 ? 'under 0.1%' : pct(p0)}. Check the ad's tracking link in the link builder.`,
      evidence: { metric: 'trackedClicks', value: 0, baseline: r2(exp), n: c.clicks, low: lo, high: hi }, link: linkOf('links', { platform: c.platform }) });
  }
  // sends to ad platforms that failed in the last 7 days
  const ob = await db.all("SELECT platform, (count(*) FILTER (WHERE status IN ('failed','dead')))::int k, (count(*) FILTER (WHERE status IN ('sent','failed','dead')))::int n, (count(*) FILTER (WHERE status = 'dead'))::int dead FROM mk_outbox WHERE created_at >= now() - interval '7 days' GROUP BY 1").catch(() => []);
  for (const o of ob) {
    if (!o.k) continue; const [lo, hi] = wilson(o.k, o.n);
    items.push({ id: 'gap-outbox-' + o.platform, kind: 'gap', severity: o.dead ? 'hi' : 'md', score: 18 + o.k, title: 'Failed Sends To ' + pname(o.platform),
      text: `${num(o.k)} of ${plural(o.n, 'conversion', 'conversions')} sent to ${pname(o.platform)} in the last 7 days failed: ${pct(o.k / o.n)} (95% range ${pct(lo)} to ${pct(hi)})${o.dead ? `, and ${plural(o.dead, 'has', 'have')} stopped retrying` : ''}. Check the connection in Settings › Integrations and the errors in Sync.`,
      evidence: { metric: 'failRate', value: r4(o.k / o.n), baseline: 0, n: o.n, low: r4(lo), high: r4(hi) }, link: linkOf('sync', { platform: o.platform, status: 'failed' }) });
  }
  // consent rate: consented visitors over all counted visits, last 7 days against the 4 weeks before
  const cv = await db.all(`SELECT d >= $3 recent, SUM(v)::float v, SUM(c)::float c FROM (
      SELECT day d, SUM(n) v, 0 c FROM visits WHERE day BETWEEN $1 AND $2 GROUP BY day
      UNION ALL SELECT day, 0, count(DISTINCT vid) FROM mk_touches WHERE day BETWEEN $1 AND $2 GROUP BY day) x GROUP BY 1`, [priorFrom, r.to, recentFrom]);
  const cr = cv.find((x) => x.recent); const cp = cv.find((x) => !x.recent);
  if (cr && cp && cr.v >= 100 && cp.v >= 100) {
    const a = Math.min(1, cr.c / cr.v); const b = Math.min(1, cp.c / cp.v); const [lo, hi] = wilson(Math.min(cr.c, cr.v), cr.v); const [plo, phi] = wilson(Math.min(cp.c, cp.v), cp.v);
    if (hi < plo && a <= 0.85 * b) items.push({ id: 'gap-consent-' + recentFrom, kind: 'gap', severity: a <= 0.6 * b ? 'hi' : 'md', score: 16 + (b - a) * 10, title: 'Fewer Visitors Accept Tracking',
      text: `From ${dLabel(recentFrom)} to ${dLabel(r.to)}, ${pct(a)} of ${plural(cr.v, 'visit', 'visits')} came from visitors who accepted analytics cookies (95% range ${pct(lo)} to ${pct(hi)}), down from ${pct(b)} in the 4 weeks before (${plural(cp.v, 'visit', 'visits')}; ${pct(plo)} to ${pct(phi)}). Fewer sales can be matched to ads. Check the cookie banner on every subdomain.`,
      evidence: { metric: 'consentRate', value: r4(a), baseline: r4(b), n: cr.v, low: r4(lo), high: r4(hi) }, link: linkOf('overview', { from: recentFrom, to: r.to }) });
  }
  return items;
}

const SEV = { hi: 0, md: 1, lo: 2 };
async function compute(q = {}) {
  const r = A.range(q); const model = q.model ? A.MODELS.includes(q.model) ? q.model : 'last' : 'last'; const s = await A.settings();
  // one rule at a time (each runs its queries in turn; the ad report runs at most 3 at once), so Insights never ties up the pool
  const parts = [];
  for (const rule of [() => adItems(r, model, s), () => sourceItems(r, model), () => spikeItems(r), () => gapItems(r, model)]) {
    try { parts.push(await rule()); } catch (e) { console.error('[mk] insights rule failed:', e && e.message); parts.push([]); }
  }
  // strongest first; at most 8 of a kind so one kind cannot crowd out the rest
  const per = {}; const items = parts.flat().sort((a, b) => SEV[a.severity] - SEV[b.severity] || b.score - a.score)
    .filter((x) => (per[x.kind] = (per[x.kind] || 0) + 1) <= 8).slice(0, 40).map(({ score, ...x }) => x);
  const out = { at: new Date().toISOString(), range: r, model, items };
  const cur = ((await db.one('SELECT v FROM kv WHERE k = $1', [KEY])) || {}).v || {};
  const next = { [r.from + '|' + r.to + '|' + model]: out };
  Object.entries(cur && typeof cur === 'object' ? cur : {}).filter(([k]) => !next[k]).sort((a, b) => ((b[1] && b[1].at) > (a[1] && a[1].at) ? 1 : -1)).slice(0, KEEP - 1).forEach(([k, v]) => { next[k] = v; });
  await db.q('INSERT INTO kv (k, v) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET v = $2, updated_at = now()', [KEY, JSON.stringify(next)]);
  return out;
}
// The cached items for this range when they are under a day old; otherwise works them out now (and caches them)
async function get(q = {}) {
  const r = A.range(q); const model = q.model && A.MODELS.includes(q.model) ? q.model : 'last';
  const cur = ((await db.one('SELECT v FROM kv WHERE k = $1', [KEY])) || {}).v || {};
  const hit = cur[r.from + '|' + r.to + '|' + model];
  if (hit && hit.at && Date.now() - Date.parse(hit.at) < FRESH_MS) return hit;
  return compute({ from: r.from, to: r.to, model });
}

function routes(r, ctx) {
  const { h, need } = ctx;
  r.get('/insights', h(async (req) => { need(req.user, 'finance', { msg: 'Only admins and finance can see marketing reports.' }); return get(req.query); }));
}

module.exports = { compute, get, routes, poisson, poissonRange, wilson, roasRange };
