// Rule engine: account rules, trade application, end-of-day close, pass/breach, payout eligibility.
const { round2 } = require('./util');

// Rules as they were when the account was bought (accounts.rs), so later catalog edits only apply to new purchases.
function snapshot(cat, plan, size) {
  return { o: ((cat.planRules || {})[plan] || {})[size] || null, e: (cat.evalRules || {})[size] || null, ec: cat.evalCommon, fc: cat.fundedCommon,
    fcap: (cat.fundedCaps || {})[size] || null, ir: (cat.instantRules || {})[size] || null, ic: cat.instantCommon, icap: (cat.instantCaps || {})[size] || null, at: new Date().toISOString() };
}
function catFor(cat, a) {
  // A Phase 2 account (accounts.stage 2) whose snapshot was not baked (phase2Snap) still reads Phase 2: baked here, on a copy
  if (a && Number(a.stage) === 2) a = stage2View(cat, a);
  const s = a && a.rs; if (!s || typeof s !== 'object') return cat;
  const z = a.size; const pick = (v, base) => (v == null ? base : v);
  return Object.assign({}, cat, {
    planRules: Object.assign({}, cat.planRules, { [a.plan]: Object.assign({}, (cat.planRules || {})[a.plan], { [z]: s.o }) }),
    evalRules: Object.assign({}, cat.evalRules, { [z]: pick(s.e, (cat.evalRules || {})[z]) }), evalCommon: pick(s.ec, cat.evalCommon), fundedCommon: pick(s.fc, cat.fundedCommon),
    fundedCaps: Object.assign({}, cat.fundedCaps, { [z]: pick(s.fcap, (cat.fundedCaps || {})[z]) }),
    instantRules: Object.assign({}, cat.instantRules, { [z]: pick(s.ir, (cat.instantRules || {})[z]) }), instantCommon: pick(s.ic, cat.instantCommon),
    instantCaps: Object.assign({}, cat.instantCaps, { [z]: pick(s.icap, (cat.instantCaps || {})[z]) })
  });
}
// Card perks on an account (accounts.perks, from Packs): fewer days, rule removals, split boosts
function perked(R, a) {
  const P = a && a.perks; if (!P || typeof P !== 'object') return R;
  R = Object.assign({}, R);
  if (R.kind === 'evaluation') { if (P.minDaysOff && R.minDays != null) R.minDays = Math.max(0, R.minDays - P.minDaysOff); if (P.evalCons) { R.consOff = true; R.consistency = 100; } }
  if (R.kind === 'funded') {
    if (P.payCons) { R.consOff = true; R.consistency = 100; }
    if (P.splitTo) R.split = Math.max(R.split || 0, P.splitTo); else if (P.splitAdd) R.split = Math.min(100, (R.split || 0) + P.splitAdd);
    if (P.splitOnce) R.split = Math.max(R.split || 0, Number(P.splitOnce)); // a split-boost reward: this split on the next payout only
    // Fast Track First Payout (pack card, perps only): before the first payout, fewer profitable days and a looser best-day limit.
    // A Risk override on consistency still wins (overridden runs after this); core.reviewPayout clears it when the first payout is paid.
    const ft = P.fastTrack;
    if (ft && typeof ft === 'object' && R.mode === 'perps' && !(Number(a.payout_count) > 0)) {
      const d = Math.floor(Number(ft.days)); if (R.firstDays != null && d >= 1 && d < R.firstDays) { R.firstDays = d; R.winDays = d; }
      const b = Number(ft.bestDay); if (!R.consOff && b > R.consistency && b < 100) R.consistency = b;
    }
  }
  if (P.newsUntil && Date.parse(P.newsUntil) > Date.now()) R.news = null;
  if (P.idleDays && R.inactivity) R.inactivity += P.idleDays;
  R.perks = P; return R;
}
// Per-account rule overrides set by Risk (Back Office > Users > a trading account > Tools > Per-Account Rules), kept in
// accounts.ovr as { k: the account kind they were set for, v: { rule: value } }. They replace the plan's value (and any card perk) for
// this one account. They only apply to the kind they were set on, so an evaluation's overrides never reach the funded rules quoted
// from it. R.ovr lists the rules that are overridden (absent when there are none, so accounts without overrides read exactly as before).
const OVR_KEYS = ['dll', 'maxLoss', 'target', 'goal', 'contracts', 'minDays', 'consistency'];
function overridden(R, a) {
  const O = a && a.ovr; if (!O || typeof O !== 'object' || !O.v || typeof O.v !== 'object' || (O.k && O.k !== R.kind)) return R;
  const v = O.v; const n = (k) => (v[k] == null || v[k] === '' || !Number.isFinite(Number(v[k])) ? null : Number(v[k])); const used = {};
  R = Object.assign({}, R);
  if (n('dll') != null) { R.dllOff = !(n('dll') > 0); R.dll = R.dllOff ? 0 : n('dll'); used.dll = n('dll'); }
  if (n('maxLoss') > 0) { R.maxLoss = n('maxLoss'); used.maxLoss = R.maxLoss; }
  if (n('target') > 0 && R.kind === 'evaluation') { R.target = n('target'); used.target = R.target; }
  if (n('goal') != null && R.instant) { R.goal = n('goal'); used.goal = R.goal; }
  if (n('contracts') >= 1) { R.fullContracts = Math.floor(n('contracts')); R.contracts = R.fullContracts; R.half = false; used.contracts = R.contracts; }
  if (n('minDays') != null && R.kind === 'evaluation') { R.minDays = Math.max(0, Math.floor(n('minDays'))); used.minDays = R.minDays; }
  if (n('consistency') != null) { const c = n('consistency'); R.consOff = !(c > 0 && c < 100); R.consistency = R.consOff ? 100 : c; used.consistency = c; }
  if (Object.keys(used).length) R.ovr = used; return R;
}
function rulesFor(cat0, a) { const R0 = rulesFor0(cat0, a); const R = overridden(perked(R0, a), a); return R.mode === 'perps' ? perpsFinish(R, R0) : R; }
function rulesFor0(cat0, a) {
  const cat = catFor(cat0, a);
  // Perps rule sets (mode 'perps') never run the futures base: they have their own sizes and no evalRules/fundedCaps rows
  const ps = setOf(cat, a); if (ps) return perpsRules(ps, a);
  const R0 = rulesBase(cat, a); const o = (((cat.planRules || {})[a.plan]) || {})[a.size];
  if (!o) return phaseRules(R0, null, a);
  const R = Object.assign({}, R0);
  // Which overrides apply: an evaluation plan's rule set sets the pass rules on the evaluation, and the loss limits, split and minimum on its funded account
  const keys = R0.instant ? ['goal', 'dll', 'maxLoss', 'consistency', 'split', 'payoutMin'] : R0.kind === 'evaluation' ? ['target', 'dll', 'maxLoss', 'minDays', 'consistency'] : ['dll', 'maxLoss', 'split', 'payoutMin'];
  keys.forEach((k) => { if (o[k] != null && R0[k] != null) R[k] = Number(o[k]); });
  if (o.contracts != null) { R.fullContracts = Number(o.contracts); R.contracts = R0.fullContracts && R0.contracts < R0.fullContracts ? Math.max(1, Math.floor(o.contracts / 2)) : Number(o.contracts); }
  return phaseRules(R, o[R.kind === 'evaluation' ? 'eval' : 'funded'], a);
}

