// The public /rules page for the perps catalog: one table per plan (target, daily loss and max loss for every size), then the
// rules every plan shares, leverage by market and the funded payout rules. Every number comes from the catalog (planRules), so the
// page cannot disagree with the engine. server/index.js uses it when the catalog sells perps plans.
const PO = require('./policy');
const e = PO.esc;
const usd = (v) => '$' + Math.round(Number(v) || 0).toLocaleString('en-US');
const pct = (v) => (Number(v) || 0) + '%';
const CSS = 'h2{font-size:21px;margin:36px 0 4px}h3{color:var(--hd);font-size:16px;margin:24px 0 4px}.tw{overflow-x:auto;border:1px solid var(--ln);border-radius:10px;margin-top:12px}table{border-collapse:collapse;width:100%;font-size:14px;min-width:520px}th,td{padding:10px 14px;border-bottom:1px solid var(--ln2);text-align:right}tbody th,thead th:first-child{text-align:left}tbody th{color:var(--mu);font-weight:500}thead th{color:var(--hd)}tr:last-child th,tr:last-child td{border-bottom:0}tr.g th{color:var(--hd);font-weight:600;padding-top:18px}ul.rl{padding-left:20px;margin:8px 0}ul.rl li{margin:0 0 6px}@media (max-width:700px){main{padding:40px 16px}}';
const table = (head, rows) => `<div class="tw"><table><thead><tr>${head.map((h) => `<th>${e(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr><th>${e(r[0])}</th>${r.slice(1).map((v) => `<td>${e(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
function body(cat) {
  const plans = (cat.plans || []).filter((p) => p.active !== false && (cat.planRules || {})[p.id]);
  const out = [];
  plans.forEach((p) => {
    const sizes = p.sizes.filter((z) => z.active !== false).map((z) => z.size).sort((a, b) => a - b);
    const R = (z) => (cat.planRules[p.id][z] || {}).eval; const ok = sizes.filter((z) => R(z));
    if (!ok.length) return;
    out.push(`<h2>${e(p.name || p.short)}${p.badge ? ` <span class="n">(${e(p.badge)})</span>` : ''}</h2><p>${e(p.desc || '')}</p>`);
    out.push(table([''].concat(ok.map((z) => '$' + z / 1000 + 'K')), [
      ['Profit Target', ...ok.map((z) => `${usd(R(z).target)} (${pct(R(z).targetPct)})`)],
      ['Daily Loss Limit', ...ok.map((z) => `${usd(R(z).dll)} (${pct(R(z).dllPct)})`)],
      ['Maximum Loss Limit', ...ok.map((z) => `${usd(R(z).maxLoss)} (${pct(R(z).maxLossPct)})`)],
      ['Price', ...ok.map((z) => usd((p.sizes.find((y) => y.size === z) || {}).price))]]));
  });
  const first = plans.length ? (cat.planRules[plans[0].id][Object.keys(cat.planRules[plans[0].id])[0]] || {}) : {};
  const ev = first.eval || {}; const fu = first.funded || {}; const lev = ev.lev || {};
  const L = (k) => (lev[k] ? lev[k] + 'x' : 'Off');
  out.push('<h2>Every Evaluation</h2><ul class="rl">'
    + '<li><b>One step.</b> Reach the profit target while flat to pass.</li>'
    + '<li><b>Static max loss.</b> It is measured from your starting balance and does not trail your profit. If your equity falls to the line, the account closes.</li>'
    + '<li><b>Daily loss from the day start equity.</b> The day start equity is the higher of your balance and your equity at 00:00 UTC. The daily line is that figure minus the daily loss limit, and it resets every day at 00:00 UTC.</li>'
    + '<li><b>No time limit, no minimum trading days, no activation fee and no resets.</b> Weekends are trading days.</li>'
    + '<li><b>Funding applies</b> to open perpetual positions and counts toward your equity.</li></ul>');
  out.push('<h2>Leverage and Market Limits</h2><p>The most leverage you can use depends on the market. Prices come from Hyperliquid market data, and every account is simulated on FundedSky Trade.</p>'
    + table(['Market', 'Maximum Leverage'], [['BTC and ETH', L('btc_eth')], ['Top 10 Crypto Markets', L('top10')], ['Other Crypto', L('crypto')], ['Stocks and Indices', L('equity')], ['Metals and Energy', L('metals_energy')], ['Forex', L('fx')]])
    + `<p>Your positions in a market are also capped at ${pct(ev.oiPct)} of that market's open interest.</p>`);
  // the split, the 90% Split add-on's split and the between-payouts rule as the engine reads them (rules.js perpsSet: split90 from the
  // funded set, else 90, never below the plain split; newDay unless false); bestDayPct stored as a fraction (a percent is accepted)
  const PP = require('./rules').PERPS_PAY; const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const sp = num(fu.split) || PP.split; const s9 = Math.max(sp, num(fu.split90) || PP.split90);
  const s9name = ((cat.addons || {}).split90 || {}).name || '90% Split';
  const bd = fu.bestDayPct == null ? PP.bestDayPct / 100 : Number(fu.bestDayPct) > 1 ? Number(fu.bestDayPct) / 100 : Number(fu.bestDayPct);
  out.push('<h2>Funded Account</h2><p>The funded account has the same loss rules as the evaluation. Payouts follow these rules.</p>'
    + table(['Payout Rule', 'Value'], [
      ['Profit Split', `${sp}% (${s9}% with the ${s9name} add-on)`],
      ['First Payout', `${fu.firstDays || 3} profitable days of at least ${fu.profDayPct == null ? 0.5 : fu.profDayPct}% of the starting balance each`],
      ['Between Payouts', fu.newDay === false ? 'No new profitable day needed' : 'One new profitable day'],
      [`Payout Cap, Payouts 1 to ${fu.capFirstN || 3}`, `${pct(fu.capPctFirst)} of the starting balance`],
      ['Payout Cap After That', `${pct(fu.capPctLater)} of the starting balance`],
      ['Best Day Limit', bd > 0 && bd < 1 ? `At most ${Math.round(bd * 100)}% of the profit in the payout window` : 'No best day limit'],
      ['Minimum Payout', usd(fu.payoutMin || 50)],
      ['Payout Methods', 'Rise or USDC'],
      ['Fee Back Add-On', 'Your evaluation fee returned with your first payout']])
    + '<p>Payouts are performance rewards calculated from simulated results. They are not a share of real trading profits. See the <a href="/funded-trader-agreement">Funded Trader Agreement</a>.</p>');
  return out.join('');
}
module.exports = { body, CSS };
