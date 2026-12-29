// Risk detectors on SkyX (perps) fills: hedging and copying across accounts, group trading, very short holds, doubling
// after losses, max size on every trade, payout right after funding. Pure functions over rows from trade_fills / trade_accounts, so
// the scan (riskscan.js), the payout review's evidence panel (admin.js) and the tests (tools/qa/riskscan_perps.test.js) run the same code.
//
// Rows: fills [{ id, acct_id, market, side, sz, px, realized, kind, created_at }] oldest first or not; accts { [acct_id]: { uid, fs,
// start, rules } } (the prop trade account: its user, FundedSky account id, starting balance and rules snapshot).
const MIN_TRIPS = 20;
// Copy Trading exemption: the longest a copied reverse may leave two accounts of one group opposite each other (owner plan, Dec 29 2026)
const COPY_OVERLAP = 10000;
const WAIT = 'wait';

// Positions from fills: one record each time an account goes from flat to open on a market, until it is flat again (or still open).
// A fill that would close a position while we have it as flat (it was opened before the first fill we read) is skipped: only fills of
// kind 'trade' with no realized P&L can open. A fill that flips the position closes it and opens the other side with the remainder.
// { acct, market, dir (1 long, -1 short), open, close (null: still open), sz (first fill), px (first fill), maxSz, notional (largest
//   size x first price), realized, fills, sec (held, closed only), copyOpen / copyClose (the opening / closing fill's f.copy: the copy
//   order that made it, { group, action, leader } from riskscan.copyTags; null when it was the trader's own order or the engine's),
//   leadOpen (the opening fill's f.lead: the leader's own fill that a copied action came from, { group, action }; never a copy tag) }
function positions(fills) {
  // by account, reset (epoch) and market: a reset starts flat
  const by = {}; (fills || []).forEach((f) => { const k = f.acct_id + '|' + (f.epoch || 1) + '|' + f.market; (by[k] = by[k] || []).push(f); });
  const out = [];
  Object.values(by).forEach((list) => {
    list.sort((a, b) => (new Date(a.created_at) - new Date(b.created_at)) || ((Number(a.id) || 0) - (Number(b.id) || 0)));
    let net = 0, cur = null;
    const startPos = (f, ts, amt) => { cur = { acct: f.acct_id, market: f.market, dir: amt > 0 ? 1 : -1, open: ts, close: null, sz: Math.abs(amt), px: Number(f.px) || 0, maxSz: Math.abs(amt), notional: 0, realized: 0, fills: 1, copyOpen: f.copy || null, copyClose: null, leadOpen: f.lead || null }; out.push(cur); };
    list.forEach((f) => {
      const sz = Math.abs(Number(f.sz) || 0); if (!(sz > 0)) return; const d = f.side === 'buy' ? sz : -sz; const ts = +new Date(f.created_at);
      const flat = !cur;
      if (flat) { if ((f.kind && f.kind !== 'trade') || Math.abs(Number(f.realized) || 0) > 1e-9) return; net = d; startPos(f, ts, d); }
      else {
        const before = net; net += d; cur.fills++; cur.realized += Number(f.realized) || 0;
        const eps = 1e-9 * Math.max(1, cur.maxSz);
        if (Math.abs(net) <= eps) { cur.close = ts; cur.copyClose = f.copy || null; net = 0; cur = null; }
        else if (Math.sign(net) !== Math.sign(before)) { cur.close = ts; cur.copyClose = f.copy || null; const rest = net; cur = null; startPos(f, ts, rest); }
        else cur.maxSz = Math.max(cur.maxSz, Math.abs(net));
      }
    });
  });
  out.forEach((p) => { p.notional = p.maxSz * p.px; if (p.close != null) p.sec = (p.close - p.open) / 1000; });
  return out;
}

const iso = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
const side = (p) => (p.dir > 0 ? 'Long' : 'Short');
const usd = (v) => '$' + Math.round(Math.abs(v)).toLocaleString('en-US');
const pnl = (v) => (v < 0 ? '−' : '+') + usd(v);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? +n.toPrecision(6) : 0; };