// Full rule settings for one phase (catalog planRules[plan][size].eval / .funded). Missing settings keep today's behaviour.
// ddType: eod | intraday | static. dll: null = no daily limit. dllMode: pause | breach. scaling: [[profit, contracts], ...].
// consistency: null = no rule. scalp: { hold: seconds, pct: % } or null. news: { win: minutes } or null (allowed).
// overnight / weekend: false = must be flat by closeAt (ET). inactivity: days without a trade before the account closes.
// Funded payouts: split, splitFirst, splitFirstCount, cap { first, later, lifetime }, payoutMin, daysBetween, buffer, winDays, winDayMin, reviewAfter, half.
const num = (v) => (v === '' || v == null ? null : Number(v));
function phaseRules(R, P, a) {
  R = Object.assign({ ddType: 'eod', dllMode: 'pause', scaling: null, scalp: null, news: { win: 2 }, overnight: true, weekend: true, closeAt: '16:55', inactivity: null, daysBetween: 0, buffer: null, consOff: false, dllOff: false }, R);
  if (!P || typeof P !== 'object') return R;
  const set = (k, v) => { if (v !== undefined) R[k] = v; };
  if (P.target != null) R.target = Number(P.target);
  if (P.goal != null && R.instant) R.goal = Number(P.goal);
  if (P.maxLoss != null) R.maxLoss = Number(P.maxLoss);
  if (['eod', 'intraday', 'static'].includes(P.ddType)) R.ddType = P.ddType;
  if (P.lockAt !== undefined && P.lockAt !== '') R.lockAt = num(P.lockAt);
  if ('dll' in P) { const d = num(P.dll); R.dllOff = d == null || d <= 0; R.dll = R.dllOff ? 0 : d; }
  if (P.dllMode === 'breach' || P.dllMode === 'pause') R.dllMode = P.dllMode;
  if (P.contracts != null || P.half != null) { const c = P.contracts != null ? Number(P.contracts) : (R.fullContracts || R.contracts); const wasHalf = !!(R.fullContracts && R.contracts < R.fullContracts); const half = P.half != null ? !!P.half && R.kind === 'funded' : wasHalf; R.fullContracts = c; R.half = half; R.contracts = half && !(a && a.payout_count > 0) ? Math.max(1, Math.floor(c / 2)) : c; }
  if (Array.isArray(P.scaling) && P.scaling.length) R.scaling = P.scaling.map(([at, c]) => [Number(at), Number(c)]).filter(([at, c]) => c > 0).sort((x, y) => x[0] - y[0]);
  if (P.minDays != null) { if (R.kind === 'evaluation') R.minDays = Number(P.minDays); else R.winDays = Number(P.minDays); }
  if (P.winDays != null) R.winDays = Number(P.winDays);
  if (P.winDayMin != null) R.winDayMin = Number(P.winDayMin);
  if ('consistency' in P) { const c = num(P.consistency); R.consOff = c == null || c <= 0 || c >= 100; R.consistency = R.consOff ? 100 : c; }
  if ('scalp' in P) R.scalp = P.scalp && Number(P.scalp.hold) > 0 ? { hold: Number(P.scalp.hold), pct: Number(P.scalp.pct) || 0 } : null;
  if ('news' in P) R.news = P.news && Number(P.news.win) > 0 ? { win: Number(P.news.win) } : null;
  set('overnight', P.overnight == null ? undefined : !!P.overnight); set('weekend', P.weekend == null ? undefined : !!P.weekend);
  if (P.closeAt && /^\d{1,2}:\d{2}$/.test(P.closeAt)) R.closeAt = P.closeAt;
  if ('inactivity' in P) R.inactivity = num(P.inactivity) || null;
  if (R.kind === 'funded') {
    if (P.split != null) R.split = Number(P.split);
    if (P.splitFirst != null && P.splitFirstCount != null) { const n = (a && a.payout_count || 0) + 1; R.splitFirst = Number(P.splitFirst); R.splitFirstCount = Number(P.splitFirstCount); R.splitLater = R.split; if (n <= R.splitFirstCount) R.split = R.splitFirst; }
    if (P.cap) { const n = (a && a.payout_count || 0) + 1; const f = num(P.cap.first), l = num(P.cap.later), lt = num(P.cap.lifetime); if (f) R.capFirst = f; if (l || f) R.capLater = l || f; if (lt != null) R.lifetime = lt || Infinity; R.cap = n <= 3 ? R.capFirst : R.capLater; }
    if (P.payoutMin != null) R.payoutMin = Number(P.payoutMin);
    if (P.daysBetween != null) R.daysBetween = Number(P.daysBetween) || 0;
    if ('buffer' in P) R.buffer = num(P.buffer);
    if (P.reviewAfter != null) R.reviewAfter = Number(P.reviewAfter) || null;
    // Per payout, at most this % of the account's profit leaves the account (2027 lineup: 50). Absent on older rule sets: no limit.
    if ('profitPct' in P) { const pp = num(P.profitPct); R.profitPct = pp > 0 && pp < 100 ? pp : null; }
  }
  return R;
}

// Contracts allowed right now: the scaling tier reached by closed profit (balance at the start of the day), else the max position size
function allowedContracts(r, a) {
  if (!r.scaling) return r.contracts;
  const profit = Number(a.balance) - Number(a.today_pnl || 0) - Number(a.start_bal);
  let c = r.scaling[0][1]; r.scaling.forEach(([at, n]) => { if (profit >= at) c = n; });
  return Math.min(c, r.fullContracts || r.contracts);
}
function rulesBase(cat, a) {
  const size = a.size;
  if (a.plan === 'instant') {
    const r = cat.instantRules[size]; const c = cat.instantCommon; const cap = cat.instantCaps[size];
    const n = (a.payout_count || 0) + 1;
    return {
      kind: 'funded', instant: true, maxLoss: r.maxLoss, dll: r.dll, contracts: r.contracts, goal: r.goal,
      lockAt: c.cushion, consistency: c.consistency, split: n <= c.splitFirstCount ? c.splitFirst : c.splitLater,
      winDays: c.winDays, winDayMin: c.winDayMin, payoutMin: c.payoutMin, reviewAfter: c.reviewAfter, cushion: c.cushion,
      cap: n <= 3 ? cap.first : cap.later, capFirst: cap.first, capLater: cap.later, lifetime: cap.lifetime
    };
  }
  const e = cat.evalRules[size];
  if (a.kind === 'evaluation') {
    return { kind: 'evaluation', target: e.target, maxLoss: e.maxLoss, dll: e.dll, contracts: e.contracts, minDays: cat.evalCommon.minDays, consistency: cat.evalCommon.consistency };
  }
  const f = cat.fundedCommon; const cap = cat.fundedCaps[size]; const n = (a.payout_count || 0) + 1;
  const half = f.halfContractsUntilFirstPayout && !(a.payout_count > 0);
  return {
    kind: 'funded', maxLoss: e.maxLoss, dll: e.dll, contracts: half ? Math.max(1, Math.floor(e.contracts / 2)) : e.contracts, fullContracts: e.contracts,
    lockAt: f.lockAbove, consistency: f.consistency, split: f.split, winDays: f.winDays, winDayMin: f.winDayMin, payoutMin: f.payoutMin,
    reviewAfter: f.reviewAfter, cushion: f.cushion, cap: n <= 3 ? cap.first : cap.later, capFirst: cap.first, capLater: cap.later, lifetime: cap.lifetime
  };
}

// The rules of the funded account a passed evaluation opens (core.activateFunded): the same plan and size, the evaluation's purchase
// snapshot (a.rs), the add-ons that carry over (carriedAddons: all but Free Reset), and no perks or overrides (none are copied across).
// The agreement quotes these.
const carriedAddons = (list) => (Array.isArray(list) ? list : []).filter((x) => x !== 'reset');
function fundedOf(cat, a) {
  const addons = carriedAddons(a.addons);
  return Object.assign(rulesFor(cat, { plan: a.plan, size: a.size, kind: 'funded', payout_count: 0, rs: a.rs || null, addons }), { daily: addons.includes('daily') });
}
// The profit split in words: "100% on your first payout, then 90%", or "90%"
function splitText(r) {
  if (r.splitFirst != null && r.splitLater != null && r.splitFirst !== r.splitLater) return `${r.splitFirst}% on your first ${r.splitFirstCount > 1 ? r.splitFirstCount + ' payouts' : 'payout'}, then ${r.splitLater}%`;
  return (r.split || 90) + '%';
}

// Keep 100% (Instant add-on, catalog id 'split100', owner Dec 2026): the trader keeps 100% of the profit on the first 3 payouts,
// then the plan's own split. Bought once, at checkout; it goes into the account's rule snapshot (createAccount -> keep100Snap) as
// splitFirst / splitFirstCount on the funded rules, the same fields Prime's "100% of the first payout" uses, so every place that
// reads the split (rulesFor) follows it, and accounts sold before (or without it) never change. The count is paid payouts only
// (payout_count goes up on Mark Sent / Rise; a denied, cancelled or failed payout does not count). The split and count are fixed
// here, not in the catalog: Back Office › Catalog edits the add-on's name, description and price only.
const KEEP100 = { id: 'split100', splitFirst: 100, splitFirstCount: 3 };
// On every plan since the 2027 lineup (owner, Dec 2026). On an evaluation it is written into the evaluation's snapshot at purchase
// (its funded rules), and that snapshot is what the funded account opens with (core.activateFunded) and what a reset keeps, so the
// run of 100% payouts starts on the funded account. A plan whose own first-payout split is longer (none today) keeps its own.
const keep100Ok = (plan) => !!plan && !!plan.id;
// The snapshot with Keep 100% on its funded rules (a copy: the catalog's own rule set is never changed). A plan whose own first-payout
// split is already higher or longer keeps it: the add-on only ever raises the split, never lowers it, and never shortens the run.
function keep100Snap(snap) {
  const s = JSON.parse(JSON.stringify(snap || {})); s.o = s.o && typeof s.o === 'object' ? s.o : {};
  const f = s.o.funded = Object.assign({}, s.o.funded || {}); const own = f.splitFirst != null && f.splitFirstCount != null;
  f.splitFirst = Math.max(KEEP100.splitFirst, own ? Number(f.splitFirst) || 0 : 0); f.splitFirstCount = Math.max(KEEP100.splitFirstCount, own ? Number(f.splitFirstCount) || 0 : 0);
  s.keep100 = { splitFirst: KEEP100.splitFirst, splitFirstCount: KEEP100.splitFirstCount, at: new Date().toISOString() };
  return s;
}
// Rule effects an add-on can carry in the catalog (addons[id].fx), so a new add-on can be switched on from Back Office › Catalog
// with no code change. Only these keys are read; anything else is ignored:
//   consistencyAdd: N  raises every consistency limit on the account (evaluation and funded) by N points, at most to 99%. A phase
//                      with no consistency rule stays without one.
// Applied once, at purchase, to the account's own rule snapshot (a copy), so accounts sold before or without it never change, and
// a later catalog edit of the add-on never reaches an account already sold. s.fx lists what was applied, per add-on.
const FX_KEYS = ['consistencyAdd'];
function fxOf(def) { const fx = def && def.fx && typeof def.fx === 'object' ? def.fx : null; if (!fx) return null; const out = {};
  const ca = Number(fx.consistencyAdd); if (Number.isFinite(ca) && ca > 0 && ca <= 50) out.consistencyAdd = Math.round(ca);
  return Object.keys(out).length ? out : null; }
