// The public /rules page for the perps catalog: one table per plan (target, daily loss and max loss for every size), then the
// rules every plan shares, leverage by market and the funded payout rules. Every number comes from the catalog (planRules), so the
// page cannot disagree with the engine. server/index.js uses it when the catalog sells perps plans.
const PO = require('./policy');
const e = PO.esc;
const usd = (v) => '$' + Math.round(Number(v) || 0).toLocaleString('en-US');
const pct = (v) => (Number(v) || 0) + '%';
const CSS = 'h2{font-size:21px;margin:36px 0 4px}h3{color:var(--hd);font-size:16px;margin:24px 0 4px}.tw{overflow-x:auto;border:1px solid var(--ln);border-radius:10px;margin-top:12px}table{border-collapse:collapse;width:100%;font-size:14px;min-width:520px}th,td{padding:10px 14px;border-bottom:1px solid var(--ln2);text-align:right}tbody th,thead th:first-child{text-align:left}tbody th{color:var(--mu);font-weight:500}thead th{color:var(--hd)}tr:last-child th,tr:last-child td{border-bottom:0}tr.g th{color:var(--hd);font-weight:600;padding-top:18px}ul.rl{padding-left:20px;margin:8px 0}ul.rl li{margin:0 0 6px}.rs>input{position:absolute;opacity:0;pointer-events:none}.rs>label{display:none}@media (min-width:701px){.rs>input{display:none}}'
// On a phone the plan tables show one size at a time, picked with the size buttons (radio inputs, so it works without scripts). The
// two-column tables fit the screen: leverage side by side, payout rules with each value under its label.
  + '@media (max-width:700px){table{min-width:0}.rs{position:relative;display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}.rs>label{display:flex;align-items:center;justify-content:center;flex:1 1 0;min-height:44px;box-sizing:border-box;border:1px solid var(--ln);border-radius:8px;font-size:14px;font-weight:500;color:var(--mu);cursor:pointer}.rs>input:checked+label{color:var(--hd);border-color:var(--lk);box-shadow:inset 0 0 0 1px var(--lk)}.rs>input:focus-visible+label{outline:2px solid var(--lk);outline-offset:2px}.rs .tw{flex:1 0 100%;margin-top:6px}.rs thead{display:none}'
  + [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `.rs>input:nth-of-type(${i}):checked~.tw td:not(:nth-child(${i + 1}))`).join(',') + '{display:none}'
  + '.st thead{display:none}.st table,.st tbody,.st tr,.st th,.st td{display:block}.st tbody th{border-bottom:0;padding:10px 14px 0}.st td{text-align:left;padding:2px 14px 10px}.st tr:not(:last-child) td{border-bottom:1px solid var(--ln2)}}'
  + '@media (max-width:359px){.rs>label{flex:1 0 28%}}';