// Cross-account detectors (each hit has n: how many times it matched). o: { pos (positions()), accts, link(uidA, uidB) -> [reasons] (identity, device, IP, card, wallet;
// empty when unlinked), same(uidA, uidB) -> true when both are one verified person (identity), th: { hedge, copy, group }, on, since }
// Only positions opened after o.since count (older fills are read only to know what was already open).
// Copy Trading between a trader's own accounts (owner, Dec 29 2026): o.copy = { members: [{ group, acct, joined, left, off }] } (copy_members
// stays; off: [[from, to]] switched off or the group paused) and o.now (default now: the end of an overlap still open). See copyExempt
// for the one hedge pair that is not counted, and unitOf for how one leader action across a group counts once.
function crossDetect(o) {
  const th = o.th || {}; const on = o.on || {}; const A = o.accts || {}; const out = []; const since = o.since ? +new Date(o.since) : 0;
  const link = o.link || (() => []); const same = o.same || (() => false);
  const uidOf = (p) => (A[p.acct] || {}).uid; const fsOf = (p) => (A[p.acct] || {}).fs || String(p.acct);
  const now = o.now != null ? +new Date(o.now) : Date.now(); const stays = {};
  const ms = (v) => (v == null ? Infinity : +new Date(v));
  ((o.copy || {}).members || []).forEach((m) => { (stays[String(m.acct)] = stays[String(m.acct)] || []).push({ group: String(m.group), from: +new Date(m.joined), to: ms(m.left), off: (m.off || []).map(([x, y]) => [+new Date(x), ms(y)]) }); });
  // the copy group both accounts were in at time t and, from t to end, neither switched off nor the group paused (null: none)
  const live = (s, t, end) => s.from <= t && t <= s.to && !s.off.some(([x, y]) => x <= end && t <= y);
  const groupAt = (x, y, t, end) => { const sy = stays[String(y)] || []; for (const s of stays[String(x)] || []) { if (live(s, t, end) && sy.some((u) => u.group === s.group && live(u, t, end))) return s.group; } return null; };
  const comp = (p) => { const a = A[p.acct] || {}; return a.kind === 'comp' || !!a.comp; };
  // A hedge pair that is Copy Trading inside one of the trader's own groups, not hedging: one login, neither a competition account (they
  // never join groups), both accounts in the same group, switched on and the group not paused for the whole overlap, held opposite
  // each other for COPY_OVERLAP or less (a leader's reverse reaching the followers), and the position whose close ENDED the overlap was
  // closed by a copy order of that group (the follower's copied flip or close). A manual close, an engine close (TP/SL, liquidation),
  // other logins and longer overlaps are counted as before. Returns the group, WAIT (both still open, overlap not yet COPY_OVERLAP:
  // the next scan decides; neither counted nor exempt), or null.
  const copyExempt = (a, b) => { if (uidOf(a) !== uidOf(b) || comp(a) || comp(b)) return null; const start = Math.max(a.open, b.open);
    const end = Math.min(a.close == null ? Infinity : a.close, b.close == null ? Infinity : b.close);
    if (end === Infinity) return now - start <= COPY_OVERLAP && groupAt(a.acct, b.acct, start, now) != null ? WAIT : null;
    if (end - start > COPY_OVERLAP) return null;
    const g = groupAt(a.acct, b.acct, start, end); if (g == null) return null;
    return [a, b].some((p) => p.close === end && p.copyClose && String(p.copyClose.group) === g) ? g : null; };
  // One leader action is one unit: the leader's position it came from and every follower position its copies opened (same group, action,
  // market and side). A hedge between two units counts once, however many accounts each holds (one slow reverse across 5 followers, or
  // one manual short against a 6-account group, is 1). Any other position is a unit of its own.
  const ids = new Map(); (o.pos || []).forEach((p, i) => ids.set(p, i));
  const unitOf = (p) => { const t = p.copyOpen || p.leadOpen; return t && t.action != null ? `a${t.group}:${t.action}:${p.market}:${p.dir}` : 'p' + ids.get(p); };
  // the evidence's Copy Trading column: which of the positions a copy order opened or closed, else Manual
  const copyNote = (ps) => { const s = ps.map((p) => { const w = [p.copyOpen && 'opened', p.copyClose && 'closed'].filter(Boolean); return w.length ? `${fsOf(p)} ${w.join(' and ')} by copy (CG${(p.copyOpen || p.copyClose).group})` : null; }).filter(Boolean); return s.length ? s.join('; ') : 'Manual'; };
  const ratio = (p) => { const s = Number((A[p.acct] || {}).start) || 0; return s > 0 ? p.notional / s : 0; };
  const byMk = {}; (o.pos || []).forEach((p) => { if (p.open < since || uidOf(p) == null) return; (byMk[p.market] = byMk[p.market] || []).push(p); });
  Object.values(byMk).forEach((l) => l.sort((a, b) => a.open - b.open));
  // pairs of positions on one market opened within win ms of each other (fn sees each pair once, earlier first)
  const pairs = (win, fn) => Object.values(byMk).forEach((l) => { for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length && l[j].open - l[i].open <= win; j++) fn(l[i], l[j]); });

  if (on.hedge !== false && th.hedge) { const [sec, minN] = th.hedge.map(Number); const by = {};
    // Each pair of units is counted once (the first pair of positions found stands for it in the evidence). The exemption is decided
    // for every pair of positions before its unit pair is marked counted, so an exempt pair never hides a manual one between the same
    // units; a unit pair with one counted pair is counted, never also listed as exempt.
    pairs(sec * 1000, (a, b) => { if (a.acct === b.acct || a.dir === b.dir) return; if (a.close != null && a.close <= b.open) return;
      const ua = uidOf(a), ub = uidOf(b); const why = ua === ub ? ['Same login'] : link(ua, ub); if (!why.length) return;
      const k = ua === ub ? String(ua) : [ua, ub].sort((x, y) => x - y).join('-');
      const ex = copyExempt(a, b); if (ex === WAIT) return;
      const g = (by[k] = by[k] || { uids: [...new Set([ua, ub])], why: new Set(), v: [], seen: new Map(), skip: new Set(), accts: new Set() });
      const na = unitOf(a), nb = unitOf(b); const uk = na < nb ? na + '|' + nb : nb + '|' + na;
      if (ex != null) { g.skip.add(uk); return; }
      why.forEach((w) => g.why.add(w)); g.accts.add(fsOf(a)); g.accts.add(fsOf(b));
      let e = g.seen.get(uk); if (!e) { e = { pair: [a, b], ua: na, A: new Set(), B: new Set() }; g.seen.set(uk, e); g.v.push(e); }
      [a, b].forEach((p) => (unitOf(p) === e.ua ? e.A : e.B).add(p.acct)); });
    const more = (s) => (s.size > 1 ? ` and ${s.size - 1} more` : '');
    Object.entries(by).filter(([, g]) => g.v.length >= Math.max(1, minN)).forEach(([k, g]) => { const v = g.v.map((e) => e.pair); const why = [...g.why]; const ex = [...g.skip].filter((u) => !g.seen.has(u)).length;
      out.push({ type: 'hedge', key: 'hedge:' + k, n: v.length, exempt: ex, uids: g.uids, accts: [...g.accts], when: new Date(v[v.length - 1][1].open).toISOString(),
        sum: `Opposite positions in the same market on ${g.uids.length > 1 ? 'linked accounts of ' + g.uids.length + ' sign-ups' : 'two of their own accounts'}, opened within ${sec} seconds and held at the same time, ${v.length} time${v.length === 1 ? '' : 's'}.${g.uids.length > 1 ? ' Linked by: ' + why.join(', ') + '.' : ''}${ex ? ` Not counted: ${ex} brief overlap${ex === 1 ? '' : 's'} from Copy Trading inside their own copy group.` : ''}`,
        ev: { h: ['Opened', 'Market', 'Account 1', 'Account 2', 'Gap', 'Copy Trading'], rows: g.v.slice(-10).map((e) => { const [a, b] = e.pair; const sa = unitOf(a) === e.ua ? e.A : e.B, sb = sa === e.A ? e.B : e.A;
          return [iso(a.open), a.market, `${fsOf(a)} ${side(a)} ${num(a.maxSz)} (${usd(a.notional)})${more(sa)}`, `${fsOf(b)} ${side(b)} ${num(b.maxSz)} (${usd(b.notional)})${more(sb)}`, ((b.open - a.open) / 1000).toFixed(1) + 's', copyNote([a, b])]; }) },
        rec: 'Hedging across accounts breaks the rules: one side wins whatever the market does. Hold payouts and close the accounts if confirmed.', link: why }); }); }

  if (on.copy !== false && th.copy) { const [sec, minN, pct] = th.copy.map(Number); const fit = (Number.isFinite(pct) && pct > 0 ? pct : 80) / 100; const by = {};
    // Each position counts in one match at most (taken in time order), so one trade matched by several accounts of the other trader (a
    // copy group, or a few accounts opened together) is one match, not one per account.
    pairs(sec * 1000, (a, b) => { const ua = uidOf(a), ub = uidOf(b); if (ua === ub || a.dir !== b.dir || same(ua, ub)) return;
      const ra = ratio(a), rb = ratio(b); const fitOk = a.maxSz === b.maxSz || (ra > 0 && rb > 0 && Math.min(ra, rb) / Math.max(ra, rb) >= fit); if (!fitOk) return;
      const k = [ua, ub].sort((x, y) => x - y).join('-'); const g = (by[k] = by[k] || { v: [], used: new Set(), accts: new Set() }); g.accts.add(fsOf(a)); g.accts.add(fsOf(b));
      if (g.used.has(a) || g.used.has(b)) return; g.used.add(a); g.used.add(b); g.v.push([a, b]); });
    Object.entries(by).filter(([, g]) => g.v.length >= minN).forEach(([k, g]) => { const v = g.v; const uids = k.split('-').map(Number); const why = link(uids[0], uids[1]);
      out.push({ type: 'copy', key: 'copy:' + k, n: v.length, uids, accts: [...g.accts], when: new Date(v[v.length - 1][1].open).toISOString(),
        sum: `${v.length} matching position${v.length === 1 ? '' : 's'} between two traders: same market and side, opened within ${sec} seconds, sized alike for their account.${why.length ? ' They are also linked by: ' + why.join(', ') + '.' : ''}`,
        ev: { h: ['Opened', 'Market', 'Trader 1', 'Trader 2', 'Gap', 'Copy Trading'], rows: v.slice(-12).map(([a, b]) => [iso(a.open), a.market, `${fsOf(a)} ${side(a)} ${num(a.maxSz)} (${(ratio(a) * 100).toFixed(0)}% of account)`, `${fsOf(b)} ${side(b)} ${num(b.maxSz)} (${(ratio(b) * 100).toFixed(0)}% of account)`, ((b.open - a.open) / 1000).toFixed(1) + 's', copyNote([a, b])]) },
        rec: 'Compare their order sizes and entry times. Hold payouts until it is clear they trade independently.', link: why }); }); }

  if (on.group !== false && th.group) { const [minT, sec, times] = th.group.map(Number); const need = Number.isFinite(times) && times > 0 ? times : 3; const pc = {}; const evs = [];
    Object.values(byMk).forEach((l) => { [1, -1].forEach((dir) => { const L = l.filter((p) => p.dir === dir); let i = 0;
      while (i < L.length) { const end = L[i].open + sec * 1000; let j = i; const us = new Set(); const ps = []; while (j < L.length && L[j].open <= end) { const u = uidOf(L[j]); if (!us.has(u)) { us.add(u); ps.push(L[j]); } j++; }
        if (us.size >= minT) { const ids = [...us]; const e = { at: L[i].open, market: L[i].market, dir, ids, ps }; evs.push(e); for (let x = 0; x < ids.length; x++) for (let y = x + 1; y < ids.length; y++) { const k = [ids[x], ids[y]].sort((p, q) => p - q).join('-'); (pc[k] = pc[k] || []).push(e); } i = j; }
        else i++; } }); });
    // traders who opened together at least `need` times, joined into groups; a group of minT or more is one alert
    const parent = {}; const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    Object.entries(pc).filter(([, v]) => v.length >= need).forEach(([k]) => { const [a, b] = k.split('-').map(Number); parent[a] = parent[a] || a; parent[b] = parent[b] || b; const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; });
    const groups = {}; Object.keys(parent).forEach((x) => { const r = find(+x); (groups[r] = groups[r] || []).push(+x); });
    Object.values(groups).filter((g) => g.length >= minT).forEach((g) => { g.sort((a, b) => a - b); const set = new Set(g); const mine = evs.filter((e) => e.ids.filter((u) => set.has(u)).length >= minT);
      if (mine.length < need) return;
      out.push({ type: 'group', key: 'group:' + g.join('-'), n: mine.length, uids: g, accts: [...new Set(mine.flatMap((e) => e.ps.filter((p) => set.has(uidOf(p))).map(fsOf)))], when: new Date(mine[mine.length - 1].at).toISOString(),
        sum: `${g.length} traders opened the same position within ${sec} seconds of each other ${mine.length} time${mine.length === 1 ? '' : 's'}.`,
        ev: { h: ['Opened', 'Market', 'Side', 'Traders'], rows: mine.slice(-10).map((e) => [iso(e.at), e.market, e.dir > 0 ? 'Long' : 'Short', String(e.ids.filter((u) => set.has(u)).length)]) },
        rec: 'Often a signal group or one person running several sign-ups. Check the traders behind it and hold payouts until it is clear.' }); }); }
  return out;
}