function addonFxSnap(snap, id, def) {
  const fx = fxOf(def); if (!fx) return snap;
  const s = JSON.parse(JSON.stringify(snap || {})); s.o = s.o && typeof s.o === 'object' ? s.o : {};
  if (fx.consistencyAdd) for (const ph of ['eval', 'funded']) { const P = s.o[ph]; if (!P || typeof P !== 'object') continue; const c = P.consistency == null || P.consistency === '' ? null : Number(P.consistency); if (c > 0 && c < 100) P.consistency = Math.min(99, c + fx.consistencyAdd); }
  s.fx = Object.assign({}, s.fx, { [id]: Object.assign({ at: new Date().toISOString() }, fx) });
  return s;
}
// Keep 100% on an account: { of, used, left, then } from its own rules (r = rulesFor(cat, a)), or null without the add-on.
// then: the split after the run (the plan's split, with any permanent card perk; never below what rulesFor pays then).
function keep100Of(a, r) {
  if (!a || !(a.addons || []).includes(KEEP100.id) || !r || r.kind !== 'funded') return null;
  const of = Number(r.splitFirstCount) || KEEP100.splitFirstCount; const used = Math.min(of, Number(a.payout_count) || 0);
  // the split after the run: the plan's own (splitLater), raised by a permanent card perk as perked() raises it (not splitOnce: next payout only)
  const P = a.perks && typeof a.perks === 'object' ? a.perks : {}; let then = Number(r.splitLater != null ? r.splitLater : r.split) || 0;
  if (P.splitTo) then = Math.max(then, Number(P.splitTo)); else if (P.splitAdd) then = Math.min(100, then + Number(P.splitAdd));
  return { of, used, left: of - used, then };
}
// "Keep 100%: 2 of 3 payouts left" / "Keep 100%: all 3 used, 90% from now on"
function keep100Text(k) { return !k ? '' : k.left > 0 ? `Keep 100%: ${k.left} of ${k.of} payouts left` : `Keep 100%: all ${k.of} used, ${k.then}% from now on`; }

// Fresh account values for a new evaluation / funded / instant account
function initialState(cat, { plan, size, kind, rs, ovr }) {
  const r = rulesFor(cat, { plan, size, kind, payout_count: 0, rs, ovr });
  return { start_bal: size, balance: size, peak_eod: size, floor: size - r.maxLoss, cycle_profit_start: size };
}

// Trailing floor from the end-of-day high-water mark
function trailFloor(cat, a, peak) {
  const r = rulesFor(cat, a);
  if (r.ddType === 'static') return round2(Number(a.start_bal) - r.maxLoss);
  let fl = peak - r.maxLoss;
  if (r.kind === 'funded' && r.lockAt != null) {
    const lock = Number(a.start_bal) + (r.lockAt || 0);
    if (a.payout_count > 0) fl = Math.min(fl, Number(a.start_bal));
    else fl = Math.min(fl, lock);
  }
  return round2(Math.max(Number(a.floor), fl));
}

// How far the max-loss floor moves when an account's overrides change from a.ovr to ovrNew: the floor each set of rules gives from the
// same highest end-of-day balance, compared. Moving the saved floor by the difference keeps whatever else already moved it (a lock
// after a payout, a reinstatement), and a floor that has stopped trailing stays where it is.
function floorShift(cat, a, ovrNew) {
  const base = (o) => trailFloor(cat, Object.assign({}, a, { ovr: o, floor: -1e15 }), Number(a.peak_eod));
  return round2(base(ovrNew || null) - base(a.ovr || null));
}

// Phases that take trades: only an open account. A funded account in review is paused until Risk decides, and a breached,
// closed or passed account takes none.
const TRADING_PHASES = ['active'];
// Apply a closed trade. Returns { a, events } with a mutated copy.
// On an account that is not trading the trade changes nothing (no balance move, no second breach): { a, events: [], ignored: true }.
// opt.eodLoss (Risk > Settings > When a Rule Is Broken: Close at End of Day): falling to the max loss floor does not close the account
// during the day; it is told once ('below') and closeDay decides at the rollover. The daily loss limit is unchanged.
function applyTrade(cat, a, t, opt = {}) {
  if (!TRADING_PHASES.includes(a.phase)) return { a: { ...a }, events: [], ignored: true };
  // Perps accounts are judged by SkyX (perpsCheck on equity, in the engine), never here: the trade moves the numbers only
  if (isPerps(cat, a)) { const b = { ...a }; b.balance = round2(Number(b.balance) + Number(t.pnl)); b.today_pnl = round2(Number(b.today_pnl) + Number(t.pnl)); b.last_trade_at = t.ts || new Date(); return { a: b, events: [] }; }
  const r = rulesFor(cat, a); const ev = [];
  a = { ...a };
  a.balance = round2(Number(a.balance) + Number(t.pnl));
  a.today_pnl = round2(Number(a.today_pnl) + Number(t.pnl));
  a.last_trade_at = t.ts || new Date();
  const lim = allowedContracts(r, { ...a, today_pnl: Number(a.today_pnl) - Number(t.pnl), balance: Number(a.balance) - Number(t.pnl) });
  // A trade above the max position size breaks the rule: it is recorded on the trade and the trader is told (the account stays open)
  if (t.qty > lim) ev.push({ type: 'position', qty: t.qty, limit: lim, msg: `Position of ${t.qty} contracts is above the ${lim} contract limit${r.scaling ? ' for your scaling level' : ''}` });
  // Trades held under the scalping minimum: their profit is tracked against the scalping cap
  if (r.scalp && Number(t.pnl) > 0 && Number(t.hold_sec != null ? t.hold_sec : Number(t.hold_min || 0) * 60) < r.scalp.hold) { a.scalp_profit = round2(Number(a.scalp_profit || 0) + Number(t.pnl)); a.cycle_scalp = round2(Number(a.cycle_scalp || 0) + Number(t.pnl)); }
  // Intraday trailing: the floor follows the highest balance after every trade, not just at the close
  // Money set aside for a payout that is not paid yet (a.held) still counts as in the account, so a hold can never cause a breach
  const equity = round2(Number(a.balance) + Number(a.held || 0)); const usd = (v) => '$' + (Number.isInteger(round2(v)) ? round2(v).toLocaleString('en-US') : round2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  if (r.ddType === 'intraday' && a.phase === 'active') { const peak = Math.max(Number(a.peak_eod), equity); a.peak_eod = round2(peak); a.floor = trailFloor(cat, a, peak); }
  const under = equity <= Number(a.floor);
  if (under && opt.eodLoss) ev.push({ type: 'below', floor: Number(a.floor), equity, msg: `Balance is ${usd(equity)}, ${equity < Number(a.floor) ? 'below' : 'at'} the max loss floor of ${usd(a.floor)}. The account closes at the end of the trading day (6:00 PM ET) unless it is back above the floor by then.` });
  if (under && !opt.eodLoss) {
    a.phase = 'breached'; a.breached_at = new Date(); a.breach_reason = `Max loss: balance fell to ${usd(equity)}, ${equity < Number(a.floor) ? 'below' : 'reaching'} the floor of ${usd(a.floor)} (${usd(r.maxLoss)} max loss)`;
    ev.push({ type: 'breach', msg: a.breach_reason });
  } else if (!r.dllOff && r.dll > 0 && a.today_pnl <= -r.dll && !a.halted_today) {
    if (r.dllMode === 'breach') { a.phase = 'breached'; a.breached_at = new Date(); a.breach_reason = `Daily loss limit: lost ${usd(-a.today_pnl)} in one day, the limit is ${usd(r.dll)}`; ev.push({ type: 'breach', msg: a.breach_reason }); }
    else { a.halted_today = true; ev.push({ type: 'dll', msg: `Daily loss limit of $${r.dll.toLocaleString('en-US')} reached. Trading is paused until the day resets at 6:00 PM ET.` }); }
  }
  return { a, events: ev };
}

// End-of-day close for a trade date. Returns { a, day, events }
// opt.eodLoss: the max loss floor is checked here, on the day's closing balance against the floor the day traded under (before it trails)
function closeDay(cat, a, dayIso, nTrades, opt = {}) {
  const ev = []; a = { ...a };
  const pnl = round2(Number(a.today_pnl));
  const traded = nTrades > 0;
  if (traded) {
    a.days_traded = (a.days_traded || 0) + 1;
    if (pnl > Number(a.best_day)) a.best_day = pnl;
  }
  // Perps: the day's numbers are kept for display, but this never breaches, passes or moves the (static) floor
  if (isPerps(cat, a)) {
    if (a.phase === 'active' && a.kind === 'funded' && traded) { const r = rulesFor(cat, a); if (pnl >= r.winDayMin) a.cycle_win_days = (a.cycle_win_days || 0) + 1; if (pnl > Number(a.cycle_best)) a.cycle_best = pnl; }
    const day = { account_id: a.id, day: dayIso, pnl, n_trades: nTrades, eod_balance: a.balance, floor: a.floor };
    a.today_pnl = 0; a.halted_today = false;
    return { a, day, events: ev };
  }
  if (a.phase === 'active' && opt.eodLoss) {
    const eq = round2(Number(a.balance) + Number(a.held || 0)); const r0 = rulesFor(cat, a); const usd = (v) => '$' + round2(v).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(round2(v)) ? 0 : 2, maximumFractionDigits: 2 });
    if (eq <= Number(a.floor)) { a.phase = 'breached'; a.breached_at = new Date(); a.breach_reason = `Max loss: the day closed at ${usd(eq)}, ${eq < Number(a.floor) ? 'below' : 'at'} the floor of ${usd(a.floor)} (${usd(r0.maxLoss)} max loss)`; ev.push({ type: 'breach', msg: a.breach_reason }); }
  }
  if (a.phase === 'active') {
    const peak = Math.max(Number(a.peak_eod), Number(a.balance) + Number(a.held || 0)); // money held for an unpaid payout is still in the account
    a.peak_eod = round2(peak); a.floor = trailFloor(cat, a, peak);
    const r = rulesFor(cat, a);
    if (r.kind === 'funded' && traded) {
      if (pnl >= r.winDayMin) a.cycle_win_days = (a.cycle_win_days || 0) + 1;
      if (pnl > Number(a.cycle_best)) a.cycle_best = pnl;
    }
    if (a.kind === 'evaluation' && !a.comp) { // competition accounts never pass: they are ranked on a leaderboard
      const profit = Number(a.balance) - Number(a.start_bal);
      const consOk = r.consOff || (profit > 0 && Number(a.best_day) <= (r.consistency / 100) * profit);
      const scalpOk = !r.scalp || Number(a.scalp_profit || 0) <= (r.scalp.pct / 100) * r.target;
      if (profit >= r.target && a.days_traded >= r.minDays && consOk && scalpOk) {
        a.phase = 'passed'; a.passed_at = new Date();
        a.steps = { ...(a.steps || {}), passed: new Date().toISOString() };
        ev.push({ type: 'pass', msg: 'Evaluation passed' });
      }
    }
  }
  const day = { account_id: a.id, day: dayIso, pnl, n_trades: nTrades, eod_balance: a.balance, floor: a.floor };
  a.today_pnl = 0; a.halted_today = false;
  return { a, day, events: ev };
}

