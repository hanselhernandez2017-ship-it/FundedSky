// Compliance > Monitoring: the money-laundering rules, checked on the server by the automations run (server/automations.js, every
// 15 minutes) and by Check Now on the board. Alerts are kept in kv store.compliance.alerts ({ at, list }); each has a stable id, so a
// re-check updates it instead of making a new one. Staff decisions (closed, note) stay in store.compliance.aml, keyed by the alert id.
//
// Rules and switches (kv store.compliance.amlrules): { <rule>: false } switches a rule off (new alerts stop; earlier ones stay listed),
// and act: { <rule>: 'hold' } makes a new alert hold the trader's payouts (kv store.compliance.holds, which approving and sending refuse,
// server/admin.js and core.sendCheck). A hold is placed once, when the alert is first raised, so staff releasing it is never undone.
//
// Rules that need data FundedSky does not have yet (wallet screening, a sanctions list provider) are not checked here; the board marks
// them Not Active Yet.
const db = require('./db');

const LIVE = ['fast', 'total', 'country', 'cards'];
const NAMES = { fast: 'Fast In and Out', total: 'Payouts Above a Total', country: 'Country Mismatch', cards: 'Many Cards in One Week' };
const SEV = { fast: 'md', total: 'lo', country: 'md', cards: 'md' };
const TOTAL = 10000; const FAST_DAYS = 7; const CARDS = 3;
const kv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const money = (v) => '$' + Math.round(Number(v) || 0).toLocaleString('en-US');
const md = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const nm = (u) => `${u.first || ''} ${u.last || ''}`.trim() || u.email || 'Trader';

// Add a trader to the Compliance payout hold list in one statement (two runs at once cannot lose an entry)
async function hold(uid) {
  await db.q("INSERT INTO kv(k,v) VALUES('store.compliance.holds','[]'::jsonb) ON CONFLICT (k) DO NOTHING");
  const r = await db.one("UPDATE kv SET v = v || jsonb_build_array($1::int), updated_at=now() WHERE k='store.compliance.holds' AND NOT (v @> jsonb_build_array($1::int)) RETURNING k", [uid]);
  return !!r;
}