// One-account detectors on closed positions. o: { pos, accts, th: { hft, martingale, allin }, on, since, levCap(rules, market) }
function acctDetect(o) {
  const th = o.th || {}; const on = o.on || {}; const A = o.accts || {}; const out = []; const since = o.since ? +new Date(o.since) : 0;
  const by = {}; (o.pos || []).forEach((p) => { if (p.close == null || p.open < since || !A[p.acct]) return; (by[p.acct] = by[p.acct] || []).push(p); });
  Object.entries(by).forEach(([acct, ps]) => { ps.sort((a, b) => a.open - b.open); const a = A[acct]; const fs = a.fs || acct;
    if (on.hft !== false && th.hft && ps.length >= MIN_TRIPS) { const [mins, pct] = th.hft.map(Number); const q = ps.filter((p) => p.sec < mins * 60); const sh = q.length / ps.length * 100;
      if (sh >= pct) out.push({ type: 'hft', key: 'hft:' + fs, uids: [a.uid], accts: [fs], when: new Date(ps[ps.length - 1].close).toISOString(), sum: `${Math.round(sh)}% of ${ps.length} positions held under ${mins} minute${mins === 1 ? '' : 's'}.`,
        ev: { h: ['Held', 'Positions', 'Share', 'P&L'], rows: [['Under ' + mins + ' min', String(q.length), Math.round(sh) + '%', pnl(q.reduce((s, p) => s + p.realized, 0))]] }, rec: 'Check whether the profit comes from price delays on the simulator.' }); }
    if (on.martingale !== false && th.martingale) { const [minRun] = th.martingale.map(Number); let run = 0, best = 0, seq = [], bestSeq = [];
      for (let i = 1; i < ps.length; i++) { if (ps[i - 1].realized < 0 && ps[i].notional >= ps[i - 1].notional * 2) { if (!run) seq = [ps[i - 1]]; run++; seq.push(ps[i]); if (run > best) { best = run; bestSeq = seq.slice(); } } else { run = 0; seq = []; } }
      if (best >= minRun) out.push({ type: 'martingale', key: 'martingale:' + fs, uids: [a.uid], accts: [fs], when: new Date(bestSeq[bestSeq.length - 1].open).toISOString(), sum: `Position size doubled after a loss ${best} times in a row.`,
        ev: { h: ['Opened', 'Position', 'Size', 'Result'], rows: bestSeq.slice(-8).map((p) => [iso(p.open), `${side(p)} ${p.market}`, usd(p.notional), pnl(p.realized)]) }, rec: 'Within the rules unless it breaks a limit. Watch the account.' }); }
    if (on.allin !== false && th.allin && o.levCap && ps.length >= MIN_TRIPS) { const [pct] = th.allin.map(Number); const st = Number(a.start) || 0; if (!(st > 0)) return;
      const atMax = ps.filter((p) => { const cap = o.levCap(a.rules || {}, p.market); return cap > 0 && p.notional >= st * cap * 0.9; }); const sh = atMax.length / ps.length * 100;
      if (sh >= pct) out.push({ type: 'allin', key: 'allin:' + fs, uids: [a.uid], accts: [fs], when: new Date(ps[ps.length - 1].open).toISOString(), sum: `${Math.round(sh)}% of ${ps.length} positions at 90% or more of the largest size the leverage cap allows.`,
        ev: { h: ['Positions', 'At Max Size', 'Share'], rows: [[String(ps.length), String(atMax.length), Math.round(sh) + '%']] }, rec: 'Within the rules, but a sign of gambling. Watch it.' }); }
  });
  return out;
}