// Evaluation progress checks for display
function evalChecks(cat, a) {
  const r = rulesFor(cat, a); const profit = Number(a.balance) - Number(a.start_bal);
  const consPct = profit > 0 ? Math.round((Number(a.best_day) / profit) * 100) : 0;
  return {
    target: { ok: profit >= r.target, have: profit, need: r.target },
    days: { ok: a.days_traded >= r.minDays, have: a.days_traded, need: r.minDays },
    consistency: { ok: r.consOff || (profit > 0 && consPct <= r.consistency), have: consPct, need: r.consOff ? null : r.consistency, off: r.consOff },
    scalp: r.scalp ? { ok: Number(a.scalp_profit || 0) <= (r.scalp.pct / 100) * r.target, have: Number(a.scalp_profit || 0), need: round2((r.scalp.pct / 100) * r.target), hold: r.scalp.hold } : null
  };
}

// The cycle's best day as closeDay will count it: the best closed day this cycle, or the P&L of the day still open when it is higher.
// today_pnl is the open day's P&L (closeDay folds it into cycle_best and sets it back to 0), so the consistency rule holds mid-day
// exactly as it will after the close (a positive today_pnl only comes from the day's trades, which is when closeDay counts the day).
function cycleBest(a) { return Math.max(Number(a.cycle_best) || 0, round2(Number(a.today_pnl) || 0)); }

// Payout quote for a funded / instant account
// The quote with the dollar limits of pack cards on the account (packs_launch.js, perks set by packs.useCard):
// - a split card with a limit (perks.splitCap { cap, used }): the card's split applies while it has something left to add; the most
//   the trader can request is what the normal split pays on the same gross plus what is left (never more gross than the quote).
//   splitCap { base, card, cap, used, left, gmax } goes on the quote for requestPayout (packs_launch.splitGross).
// - Fast Track with a limit (perks.fastTrack.cap), first payout only: what it adds over the normal rules is at most the limit. When
//   the normal rules would refuse the payout, that is the most it can be; when they would allow it, the limit changes nothing.
// Cards used before the limits existed have none on the account and are quoted as before.
function payoutQuote(cat, a, opts = {}) { return cardCaps(cat, a, opts, payoutQuote0(cat, a, opts)); }
function cardCaps(cat, a, opts, q) {
  const P = a && a.perks; if (!P || typeof P !== 'object' || !q || !(Number(q.max) > 0)) return q;
  let out = q; const lim = (max, why) => { out = Object.assign({}, out, { max, limitBy: 'card', cardLimit: why }); };
  const ft = P.fastTrack;
  if (ft && typeof ft === 'object' && Number(ft.cap) > 0 && !(Number(a.payout_count) > 0)) {
    const plain = payoutQuote0(cat, Object.assign({}, a, { perks: Object.assign({}, P, { fastTrack: undefined }) }), opts);
    const room = Math.floor((plain && plain.ok ? Number(plain.max) || 0 : 0) + Number(ft.cap));
    out = Object.assign({}, out, { fastTrackCap: { cap: Number(ft.cap), plainOk: !!(plain && plain.ok) } });
    if (out.max > room) lim(room, `Fast Track lets a first payout through on its eased rules for up to $${Number(ft.cap).toLocaleString('en-US')}`);
  }
  const sc = P.splitCap;
  if (sc && typeof sc === 'object' && !sc.done && (P.splitAdd || P.splitTo) && Number(sc.cap) > 0) {
    const base = Number(rulesFor(cat, Object.assign({}, a, { perks: Object.assign({}, P, { splitAdd: undefined, splitTo: undefined }) })).split) || 0; const s = Number(out.split) || 0;
    if (s > base && base > 0) {
      const left = Math.max(0, round2(Number(sc.cap) - (Number(sc.used) || 0))); const gmax = round2(Number(out.max) * 100 / s);
      out = Object.assign({}, out, { splitCap: { card: s, base, cap: Number(sc.cap), used: Number(sc.used) || 0, left, gmax, name: sc.name || '' } });
      const room = Math.floor(gmax * base / 100 + left + 1e-9);
      if (out.max > room) lim(room, `${sc.name || 'The split card'} has $${left.toLocaleString('en-US')} of its $${Number(sc.cap).toLocaleString('en-US')} left to add`);
    }
  }
  if (out !== q && out.max < Number(q.payoutMin) && out.ok) out = Object.assign({}, out, { ok: false, reasons: (out.reasons || []).concat([`At least $${q.payoutMin} available`]) });
  return out;
}
function payoutQuote0(cat, a, opts = {}) {
  const r = rulesFor(cat, a); const reasons = []; const checks = [];
  if (r.kind !== 'funded') return { ok: false, reasons: ['Only funded accounts can request payouts'], checks, max: 0 };
  if (r.mode === 'perps') return perpsQuote(r, a, opts);
  const daily = (a.addons || []).includes('daily');
  const bal = Number(a.balance), start = Number(a.start_bal);
  // Money held by a payout that is still open (in review, ready to send, or sent back) is still this cycle's profit
  const cycleProfit = round2(bal + Number(opts.held || 0) - Number(a.cycle_profit_start || start));
  const needDays = daily ? 1 : r.winDays;
  const winOk = (a.cycle_win_days || 0) >= needDays;
  checks.push({ k: 'win', label: `${needDays} winning day${needDays > 1 ? 's' : ''} of $${r.winDayMin}+ this cycle`, ok: winOk, have: Math.min(a.cycle_win_days || 0, needDays), need: needDays });
  const best = cycleBest(a); const consPct = cycleProfit > 0 ? Math.round((best / cycleProfit) * 100) : 0;
  // Daily Payouts: each cycle is one winning day, so the best day is always the whole cycle. The consistency rule does not apply.
  if (!r.consOff && !daily) { const consOk = cycleProfit > 0 && consPct <= r.consistency; checks.push({ k: 'cons', label: `Best day at or under ${r.consistency}% of cycle profit`, ok: consOk, have: consPct, need: r.consistency }); }
  // the buffer is checked on the balance after money held for a payout in review (what a new payout would come out of)
  if (r.buffer > 0) checks.push({ k: 'buffer', label: `Profit above the $${r.buffer.toLocaleString('en-US')} buffer${Number(opts.held || 0) > 0 ? ' after money on hold' : ''}`, ok: bal - start > r.buffer, have: round2(bal - start), need: r.buffer });
  const lastPay = opts.lastPayoutAt || a.last_payout_at; if (r.daysBetween > 0 && lastPay) { const d = (Date.now() - new Date(lastPay)) / 864e5; checks.push({ k: 'gap', label: `${r.daysBetween} day${r.daysBetween > 1 ? 's' : ''} since the last payout`, ok: d >= r.daysBetween, have: Math.floor(d), need: r.daysBetween }); }
  if (r.scalp && cycleProfit > 0) { const sp = Math.round(Number(a.cycle_scalp || 0) / cycleProfit * 100); checks.push({ k: 'scalp', label: `Profit from trades held under ${r.scalp.hold} seconds at or under ${r.scalp.pct}%`, ok: sp <= r.scalp.pct, have: sp, need: r.scalp.pct }); }
  if (r.instant && !(a.payout_count > 0)) {
    const goalOk = bal + Number(opts.held || 0) - start >= r.goal; // money held by a payout in review still counts toward the goal it was requested on
    checks.push({ k: 'goal', label: `Profit goal of $${r.goal.toLocaleString('en-US')} before the first payout`, ok: goalOk, have: round2(bal + Number(opts.held || 0) - start), need: r.goal });
  }
  const withdrawable = Math.max(0, round2(bal - start - (r.buffer != null ? r.buffer : r.cushion)));
  // Up to profitPct% of profit per request (2027 lineup, 50%): of the account's profit now (balance over the starting balance), at
  // most this share leaves the account in one payout (the gross amount, before the split). The rest stays in the account.
  const profitMax = r.profitPct > 0 ? Math.max(0, round2(Math.max(0, bal - start) * r.profitPct / 100)) : null;
  const lifetimeLeft = Math.max(0, r.lifetime - Number(a.paid_total || 0));
  const maxNet = Math.max(0, Math.floor(Math.min((profitMax != null ? Math.min(withdrawable, profitMax) : withdrawable) * r.split / 100, r.cap, lifetimeLeft)));
  const minOk = maxNet >= r.payoutMin;
  checks.push({ k: 'min', label: `At least $${r.payoutMin} available`, ok: minOk, have: maxNet, need: r.payoutMin });
  if (a.phase !== 'active') reasons.push(a.phase === 'review' ? `This account is under review after ${r.reviewAfter || 6} payouts` : 'Account is not active');
  if (opts.stop) reasons.unshift(opts.stop);
  if (opts.pending) reasons.push('A payout request is already in review');
  if (opts.failed) reasons.push('Your last payout could not be sent. Support will send it again or return it to your balance first');
  checks.filter((c) => !c.ok).forEach((c) => reasons.push(c.label));
  // A payout still open on the account blocks a new request: listed in the checks (after the reasons, so it is not said twice),
  // with the amount held for it, so every checklist shows why a new request would be refused
  if (opts.pending || opts.failed) checks.push({ k: 'open', label: opts.failed ? 'Last payout sent or returned to your balance' : 'No other payout in review on this account', ok: false, have: round2(Number(opts.held || 0)), need: 0 });
  return {
    ok: reasons.length === 0, reasons, checks, max: maxNet, split: r.split, cap: r.cap, lifetime: r.lifetime, lifetimeLeft,
    number: (a.payout_count || 0) + 1, cycleProfit, best, withdrawable, payoutMin: r.payoutMin,
    // the 50%-of-profit limit, when the account has one: the share, and what it allows after the split (net, whole dollars)
    profitPct: r.profitPct || null, profitMax: profitMax != null ? Math.max(0, Math.floor(profitMax * r.split / 100)) : null,
    limitBy: profitMax != null && Math.floor(profitMax * r.split / 100) <= Math.min(Math.floor(withdrawable * r.split / 100), r.cap, Math.floor(lifetimeLeft)) ? 'profit' : null
  };
}