async function scan(actorId) {
  const on = (await kv('store.compliance.amlrules')) || {}; const act = on.act || {};
  const ruleOn = (k) => on[k] !== false;
  const out = [];
  const add = (rule, id, u, d, when) => out.push({ id, rule, name: NAMES[rule], sev: SEV[rule], uid: u.id, t: nm(u), d, when: when ? new Date(when).toISOString() : new Date().toISOString() });

  // Fast In and Out: a payout asked for within 7 days of the trader's first paid purchase. Payouts the trader cancelled do not count.
  if (ruleOn('fast')) {
    const rows = await db.all(`SELECT p.code, p.user_id, p.amount::float amount, p.requested_at, f.first_paid, u.first, u.last, u.email FROM payouts p
      JOIN (SELECT user_id, min(paid_at) first_paid FROM orders WHERE status IN ('paid','refunded') AND paid_at IS NOT NULL AND total > 0 GROUP BY user_id) f ON f.user_id=p.user_id
      JOIN users u ON u.id=p.user_id WHERE p.status <> 'cancelled' AND p.requested_at >= f.first_paid AND p.requested_at < f.first_paid + interval '${FAST_DAYS} days'`);
    rows.forEach((p) => add('fast', 'AML-F' + String(p.code).replace(/\D/g, ''), { id: p.user_id, first: p.first, last: p.last, email: p.email }, `First purchase ${md(p.first_paid)}, asked for a ${money(p.amount)} payout ${md(p.requested_at)} (${p.code})`, p.requested_at));
  }
  // Payouts Above a Total: more than $10,000 asked for in the last 30 days (requested, approved or paid; cancelled and denied do not count)
  if (ruleOn('total')) {
    const rows = await db.all(`SELECT p.user_id, sum(p.amount)::float total, count(*)::int n, max(p.requested_at) last_at, u.first, u.last, u.email FROM payouts p JOIN users u ON u.id=p.user_id
      WHERE p.status IN ('requested','approved','paid') AND p.requested_at > now() - interval '30 days' GROUP BY p.user_id, u.first, u.last, u.email HAVING sum(p.amount) > $1`, [TOTAL]);
    const ym = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).slice(0, 7).replace('-', '');
    rows.forEach((r) => add('total', `AML-T${r.user_id}-${ym}`, { id: r.user_id, first: r.first, last: r.last, email: r.email }, `${money(r.total)} across ${r.n} ${r.n === 1 ? 'payout' : 'payouts'} in the last 30 days (over ${money(TOTAL)})`, r.last_at));
  }
  // Country Mismatch: the sign-up country and the country on the identity document differ
  if (ruleOn('country')) {
    const rows = await db.all("SELECT id, first, last, email, country, kyc FROM users WHERE role='trader' AND COALESCE(kyc->>'country','') <> '' AND country <> '' AND lower(trim(kyc->>'country')) <> lower(trim(country))");
    rows.forEach((u) => add('country', 'AML-C' + u.id, u, `Signed up from ${u.country}, ID issued in ${u.kyc.country}`, u.kyc.at || null));
  }
  // Many Cards in One Week: 3 or more different cards on one trader's paid orders in 7 days. Cards are told apart by the fingerprint
  // the processor gives (kept hashed on the order as meta.cardFp); orders without one (crypto, test, free) are not counted.
  if (ruleOn('cards')) {
    const rows = await db.all(`SELECT o.user_id, count(DISTINCT o.meta->>'cardFp')::int n, max(o.paid_at) last_at, array_agg(DISTINCT o.pay_method) methods, u.first, u.last, u.email FROM orders o JOIN users u ON u.id=o.user_id
      WHERE o.status IN ('paid','refunded') AND o.meta ? 'cardFp' AND o.paid_at > now() - interval '7 days' GROUP BY o.user_id, u.first, u.last, u.email HAVING count(DISTINCT o.meta->>'cardFp') >= $1`, [CARDS]);
    rows.forEach((r) => add('cards', `AML-K${r.user_id}-${Math.floor(new Date(r.last_at).getTime() / (7 * 864e5))}`, { id: r.user_id, first: r.first, last: r.last, email: r.email }, `${r.n} different cards paid in the last 7 days (${r.methods.filter(Boolean).join(', ')})`, r.last_at));
  }

  // merge with what was stored: an alert already raised keeps its first time and any hold it placed; alerts are records, so ones that no
  // longer match stay listed (a hard cap keeps the stored list small)
  const old = ((await kv('store.compliance.alerts')) || {}).list || []; const byId = Object.fromEntries(old.map((a) => [a.id, a]));
  const now = new Date().toISOString(); const fresh = []; const held = [];
  const merged = [];
  for (const x of out) {
    const o = byId[x.id];
    if (o) { merged.push(Object.assign({}, o, { d: x.d, t: x.t, sev: x.sev, last: now, gone: false })); continue; }
    const a = Object.assign(x, { first: now, last: now });
    if (act[x.rule] === 'hold') { if (await hold(x.uid)) held.push(x); a.heldAt = now; a.act = 'hold'; }
    fresh.push(a); merged.push(a);
  }
  const ids = new Set(merged.map((a) => a.id));
  old.filter((a) => !ids.has(a.id)).forEach((a) => merged.push(Object.assign({}, a, { gone: true })));
  merged.sort((a, b) => String(b.when).localeCompare(String(a.when)));
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', ['store.compliance.alerts', JSON.stringify({ at: now, list: merged.slice(0, 3000) })]);
  const audit = require('./core').audit;
  for (const x of held) await audit(actorId || null, 'compliance.hold', String(x.uid), { alert: x.id, rule: x.name, auto: true });
  if (fresh.length) await audit(actorId || null, 'compliance.scan', '', { fresh: fresh.length, ids: fresh.slice(0, 20).map((a) => a.id) });
  return { alerts: merged.length, fresh: fresh.length, held: held.length };
}

// Finance > Settings > Suggest a Batch Every Monday at 10:00 AM (store.finance.settings.autoBatch, on unless switched off): on Monday
// from 10:00 New York time, once that day, the approved payouts that could go in a batch are saved as a suggestion (a draft; nothing is
// sent). Finance sees it in Batches and in the bell, and creates the batch themselves. Payouts already in an open batch, held by
// Compliance, or missing a tax form that is required (flows.taxRequired) are left out.
async function suggestBatch(opt) {
  const fs = (await kv('store.finance.settings')) || {}; if (fs.autoBatch === false) return null;
  const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  if (!(opt && opt.force) && (et.getDay() !== 1 || et.getHours() < 10)) return null;
  if (!(opt && opt.force) && !(await db.one("INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key", ['autobatch:' + day]))) return null;
  const inOpen = new Set(((await kv('store.batches')) || []).filter((x) => x.status !== 'sent').flatMap((x) => x.codes || []));
  const holds = new Set((await kv('store.compliance.holds')) || []); const taxReq = await require('./flows').taxRequired();
  const ps = (await db.all("SELECT p.code, p.user_id, p.amount::float amount, u.tax_status FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.status='approved' ORDER BY p.approved_at, p.id"))
    .filter((p) => !inOpen.has(p.code) && !holds.has(p.user_id) && (!taxReq || p.tax_status === 'on_file'));
  const v = { at: new Date().toISOString(), day, codes: ps.map((p) => p.code), n: ps.length, amount: Math.round(ps.reduce((s, p) => s + p.amount, 0) * 100) / 100 };
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', ['store.finance.suggested', JSON.stringify(v)]);
  await require('./core').audit(null, 'batch.suggest', day, { n: v.n, amount: v.amount });
  return v;
}

module.exports = { scan, suggestBatch, LIVE, NAMES };