// Payout right after funding: a payout requested within 3 days of funding, with this share or more of the profit from one position.
// payouts [{ code, uid, fs, amount, requested_at, funded_at }]; fsPos { [fs account]: [positions] }
function payoutPattern(payouts, fsPos, th) {
  const [pct] = (th || [70]).map(Number); const out = [];
  (payouts || []).forEach((p) => { if (!p.funded_at || new Date(p.requested_at) - new Date(p.funded_at) > 3 * 864e5) return;
    const ps = (fsPos[p.fs] || []).filter((x) => x.close != null && x.close >= +new Date(p.funded_at) && x.realized > 0); const tot = ps.reduce((s, x) => s + x.realized, 0); if (!(tot > 0)) return;
    const big = ps.slice().sort((x, y) => y.realized - x.realized)[0]; const sh = big.realized / tot * 100; if (sh < pct) return;
    out.push({ type: 'payoutpat', key: 'payoutpat:' + p.code, uids: [p.uid], accts: [p.fs], when: new Date(p.requested_at).toISOString(), sum: `Payout ${p.code} asked for soon after funding, ${Math.round(sh)}% of profit from one position.`,
      ev: { h: ['Payout', 'Amount', 'Biggest Position', 'Market'], rows: [[p.code, usd(p.amount), pnl(big.realized), big.market]] }, rec: 'Review the position before approving.' }); });
  return out;
}

module.exports = { positions, crossDetect, acctDetect, payoutPattern, MIN_TRIPS, COPY_OVERLAP };