// The chargeback state of the orders that bought this account or the evaluation it came from: '', 'open' or 'lost'.
// A funded account from a two-step sits two levels below the order (funded -> Phase 2 -> Phase 1): steps.root is the Phase 1 account
// (set on Phase 2, copied to the funded account), so a chargeback on the root order still stops its payouts.
function cbFor(a, orders) { const ids = [a.id, a.parent_id, objOr(a.steps).root].filter(Boolean); let st = '';
  (orders || []).forEach((o) => { const m = o.meta || {}; if (!m.chargeback) return; if (!(ids.includes(m.account) || (m.accounts || []).some((x) => ids.includes(x)) || (a.order_id && o.id === a.order_id))) return;
    if (['lost', 'accepted'].includes(m.chargeback)) st = 'lost'; else if (m.chargeback === 'open' && st !== 'lost') st = 'open'; });
  return st; }
// Why payouts on this account are stopped right now, or '' (a payment dispute, a lost chargeback, or a paused account)
function payoutStop(a, cb) {
  if (cb === 'lost') return 'This account was closed after a chargeback on its order';
  if (cb === 'open' || (a.sim && a.sim.pausedFor)) return 'Payouts are paused while a payment dispute on your order is reviewed';
  if (a.sim && a.sim.paused) return 'Payouts on this account are paused. Contact support';
  return ''; }

