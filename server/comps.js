// Competitions: every trader registered for a live competition gets a free practice account
// (accounts.comp = competition id) traded on the simulated feed. Accounts close when the competition ends.
// Everything that ranks traders goes through board() here: the trader page, the Back Office, the public page
// and the winners recorded at the end all use the same order.
const db = require('./db');
const core = require('./core');
const content = require('./content');
const PW = require('./perpsw');
const { bad, clean, HttpError } = require('./util');
const catalogNames = require('./catalog');

const isLive = (c) => c && (c.st === 'live' || c.st === 'running');
const isOver = (c) => c && (c.st === 'ended' || c.st === 'done');
// "$100K practice account" -> 100000
const sizeOf = (c) => { const m = /\$?\s*(\d+(?:\.\d+)?)\s*K/i.exec(String(c.size || '')); return m ? Math.round(Number(m[1]) * 1000) : 50000; };
const K = (n) => '$' + Number(n) / 1000 + 'K';
const ordinal = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
const kvGet = async (k, q) => ((await (q || db).one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const kvPut = (k, v, q) => (q || db).q('INSERT INTO kv(k,v,updated_at) VALUES($1,$2,now()) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(v)]);

// ---- Dates: kept as YYYY-MM-DD (UTC); the short text traders see ("Nov 27") is made from them
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Competitions run on the UTC trading day (markets are 24/7): a competition starts at 00:00 UTC on its start date and ends at 00:00 UTC after its end date
const todayUTC = (d = new Date()) => d.toISOString().slice(0, 10);
const realDay = (y, m, d) => { const x = new Date(Date.UTC(y, m - 1, d)); return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d ? x.toISOString().slice(0, 10) : null; };
// "2026-11-27", "Nov 27" or "Nov 27, 2026" -> "2026-11-27"; null when it is not a real date. Without a year, the nearest one is meant.
function dayOf(v) {
  const s = String(v == null ? '' : v).trim(); let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return realDay(+m[1], +m[2], +m[3]);
  m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(s); if (!m) return null;
  const mo = MON.findIndex((x) => x.toLowerCase() === m[1].toLowerCase()) + 1; if (!mo) return null;
  if (m[3]) return realDay(+m[3], mo, +m[2]);
  const now = new Date(todayUTC() + 'T00:00:00Z'); const y = now.getUTCFullYear();
  return [y - 1, y, y + 1].map((yy) => realDay(yy, mo, +m[2])).filter(Boolean).sort((a, b) => Math.abs(new Date(a) - now) - Math.abs(new Date(b) - now))[0] || null;
}
const dayText = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${MON[m - 1]} ${d}${y !== +todayUTC().slice(0, 4) ? ', ' + y : ''}`; };

// ---- The plan competitions use (owner, Dec 21 2026): every competition account and every account prize (funded account or free
// evaluation) is on the Classic plan, and the labels say so, so a winner can never pick a pricier plan for the same size.
const COMP_PLAN = 'classic';
const planWord = (id) => catalogNames.familyName(String(id || COMP_PLAN));
// A prize's plan: the one stored on it (a plan id), else Classic
const planOfPrize = (p) => (p && /^[a-z0-9_-]{1,24}$/.test(String(p.plan || '')) ? String(p.plan) : COMP_PLAN);

// ---- Prizes: each competition has its own list, one entry per place. The text traders see is made from it.
// "$200K Classic Funded Account", "Free $25K Classic Evaluation", "5,000 Credits", or the cash note
const prizeLabel = (p) => (p.type === 'funded' ? `${K(p.size)} ${planWord(planOfPrize(p))} Funded Account` : p.type === 'eval' ? `Free ${K(p.size)} ${planWord(planOfPrize(p))} Evaluation` : p.type === 'credits' ? `${Number(p.amount).toLocaleString('en-US')} Credits` : p.note);
// "You won a $50K Funded Account" / "You won 5,000 Credits": an article only for an account prize
const aPrize = (s) => (/(Funded Account|Evaluation)$/.test(String(s || '')) ? 'a ' : '') + (s || '');
function prizeText(P) {
  if (!P.length) return 'No prizes'; const L = P.map(prizeLabel);
  if (L.length > 1 && L.every((x) => x === L[0])) return `${L.length} × ${L[0]}${P[0].type === 'funded' || P[0].type === 'eval' ? 's' : ''}`;
  return L.length === 1 ? L[0] : `${L[0]} + ${L.length - 1} more`;
}
// One prize from its words ("$50K Funded Account", "$50K Classic Funded Account", "Free $25K Evaluation", "5,000 Credits"; anything
// else is a cash note). The plan is Classic unless the words name another.
// The word may be a plan id or a display name, new or old (Starter or Sprint: sprint, Classic: classic, Pro or Wide: wide), so
// "Starter" never reads as the retired futures plan id 'starter'
const PLAN_WORDS = (() => { const m = {}; for (const id of catalogNames.PERPS_IDS) { m[id] = id; [catalogNames.PERPS[id], catalogNames.OLD_NAMES[id]].forEach((n) => { if (n && n.short) m[String(n.short).toLowerCase()] = id; }); } return m; })();
const planIn = (w) => { if (!w) return {}; const k = String(w).toLowerCase(); return { plan: Object.prototype.hasOwnProperty.call(PLAN_WORDS, k) ? PLAN_WORDS[k] : k }; };
function prizeFromText(t) {
  const s = clean(t, 80); let m = /\$\s*(\d+)\s*K\s+(?:([A-Za-z]+)\s+)?Funded/i.exec(s); if (m) return Object.assign({ type: 'funded', size: +m[1] * 1000, plan: COMP_PLAN }, planIn(m[2]));
  m = /\$\s*(\d+)\s*K\s+(?:([A-Za-z]+)\s+)?Eval/i.exec(s); if (m) return Object.assign({ type: 'eval', size: +m[1] * 1000, plan: COMP_PLAN }, planIn(m[2]));
  m = /^([\d,]+)\s+Credits?$/i.exec(s); if (m) return { type: 'credits', amount: +m[1].replace(/,/g, '') };
  return s ? { type: 'cash', note: s } : null;
}
// Competitions saved before prizes were a list only have the words. "3 × $50K Funded Accounts" and "$150K Funded Account + 9 more"
// are read as written; the "more" places are filled from the standard prize table.
function prizesFromText(text, table) {
  const std = (table || []).map((r) => prizeFromText(Array.isArray(r) ? r[1] : r)).filter(Boolean); const s = String(text || '').trim();
  let m = /^(\d+)\s*[×x]\s*(.+?)$/i.exec(s);
  if (m) { const p = prizeFromText(m[2]); return p ? Array.from({ length: Math.min(50, +m[1]) }, () => ({ ...p })) : std; }
  m = /^(.+?)\s*\+\s*(\d+)\s+more$/i.exec(s);
  if (m) { const first = prizeFromText(m[1]); const rest = std.slice(1); const out = first ? [first] : []; for (let i = 0; i < Math.min(49, +m[2]); i++) { const p = rest[Math.min(i, rest.length - 1)]; if (p) out.push({ ...p }); } return out.length ? out : std; }
  const one = prizeFromText(s); return one && one.type !== 'cash' ? [one] : std;
}
function cleanPrize(p, i) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) bad(`Prize ${i + 1} is not in the right shape.`);
  const type = String(p.type || '');
  if (type === 'funded' || type === 'eval') { const size = Number(p.size); if (!Number.isInteger(size) || size < 5000 || size > 1000000 || size % 1000) bad(`Prize ${i + 1}: pick an account size.`); if (p.plan && planOfPrize(p) !== COMP_PLAN) bad(`Prize ${i + 1}: account prizes are ${planWord(COMP_PLAN)} accounts.`); return { type, size, plan: COMP_PLAN }; }
  if (type === 'credits') { const amount = Math.round(Number(p.amount)); if (!(amount > 0) || amount > 10000000) bad(`Prize ${i + 1}: enter how many credits.`); return { type, amount }; }
  if (type === 'cash') { const note = clean(p.note, 80); if (!note) bad(`Prize ${i + 1}: describe the cash prize, for example $500 Cash.`); return { type, note }; }
  return bad(`Prize ${i + 1}: choose a funded account, a free evaluation, credits or cash.`);
}

// ---- Rank tiers: five steps set by profit on the competition account. Each has a profit to reach and bonus credits that are
// paid when the competition ends. Without settings of its own a competition uses a share of its account size
// (0, 6%, 12%, 18%, 24%: $3,000 steps on a $50K account) and 0 / 500 / 1,000 / 2,500 / 5,000 credits.
const TIER_KEYS = ['bronze', 'silver', 'gold', 'platinum', 'diamond']; const TIER_NAMES = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Champion'];
const TIER_SHARE = [0, 0.06, 0.12, 0.18, 0.24]; const TIER_BONUS = [0, 500, 1000, 2500, 5000];
const defTiers = (size) => TIER_SHARE.map((x, i) => ({ need: Math.round(size * x), bonus: TIER_BONUS[i] }));
// Settings sent from the Back Office: five rows, Bronze is the entry tier ($0, no bonus), each next tier needs more profit
// and never pays less. Returns null when they are the standard ones, so the competition keeps following its account size.
function cleanTiers(v, size, n) {
  if (v == null) return null; const at = n ? n + ': ' : '';
  if (!Array.isArray(v) || v.length !== 5 || v.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) bad(`${at}rank tiers need five rows, Bronze to Champion.`);
  const T = v.map((x, i) => { const need = Number(x.need), bonus = Number(x.bonus == null || x.bonus === '' ? 0 : x.bonus);
    if (!Number.isInteger(need) || need < 0 || need > 10000000) bad(`${at}${TIER_NAMES[i]} tier: enter the profit needed in whole dollars.`);
    if (!Number.isInteger(bonus) || bonus < 0 || bonus > 1000000) bad(`${at}${TIER_NAMES[i]} tier: enter the bonus credits as a whole number, 0 to 1,000,000.`);
    return { need, bonus }; });
  if (T[0].need !== 0 || T[0].bonus !== 0) bad(`${at}Bronze is the entry tier: it starts at $0 and has no bonus.`);
  for (let i = 1; i < 5; i++) { if (T[i].need <= T[i - 1].need) bad(`${at}${TIER_NAMES[i]} tier must need more profit than ${TIER_NAMES[i - 1]}.`); if (T[i].bonus < T[i - 1].bonus) bad(`${at}${TIER_NAMES[i]} tier cannot pay fewer credits than ${TIER_NAMES[i - 1]}.`); }
  const D = defTiers(size); return T.every((x, i) => x.need === D[i].need && x.bonus === D[i].bonus) ? null : T;
}
// The tiers a competition really uses, lowest first
function tiersOf(c) { let T = null; try { T = cleanTiers(c.tiers, sizeOf(c)); } catch (e) { T = null; } return (T || defTiers(sizeOf(c))).map((x, i) => ({ key: TIER_KEYS[i], name: TIER_NAMES[i], need: x.need, bonus: x.bonus })); }
const tierIdx = (T, pnl) => { let k = 0; T.forEach((x, i) => { if (pnl >= x.need) k = i; }); return k; };

// How ranking works, in the words traders read on the Competitions page (perps: FundedSky Trade, Classic rules)
const RULES_TEXT = ['Every entrant trades a free competition account on FundedSky Trade with Classic plan rules: a daily loss limit and a static max loss, no profit target.',
  'Traders are ranked by closed profit on their competition account, highest first. Open positions do not count until they are closed.',
  'When the competition ends, any open positions are closed at the mark price and that result counts in the final ranking.',
  'Hitting the daily loss limit or the max loss closes the account and ends the entry: the trader leaves the ranking.',
  'Traders with the same profit share the same rank. When a tie decides who gets a prize, the trader who reached that profit first (the earlier last trade) is placed higher. If that is also equal, the trader who registered first is placed higher.',
  'Prizes go to ranked traders who finish in profit. Traders who have not traded yet are listed without a rank.',
  'A competition starts at 12:00 AM UTC on its start date and ends at 11:59 PM UTC on its end date.'];
// The same, with the Classic limits of the competition's account size read from the catalog ("a 3% daily loss limit and a 6% static max loss")
function rulesText(cat, c) {
  try { const p = planFor(cat, sizeOf(c), c && c.plan); const r = ((cat.planRules || {})[p.plan] || {})[p.size]; const e = r && r.eval; if (!e || !(e.dllPct > 0) || !(e.maxLossPct > 0)) return RULES_TEXT;
    return [`Every entrant trades a free ${K(p.size)} competition account on FundedSky Trade with ${planWord(p.plan)} plan rules: a ${e.dllPct}% daily loss limit (${money0(e.dll)}) and a ${e.maxLossPct}% static max loss (${money0(e.maxLoss)}), no profit target.`].concat(RULES_TEXT.slice(1));
  } catch (e) { return RULES_TEXT; }
}
const money0 = (v) => '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 });

// One competition in the shape the rest of the app reads. Lenient: older saved rows get their dates and prizes worked out.
function shape(c, table) {
  const st = isLive(c) ? 'live' : isOver(c) ? 'ended' : 'upcoming';
  const startAt = dayOf(c.startAt) || dayOf(c.start); const endAt = dayOf(c.endAt) || dayOf(c.end);
  let prizes; try { prizes = Array.isArray(c.prizes) ? c.prizes.map(cleanPrize) : prizesFromText(c.prize, table); } catch (e) { prizes = prizesFromText(c.prize, table); }
  return Object.assign({ id: String(c.id), n: String(c.n || 'Competition'), st, start: startAt ? dayText(startAt) : String(c.start || ''), end: endAt ? dayText(endAt) : String(c.end || ''), startAt, endAt,
    size: `${K(sizeOf(c))} ${planWord(c.plan)} practice account`, entry: String(c.entry || 'Free'), players: 0, prizes, prize: Array.isArray(c.prizes) || !c.prize ? prizeText(prizes) : String(c.prize), rule: String(c.rule || 'Highest profit with no rule breaks') }, c.plan ? { plan: String(c.plan) } : {}, (() => { try { const T = cleanTiers(c.tiers, sizeOf(c)); return T ? { tiers: T } : {}; } catch (e) { return {}; } })());
}
const shapeAll = (v, C) => (Array.isArray(v) ? v : []).filter((c) => c && typeof c === 'object' && !Array.isArray(c) && c.id != null && c.id !== '').map((c) => shape(c, C.cprizes));
async function list() { const C = await content.all(); return shapeAll(C.competitions, C); }

// Check a list sent from the Back Office before it is saved: real names, dates, sizes and prizes, no duplicate ids.
// A competition that has not ended must use a size the Classic plan sells on FundedSky Trade (5K to 200K today), and each account
// prize must be a plan and size on sale: a retired size such as $150K is refused, never moved to another size. Ended competitions
// are history and keep what they were saved with.
// only (a Set of ids, optional): the competitions being created or edited. Another competition that no longer passes (an old one
// with a prize plan that is not sold any more) is kept as it is stored instead of refusing the save of the one being changed.
async function validate(value, only) {
  if (!Array.isArray(value)) bad('This content is not in the right shape.');
  if (value.length > 200) bad('That is too many competitions.');
  const table = (await content.all()).cprizes; const cat = await core.catalog(); const seen = new Set();
  const one = (c, i) => { const at = `Competition ${i + 1}`;
    if (!c || typeof c !== 'object' || Array.isArray(c)) bad(`${at} is not in the right shape.`);
    const id = clean(c.id, 30); if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/.test(id)) bad(`${at} needs an id (letters, numbers and dashes, up to 20).`);
    if (seen.has(id)) bad(`Two competitions have the id ${id}.`); seen.add(id);
    const n = clean(c.n, 80); if (!n) bad(`${at} needs a name.`);
    if (!['upcoming', 'live', 'running', 'ended', 'done'].includes(c.st)) bad(`${n}: the status must be upcoming, live or ended.`);
    const startAt = dayOf(c.startAt != null && c.startAt !== '' ? c.startAt : c.start); const endAt = dayOf(c.endAt != null && c.endAt !== '' ? c.endAt : c.end);
    if (!startAt) bad(`${n}: the start date is not a real date.`); if (!endAt) bad(`${n}: the end date is not a real date.`);
    if (endAt < startAt) bad(`${n}: the end date is before the start date.`);
    if (!/\d\s*K/i.test(String(c.size || ''))) bad(`${n}: pick a practice account size.`);
    const prizes = Array.isArray(c.prizes) ? c.prizes.map(cleanPrize) : prizesFromText(c.prize, table);
    if (prizes.length > 50) bad(`${n}: at most 50 prizes.`);
    const st = isLive(c) ? 'live' : isOver(c) ? 'ended' : 'upcoming'; const tiers = cleanTiers(c.tiers, sizeOf(c), n);
    if (st !== 'ended') {
      const sizes = compSizes(cat, c.plan); if (!sizes.includes(sizeOf(c))) bad(`${n}: there is no ${K(sizeOf(c))} ${planWord(c.plan)} account on FundedSky Trade. Pick one of ${sizes.map(K).join(', ')}.`);
      prizes.forEach((p, k) => { if (p.type !== 'funded' && p.type !== 'eval') return; const zs = compSizes(cat, p.plan); if (!zs.includes(p.size)) bad(`${n}, prize ${k + 1}: there is no ${K(p.size)} ${planWord(p.plan)} account on sale. Pick one of ${zs.map(K).join(', ') || 'the sizes on sale'}.`); });
    }
    const plan = c.plan && compSizes(cat, c.plan).length ? { plan: String(c.plan) } : {};
    return Object.assign({ id, n, st, start: dayText(startAt), end: dayText(endAt), startAt, endAt, size: `${K(sizeOf(c))} ${planWord(c.plan)} practice account`, entry: clean(c.entry, 40) || 'Free', players: 0, prizes, prize: prizeText(prizes), rule: clean(c.rule, 160) || 'Highest profit with no rule breaks' }, plan, tiers ? { tiers } : {}); };
  return value.map((c, i) => { try { return one(c, i); } catch (e) { if (only && c && typeof c === 'object' && !Array.isArray(c) && !only.has(String(c.id)) && e instanceof HttpError) return c; throw e; } });
}

// The plan a competition account or account prize is made on: an active, for-sale evaluation plan that trades on FundedSky Trade
// (the plan named, else Classic), at exactly the size asked for. A size that plan does not sell is refused: never moved to the
// nearest size or to another plan (a $150K prize must not quietly become a $100K or a Pro account).
const COMP_PLATFORM = 'FundedSky Trade';
// A futures-era competition account replaced by a FundedSky Trade one (server/compsperps.js movePerps): kept for the record, never
// ranked, never counted as the trader's entry
const MOVED = 'Moved to FundedSky Trade';
const LIVE_ACCT = "NOT (a.phase='closed' AND a.breach_reason IS NOT DISTINCT FROM '" + MOVED + "')";
// 1-Step plans only: competition accounts never pass, so a 2-Step plan is never a competition or prize plan (owner, Dec 21 2026)
const compPlans = (cat) => cat.plans.filter((p) => p.kind !== 'funded' && p.id !== 'instant' && p.active !== false && p.forSale !== false && (p.platforms || []).includes(COMP_PLATFORM) && require('./catalog').stepsOf(p.id, cat) !== 2);
const compPlan = (cat, planId) => { const E = compPlans(cat); return E.find((p) => p.id === (planId || COMP_PLAN)) || null; };
const compSizes = (cat, planId) => { const p = compPlan(cat, planId); return p ? p.sizes.map((z) => z.size).sort((a, b) => a - b) : []; };
function planFor(cat, size, planId) {
  const p = compPlan(cat, planId); if (!p) bad(`The ${planWord(planId)} plan is not on sale on FundedSky Trade, so there is no account to open for this competition.`);
  if (!p.sizes.some((z) => z.size === size)) bad(`There is no ${K(size)} ${planWord(p.id)} account on FundedSky Trade.`);
  return { plan: p.id, size, platform: COMP_PLATFORM };
}

let syncing = null;
// Make sure every registered trader in a live competition has an account, and close the accounts of competitions that are
// over or no longer in the list
async function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    const C = await list(); const cat = await core.catalog(); const made = [];
    for (const c of C.filter(isLive)) {
      const regs = await db.all(`SELECT u.id FROM users u WHERE (u.settings->'comps'->>$1)='true' AND u.status='active' AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.comp=$1 AND ${LIVE_ACCT})`, [c.id]);
      // a competition whose size is no longer on sale opens nothing (and says why in the log); the others still open
      if (regs.length) { try { planFor(cat, sizeOf(c), c.plan); } catch (e) { console.error(`comps ${c.id}: ${(e && e.message) || e} No competition accounts opened.`); continue; } }
      for (const r of regs) { try { made.push(await openFor(c, r.id, cat)); } catch (e) { console.error(`comps open ${c.id} for ${r.id}: ${(e && e.message) || e}`); } }
    }
    await db.q("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason='Competition ended' WHERE comp IS NOT NULL AND phase IN ('active','review') AND NOT (comp = ANY($1))", [C.filter(isLive).map((c) => c.id)]);
    await perpsFollow().catch((e) => console.error('comps perps', e.message));
    await announceNew(C).catch((e) => console.error('comps announce', e.message));
    return made;
  })().finally(() => { syncing = null; });
  return syncing;
}
// A new competition is announced once in the dashboard bell to every active trader who left the Competitions switch on
// (Settings, Notifications: settings.nComp). Competitions that already exist the first time this runs are not announced.
async function announceNew(C) {
  const open = C.filter((c) => c && c.id && (c.st === 'upcoming' || isLive(c)));
  const row = await db.one("SELECT v FROM kv WHERE k='comps.announced'"); const seen = row && Array.isArray(row.v) ? row.v : null;
  const fresh = seen ? open.filter((c) => !seen.includes(c.id)) : [];
  if (seen && !fresh.length) return 0;
  await db.q("INSERT INTO kv(k,v) VALUES('comps.announced',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify((seen || []).concat((seen ? fresh : open).map((c) => c.id)).slice(-500))]);
  if ((((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}).competitions === false) return 0;
  for (const c of fresh) {
    await db.q(`INSERT INTO notifications(user_id,title,body,go,read) SELECT u.id,$1,$2,'competitions', COALESCE(u.settings->>'nPush','true')='false' FROM users u
      WHERE u.role='trader' AND u.status='active' AND COALESCE(u.settings->>'nComp','true')<>'false'`,
    [(isLive(c) ? 'New competition is live: ' : 'New competition: ') + String(c.n || 'Competition').slice(0, 120), [c.start && c.end ? `${c.start} to ${c.end}` : '', c.prize ? `Prize: ${c.prize}` : '', isLive(c) ? 'Join now for a free competition account.' : 'Register free in Competitions.'].filter(Boolean).join('. ').slice(0, 600)]);
  }
  return fresh.length;
}
// FundedSky Trade (perps) competition accounts follow their competition through the engine (server/perpsw.js), never by a write to
// accounts: closed while the competition is not live or the trader is disqualified, open again (reinstated) when it is live and the
// closure was ours. Runs after each change here and on every sync (automations), so a close refused for a stale price is tried again.
// A competition being ended (end() below, ENDING) or past its end date is never opened again here, so a sync running while end()
// closes its accounts cannot reinstate them before the final ranking.
const ENDING = new Set(); const WAIT_ALERT = new Map(); // comp id -> when the team was last told it could not end (once an hour)
async function perpsFollow(compId) {
  const C = await list(); const today = todayUTC(); const live = new Set(C.filter((c) => isLive(c) && !ENDING.has(c.id) && !(c.endAt && c.endAt < today)).map((c) => c.id)); const DQ = (await kvGet('store.competitions.dq')) || {};
  const rows = await db.all(`SELECT a.id, a.comp, a.user_id, t.status, t.closed_reason FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.comp IS NOT NULL${compId ? ' AND a.comp=$1' : ''}
    AND (t.status IN ('active','paused') OR (t.status='closed' AND t.closed_reason IN ('Competition ended','Disqualified')))`, compId ? [compId] : []);
  const out = { closed: [], opened: [], failed: [] };
  for (const r of rows) {
    const dq = (DQ[r.comp] || []).map(Number).includes(Number(r.user_id)); const open = live.has(r.comp) && !dq;
    try {
      if (!open && r.status !== 'closed') { await PW.close(r.id, { reason: dq ? 'Disqualified' : 'Competition ended' }); out.closed.push(r.id); }
      else if (open && r.status === 'closed') { await PW.reinstate(r.id, { reason: 'Competition open again' }); out.opened.push(r.id); }
    } catch (e) { out.failed.push(r.id); console.error('comps perps', r.id, e && e.message); }
  }
  return out;
}
async function openFor(c, userId, cat) {
  cat = cat || await core.catalog(); const p = planFor(cat, sizeOf(c), c.plan);
  return db.tx(async (t) => {
    const lock = await t.one('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]); if (!lock) return null;
    const have = await t.one(`SELECT a.id FROM accounts a WHERE a.user_id=$1 AND a.comp=$2 AND ${LIVE_ACCT}`, [userId, c.id]); if (have) return have.id;
    // comp: the account is a competition account from the start, so its trade account opens as kind 'comp' (bridge.openFor)
    const id = await core.createAccount(t, { userId, plan: p.plan, size: p.size, platform: p.platform, addons: [], comp: c.id });
    await t.q('UPDATE accounts SET comp=$2 WHERE id=$1', [id, c.id]);
    await core.notify(t, userId, `${c.n} has started`, `Your free ${K(p.size)} ${planWord(p.plan)} competition account ${id} is ready on FundedSky Trade. Trade it to climb the leaderboard.`, 'competitions');
    return id;
  });
}
// A trader registers: the time is kept (it breaks ties), and if the competition is already running their account opens right away
async function join(compId, userId) {
  const c = (await list()).find((x) => x.id === compId); if (!c) bad('Competition not found', 404);
  if (isOver(c)) bad('This competition has ended.');
  await db.q("UPDATE users SET settings = jsonb_set(jsonb_set(settings, '{comps}', COALESCE(settings->'comps','{}'::jsonb) || jsonb_build_object($2::text, true)), '{compsAt}', jsonb_build_object($2::text, to_jsonb(now())) || COALESCE(settings->'compsAt','{}'::jsonb)) WHERE id=$1", [userId, c.id]);
  return isLive(c) ? openFor(c, userId) : null;
}

const settings = async (q) => Object.assign({ pubLb: true, showCtry: true, hideName: true, kycWin: true }, (await kvGet('store.competitions.settings', q)) || {});

// THE ranking. Every entrant of a competition, in order:
//   1. ranked: traded and still in. Profit, highest first; the same profit shares a rank (1, 2, 2, 4). Inside a tie the trader
//      who got there first (earlier last trade) comes first, then the earlier registration: that order decides prize places.
//   2. unranked: entered but no trades yet (no rank).
//      Trades: futures accounts count their trades rows; FundedSky Trade (perps) accounts count their fills from the trader's own
//      orders (trade_fills with an order: market, limit, TP/SL), never the closing fills of a breach or a staff close. The last trade
//      time is the latest such fill. Profit is balance minus start: on perps the cash balance the bridge mirrors (realized P&L, fees
//      and funding); end() closes every open perps position at its mark first, so the final ranking includes it.
//   3. out: broke a rule, disqualified, or the account was closed by staff.
// The trader dashboard reads each leaderboard through a 30-second cache (it was rebuilt for every dashboard load)
const BC = new Map();
async function boardCached(compId) { const hit = BC.get(compId); if (hit && Date.now() - hit.at < 30000) return hit.p;
  const p = board(compId); BC.set(compId, { at: Date.now(), p }); p.catch(() => BC.delete(compId)); return p; }
// Dashboard and back-office loads start a sync at most once a minute; joining or starting a competition still syncs right away
let syncAt = 0;
function syncSoon() { if (Date.now() - syncAt < 60000) return Promise.resolve(); syncAt = Date.now(); return sync(); }
async function board(compId, q) {
  q = q || db;
  // Two indexed lookups instead of one join over every trader: the competition's accounts (accounts_comp), then traders who
  // registered and have no account yet. The same rows as before, but the time no longer grows with the number of traders.
  const rows = await q.all(`SELECT u.id uid, u.first, u.last, u.country, u.kyc_status, u.settings->'compsAt'->>$1 regat, a.id acct, a.balance, a.start_bal, a.peak_eod, a.phase, a.days_traded, a.breach_reason, a.created_at opened,
      CASE WHEN ta.id IS NULL THEN (SELECT count(*)::int FROM trades t WHERE t.account_id=a.id) ELSE (SELECT count(*)::int FROM trade_fills f WHERE f.acct_id=ta.id AND f.order_id IS NOT NULL) END trades,
      CASE WHEN ta.id IS NULL THEN (SELECT max(t.ts) FROM trades t WHERE t.account_id=a.id) ELSE (SELECT max(f.created_at) FROM trade_fills f WHERE f.acct_id=ta.id AND f.order_id IS NOT NULL) END last_trade
    FROM accounts a JOIN users u ON u.id=a.user_id LEFT JOIN trade_accounts ta ON ta.fs_account=a.id WHERE a.comp=$1 AND ${LIVE_ACCT}
    UNION ALL
    SELECT u.id, u.first, u.last, u.country, u.kyc_status, u.settings->'compsAt'->>$1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
    FROM users u WHERE (u.settings->'comps'->>$1)='true' AND u.status='active' AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.comp=$1 AND ${LIVE_ACCT})`, [compId]);
  const dq = new Set(((await kvGet('store.competitions.dq', q)) || {})[compId] || []);
  const L = rows.map((r) => { const has = !!r.acct; const start = Number(r.start_bal) || 0, bal = Number(r.balance) || 0, peak = Math.max(Number(r.peak_eod) || 0, start);
    const isDq = dq.has(r.uid); const shut = has && r.phase === 'closed' && r.breach_reason !== 'Competition ended';
    const out = isDq || (has && r.phase === 'breached') || shut; const traded = has && r.trades > 0;
    return { uid: r.uid, acct: r.acct || '', first: r.first || '', last: r.last || '', country: r.country || '', kyc: r.kyc_status, pnl: has ? Math.round((bal - start) * 100) / 100 : 0, pct: has && start ? Math.round((bal - start) / start * 10000) / 100 : 0,
      dd: has && start ? Math.round(Math.max(0, peak - bal) / start * 1000) / 10 : 0, days: r.days_traded || 0, trades: r.trades || 0, lastTrade: r.last_trade ? new Date(r.last_trade).getTime() : 0,
      reg: new Date(r.regat || r.opened || 0).getTime() || 0, dq: isDq, out, state: out ? 'out' : traded ? 'ranked' : 'unranked', why: isDq ? 'Disqualified' : has && r.phase === 'breached' ? 'Broke a rule' : shut ? 'Account closed' : traded ? '' : 'No trades yet', rank: null, pos: null, tied: false, gap: 0, above: null }; });
  // equipped pack status items (badge, frame) shown next to the name (server/packs_launch.js flairOf; nothing while packs are off)
  { const F = await require('./packs_launch').flairOf(L.map((x) => x.uid), q).catch(() => ({})); L.forEach((x) => { const f = F[x.uid]; if (f && (f.badge || f.frame)) x.flair = { badge: f.badge || null, frame: f.frame || null }; }); }
  const ranked = L.filter((x) => x.state === 'ranked').sort((a, b) => (b.pnl - a.pnl) || (a.lastTrade - b.lastTrade) || (a.reg - b.reg) || (a.uid - b.uid));
  ranked.forEach((x, i) => { x.pos = i + 1; x.rank = i && ranked[i - 1].pnl === x.pnl ? ranked[i - 1].rank : i + 1; });
  // gap: how far behind the next better rank (not the trader they are tied with)
  ranked.forEach((x, i) => { x.tied = (i > 0 && ranked[i - 1].rank === x.rank) || (i + 1 < ranked.length && ranked[i + 1].rank === x.rank); const k = x.rank - 2; if (k >= 0) { x.gap = Math.round((ranked[k].pnl - x.pnl) * 100) / 100; x.above = ranked[k].rank; } });
  const unranked = L.filter((x) => x.state === 'unranked').sort((a, b) => (a.reg - b.reg) || (a.uid - b.uid));
  const out = L.filter((x) => x.state === 'out').sort((a, b) => (b.pnl - a.pnl) || (a.uid - b.uid));
  return { rows: ranked.concat(unranked, out), total: { entrants: L.length, ranked: ranked.length, unranked: unranked.length, out: out.length } };
}
// Kept for older callers: the ordered rows only
async function leaderboard(compId) { return (await board(compId)).rows; }

// Who gets which prize: place N goes to the trader in position N of the ranking, as long as they finished in profit
function pickWinners(c, B) {
  const ranked = B.rows.filter((x) => x.state === 'ranked' && x.pnl > 0);
  return c.prizes.slice(0, ranked.length).map((p, i) => { const x = ranked[i]; return { place: ordinal(i + 1), pos: i + 1, rank: x.rank, prize: prizeLabel(p), type: p.type, size: p.size, amount: p.amount, note: p.note, uid: x.uid, pnl: x.pnl, status: 'Waiting', of: B.total ? B.total.ranked : ranked.length }; }); // of: ranked traders, printed on the winner's certificate (server/certs.js reads these records)
}
const nameOf = (x, set) => `${x.first} ${set.hideName === false ? x.last : (x.last || '').slice(0, 1) + '.'}`.trim();

// One lock per competition, so two people (or a person and the schedule) cannot start or end it at the same moment
const locked = (id, fn) => db.tx(async (t) => { await t.q('SELECT pg_advisory_xact_lock(hashtext($1))', ['comp:' + id]); return fn(t); });
async function saveList(L, t) { await kvPut('content.competitions', L, t); content.reset(); }
const stored = async (t) => { const v = await kvGet('content.competitions', t); const C = await content.all(); return shapeAll(Array.isArray(v) ? v : C.competitions, C); };

// ---- Tier bonuses. When a competition ends every ranked entrant gets the bonus credits of the tier their profit reached.
// One ledger row per competition and trader (ref 'comptier:<id>', unique), so ending twice or a retry never pays twice.
// Entrants who are out (broke a rule, disqualified, closed) and entrants with no trades get nothing.
const tierRef = (id) => 'comptier:' + id; const tierFixRef = (id) => 'comptierfix:' + id;
async function payTiers(c, B, t) {
  const T = tiersOf(c); const fresh = new Map();
  for (const x of B.rows) { if (x.state !== 'ranked') continue; const tr = T[tierIdx(T, x.pnl)]; if (!(tr.bonus > 0)) continue;
    const row = await t.one("INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,$3,'earned',$4) ON CONFLICT (user_id, ref) WHERE ref LIKE 'comptier:%' DO NOTHING RETURNING id", [x.uid, `${c.n}: ${tr.name} tier bonus`.slice(0, 160), tr.bonus, tierRef(c.id)]);
    if (row) { await t.q('UPDATE users SET points=points+$1 WHERE id=$2', [tr.bonus, x.uid]); fresh.set(x.uid, { tier: tr.name, bonus: tr.bonus }); } }
  return fresh;
}
// A result changed after the end (disqualified or put back): the bonus follows. Taken back as far as the balance allows, or paid.
async function fixTier(c, B, uid, t) {
  const T = tiersOf(c); const x = B.rows.find((r) => r.uid === uid); const tr = x && x.state === 'ranked' ? T[tierIdx(T, x.pnl)] : null; const due = tr ? tr.bonus : 0;
  const u = await t.one('SELECT points FROM users WHERE id=$1 FOR UPDATE', [uid]); if (!u) return 0;
  const net = (await t.one('SELECT COALESCE(sum(delta),0)::int n FROM points_log WHERE user_id=$1 AND ref = ANY($2)', [uid, [tierRef(c.id), tierFixRef(c.id)]])).n;
  const delta = due > net ? due - net : -Math.min(net - due, Math.max(0, u.points)); if (!delta) return 0;
  await t.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,$3,$4,$5)', [uid, (delta > 0 ? `${c.n}: ${tr.name} tier bonus` : `${c.n}: tier bonus taken back (disqualified)`).slice(0, 160), delta, delta > 0 ? 'earned' : 'refund', tierFixRef(c.id)]);
  await t.q('UPDATE users SET points=points+$1 WHERE id=$2', [delta, uid]); return delta;
}
// What staff see in a finished competition: each ranked entrant's tier and the credits the ledger really holds for it
async function tierResults(c, B, t) {
  const T = tiersOf(c); const net = new Map((await (t || db).all('SELECT user_id, sum(delta)::int n FROM points_log WHERE ref = ANY($1) GROUP BY user_id', [[tierRef(c.id), tierFixRef(c.id)]])).map((r) => [r.user_id, r.n]));
  return B.rows.filter((x) => x.state === 'ranked' || net.get(x.uid)).map((x) => { const tr = x.state === 'ranked' ? T[tierIdx(T, x.pnl)] : null; return { uid: x.uid, tier: tr ? tr.key : '', name: tr ? tr.name : '', bonus: tr ? tr.bonus : 0, paid: net.get(x.uid) || 0, pnl: x.pnl, rank: x.rank }; });
}

// ---- Rank history: one row per ranked entrant per day (UTC). The automations run writes today's row for every
// live competition and overwrites it until the day is over, so each day keeps the rank the trader closed it with.
async function snapRanks(c, B, day, t) {
  const R = B.rows.filter((x) => x.state === 'ranked'); if (!R.length) return 0;
  await (t || db).q(`INSERT INTO comp_ranks(comp,user_id,day,rk,n,pnl) SELECT $1, u, $2::date, r, $3, p FROM unnest($4::int[], $5::int[], $6::numeric[]) AS x(u, r, p)
    ON CONFLICT (comp,user_id,day) DO UPDATE SET rk=EXCLUDED.rk, n=EXCLUDED.n, pnl=EXCLUDED.pnl`, [c.id, day, R.length, R.map((x) => x.uid), R.map((x) => x.rank), R.map((x) => x.pnl)]);
  return R.length;
}
async function snapshot(day) { const today = dayOf(day) || todayUTC(); let n = 0;
  for (const c of (await list()).filter(isLive)) { if ((c.startAt && today < c.startAt) || (c.endAt && today > c.endAt)) continue; n += await snapRanks(c, await board(c.id), today); }
  return n; }

async function start(id, actor) {
  const made = await locked(id, async (t) => { const L = await stored(t); const c = L.find((x) => x.id === id); if (!c) bad('Competition not found', 404);
    if (isLive(c)) return false; if (isOver(c)) bad('This competition has already ended.');
    const today = todayUTC(); c.st = 'live'; if (!c.startAt || c.startAt > today) { c.startAt = today; c.start = dayText(today); } if (!c.endAt || c.endAt < today) { c.endAt = today; c.end = dayText(today); }
    await saveList(L, t);
    // accounts closed when this competition was set back to upcoming (or reopened after it ended) open again with it
    await t.q("UPDATE accounts SET phase='active', closed_at=NULL, breach_reason=NULL WHERE comp=$1 AND phase='closed' AND breach_reason='Competition ended' AND NOT EXISTS (SELECT 1 FROM trade_accounts ta WHERE ta.fs_account=accounts.id)", [id]); return true; });
  content.reset();
  if (made) { await core.audit(actor || null, 'competition.start', id, { auto: !actor }); await sync(); require('./discord').compsSoon(); }
  return { started: made };
}

// FundedSky Trade competition accounts still open close at their marks through the engine (orders cancelled, positions closed,
// reason 'Competition ended'), so their balance holds every gain and loss before the final ranking is taken. -> [{ account, error }]
// for the ones that could not close (a market without a live price, a halted market).
async function closeTrades(compId) {
  const rows = await db.all("SELECT a.id FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.comp=$1 AND t.status IN ('active','paused') ORDER BY a.id", [compId]);
  const failed = [];
  for (const r of rows) { try { await PW.close(r.id, { reason: 'Competition ended' }); } catch (e) { failed.push({ account: r.id, error: String((e && e.message) || e).slice(0, 200) }); } }
  return failed;
}
// End a competition in one step: accounts close, the ranking is taken once, winners are stored, and everyone is told.
// FundedSky Trade accounts close at their marks first (closeTrades). If any cannot close yet, nothing ends: staff get the reason
// (409), the schedule logs it, alerts the team and tries again on its next run, so prizes are never decided on a partial balance.
async function end(id, actor) {
  { const c0 = (await list()).find((x) => x.id === id); const W0 = (await kvGet('store.competitions.winners')) || {};
    if (c0 && !(isOver(c0) && W0[id])) {
      ENDING.add(id); let failed;
      try { failed = await closeTrades(id); } catch (e) { ENDING.delete(id); throw e; }
      if (failed.length) ENDING.delete(id);
      if (failed.length) {
        const msg = `${failed.length === 1 ? 'A FundedSky Trade account' : failed.length + ' FundedSky Trade accounts'} in this competition could not be closed yet (${failed.slice(0, 3).map((x) => `${x.account}: ${x.error}`).join('; ')}), so the competition has not ended. Try again when prices are live.`;
        await core.audit(actor || null, 'competition.end_wait', id, { auto: !actor, failed });
        if (actor) bad(msg, 409);
        console.error('[comps] end ' + id + ': ' + msg);
        if (Date.now() - (WAIT_ALERT.get(id) || 0) > 3600e3) { WAIT_ALERT.set(id, Date.now()); require('./integrations').alert('risk', `:warning: Competition ${id} could not end: ${msg}`).catch(() => {}); }
        return { ended: false, waiting: failed, winners: [] };
      }
    } }
  const r = await locked(id, async (t) => { const L = await stored(t); const c = L.find((x) => x.id === id); if (!c) bad('Competition not found', 404);
    const W = (await kvGet('store.competitions.winners', t)) || {};
    if (isOver(c) && W[id]) return null;
    // futures accounts close here; FundedSky Trade accounts were closed through the engine above (the bridge mirrors their phase)
    await t.q("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason='Competition ended' WHERE comp=$1 AND phase IN ('active','review') AND NOT EXISTS (SELECT 1 FROM trade_accounts ta WHERE ta.fs_account=accounts.id)", [id]);
    const B = await board(id, t); const winners = pickWinners(c, B); W[id] = winners; await kvPut('store.competitions.winners', W, t);
    const bonus = await payTiers(c, B, t); const TR = (await kvGet('store.competitions.tiers', t)) || {}; TR[id] = await tierResults(c, B, t); await kvPut('store.competitions.tiers', TR, t);
    const today = todayUTC(); await snapRanks(c, B, c.endAt && c.endAt < today ? c.endAt : today, t); c.st = 'ended'; if (!c.endAt || c.endAt > today) { c.endAt = today; c.end = dayText(today); } if (c.startAt && c.startAt > c.endAt) { c.startAt = c.endAt; c.start = c.end; }
    await saveList(L, t);
    return { c, B, winners, bonus }; }).finally(() => ENDING.delete(id));
  content.reset();
  if (!r) return { ended: false, winners: ((await kvGet('store.competitions.winners')) || {})[id] || [] };
  await core.audit(actor || null, 'competition.end', id, { auto: !actor, winners: r.winners.map((w) => [w.place, w.uid, w.prize]), tierBonuses: r.bonus.size, tierCredits: [...r.bonus.values()].reduce((s2, x) => s2 + x.bonus, 0) });
  await perpsFollow(id).catch((e) => console.error('comps perps', e.message));
  await tellEnd(r.c, r.B, r.winners, r.bonus).catch((e) => console.error('comps tellEnd', e.message));
  // Discord competitions channel: the results post (server/discord.js; the 15-minute run catches it too)
  require('./discord').compsSoon();
  return { ended: true, winners: r.winners };
}
// A prize place comes with a certificate (server/certs.js builds it from the stored winner): its ID and public link, or null when
// competition certificates are switched off in Back Office › Rewards › Templates or this one was revoked
async function certOf(cid, pos) { const C = require('./certs'); const id = C.compCertId(cid, pos); if ((await C.certOff()).Competition || (await C.revoked()).includes(id)) return null; return { id, url: require('./auth').BASE() + '/cert/' + encodeURIComponent(id) }; }
// "Your certificate is ready": its own notification, which opens the certificate in Rewards › Certificates (sent just before the prize
// notification, so the prize stays on top of the list)
async function tellCert(uid, c, w, ce) { if (ce) await core.notify(null, uid, 'Your certificate is ready', `Your ${w.place} Place certificate for ${c.n} is ready to view and share.`, 'rewards?tab=certs&cert=' + encodeURIComponent(ce.id)); }
// Notification and email to every entrant when it ends, and to each winner about their prize
async function tellEnd(c, B, winners, bonus) {
  const mail = require('./mail'); const base = require('./auth').BASE(); const url = base + '/app#competitions'; const set = await settings(); const won = new Map(winners.map((w) => [w.uid, w]));
  const first = B.rows.find((x) => x.pos === 1 && x.pnl > 0); const top = first ? `${nameOf(first, set)} finished first.` : 'Nobody finished in profit, so no prizes were won.';
  const noMail = new Set((await db.all("SELECT id FROM users WHERE id = ANY($1) AND (settings->>'nComp')='false'", [B.rows.map((x) => x.uid)])).map((x) => x.id));
  for (const x of B.rows) { const w = won.get(x.uid);
    const tb = bonus && bonus.get(x.uid);
    const res = (x.state === 'ranked' ? `You finished ${ordinal(x.rank)} of ${B.total.ranked}${x.tied ? ' (tied)' : ''}.` : x.state === 'out' ? `Your entry was out of the ranking (${x.why.toLowerCase()}).` : 'You did not place a trade, so you were not ranked.') + (tb ? ` You reached the ${tb.tier} tier, so ${tb.bonus.toLocaleString('en-US')} bonus credits were added to your balance.` : '');
    if (w) { const kyc = set.kycWin !== false && x.kyc !== 'verified'; const ce = await certOf(c.id, w.pos).catch(() => null);
      const next = kyc ? 'Verify your identity in Settings so we can send it.' : 'We will send it shortly. Nothing else is needed from you right now.';
      await tellCert(x.uid, c, w, ce); await core.notify(null, x.uid, `You won ${aPrize(w.prize)} in ${c.n}`, `${res} Your prize for ${w.place} place is ${aPrize(w.prize)}. ${next}`, kyc ? 'settings?tab=identity' : 'competitions');
      mail.t('compwin', x.uid, { competition: c.n, place: w.place, prize: w.prize, won: aPrize(w.prize), result: res, next, cert: ce ? 'Your certificate is ready: ' + ce.url : '', url: kyc ? base + '/app#settings?tab=identity' : url });
    } else {
      await core.notify(null, x.uid, `${c.n} has ended`, `${res} ${top}${x.acct ? ` Your competition account ${x.acct} is now closed.` : ''}`, 'competitions');
      if (!noMail.has(x.uid)) mail.t('compend', x.uid, { competition: c.n, result: res, winner: top, url });
    } }
}
// A finished competition put back to upcoming or live from the list: its accounts reopen and the winners are dropped (not once a prize went out)
async function reopen(c, t) {
  const W = (await kvGet('store.competitions.winners', t)) || {};
  if ((W[c.id] || []).some((w) => w.status === 'Sent')) bad(`${c.n} cannot be reopened: a prize has already been sent.`);
  if (W[c.id]) { delete W[c.id]; await kvPut('store.competitions.winners', W, t); }
  { const TR = (await kvGet('store.competitions.tiers', t)) || {}; if (TR[c.id]) { delete TR[c.id]; await kvPut('store.competitions.tiers', TR, t); } } // the ledger rows stay, so a second ending never pays twice
  if (isLive(c)) await t.q("UPDATE accounts SET phase='active', closed_at=NULL, breach_reason=NULL WHERE comp=$1 AND phase='closed' AND breach_reason='Competition ended' AND NOT EXISTS (SELECT 1 FROM trade_accounts ta WHERE ta.fs_account=accounts.id)", [c.id]);
}
// Save the whole list (Back Office content editor). Status changes made this way go through the same steps as the buttons.
async function save(value, actor) {
  const next = await validate(value); const prev = await stored(); const P = Object.fromEntries(prev.map((c) => [c.id, c]));
  const ending = next.filter((c) => isOver(c) && P[c.id] && !isOver(P[c.id])).map((c) => c.id);
  const gone = prev.filter((c) => !next.some((x) => x.id === c.id));
  try { await db.tx(async (t) => { for (const c of next) if (!isOver(c) && P[c.id] && isOver(P[c.id])) await reopen(c, t);
    // competitions that are ending stay as they were for a moment: end() below takes the ranking and flips them
    await saveList(next.map((c) => (ending.includes(c.id) ? Object.assign({}, c, { st: P[c.id].st }) : c)), t); }); } finally { content.reset(); }
  for (const c of gone) { const rows = await db.all("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason='Competition ended' WHERE comp=$1 AND phase IN ('active','review') RETURNING user_id", [c.id]);
    await perpsFollow(c.id).catch((e) => console.error('comps perps', e.message));
    for (const r of rows) await core.notify(null, r.user_id, `${c.n} was cancelled`, 'This competition was removed, so your competition account is closed. Nothing changes on your other accounts.', 'competitions'); }
  for (const id of ending) await end(id, actor);
  await sync();
  return next;
}
// New competition from the Back Office form. Ids keep counting up, so a removed competition's id is never used again.
async function create(b, actor) {
  b = b || {}; const L = await list(); const used = new Set(L.map((c) => c.id)); (await db.all('SELECT DISTINCT comp FROM accounts WHERE comp IS NOT NULL')).forEach((r) => used.add(r.comp));
  Object.keys((await kvGet('store.competitions.winners')) || {}).forEach((k) => used.add(k));
  (await db.all("SELECT DISTINCT jsonb_object_keys(settings->'comps') k FROM users WHERE jsonb_typeof(settings->'comps')='object'")).forEach((r) => used.add(r.k));
  let n = Math.max(9, ...[...used].map((x) => { const m = /^C-(\d+)$/.exec(x); return m ? +m[1] : 0; })) + 1; while (used.has('C-' + String(n).padStart(2, '0'))) n++;
  const id = 'C-' + String(n).padStart(2, '0');
  const startAt = dayOf(b.startAt); const endAt = dayOf(b.endAt);
  if (!clean(b.n, 80)) bad('Give it a name.'); if (!startAt) bad('Pick a start date.'); if (!endAt) bad('Pick an end date.');
  if (endAt < startAt) bad('The end date is before the start date.');
  if (endAt < todayUTC()) bad('The end date is in the past.');
  if (!Array.isArray(b.prizes) || !b.prizes.length) bad('Add at least one prize.');
  const next = await validate([{ id, n: b.n, st: 'upcoming', startAt, endAt, size: b.size, entry: b.entry, prizes: b.prizes, rule: b.rule, tiers: b.tiers }].concat(L), new Set([id]));
  await saveList(next); await core.audit(actor || null, 'competition.create', id, { n: next[0].n });
  return next[0];
}
// Edit one competition from its Back Office drawer. Upcoming: name, dates, description (How to Win) and prizes. Live: name, description and end date.
// Ended ones are final. Everything is checked here, and the change is written to the audit log.
async function edit(id, b, actor) {
  b = b || {};
  const out = await locked(id, async (t) => { const L = await stored(t); const c = L.find((x) => x.id === id); if (!c) bad('Competition not found', 404);
    if (isOver(c)) bad('This competition has ended, so it cannot be edited.');
    const live = isLive(c); const before = { n: c.n, startAt: c.startAt, endAt: c.endAt, rule: c.rule, prize: c.prize };
    if (b.n !== undefined) { const n = clean(b.n, 80); if (!n) bad('Give it a name.'); c.n = n; }
    if (b.rule !== undefined) { const r = clean(b.rule, 160); if (!r) bad('Add a description of how to win.'); c.rule = r; }
    if (live && (b.startAt !== undefined && dayOf(b.startAt) !== c.startAt)) bad('A live competition cannot change its start date.');
    if (live && b.prizes !== undefined) bad('A live competition cannot change its prizes.');
    if (!live && b.startAt !== undefined) { const d = dayOf(b.startAt); if (!d) bad('Pick a start date.'); c.startAt = d; c.start = dayText(d); }
    if (b.endAt !== undefined) { const d = dayOf(b.endAt); if (!d) bad('Pick an end date.'); c.endAt = d; c.end = dayText(d); }
    if (c.endAt < c.startAt) bad('The end date is before the start date.');
    if (c.endAt < todayUTC()) bad('The end date is in the past.');
    if (!live && b.prizes !== undefined) { if (!Array.isArray(b.prizes) || !b.prizes.length) bad('Add at least one prize.'); const P = b.prizes.map(cleanPrize); if (P.length > 50) bad('At most 50 prizes.'); c.prizes = P; c.prize = prizeText(P); }
    const next = await validate(L, new Set([id])); const nc = next.find((x) => x.id === id); await saveList(next, t);
    const after = { n: nc.n, startAt: nc.startAt, endAt: nc.endAt, rule: nc.rule, prize: nc.prize }; const changed = Object.keys(after).filter((k) => String(after[k]) !== String(before[k]));
    return { comp: nc, changed, from: Object.fromEntries(changed.map((k) => [k, before[k]])), to: Object.fromEntries(changed.map((k) => [k, after[k]])) }; });
  content.reset();
  if (out.changed.length) await core.audit(actor || null, 'competition.edit', id, { changed: out.changed, from: out.from, to: out.to });
  return { comp: out.comp, changed: out.changed };
}
// Rank tiers of one competition, from its Back Office drawer. Not once it has ended: the bonuses were paid on those tiers.
async function setTiers(id, tiers, actor) {
  const out = await locked(id, async (t) => { const L = await stored(t); const c = L.find((x) => x.id === id); if (!c) bad('Competition not found', 404);
    if (isOver(c)) bad('This competition has ended, so its rank tiers are final.');
    const T = cleanTiers(tiers, sizeOf(c), c.n); if (T) c.tiers = T; else delete c.tiers; await saveList(L, t); return tiersOf(c); });
  content.reset(); await core.audit(actor || null, 'competition.tiers', id, { tiers: out.map((x) => [x.name, x.need, x.bonus]) }); return { tiers: out };
}
// Started and ended on their dates (UTC) by the automations run
async function schedule(now) {
  const today = todayUTC(now); const out = { started: 0, ended: 0 };
  for (const c of await list()) {
    if (c.st === 'upcoming' && c.startAt && c.startAt <= today && (!c.endAt || c.endAt >= today)) { if ((await start(c.id)).started) out.started++; }
    else if (c.st === 'live' && c.endAt && c.endAt < today) { if ((await end(c.id)).ended) out.ended++; }
  }
  return out;
}

// Disqualify: out of the ranking and the competition account is closed. Undo puts both back.
async function disqualify(id, uid, on, actor) {
  uid = +uid; const r = await locked(id, async (t) => { const L = await stored(t); const c = L.find((x) => x.id === id); if (!c) bad('Competition not found', 404);
    const D = (await kvGet('store.competitions.dq', t)) || {}; const cur = new Set(D[id] || []); if (cur.has(uid) === !!on) return { c, same: true };
    const W = (await kvGet('store.competitions.winners', t)) || {};
    if (isOver(c) && (W[id] || []).some((w) => w.status === 'Sent')) bad('A prize has already been sent for this competition, so its results are final.');
    if (!(await board(id, t)).rows.some((x) => x.uid === uid)) bad('This trader is not in the competition.', 404);
    if (on) cur.add(uid); else cur.delete(uid); D[id] = [...cur]; await kvPut('store.competitions.dq', D, t);
    if (on) await t.q("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason='Disqualified' WHERE comp=$1 AND user_id=$2 AND phase IN ('active','review')", [id, uid]);
    else if (isLive(c)) await t.q("UPDATE accounts SET phase='active', closed_at=NULL, breach_reason=NULL WHERE comp=$1 AND user_id=$2 AND phase='closed' AND breach_reason='Disqualified'", [id, uid]);
    else await t.q("UPDATE accounts SET breach_reason='Competition ended' WHERE comp=$1 AND user_id=$2 AND phase='closed' AND breach_reason='Disqualified'", [id, uid]);
    let fresh = [];
    let tierDelta = 0;
    if (isOver(c) && W[id]) { const before = new Set(W[id].map((w) => w.uid)); const B2 = await board(id, t); W[id] = pickWinners(c, B2); await kvPut('store.competitions.winners', W, t); fresh = W[id].filter((w) => !before.has(w.uid));
      tierDelta = await fixTier(c, B2, uid, t); const TR = (await kvGet('store.competitions.tiers', t)) || {}; TR[id] = await tierResults(c, B2, t); await kvPut('store.competitions.tiers', TR, t); }
    return { c, fresh, tierDelta }; });
  if (r.same) return { ok: true };
  await perpsFollow(id).catch((e) => console.error('comps perps', e.message));
  await core.audit(actor || null, on ? 'competition.disqualify' : 'competition.reinstate', id, Object.assign({ uid }, r.tierDelta ? { tierCredits: r.tierDelta } : {}));
  if (on) await core.notify(null, uid, `You were removed from ${r.c.n}`, `Your entry broke the competition rules, so your competition account is closed.${r.tierDelta < 0 ? ` The tier bonus of ${(-r.tierDelta).toLocaleString('en-US')} credits was taken back.` : ''} Contact support if you think this is a mistake.`, 'competitions');
  else await core.notify(null, uid, `You are back in ${r.c.n}`, isLive(r.c) ? 'Your disqualification was reversed. Your competition account is open again and you are back on the leaderboard.' : `Your disqualification was reversed and your result counts again.${r.tierDelta > 0 ? ` Your tier bonus of ${r.tierDelta.toLocaleString('en-US')} credits was added to your balance.` : ''}`, 'competitions');
  for (const w of r.fresh || []) { const ce = await certOf(r.c.id, w.pos).catch(() => null); await tellCert(w.uid, r.c, w, ce); await core.notify(null, w.uid, `You won ${aPrize(w.prize)} in ${r.c.n}`, `The results were updated and you now hold ${w.place} place. Your prize is ${aPrize(w.prize)}.`, 'competitions'); require('./mail').t('compwin', w.uid, { competition: r.c.n, place: w.place, prize: w.prize, won: aPrize(w.prize), result: `The results were updated and you now hold ${w.place} place.`, next: 'We will be in touch about your prize.', cert: ce ? 'Your certificate is ready: ' + ce.url : '', url: require('./auth').BASE() + '/app#competitions' }); }
  return { ok: true };
}

// Send one prize. Funded account: a passed account is created that only needs the funded agreement signed (no evaluation, no fee).
// Free evaluation: a personal 100% code for that size. Credits: added to the balance. Cash: Finance pays it; this records and tells the trader.
async function sendPrize(id, pos, actor) {
  const cat = await core.catalog(); let agreeFor = null;
  const w = await locked(id, async (t) => { const W = (await kvGet('store.competitions.winners', t)) || {}; const ws = W[id] || []; const k = ws.findIndex((x) => x.pos === +pos); if (k < 0) bad('Prize not found', 404);
    const x = ws[k]; if (x.status === 'Sent') bad('This prize was already sent.');
    const u = await t.one('SELECT id, kyc_status, status FROM users WHERE id=$1 FOR UPDATE', [x.uid]); if (!u || u.status !== 'active') bad('This trader\'s account is not active.');
    if ((await settings(t)).kycWin !== false && u.kyc_status !== 'verified') bad('This winner has not passed the identity check yet.');
    const c = (await stored(t)).find((y) => y.id === id) || { n: 'the competition' }; const sent = { status: 'Sent', sent: new Date().toISOString() };
    if (x.type === 'funded') {
      const p = planFor(cat, x.size, planOfPrize(x));
      // the per-trader funded cap (catalog traderCaps) holds for a prize account too: the prize stays unsent
      await require('./payments').checkCaps(u.id, [{ plan: p.plan, size: p.size, qty: 1, kind: 'funded' }], cat, { staff: true, q: t });
      const acct = await core.createAccount(t, { userId: u.id, plan: p.plan, size: p.size, platform: p.platform, addons: [], fees: { price: 0, activation: 0, reset: 0 } });
      await t.q("UPDATE accounts SET phase='passed', steps=$2 WHERE id=$1", [acct, { passed: new Date().toISOString(), prize: id }]);
      // FundedSky Trade (perps): the trade account opened with it (in this transaction) is passed too, so it never trades as an evaluation
      { const ta = await PW.tradeOf(acct, t); if (ta) await PW.passIn(t, ta, null, { reason: 'Competition prize', prize: id, actor: actor || null }); }
      await core.notify(t, u.id, `Your ${x.prize} is ready`, `Your prize from ${c.n} is here. Sign the funded agreement on ${acct} and your funded account opens right away. There is no fee.`, 'account?acct=' + acct);
      sent.account = acct; agreeFor = acct;
    } else if (x.type === 'eval') {
      // the code is for this plan and size only (meta.plan: core.priceCart refuses it on any other plan, so a winner cannot take a pricier one)
      const p = planFor(cat, x.size, planOfPrize(x));
      const code = 'FS-WIN-' + require('crypto').randomBytes(3).toString('hex').toUpperCase();
      await t.q("INSERT INTO coupons(code,user_id,pct,label,kind,size,meta) VALUES($1,$2,100,$3,'free_eval',$4,$5)", [code, u.id, `${x.prize} · ${x.place} place, ${c.n}`.slice(0, 80), x.size, JSON.stringify({ plan: p.plan, size: p.size, comp: id, place: x.place })]);
      await core.notify(t, u.id, `Your ${x.prize} is ready`, `Use code ${code} at checkout on a ${K(x.size)} ${planWord(p.plan)} evaluation and it is free. The code is also in Rewards.`, 'rewards');
      sent.code = code;
    } else if (x.type === 'credits') {
      await core.points(t, u.id, x.amount, `${c.n}: ${x.place} place`, 'earned');
      await core.notify(t, u.id, `${x.prize} added`, `Your prize from ${c.n} is in your credits balance.`, 'rewards');
    } else {
      await core.notify(t, u.id, `Your prize is on its way: ${x.prize}`, `Your prize from ${c.n} has been approved. Our team will contact you by email to arrange payment.`, 'competitions');
    }
    ws[k] = Object.assign({}, x, sent); W[id] = ws; await kvPut('store.competitions.winners', W, t); return ws[k]; });
  if (agreeFor) { const a = await db.one('SELECT * FROM accounts WHERE id=$1', [agreeFor]); if (a) await core.agreementReady(db, a).catch((e) => console.error('comps agreement', e.message)); }
  await core.audit(actor || null, 'competition.prize', id, { place: w.place, uid: w.uid, prize: w.prize, account: w.account, code: w.code });
  return w;
}

// ---- What each screen reads
const placeRows = (c) => c.prizes.map((p, i) => ({ place: ordinal(i + 1), label: prizeLabel(p), type: p.type }));
// ---- The clock traders see: whole days are UTC, a competition runs from the start of its first day to the end of its last
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayNum = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5);
const wdText = (iso) => `${WD[new Date(iso + 'T12:00:00Z').getUTCDay()]} ${dayText(iso)}`;
function clockOf(c, now = new Date()) {
  if (!c.startAt || !c.endAt) return null; const today = todayUTC(now); const dayFrac = (now.getUTCHours() * 60 + now.getUTCMinutes()) / 1440;
  const total = dayNum(c.endAt) - dayNum(c.startAt) + 1; const gone = dayNum(today) - dayNum(c.startAt) + dayFrac; const toStart = dayNum(c.startAt) - dayNum(today);
  // Time left runs to 11:59 PM UTC on the last day, today included: days round up, and under 2 days it is given in hours as well
  const leftD = dayNum(c.endAt) - dayNum(today) + 1 - dayFrac; const hrs = Math.max(0, Math.ceil(leftD * 24));
  const left = toStart > 0 ? total : Math.max(0, Math.ceil(leftD - 1e-9));
  return { total, day: Math.max(1, Math.min(total, dayNum(today) - dayNum(c.startAt) + 1)), left, hours: toStart <= 0 && hrs < 48 ? hrs : null, pct: Math.max(0, Math.min(100, Math.round(gone / total * 100))), toStart: Math.max(0, toStart),
    starts: `${wdText(c.startAt)}, 12:00 AM UTC`, ends: `${wdText(c.endAt)}, 11:59 PM UTC` };
}
// The trader's own competition account: max loss used and limit from the rule engine, and profit at the end of each contest day
async function mineOf(c, acctId, cat) {
  const a = await db.one('SELECT * FROM accounts WHERE id=$1', [acctId]); if (!a) return {};
  const r = require('./rules').rulesFor(cat, a); const start = Number(a.start_bal), bal = Number(a.balance); const lim = Number(r.maxLoss) || 0;
  const days = await db.all('SELECT day::text d, eod_balance::float b FROM days WHERE account_id=$1 ORDER BY day', [acctId]);
  const run = days.map((d) => ({ d: dayText(d.d.slice(0, 10)), v: Math.round((d.b - start) * 100) / 100 })); const now = Math.round((bal - start) * 100) / 100;
  if (isLive(c) && (!run.length || Math.abs(run[run.length - 1].v - now) >= 0.005)) run.push({ d: 'Today', v: now });
  return { ddUsed: lim ? Math.round(Math.max(0, Math.min(lim, lim - (bal - Number(a.floor)))) * 100) / 100 : 0, ddLimit: lim, run };
}
// equipped badge and frame for a leaderboard row: what the item is, never its card row id
const pubFlair = (f) => { const one = (i) => (i ? { id: i.id, name: i.name, r: i.r, style: i.style || '', anim: !!i.anim } : null); return { badge: one(f.badge), frame: one(f.frame) }; };
const pubRow = (x, set, me) => ({ rank: x.rank, pos: x.pos, tied: !!x.tied, name: nameOf(x, set), country: set.showCtry === false ? '' : x.country, pnl: x.pnl, pct: x.pct, dd: x.dd, out: x.state === 'out', state: x.state, why: x.why, me: !!me, flair: x.flair ? pubFlair(x.flair) : undefined });
const TOP = 50;
// Trader page: every competition, with the top 50, the trader's own row and true totals for the live and finished ones
async function forTrader(uid) {
  const rows = await db.all("SELECT key, count(*)::int n FROM users, jsonb_each(COALESCE(settings->'comps','{}'::jsonb)) WHERE value = 'true'::jsonb GROUP BY key"); const n = Object.fromEntries(rows.map((r) => [r.key, r.n]));
  const set = await settings(); const W = (await kvGet('store.competitions.winners')) || {}; const TR = (await kvGet('store.competitions.tiers')) || {}; const cat = await core.catalog(); const out = [];
  for (const c of await list()) { const T = tiersOf(c); const o = Object.assign({}, c, { players: n[c.id] || 0, prizes: placeRows(c), rules: rulesText(cat, c), tiers: T, clock: clockOf(c) });
    if (isLive(c) || isOver(c)) { const B = await boardCached(c.id); const mine = B.rows.find((x) => x.uid === uid); const top = B.rows.slice(0, TOP);
      const row = (x, me) => Object.assign(pubRow(x, set, me), { tier: x.state === 'ranked' ? T[tierIdx(T, x.pnl)].key : '' });
      o.lb = top.map((x) => row(x, x.uid === uid)); if (mine && !top.includes(mine)) o.lb.push(row(mine, true));
      // the last prize place and the profit that holds it right now (prizes need a profit, so never below zero)
      { const R = B.rows.filter((x) => x.state === 'ranked'); const N = c.prizes.length; o.cut = N ? { place: N, label: ordinal(N), pnl: R.length >= N ? Math.max(0, R[N - 1].pnl) : 0, full: R.length >= N } : null; }
      o.total = B.total; o.shown = top.length; o.players = Math.max(o.players, B.total.entrants);
      o.me = mine ? { rank: mine.rank, pos: mine.pos, tied: !!mine.tied, gap: mine.gap || 0, above: mine.above, pnl: mine.pnl, pct: mine.pct, dd: mine.dd, out: mine.state === 'out', state: mine.state, why: mine.why, acct: mine.acct, of: B.total.ranked, trades: mine.trades,
        tier: mine.state === 'ranked' ? T[tierIdx(T, mine.pnl)].key : '', top: mine.pos ? Math.max(1, Math.ceil(mine.pos / B.total.ranked * 100)) : null, behind: mine.pos && o.cut && mine.pos > o.cut.place ? Math.round((o.cut.pnl - mine.pnl) * 100) / 100 : 0, inPrize: !!(mine.pos && o.cut && mine.pos <= o.cut.place && mine.pnl > 0) } : null;
      if (mine && mine.acct) Object.assign(o.me, await mineOf(c, mine.acct, cat));
      if (mine) o.me.ranks = (await db.all('SELECT day::text d, rk, n FROM comp_ranks WHERE comp=$1 AND user_id=$2 ORDER BY day', [c.id, uid])).map((r) => ({ d: dayText(r.d.slice(0, 10)), rank: r.rk, of: r.n }));
      if (isOver(c) && mine) { const tr = (TR[c.id] || []).find((x) => x.uid === uid); if (tr && tr.paid > 0) o.me.bonus = { tier: tr.tier, name: tr.name, credits: tr.paid }; }
      if (isOver(c)) { const by = new Map(B.rows.map((x) => [x.uid, x])); o.winners = (W[c.id] || []).map((w) => ({ place: w.place, prize: w.prize, name: by.has(w.uid) ? nameOf(by.get(w.uid), set) : 'Trader', me: w.uid === uid, sent: w.status === 'Sent' })); const mw = (W[c.id] || []).find((w) => w.uid === uid); if (mw && o.me) o.me.prize = { place: mw.place, prize: mw.prize, sent: mw.status === 'Sent', account: mw.account || '', code: mw.code || '' }; } }
    out.push(o); }
  return out;
}
// A board without the given traders: the ranked ones move up, ties still share a rank
function realOnly(B, skip) {
  if (!skip.size) return B;
  const rows = B.rows.filter((x) => !skip.has(x.uid)).map((x) => Object.assign({}, x));
  const ranked = rows.filter((x) => x.state === 'ranked'); ranked.forEach((x, i) => { x.pos = i + 1; x.rank = i && ranked[i - 1].pnl === x.pnl ? ranked[i - 1].rank : i + 1; });
  ranked.forEach((x, i) => { x.tied = (i > 0 && ranked[i - 1].rank === x.rank) || (i + 1 < ranked.length && ranked[i + 1].rank === x.rank); });
  const count = (st) => rows.filter((x) => x.state === st).length;
  return { rows, total: { entrants: rows.length, ranked: ranked.length, unranked: count('unranked'), out: count('out') } };
}
// Public website page: live and finished competitions, top 50, names and countries as the Leaderboard Settings say
async function forPublic() {
  const set = await settings(); if (set.pubLb === false) return null; const W = (await kvGet('store.competitions.winners')) || {}; const out = [];
  // the website shows real traders only (standing rules 3 and 8): mock, demo and test ones (util.realUserSql) are taken out and the rest ranked again
  const mock = new Set((await db.all(`SELECT u.id FROM users u WHERE NOT ${require('./util').realUserSql('u')}`)).map((r) => r.id));
  for (const c of await list()) { const o = { id: c.id, n: c.n, st: c.st, start: c.start, end: c.end, size: c.size, prize: c.prize, prizes: placeRows(c), rule: c.rule };
    if (c.st !== 'upcoming') { const B = realOnly(await board(c.id), mock); o.lb = B.rows.filter((x) => x.state === 'ranked').slice(0, TOP).map((x) => pubRow(x, set, false)); o.total = B.total; if (isOver(c)) { const by = new Map(B.rows.map((x) => [x.uid, x])); o.winners = (W[c.id] || []).filter((w) => !mock.has(w.uid)).map((w) => ({ place: w.place, prize: w.prize, name: by.has(w.uid) ? nameOf(by.get(w.uid), set) : 'Trader' })); } }
    out.push(o); }
  const cat = await core.catalog(); const first = out.find((c) => c.st !== 'ended') || out[0];
  return { comps: out, rules: first ? rulesText(cat, first) : RULES_TEXT };
}
// Back Office: every competition with its full ranking (all entrants, no cap), winners and settings
async function forAdmin() {
  const W = (await kvGet('store.competitions.winners')) || {}; const out = [];
  const dup = new Set((await db.all("SELECT u.id FROM users u WHERE u.kyc->>'name' IS NOT NULL AND u.kyc->>'dob' IS NOT NULL AND EXISTS (SELECT 1 FROM users y WHERE y.id<>u.id AND y.kyc->>'name' = u.kyc->>'name' AND y.kyc->>'dob' = u.kyc->>'dob')").catch(() => [])).map((r) => r.id));
  const TR = (await kvGet('store.competitions.tiers')) || {};
  for (const c of await list()) { const B = await board(c.id); const T = tiersOf(c);
    out.push(Object.assign({}, c, { players: B.total.entrants, total: B.total, prizeRows: placeRows(c), winners: W[c.id] || [], tiers: T, tiersCustom: !!c.tiers, tierPaid: TR[c.id] || [],
      rows: B.rows.map((x) => ({ uid: x.uid, acct: x.acct, n: `${x.first} ${(x.last || '').slice(0, 1)}.`, ctry: x.country, kyc: x.kyc, rank: x.rank, pos: x.pos, tied: !!x.tied, tier: x.state === 'ranked' ? T[tierIdx(T, x.pnl)].name : '', pnl: x.pnl, pct: x.pct, dd: x.dd, days: x.days, trades: x.trades, state: x.state, why: x.why, dq: x.dq, flag: dup.has(x.uid) ? 'Same identity as another entrant' : '' })) })); }
  return { comps: out, settings: await settings(), rules: RULES_TEXT, today: todayUTC() };
}

module.exports = { COMP_PLAN, compSizes, rulesText, prizeFromText, cleanPrize, todayUTC, clockOf, perpsFollow, syncSoon, boardCached, sync, join, joined: join, leaderboard, board, isLive, isOver, sizeOf, planFor, list, validate, save, create, edit, start, end, schedule, disqualify, sendPrize, forTrader, forPublic, forAdmin, settings, prizeLabel, prizeText, dayOf, RULES_TEXT, setTiers, tiersOf, defTiers, snapshot, clockOf, pickWinners, tierResults };
module.exports.pubFlair = pubFlair;