const table = (head, rows, cls) => `<div class="tw${cls ? ' ' + cls : ''}"><table><thead><tr>${head.map((h) => `<th>${e(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr><th>${e(r[0])}</th>${r.slice(1).map((v) => `<td>${e(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
// one table with a column per size, behind the phone's size buttons (name keeps each table's choice separate)
const sized = (name, sizes, rows) => `<div class="rs">${sizes.map((z, i) => `<input type="radio" name="${name}" id="${name}_${i}"${i ? '' : ' checked'}><label for="${name}_${i}">$${z / 1000}K</label>`).join('')}${table([''].concat(sizes.map((z) => '$' + z / 1000 + 'K')), rows)}</div>`;
// A 2-Step plan on sale sits under its family's heading next to the 1-Step table ("Classic": 1-Step, then 2-Step), never as a
// plan of its own; its table shows both targets. A 2-Step plan whose 1-Step plan is not on sale gets its own heading.
function body(cat, pay) {
  const PY = require('./ruletable').payOf(pay);
  const C = require('./catalog');
  const plans = (cat.plans || []).filter((p) => p.active !== false && (cat.planRules || {})[p.id]);
  const two = (p) => C.stepsOf(p.id, cat) === 2; const fam = (p) => C.familyOf(p.id, cat);
  const out = []; const done = new Set(); let nTables = 0;
  const tableOf = (p) => {
    const sizes = p.sizes.filter((z) => z.active !== false).map((z) => z.size).sort((a, b) => a - b);
    const R = (z) => (cat.planRules[p.id][z] || {}).eval; const R2 = (z) => (cat.planRules[p.id][z] || {}).eval2 || {}; const ok = sizes.filter((z) => R(z));
    if (!ok.length) return '';
    const cell = (v, pc) => `${usd(v)} (${pct(pc)})`;
    const rows = two(p) ? [['Phase 1 Target', ...ok.map((z) => cell(R(z).target, R(z).targetPct))], ['Phase 2 Target', ...ok.map((z) => cell(R2(z).target, R2(z).targetPct))]]
      : [['Profit Target', ...ok.map((z) => cell(R(z).target, R(z).targetPct))]];
    rows.push(['Daily Loss Limit', ...ok.map((z) => cell(R(z).dll, R(z).dllPct))], ['Maximum Loss Limit', ...ok.map((z) => cell(R(z).maxLoss, R(z).maxLossPct))]);
    // Phase 2 limits are Phase 1's unless the catalog gives Phase 2 its own
    if (two(p) && ok.some((z) => R2(z).dll != null && R2(z).dll !== R(z).dll)) rows.push(['Phase 2 Daily Loss Limit', ...ok.map((z) => cell(R2(z).dll != null ? R2(z).dll : R(z).dll, R2(z).dllPct != null ? R2(z).dllPct : R(z).dllPct))]);
    if (two(p) && ok.some((z) => R2(z).maxLoss != null && R2(z).maxLoss !== R(z).maxLoss)) rows.push(['Phase 2 Maximum Loss Limit', ...ok.map((z) => cell(R2(z).maxLoss != null ? R2(z).maxLoss : R(z).maxLoss, R2(z).maxLossPct != null ? R2(z).maxLossPct : R(z).maxLossPct))]);
    rows.push(['Price', ...ok.map((z) => usd((p.sizes.find((y) => y.size === z) || {}).price))]);
    return sized('rs' + (nTables++), ok, rows);
  };
  plans.forEach((p) => {
    if (done.has(p.id)) return;
    const f = fam(p); const one = plans.find((q) => !two(q) && fam(q) === f) || null; const tw = plans.find((q) => two(q) && fam(q) === f) || null;
    const head = one || p; const t1 = one ? tableOf(one) : ''; const t2 = tw ? tableOf(tw) : '';
    [one, tw].forEach((q) => q && done.add(q.id));
    if (!t1 && !t2) return;
    const nm = one ? (one.name || one.short) : C.displayName(p.id, { cat });
    out.push(`<h2>${e(nm)}${head.badge ? ` <span class="n">(${e(head.badge)})</span>` : ''}</h2><p>${e(head.desc || '')}</p>`);
    if (t1 && t2) out.push(`<h3>1-Step</h3>${t1}<h3>2-Step</h3><p>${e(tw.desc || '')}</p>${t2}`);
    else out.push(t1 || t2);
  });
  const has2 = plans.some(two);
  const first = plans.length ? (cat.planRules[plans[0].id][Object.keys(cat.planRules[plans[0].id])[0]] || {}) : {};
  const ev = first.eval || {}; const fu = first.funded || {}; const lev = ev.lev || {};
  const L = (k) => (lev[k] ? 'Up to ' + lev[k] + 'x' : 'Off');
  out.push('<h2>Every Evaluation</h2><ul class="rl">'
    + (has2 ? '<li><b>1-Step or 2-Step.</b> On a 1-Step evaluation, reach the profit target while flat to pass. On a 2-Step evaluation, reach the Phase 1 target while flat, then the Phase 2 target in a new Phase 2 account.</li>' : '<li><b>One step.</b> Reach the profit target while flat to pass.</li>')
    + '<li><b>Static max loss.</b> On an evaluation it is measured from your starting balance and does not trail your profit. If your equity falls to the line, the account closes.</li>'
    + '<li><b>Daily loss from the day start equity.</b> The day start equity is the higher of your balance and your equity at 00:00 UTC. The daily line is that figure minus the daily loss limit, and it resets every day at 00:00 UTC.</li>'
    + '<li><b>No time limit, no minimum trading days, no activation fee and no resets.</b> Weekends are trading days.</li>'
    + '<li><b>Funding applies</b> to open perpetual positions and counts toward your equity.</li>'
    + '<li><b>Maintenance margin.</b> An account also ends if equity falls below the maintenance margin of your open positions.</li>'
    + '<li><b>Stale prices halt a market.</b> Nothing fills and rule checks wait; positions are judged on the next fresh price, which can be past a loss line.</li></ul>');
  out.push('<h2>Leverage and Market Limits</h2><p>The most leverage you can use depends on the market. Prices come from Hyperliquid market data, and every account is simulated on SkyX.</p>'
    + table(['Market', 'Maximum Leverage'], [['BTC and ETH', L('btc_eth')], ['Top 10 Crypto Markets', L('top10')], ['Other Crypto', L('crypto')], ['Stocks and Indices', L('equity')], ['Metals and Energy', L('metals_energy')], ['Forex', L('fx')]])
    + `<p>Up to these limits; some markets are lower. SkyX shows each market's maximum in the order ticket.</p>`
    + `<p>Your positions in a market are also capped at ${pct(ev.oiPct)} of that market's open interest. Thin markets are limited to at most 3x leverage (lower on some markets) and a smaller position size.</p>`);
  // the split, the 90% Split add-on's split and the between-payouts rule as the engine reads them (rules.js perpsSet: split90 from the
  // funded set, else 90, never below the plain split; newDay unless false); bestDayPct stored as a fraction (a percent is accepted)
  const PP = require('./rules').PERPS_PAY; const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const sp = num(fu.split) || PP.split; const s9 = Math.max(sp, num(fu.split90) || PP.split90);
  const s9name = ((cat.addons || {}).split90 || {}).name || '90% Split';
  const bd = fu.bestDayPct == null ? PP.bestDayPct / 100 : Number(fu.bestDayPct) > 1 ? Number(fu.bestDayPct) / 100 : Number(fu.bestDayPct);
  // the funded max loss type, as the engine reads it (rules.js perpsRules: funded.maxLossType 'trailing_lock')
  const trail = fu.maxLossType === require('./rules').TRAIL;
  const mlP = trail ? '<p><b>Max loss trails until it locks.</b> On a funded account the max loss line is your highest closed balance minus the max loss. It moves up when your balance makes a new high, never moves down, and stops at your starting balance: once your highest balance is the max loss amount above your starting balance, the line stays at your starting balance for good. Open profit that you give back does not move it. Payouts never move it either, so after the line has locked, profit you withdraw is room you no longer have, and a payout can never take your balance down to the line.</p>' : '';
  out.push('<h2>Funded Account</h2><p>' + (has2 ? `The funded account has the same daily loss limit and max loss amount as the 1-Step evaluation of its plan, whichever route you passed${trail ? ', and its max loss trails' : ''}. Payouts follow these rules.` : `The funded account has the same daily loss limit and max loss amount as the evaluation${trail ? ', and its max loss trails' : ''}. Payouts follow these rules.`) + '</p>' + mlP
    + table(['Payout Rule', 'Value'], [
      ['Profit Split', `${sp}% (${s9}% with the ${s9name} add-on)`],
      ['First Payout', `${fu.firstDays || 3} profitable days of at least ${fu.profDayPct == null ? 0.5 : fu.profDayPct}% of the starting balance each`],
      ['Between Payouts', [PY.daysBetween > 0 ? `At least ${PY.daysBetween} days after the last payout request on the account` : '', fu.newDay === false ? '' : 'one new profitable day'].filter(Boolean).join(', and ').replace(/^one/, 'One') || 'Any time'],
      ['Open Positions', 'All positions must be closed when you request a payout'],
      ['While a Payout Is Open', 'From the request until it is paid, denied or cancelled: no new orders or leverage changes, and waiting orders are cancelled'],
      ['Review Time', '1–2 business days'],
      ['Identity Check', 'Before your first payout; a new payout method has a 48-hour hold'],
      ['Monthly Payout Limit', PY.monthCap > 0 ? `${usd(PY.monthCap)} per trader per calendar month (UTC), across all your accounts` : 'No limit'],
      [`Payout Cap, Payouts 1 to ${fu.capFirstN || 3}`, `${pct(fu.capPctFirst)} of the starting balance`],
      ['Payout Cap After That', `${pct(fu.capPctLater)} of the starting balance`],
      ['Best Day Limit', bd > 0 && bd < 1 ? `At most ${Math.round(bd * 100)}% of the profit in the payout window` : 'No best day limit'],
      ['Minimum Payout', usd(fu.payoutMin || 50)],
      ['Payout Methods', 'Rise or USDC'],
      ['Fee Back Add-On', 'Your evaluation fee returned with your first payout']], 'st')
    + '<p>Payouts are performance rewards calculated from simulated results. They are not a share of real trading profits. See the <a href="/funded-trader-agreement">Funded Trader Agreement</a>.</p>');
  return out.join('');
}
module.exports = { body, CSS };