// ---------------------------------------------------------------------------------------------------------------------------
// Perps mode (docs/plans/perps-conversion.md, "Rule engine contract"). An account is perps when its rule set (the purchase snapshot
// a.rs.o, else the catalog's planRules[plan][size]) has mode 'perps' (on .eval and .funded, or on the set itself). Futures accounts
// never reach this code and keep their exact rulesFor output.
//
// Rule set keys read (per phase, .eval / .funded; a funded phase without its own loss limits takes the evaluation's, then the set's):
//   target, maxLoss, dll    plain value <= 100: percent of the account size; above 100: dollars. targetPct / maxLossPct / dllPct are
//                           always percent. dll null or 0 = no daily loss limit. Missing: PERPS_DEFAULT (strictest of the lineup).
//   lev { btc_eth, top10, crypto, equity, metals_energy, fx }  maximum leverage per class (0 = class off); top10 [symbols]; oiPct
//                           (percent of the market's open interest, 1 = 1%).
//   funded: split (80; split90 add-on -> split90, 90), capFirst / capLater (or cap { first, later }; <= 100 percent of size, else
//           dollars; 5 / 8), capFirstN (payouts at capFirst, 3), firstDays (profitable days for the first payout, 3; mirrored into
//           winDays), profDayPct (a profitable day is at least this % of the size, 0.5; mirrored into winDayMin in dollars),
//           bestDayPct (40, carried in consistency so Risk overrides and card perks reach it), newDay (true), payoutMin (50).
//           feeBack: the feeBack add-on (the evaluation fee is refunded with the first payout).
// Max loss is static (from the starting balance) on evaluations. A funded block with maxLossType 'trailing_lock' (owner, Dec 22 2026)
// trails: the line is the highest closed balance minus the max loss, it never moves down, and it stops (locks) at the starting balance
// (trailLines). The daily loss limit is a breach, measured from the day's starting equity (the
// higher of balance and equity at 00:00 UTC). Trading days are UTC days. Checks run in SkyX (perpsCheck); applyTrade
// and closeDay never breach or pass a perps account.
const PERPS_LEV = Object.freeze({ btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 });
// The top-10 coins by market value (BTC and ETH have their own class first). A rule set's own top10 list replaces this one.
const PERPS_TOP10 = Object.freeze(['BTC', 'ETH', 'XRP', 'BNB', 'SOL', 'DOGE', 'TRX', 'ADA', 'HYPE', 'LINK']);
const PERPS_PAY = Object.freeze({ split: 80, split90: 90, capFirst: 5, capLater: 8, capFirstN: 3, firstDays: 3, profDayPct: 0.5, bestDayPct: 40, newDay: true, payoutMin: 50 });
// Percent of size, used only when a rule set has no value at all: the lineup's strictest loss limits and highest target
const PERPS_DEFAULT = Object.freeze({ target: 10, dll: 3, maxLoss: 4 });
const PERPS_OI = 1;
const PERPS_SOON = 'Payouts on this account open soon';
const TRAIL = 'trailing_lock';
const objOr = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const toNum = (v) => (v == null || v === '' ? NaN : Number(v));
const isPerpsSet = (o) => !!o && typeof o === 'object' && (o.mode === 'perps' || objOr(o.eval).mode === 'perps' || objOr(o.funded).mode === 'perps');
// The account's rule set when it is perps (cat already merged with the account's snapshot by catFor), else null
function setOf(cat, a) { if (!a || !cat) return null; const o = (((cat.planRules || {})[a.plan]) || {})[a.size]; return isPerpsSet(o) ? o : null; }
// The perps rule set an account trades under (its purchase snapshot first, then the catalog), or null for a futures account
function perpsSet(cat, a) { if (!a || !cat) return null; return setOf(catFor(cat, a), a); }
function isPerps(cat, a) { return !!perpsSet(cat, a); }
// A value as dollars of the size: plain keys <= 100 are percent, above 100 dollars; <k>Pct keys are always percent.
// Returns undefined when no source has the rule, null when it is switched off (null, '' or 0 is "off" only where off is allowed).
function perpsAmt(srcs, k, base) {
  for (const S of srcs) {
    if (k + 'Pct' in S) { const p = toNum(S[k + 'Pct']); return Number.isFinite(p) && p > 0 ? round2(base * p / 100) : null; }
    if (k in S) { const v = toNum(S[k]); return Number.isFinite(v) && v > 0 ? (v <= 100 ? round2(base * v / 100) : round2(v)) : null; }
  }
  return undefined;
}
function capAmt(v, dflt, base) { const n = toNum(v); const x = Number.isFinite(n) && n > 0 ? n : dflt; return x <= 100 ? round2(base * x / 100) : round2(x); }
function levTable(...ts) { const out = Object.assign({}, PERPS_LEV); for (const t of ts) for (const [k, v] of Object.entries(objOr(t))) { const n = toNum(v); if (k in PERPS_LEV && Number.isFinite(n) && n >= 0) out[k] = Math.floor(Math.min(n, 100)); } return out; }
function perpsRules(o, a) {
  const kind = a.kind === 'evaluation' ? 'evaluation' : 'funded';
  const E = objOr(o.eval), F = objOr(o.funded); const P = kind === 'evaluation' ? E : F;
  const base = Number(a.size) > 0 ? Number(a.size) : (Number(a.start_bal) || 0);
  // A funded account without its own loss limits takes the evaluation's: on a two-step set always Phase 1's (eval1 once baked),
  // so the funded rules are the same whichever phase it opened from. One-step sets have no eval1.
  const srcs = kind === 'evaluation' ? [E, o] : [F, o.eval1 ? objOr(o.eval1) : E, o];
  const ml = perpsAmt(srcs, 'maxLoss', base); const maxLoss = ml > 0 ? ml : round2(base * PERPS_DEFAULT.maxLoss / 100);
  const dl = perpsAmt(srcs, 'dll', base); const dll = dl === undefined ? round2(base * PERPS_DEFAULT.dll / 100) : dl; const dllOff = !(dll > 0);
  const tg = kind === 'evaluation' ? perpsAmt([E, o], 'target', base) : null; const target = kind === 'evaluation' ? (tg > 0 ? tg : round2(base * PERPS_DEFAULT.target / 100)) : null;
  const top = Array.isArray(P.top10) ? P.top10 : Array.isArray(o.top10) ? o.top10 : PERPS_TOP10;
  const oi = toNum(P.oiPct != null ? P.oiPct : o.oiPct);
  const R = {
    kind, mode: 'perps', target, maxLoss, dll: dllOff ? 0 : dll, dllOff, ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC',
    lev: levTable(o.lev, P.lev), top10: top.map((s) => String(s).toUpperCase()), oiPct: Number.isFinite(oi) && oi > 0 ? oi : PERPS_OI,
    minDays: 0, consistency: 100, consOff: true, contracts: null, fullContracts: null, half: false, scaling: null, scalp: null, news: null,
    overnight: true, weekend: true, closeAt: null, inactivity: num(P.inactivity) || null, daysBetween: 0, buffer: null, lockAt: null, cushion: 0
  };
  // Trailing until breakeven (funded only): ddType / maxLossType 'trailing_lock'; lockAt 0 = the line stops at the starting balance
  // (+ 0), the same meaning lockAt has on the older rule tables
  if (kind === 'funded' && P.maxLossType === TRAIL) Object.assign(R, { ddType: TRAIL, maxLossType: TRAIL, lockAt: 0 });
  if (kind === 'funded') {
    const addons = Array.isArray(a.addons) ? a.addons : []; const n = (Number(a.payout_count) || 0) + 1; const cap = objOr(P.cap);
    const sp = toNum(P.split); let split = Number.isFinite(sp) && sp > 0 ? sp : PERPS_PAY.split;
    if (addons.includes('split90')) { const s9 = toNum(P.split90); split = Math.max(split, Number.isFinite(s9) && s9 > 0 ? s9 : PERPS_PAY.split90); }
    const cf = toNum(P.capFirstN); const capFirstN = Number.isFinite(cf) && cf >= 0 ? Math.floor(cf) : PERPS_PAY.capFirstN;
    const capFirst = capAmt(P.capFirst != null ? P.capFirst : cap.first, PERPS_PAY.capFirst, base); const capLater = capAmt(P.capLater != null ? P.capLater : cap.later, PERPS_PAY.capLater, base);
    const fd = toNum(P.firstDays); const firstDays = Number.isFinite(fd) && fd >= 0 ? Math.floor(fd) : PERPS_PAY.firstDays;
    const pd = toNum(P.profDayPct); const profDayPct = Number.isFinite(pd) && pd >= 0 ? pd : PERPS_PAY.profDayPct;
    const bd0 = 'bestDayPct' in P ? toNum(P.bestDayPct) : PERPS_PAY.bestDayPct;
    // the catalog stores bestDayPct as a FRACTION (0.4); rules carry it as a percent (40), like consistency
    const bd = Number.isFinite(bd0) && bd0 > 0 && bd0 <= 1 ? bd0 * 100 : bd0; const bestOn = Number.isFinite(bd) && bd > 0 && bd < 100;
    const pm = toNum(P.payoutMin); const payoutMin = Number.isFinite(pm) && pm >= 0 ? pm : PERPS_PAY.payoutMin;
    Object.assign(R, {
      split, capFirst, capLater, capFirstN, cap: n <= capFirstN ? capFirst : capLater, lifetime: Infinity,
      firstDays, winDays: firstDays, profDayPct, winDayMin: round2(base * profDayPct / 100),
      bestDayPct: bestOn ? bd : null, consistency: bestOn ? bd : 100, consOff: !bestOn,
      newDay: P.newDay !== false, payoutMin, feeBack: addons.includes('feeBack'), reviewAfter: num(P.reviewAfter) || null, profitPct: null
    });
  }
  // Two-step sets only (one-step output has none of these keys): steps 2; on an evaluation its stage and the plan's two targets in
  // dollars [Phase 1, Phase 2] for display. R.target is what is judged (a Risk override changes it, not targets).
  if (isTwoStepSet(o)) {
    R.steps = 2;
    if (kind === 'evaluation') {
      const b = Number(o.stage) === 2 ? o : bakeSet(o); const t = (S) => { const v = perpsAmt([objOr(S), o], 'target', base); return v > 0 ? v : round2(base * PERPS_DEFAULT.target / 100); };
      R.stage = Number(o.stage) === 2 ? 2 : stageOf(a); R.targets = [t(b.eval1), t(b.eval)];
    }
  }
  return R;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Two-step evaluations (docs/plans/two-step-plan.md, sections 1 and 3). A two-step rule set (planRules[plan][size] of a plan with
// steps 2) is { version, mode, steps: 2, eval: Phase 1, eval2: Phase 2 (keys it lacks are Phase 1's), funded }. Phase 1 and Phase 2
// are separate evaluation accounts; Phase 2 is accounts.stage 2 and its snapshot is BAKED (phase2Snap): rs.o.eval holds the Phase 2
// numbers, rs.o.eval1 the original Phase 1 block, rs.o.stage 2. Every reader (rulesFor, snapshotForTrade, perpsCheck, perpsLines,
// dashboard, Discord) then shows Phase 2 with no stage logic of its own. The funded account (copied from the Phase 2 snapshot by
// core.activateFunded) uses the set's funded block; where that has no loss limits, Phase 1's (perpsRules).
// A set is two-step when it says steps 2 or carries an eval2 block (treated as two-step so it can never fund after Phase 1).
const isTwoStepSet = (o) => !!o && typeof o === 'object' && (Number(o.steps) === 2 || (!!o.eval2 && typeof o.eval2 === 'object' && !Array.isArray(o.eval2)));
// The set with Phase 2 baked in (a copy). eval2 values replace Phase 1's, and a value given as dollars or as percent replaces both
// forms of that rule (perpsAmt reads <k>Pct before <k>, so a Phase 1 targetPct must never outlive a Phase 2 target).
function bakeSet(o) {
  const E = JSON.parse(JSON.stringify(objOr(o.eval))); const E2 = JSON.parse(JSON.stringify(objOr(o.eval2))); const m = Object.assign({}, E);
  for (const k of Object.keys(E2)) { const b = k.length > 3 && k.endsWith('Pct') ? k.slice(0, -3) : k; delete m[b]; delete m[b + 'Pct']; }
  Object.assign(m, E2);
  return Object.assign(JSON.parse(JSON.stringify(o)), { eval: m, eval1: E, stage: 2 });
}
// The Phase 2 snapshot for a Phase 2 account, from the Phase 1 account's snapshot (a copy; Keep 100%, add-on effects and everything
// else in it are kept). Already baked: returned as it is (a copy). Not a two-step snapshot: throws (only a two-step opens a Phase 2).
function phase2Snap(rs) {
  const s = JSON.parse(JSON.stringify(rs && typeof rs === 'object' ? rs : {}));
  if (!isTwoStepSet(s.o)) throw new Error('phase2Snap: the snapshot is not a two-step rule set');
  if (Number(s.o.stage) !== 2) s.o = bakeSet(s.o);
  return s;
}
// Stage of an evaluation: 2 for Phase 2 (accounts.stage, or a baked snapshot), else 1. Funded and other accounts: 1 (whether a
// funded account came from a two-step is isTwoStep).
function stageOf(a) {
  if (!a || a.kind !== 'evaluation') return 1;
  return Number(a.stage) === 2 || Number(objOr(objOr(a.rs).o).stage) === 2 ? 2 : 1;
}
// A Phase 2 account read with its snapshot baked (a copy), when the stored one is not; anything else as it is
function stage2View(cat, a) {
  const s = a.rs && typeof a.rs === 'object' ? a.rs : null;
  const o = s ? s.o : (((cat && cat.planRules) || {})[a.plan] || {})[a.size];
  if (!isTwoStepSet(o) || Number(o.stage) === 2) return a;
  return Object.assign({}, a, { rs: Object.assign({}, s || {}, { o: bakeSet(o) }) });
}
// Two-step? x: an account (its snapshot first, then the catalog), a plan id (catalog plan steps 2, or any of its sizes' sets),
// a rule set, or a snapshot ({ o }). cat may be null for a set or a snapshot.
function isTwoStep(cat, x) {
  if (!x) return false;
  const C = cat && typeof cat === 'object' ? cat : {};
  const byPlan = (id) => { const p = (Array.isArray(C.plans) ? C.plans : []).find((q) => q && q.id === id); if (p && p.steps != null) return Number(p.steps) === 2; return Object.values(objOr((C.planRules || {})[id])).some(isTwoStepSet); };
  if (typeof x === 'string') return byPlan(x);
  if (typeof x !== 'object') return false;
  if (x.plan != null && x.size != null) { const o = ((catFor(C, x).planRules || {})[x.plan] || {})[x.size]; return o ? isTwoStepSet(o) : byPlan(x.plan); }
  if (x.plan != null) return byPlan(x.plan);
  return isTwoStepSet(x.o && typeof x.o === 'object' ? x.o : x);
}
// After card perks and Risk overrides: the best-day rule follows the consistency value they may have changed
// A card perk or reward (perked) never takes a perps funded split above 90% (PERPS_PAY.split90; owner, Dec 2026), or above the
// plan's own split when the catalog sets a higher one. R0: the rules before perks.
function perpsFinish(R, R0) { if (R.kind !== 'funded') return R; const cap = Math.max(PERPS_PAY.split90, Number(R0 && R0.split) || 0); return Object.assign({}, R, { bestDayPct: R.consOff ? null : R.consistency }, Number(R.split) > cap ? { split: cap } : {}); }

// Perps payout quote: the pure calculator in trade/payquote.js (its bridge loads days and payouts first, synchronously readable).
// Without it, or when it fails, payouts stay closed: never the futures maths.
function perpsQuote(r, a, opts) {
  const closed = () => ({ ok: false, reasons: [opts.stop, PERPS_SOON].filter(Boolean), checks: [], max: 0, split: r.split, cap: r.cap, number: (Number(a.payout_count) || 0) + 1, payoutMin: r.payoutMin, perps: true, closed: true });
  let pq = null; try { pq = require('./trade/payquote'); } catch (e) { pq = null; }
  if (!pq || typeof pq.quoteFor !== 'function') return closed();
  let q; try { q = pq.quoteFor(r, a, opts); } catch (e) { console.error('[rules] perps payout quote failed for ' + (a && a.id) + ': ' + ((e && e.message) || e)); return closed(); }
  if (q && typeof q.then === 'function') { q.then(null, () => {}); return closed(); }
  return q && typeof q === 'object' ? q : closed();
}

// UTC trading days. utcDay(): today; utcDay(d) / dayOf(ts): 'YYYY-MM-DD' of that moment, null when it is not a date.
function dayOf(ts) { if (ts == null || ts === '') return null; const t = ts instanceof Date ? ts : new Date(ts); return isNaN(t.getTime()) ? null : t.toISOString().slice(0, 10); }
function utcDay(d) { return dayOf(d === undefined ? new Date() : d); }
// 00:00 UTC of d's day, plus add days (utcMidnight(now, 1): the next roll)
function utcMidnight(d, add = 0) { const t = d === undefined ? new Date() : d instanceof Date ? d : new Date(d); if (isNaN(t.getTime())) return null; return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + (Number(add) || 0))); }
// The day's starting equity: the higher of balance and equity (an unrealized gain at the roll raises the base, a loss does not lower it)
function dayStartEquity(balance, equity) { const b = toNum(balance), e = toNum(equity); const v = [b, e].filter(Number.isFinite); return v.length ? round2(Math.max(...v)) : null; }

// Leverage class of a market: an instrument from trade/instruments.js ({ sym, cat, dex, maxLev }) or a market id (BTC-PERP,
// XYZ-NVDA-PERP). btc_eth | top10 | crypto | equity (stocks, indices) | metals_energy (commodities) | fx. Unknown markets are fx (off).
const FX_CCY = 'USD|EUR|GBP|JPY|AUD|NZD|CAD|CHF|CNH|CNY|SEK|NOK|MXN|SGD|HKD|ZAR|TRY|INR|KRW';
const FX_RE = new RegExp('^(' + FX_CCY + ')(' + FX_CCY + ')$');
function levClass(ins, S) {
  let sym = '', cat = '', dex = '';
  if (typeof ins === 'string') { const p = ins.trim().toUpperCase().split('-'); if (p.length > 1 && p[p.length - 1] === 'PERP') p.pop(); if (p.length >= 2) { dex = p[0]; sym = p[1]; } else { sym = p[0] || ''; cat = 'crypto'; } }
  else if (ins && typeof ins === 'object') { sym = String(ins.sym || ins.coin || '').split(':').pop().toUpperCase(); cat = String(ins.cat || '').toLowerCase(); dex = String(ins.dex || ''); if (!cat && !dex && sym) cat = 'crypto'; }
  if (!sym) return 'fx';
  if (!cat && dex) { let X = null; try { X = require('./trade/instruments').XYZ; } catch (e) { X = null; } if (X) for (const [c, L] of Object.entries(X)) if (L.includes(sym)) cat = c; }
  if (cat === 'fx' || cat === 'forex' || FX_RE.test(sym)) return 'fx';
  if (cat === 'crypto') { if (sym === 'BTC' || sym === 'ETH') return 'btc_eth'; const top = (S && Array.isArray(S.top10) ? S.top10 : PERPS_TOP10).map((s) => String(s).toUpperCase()); return top.includes(sym) ? 'top10' : 'crypto'; }
  if (cat === 'stocks' || cat === 'indices' || cat === 'equity') return 'equity';
  if (cat === 'commodities' || cat === 'metals_energy') return 'metals_energy';
  return 'fx';
}
// Highest leverage allowed on a market for these rules (rulesFor output or a trade snapshot): the class's cap, never above the
// instrument's own maximum. 0 = the market cannot be traded on this account.
function levCap(S, ins) {
  const T = levTable(S && S.lev); let cap = T[levClass(ins, S)]; if (!Number.isFinite(cap) || cap < 0) cap = 0;
  const mx = ins && typeof ins === 'object' ? toNum(ins.maxLev) : NaN; if (Number.isFinite(mx) && mx > 0) cap = Math.min(cap, Math.floor(mx));
  return Math.max(0, Math.floor(cap));
}

// The rules SkyX keeps on a prop trade account (trade_accounts.rules), or null for a futures account.
// lines: the equity levels (max loss, target); the daily line moves with each day's starting equity (perpsLines).
function snapshotForTrade(cat, a) {
  if (!a || !isPerps(cat, a)) return null;
  const r = rulesFor(cat, a); const kind = a.comp ? 'comp' : a.kind === 'evaluation' ? 'eval' : 'funded';
  const start = Number(a.start_bal) > 0 ? round2(Number(a.start_bal)) : Number(a.size);
  const target = kind === 'eval' && r.target > 0 ? round2(r.target) : null; const maxLoss = round2(r.maxLoss);
  const pct = (v) => (Number(a.size) > 0 ? round2(v / Number(a.size) * 100) : null);
  const payout = kind === 'funded' ? { split: r.split, cap: r.cap, capFirst: r.capFirst, capLater: r.capLater, capFirstPct: pct(r.capFirst), capLaterPct: pct(r.capLater), capFirstN: r.capFirstN,
    firstDays: r.firstDays, profDayPct: r.profDayPct, winDayMin: r.winDayMin, bestDayPct: r.bestDayPct, newDay: r.newDay, payoutMin: r.payoutMin, feeBack: !!r.feeBack } : null;
  const trail = kind === 'funded' && r.ddType === TRAIL;
  return { v: 1, mode: 'perps', kind, fsAccount: a.id || null, plan: a.plan, size: Number(a.size), start, target, dll: r.dllOff || !(r.dll > 0) ? null : round2(r.dll), maxLoss,
    ddType: trail ? TRAIL : 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: Object.assign({}, r.lev), top10: r.top10.slice(), oiPct: r.oiPct,
    lines: { max: round2(start - maxLoss), target: target == null ? null : round2(start + target) }, payout, ovr: r.ovr || null,
    // trailing max loss: the highest closed balance so far (trailLines moves lines.max from it) and the level the line stops at
    ...(trail ? { trail: { high: start, lock: start, locked: null } } : {}),
    ...(r.steps === 2 ? { steps: 2, stage: kind === 'eval' ? r.stage : null } : {}), at: new Date().toISOString() };
}
// Equity lines for a trade snapshot: { max, daily, target } (daily null without a daily limit or a day's starting equity)
function perpsLines(S, dayStart) {
  S = objOr(S); const L = objOr(S.lines); const start = toNum(S.start); const dse = toNum(dayStart); const dll = toNum(S.dll);
  const max = L.max != null && Number.isFinite(toNum(L.max)) ? toNum(L.max) : Number.isFinite(start) && toNum(S.maxLoss) > 0 ? round2(start - toNum(S.maxLoss)) : null;
  const target = L.target != null && Number.isFinite(toNum(L.target)) ? toNum(L.target) : Number.isFinite(start) && toNum(S.target) > 0 && S.kind === 'eval' ? round2(start + toNum(S.target)) : null;
  // S.lines.daily: the engine's own daily line from its live risk snapshot (server/pte/live.js withEngineMax); never stored on a snapshot
  const daily = dll > 0 && L.daily != null && Number.isFinite(toNum(L.daily)) ? toNum(L.daily) : dll > 0 && Number.isFinite(dse) ? round2(dse - dll) : null;
  return { max, daily, target };
}
// Judge a perps trade account: { lines, left: { daily, max, target }, breach: null | { rule, line, equity, msg }, pass }.
// Max loss first; touching a line is a breach. Pass: evaluation only, flat, equity at or above the target. An account that is not
// active, a snapshot that is not perps, or an equity that is not a number is never judged (breach null, pass false).
function perpsCheck(S, st = {}) {
  st = st || {}; const eq = toNum(st.equity); const dse = toNum(st.dayStartEquity); const lines = perpsLines(S, dse); const fin = Number.isFinite(eq);
  const left = { daily: fin && lines.daily != null ? round2(eq - lines.daily) : null, max: fin && lines.max != null ? round2(eq - lines.max) : null, target: fin && lines.target != null ? round2(Math.max(0, lines.target - eq)) : null };
  const out = { lines, left, breach: null, pass: false };
  const status = st.status == null ? 'active' : st.status;
  if (!fin || status !== 'active' || !S || S.mode !== 'perps') return out;
  const usd = (v) => '$' + round2(v).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(round2(v)) ? 0 : 2, maximumFractionDigits: 2 }); const e2 = round2(eq);
  if (lines.max != null && eq <= lines.max) out.breach = { rule: 'maxLoss', line: lines.max, equity: e2, msg: `Max loss: equity fell to ${usd(eq)}, ${eq < lines.max ? 'below' : 'reaching'} the ${isTrail(S) ? 'trailing ' : ''}max loss line of ${usd(lines.max)} (${usd(toNum(S.maxLoss) || 0)} max loss${isTrail(S) ? ', ' + (lines.max >= toNum(S.start) ? 'locked at the starting balance' : 'trailing the highest balance of ' + usd(toNum(objOr(S.trail).high) || toNum(S.start))) : ''})` };
  else if (lines.daily != null && eq <= lines.daily) out.breach = { rule: 'dll', line: lines.daily, equity: e2, msg: `Daily loss limit: equity fell to ${usd(eq)}, ${eq < lines.daily ? 'below' : 'reaching'} today's line of ${usd(lines.daily)} (${usd(toNum(S.dll))} under the day's starting equity of ${usd(dse)})` };
  else if (S.kind === 'eval' && !st.open && lines.target != null && eq >= lines.target) out.pass = true;
  return out;
}

// ---- Trailing max loss (funded, ddType 'trailing_lock'). Basis: the highest CLOSED balance (realized P&L, fees and funding; payout holds
// only lower it, so they never move the line), checked against live equity like every other line. This is the "balance-based trailing,
// locks at breakeven" used by most prop firms for funded accounts (Topstep-style max loss limit that stops at the starting balance),
// not an intraday equity peak: open profit that is given back never moves the line. The line = min(lock, high - maxLoss): it rises
// with each new high, never falls, and once it reaches the starting balance (high >= start + maxLoss) it stays there.
const isTrail = (S) => !!S && typeof S === 'object' && S.ddType === TRAIL;
// The line for a trailing snapshot and a highest balance (no snapshot change)
function trailLine(S, high) { const start = toNum(S.start); const ml = toNum(S.maxLoss) || 0; const lock = Number.isFinite(toNum(objOr(S.trail).lock)) ? toNum(objOr(S.trail).lock) : start;
  const h = Math.max(start, Number.isFinite(toNum(high)) ? toNum(high) : start); return round2(Math.min(lock, h - ml)); }
// A new snapshot (a copy) when this closed balance is a new high that moves the line, else null (nothing to save). locked: when the
// line first reached the lock level (ISO time), kept for the trader's history and the audit log.
function trailLines(S, balance, now) {
  if (!isTrail(S)) return null; const T = objOr(S.trail); const b = toNum(balance); const hi0 = Number.isFinite(toNum(T.high)) ? toNum(T.high) : toNum(S.start);
  if (!Number.isFinite(b) || !(b > hi0)) return null;
  const L0 = toNum(objOr(S.lines).max); const line = Math.max(Number.isFinite(L0) ? L0 : -Infinity, trailLine(S, b)); const lock = Number.isFinite(toNum(T.lock)) ? toNum(T.lock) : toNum(S.start);
  const locked = T.locked || (line >= lock ? (now ? new Date(now) : new Date()).toISOString() : null);
  return Object.assign({}, S, { lines: Object.assign({}, objOr(S.lines), { max: line }), trail: Object.assign({}, T, { high: round2(b), lock, locked }) });
}
// A staff rule change (engine.setRules) on a trailing account: the new snapshot keeps the highest balance seen so far and its line is
// worked out from it with the new max loss (a Risk override moves the line by the change, it never forgets the high-water mark).
function keepTrail(oldS, newS) {
  if (!isTrail(newS) || !isTrail(oldS)) return newS; const hi = Math.max(toNum(objOr(newS.trail).high) || 0, toNum(objOr(oldS.trail).high) || 0, toNum(newS.start) || 0);
  const T = Object.assign({}, objOr(newS.trail), { high: round2(hi), locked: objOr(oldS.trail).locked || null }); const S = Object.assign({}, newS, { trail: T });
  const line = trailLine(S, hi); if (line >= (toNum(T.lock) || toNum(S.start)) && !T.locked) T.locked = new Date().toISOString();
  return Object.assign(S, { lines: Object.assign({}, objOr(newS.lines), { max: line }) });
}
// Words for the max loss type of rules or a snapshot ('Max Loss (Trailing, locks at starting balance)' / 'Max Loss (Static)')
const ML_LABEL = { [TRAIL]: 'Max Loss (Trailing, locks at starting balance)', static: 'Max Loss (Static)' };
const mlLabel = (x) => ML_LABEL[x && x.ddType === TRAIL ? TRAIL : 'static'];

module.exports = { TRAIL, isTrail, trailLine, trailLines, keepTrail, ML_LABEL, mlLabel, PERPS_LEV, PERPS_TOP10, PERPS_PAY, isPerps, perpsSet, isTwoStep, isTwoStepSet, stageOf, phase2Snap, levClass, levCap, snapshotForTrade, perpsLines, perpsCheck, dayStartEquity, utcDay, utcMidnight, dayOf,
  TRADING_PHASES, fundedOf, carriedAddons, splitText, KEEP100, keep100Ok, keep100Snap, FX_KEYS, fxOf, addonFxSnap, keep100Of, keep100Text, OVR_KEYS, floorShift, cbFor, payoutStop, snapshot, catFor, rulesFor, phaseRules, allowedContracts, initialState, trailFloor, applyTrade, closeDay, evalChecks, cycleBest, payoutQuote };
