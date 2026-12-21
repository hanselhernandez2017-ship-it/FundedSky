/*LIVE*/

function startInsights(root) {


  const ME = '[Your Name]';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (v, sign) => (!Number.isFinite(v) ? '—' : (v < 0 ? '−' : sign && v > 0 ? '+' : '') + '$' + Math.abs(Math.round(v)).toLocaleString('en-US'));
  const kmoney = (v) => { const a = Math.abs(v); const s = v < 0 ? '−' : ''; return a >= 1e6 ? s + '$' + (a / 1e6).toFixed(2) + 'M' : a >= 1e4 ? s + '$' + (a / 1e3).toFixed(1) + 'K' : money(v); };
  const pct = (v, d = 0) => (Number.isFinite(v) ? (v * 100).toFixed(d) + '%' : '—');
  const K = (n) => '$' + n / 1000 + 'K';

  const F = window.FSG; const BO = F.BO;
  // Every number is worked out from the orders, accounts and payouts inside the chosen range (30 days, 90 days or 12 months)
  const ACC = {}; BO.accounts.forEach((a) => { ACC[a.id] = a; });
  // The window is counted the way Home, Finance and Analytics count it: whole days in Eastern time, today included (30 days = today and the 29 before)
  const inWin = (d, W) => !!d && F.isoET(d) >= F.daysIso(W)[0];
  // Paid payouts of the last 12 months with their account's plan and size, from the server (GET /api/admin/insights/payouts): the Back Office
  // list of accounts is capped to the newest ones, so payouts on older funded accounts could not be matched to a plan from it
  const PAYS = window.__INP && Array.isArray(window.__INP.rows) ? window.__INP.rows.map((x) => Object.assign({ status: 'paid' }, x)) : null;
  const planOfPay = (x) => (x.plan ? x : ACC[x.account]);
  // Paid orders in the window (refunded ones left out): the same total as "Revenue, 30 Days" on Home, Finance and Analytics. The server counts all of them; the lists may be cut.
  const revTotal = (W) => { const C = BO.counts || {}; const k = { 30: 'rev30', 90: 'rev90', 365: 'rev365' }[W]; return k && C[k] != null ? C[k] : F.sum(BO.orders.filter((o) => o.status === 'paid' && inWin(o.paid, W)).map((o) => o.total)); };
  // Real money for one plan and size, from paid orders in the window: the evaluation itself (a cart with several sizes is shared out by item value),
  // its add-ons, resets and activation fees, and how many of its accounts were really paid out. The Price Lab alone uses the model below.
  const realOf = (p, z, W, paidPo) => { const paid = BO.orders.filter((o) => o.status === 'paid' && inWin(o.paid, W)); const isMine = (it) => it.plan === p.id && +it.size === z.size;
    const share = (o) => { const its = o.items || []; const all = F.sum(its.map((it) => (+it.unit || 0) * (it.qty || 1))); const mine = F.sum(its.filter(isMine).map((it) => (+it.unit || z.price) * (it.qty || 1))); return all > 0 ? Math.min(1, mine / all) : its.some(isMine) ? its.filter(isMine).length / its.length : 0; };
    const buys = paid.filter((o) => ['evaluation', 'instant', 'mixed'].includes(o.kind) && (o.items || []).some(isMine));
    const addonOf = (o) => F.sum((o.lines || []).filter((l) => l.kind === 'addon').map((l) => +l.amount || 0)) * (o.subtotal ? o.total / o.subtotal : 1);
    const addon = F.sum(buys.map((o) => addonOf(o) * share(o))); const evalR = F.sum(buys.map((o) => o.total * share(o))) - addon;
    const acctOf = (o) => ACC[o.account] || ACC[(o.accounts || [])[0]]; const sameSize = (a) => !!a && a.plan === p.id && a.size === z.size;
    const reset = F.sum(paid.filter((o) => o.kind === 'reset' && ((o.items || []).some(isMine) || sameSize(acctOf(o)))).map((o) => o.total));
    const act = F.sum(paid.filter((o) => o.kind === 'activation' && sameSize(acctOf(o))).map((o) => o.total));
    const paidAcc = new Set(paidPo.filter((x) => sameSize(planOfPay(x))).map((x) => x.account)).size;
    return { evalR, addon, reset, act, paidAcc }; };
  const buildPlans = (W) => { const inW = (d) => inWin(d, W); const paidPo = (PAYS || BO.payouts).filter((x) => x.status === 'paid' && inW(x.paid)); const all = BO.orders.filter((o) => (o.status === 'paid' || o.status === 'refunded') && ['evaluation', 'instant', 'mixed'].includes(o.kind) && inW(o.paid || o.created));
    return BO.catalog.plans.map((p) => ({ id: p.id, kind: p.kind, name: p.short, billing: p.billing === 'monthly' ? 'Monthly' : 'One-Time', badge: p.badge || '', sizes: p.sizes.map((z) => {
      const os = all.filter((o) => (o.items || []).some((it) => it.plan === p.id && +it.size === z.size)); const sold = F.sum(os.map((o) => F.sum((o.items || []).filter((it) => it.plan === p.id && +it.size === z.size).map((it) => it.qty || 1))));
      const list = sold * z.price;
      // Each order's total is shared out by item value, so a cart with several sizes is not counted twice, and add-ons are kept apart
      const mine = (o) => F.sum((o.items || []).filter((it) => it.plan === p.id && +it.size === z.size).map((it) => (+it.unit || z.price) * (it.qty || 1)));
      const planV = (o) => F.sum((o.items || []).map((it) => (+it.unit || 0) * (it.qty || 1))) || 1;
      const scale = (o) => (o.subtotal ? o.total / o.subtotal : 1);
      const addV = (o) => F.sum((o.lines || []).filter((l) => l.kind === 'addon').map((l) => l.amount));
      const net = F.sum(os.map((o) => mine(o) * scale(o))); const acc = BO.accounts.filter((a) => a.plan === p.id && a.size === z.size && inW(a.created) && !a.parent);
      const passed = acc.filter((a) => a.passed || a.phase === 'passed'); const fundedA = BO.accounts.filter((a) => a.kind === 'funded' && a.size === z.size && passed.some((x) => x.id === a.parent || x.user === a.user)); const funded = p.kind === 'funded' ? acc : fundedA; const paidF = funded.filter((a) => a.payouts > 0);
      const resets = BO.orders.filter((o) => o.kind === 'reset' && o.status === 'paid' && acc.some((a) => a.id === o.account || (o.accounts || []).includes(a.id)));
      const addonRev = F.sum(os.map((o) => addV(o) * scale(o) * mine(o) / planV(o)));
      const payReal = F.sum(paidPo.filter((x) => { const a = planOfPay(x); return a && a.plan === p.id && +a.size === z.size; }).map((x) => x.amount));
      return { size: z.size, sold, payReal, real: realOf(p, z, W, paidPo), passedN: passed.length, fundedN: funded.length, price: z.price, disc: list ? Math.max(0, 1 - net / list) : 0, refund: os.length ? os.filter((o) => o.status === 'refunded').length / os.length : 0, cb: os.length ? (BO.disputes || []).filter((d) => os.some((o) => o.code === d.order)).length / os.length : 0,
        pass: p.kind === 'funded' ? 1 : acc.length ? passed.length / acc.length : 0, funded: p.kind === 'funded' ? 1 : passed.length ? Math.min(1, fundedA.length / passed.length) : 0, paid: funded.length ? paidF.length / funded.length : 0, avgPay: paidF.length ? F.sum(paidF.map((a) => a.paid)) / paidF.length : 0,
        resets: sold ? resets.length / sold : 0, resetP: resets.length ? F.sum(resets.map((o) => o.total)) / resets.length : Math.round(z.price * (BO.catalog.resetPct || 50) / 100), addon: sold ? addonRev / sold : 0, act: z.activation || 0 }; }) })); };
  let PLANS = buildPlans(90);
  const COST = Object.assign({ proc: 4.2, procFix: 0.3, platEval: 0, platFunded: 0, data: 0, kyc: 1.9, affShare: 0, affRate: 10, cbFee: 15 }, F.st('risk.costs', {}));
  setInterval(() => { const cur = JSON.stringify(COST); if (cur !== COST._last) { if (COST._last) F.put('risk.costs', JSON.parse(cur)).catch((e) => { F.notice('Cost assumptions not saved: ' + e.message + ' Your change will be undone when the page reloads.', ['Reload', () => location.reload()]); }); Object.defineProperty(COST, '_last', { value: cur, writable: true, enumerable: false }); } }, 1000);
  const COST_LABELS = { proc: ['Card Processing (%)', 'Of every payment'], procFix: ['Card Processing per Payment ($)', 'Fixed part of each charge'], platEval: ['Platform Fee per Evaluation ($)', 'Simulator seat for the evaluation'], platFunded: ['Platform Fee per Funded Account ($)', 'Per funded account, for its lifetime'], data: ['Market Data per Account ($)', 'Exchange data passed through'], kyc: ['Identity Check per Trader ($)', 'Charged per check'], affShare: ['Sales Through Affiliates (%)', 'Share of evaluation revenue'], affRate: ['Affiliate Commission (%)', 'Paid on the amount after discounts'], cbFee: ['Chargeback Fee ($)', 'Charged by the processor per dispute'] };

  // Price Lab: put a draft price into the Checkout Catalog's draft, where it needs approval before it goes live
  function labToCatalog(p, z, L) { const d = F.st('catalog.draft', null); const base = BO.catalog.version || 1; const price = +L.price || z.price;
    if (d && d.base === base && d.s && d.s.plans) { const dp = d.s.plans.find((x) => x.id === p.id); const dz = dp && dp.sizes.find((y) => y.size === z.size); if (dz) dz.price = price; d.s.changes = [{ id: 'c' + Date.now().toString(36), area: 'Prices', text: `${p.name} ${K(z.size)} price from the Price Lab`, who: ME, when: F.md(new Date()), before: '$' + z.price, after: '$' + price, approve: true, approved: false }].concat(d.s.changes || []); F.api('/store/catalog.draft', { value: d, prevRev: d.rev }, 'PUT').then(() => toast(`Draft price $${price} for ${p.name} ${K(z.size)} is in the Checkout Catalog. It needs approval there.`)).catch((x) => toast(x.message)); }
    else F.put('catalog.labPrice', { plan: p.id, size: z.size, price, by: ME, at: new Date().toISOString() }).then(() => toast(`Saved $${price} for ${p.name} ${K(z.size)}. Open the Checkout Catalog to add it to the draft.`)).catch((x) => toast(x.message)); }
  // ---------- economics ----------
  function econ(p, z, over) {
    const c = Object.assign({}, z, over || {});
    const sold = c.sold; const net = c.price * (1 - c.disc); const months = c.months || 1;
    // Without changes (over) every figure is what really happened in the window; the Price Lab passes changes and gets the model
    const R0 = !over && z.real;
    const evalRev = R0 ? R0.evalR : sold * net * months; const resetRev = R0 ? R0.reset : sold * c.resets * c.resetP; const addonRev = R0 ? R0.addon : sold * c.addon;
    const passed = R0 ? z.passedN : sold * c.pass; const funded = R0 ? z.fundedN : passed * c.funded; const paidN = R0 ? R0.paidAcc : funded * c.paid; const actRev = R0 ? R0.act : funded * (c.act || 0);
    const gross = evalRev + resetRev + addonRev + actRev;
    const refunds = R0 ? 0 : evalRev * c.refund; const cbs = evalRev * c.cb; const cbFees = sold * c.cb * COST.cbFee;
    const payments = sold * (months + c.resets) + funded;
    const proc = gross * COST.proc / 100 + payments * COST.procFix;
    const platform = sold * (1 + c.resets) * COST.platEval + funded * COST.platFunded; const data = sold * COST.data; const kyc = passed * COST.kyc;
    const aff = evalRev * COST.affShare / 100 * COST.affRate / 100;
    // Payouts are what was really paid in the range on this plan and size; the Price Lab scales them by its changes
    const paidN0 = z.sold * z.pass * z.funded * z.paid; const ratio = !over ? 1 : paidN0 > 0 ? paidN / paidN0 : (z.sold ? sold / z.sold : 1);
    const payouts = (z.payReal || 0) * ratio * (over && over.split ? over.split / 90 : 1);
    const revenue = gross - refunds - cbs;
    const costs = cbFees + proc + platform + data + kyc + aff;
    const profit = revenue - costs - payouts;
    return { sold, passed, funded, paidN, evalRev, resetRev, addonRev, actRev, gross, refunds, cbs, cbFees, proc, platform, data, kyc, aff, payouts, revenue, costs, profit, margin: revenue ? profit / revenue : 0, payRatio: revenue ? payouts / revenue : 0, perSold: sold ? profit / sold : 0 };
  }
  const sum = (arr) => arr.reduce((t, e) => { Object.keys(e).forEach((k) => { t[k] = (t[k] || 0) + e[k]; }); return t; }, {});
  const planTotal = (p) => { const t = sum(p.sizes.map((z) => econ(p, z))); t.margin = t.revenue ? t.profit / t.revenue : 0; t.payRatio = t.revenue ? t.payouts / t.revenue : 0; t.perSold = t.sold ? t.profit / t.sold : 0; return t; };
  const allTotal = () => { const t = sum(PLANS.map(planTotal)); t.margin = t.revenue ? t.profit / t.revenue : 0; t.payRatio = t.revenue ? t.payouts / t.revenue : 0; return t; };
  const health = (m, sold) => sold === 0 ? ['No Sales', 'plain'] : m >= 0.3 ? ['Profitable', 'live'] : m >= 0.1 ? ['Thin Margin', 'draft'] : m >= 0 ? ['Break-Even', 'draft'] : ['Losing Money', 'err'];
  const mcol = (m) => m >= 0.3 ? 'rgba(95,211,155,.22)' : m >= 0 ? 'rgba(242,196,109,.2)' : 'rgba(242,119,127,.24)';
  const cells = () => PLANS.flatMap((p) => p.sizes.map((z) => ({ p, z, e: econ(p, z) })));

  const TOP = PLANS.flatMap((p) => p.sizes.map((z) => [p.id, z.size, z.sold])).sort((x, y) => y[2] - x[2])[0] || [PLANS[0].id, PLANS[0].sizes[0].size];
  const S = { view: 'overview', range: 90, plan: TOP[0], size: TOP[1], toast: '', lab: null, drawer: null };
  const curPlan = () => PLANS.find((p) => p.id === S.plan); const curSize = () => curPlan().sizes.find((z) => z.size === S.size) || curPlan().sizes[0];

  // ---------- nav ----------
  const NAV = [['h', 'Insights'], ['overview', 'Overview'], ['matrix', 'Plans and Sizes'], ['detail', 'Plan Detail'], ['cohorts', 'Cohorts'], ['addons', 'Add-Ons and Resets'], ['promos', 'Discounts and Affiliates'], ['h', 'Model'], ['costs', 'Cost Assumptions'], ['lab', 'Price Lab']];
  const navHtml = () => NAV.map((n) => n[0] === 'h' ? `<h6>${n[1]}</h6>` : `<button class="ni ${S.view === n[0] ? 'on' : ''}" data-act="go" data-v="${n[0]}">${n[1]}${n[0] === 'matrix' ? `<i class="${cells().some((c) => c.e.margin < 0) ? 'bad' : ''}">${cells().filter((c) => c.e.sold > 0 && c.e.margin < 0.1).length || ''}</i>` : ''}</button>`).join('');
  const mnavHtml = () => { let o = '', open = false; NAV.forEach((n) => { if (n[0] === 'h') { if (open) o += '</optgroup>'; o += `<optgroup label="${n[1]}">`; open = true; } else o += `<option value="${n[0]}" ${S.view === n[0] ? 'selected' : ''}>${n[1]}</option>`; }); return o + '</optgroup>'; };
  const rangeName = () => (S.range === 365 ? 'last 12 months' : 'last ' + S.range + ' days');
  const rangeSeg = () => `<div class="seg">${[[30, '30 Days'], [90, '90 Days'], [365, '12 Months']].map(([d, l]) => `<button class="${S.range === d ? 'on' : ''}" data-act="range" data-k="${d}">${l}</button>`).join('')}</div>`;

  // ---------- overview ----------
  function findings() {
    const cs = cells().filter((c) => c.z.sold > 0).sort((a, b) => a.e.margin - b.e.margin); const out = []; if (!cs.length) return [['plain', 'No sales in this period yet', 'Findings appear once evaluations sell.', null]];
    cs.filter((c) => c.e.margin < 0.1).forEach((c) => out.push(['bad', `${c.p.name} ${K(c.z.size)} ${c.e.margin < 0 ? 'loses' : 'barely makes'} ${money(Math.abs(c.e.perSold))} per evaluation sold`, `Payouts take ${pct(c.e.payRatio)} of its revenue. ${c.p.billing === 'Monthly' ? 'Traders pay for fewer months than the funded payouts cost.' : 'The price is low for the payouts this size produces.'}`, c]));
    const best = cs[cs.length - 1]; out.push(['good', `${best.p.name} ${K(best.z.size)} is the most profitable size`, `${pct(best.e.margin)} margin, ${money(best.e.perSold)} profit per evaluation sold.`, best]);
    const resetShare = allTotal().revenue ? cells().reduce((s, c) => s + c.e.resetRev, 0) / allTotal().revenue : 0; if (resetShare > 0) out.push(['info', `Resets bring in ${pct(resetShare)} of revenue`, 'They cost almost nothing to provide. Keeping the Reset After Breach discount moderate protects this.', null]);
    return out;
  }
  function vOverview() {
    const T = allTotal(); const ps = PLANS.map((p) => ({ p, t: planTotal(p) })); const mx = Math.max(1, ...ps.map((x) => x.t.revenue));
    return `<div class="ph"><div><h1>Plan Profitability</h1><p>Which plans and sizes make money once payouts, fees, refunds, chargebacks and discounts are counted. Worked out from the orders, accounts and payouts of the ${rangeName()}. Payouts are what was really paid to traders in that time.</p></div><div class="act">${rangeSeg()}</div></div>
      <div class="tiles t6"><div class="tile"><span>Revenue</span><b>${kmoney(revTotal(S.range))}</b><small>Paid orders, ${(S.range === 365 ? 'last 12 months' : 'last ' + S.range + ' days')}, refunded ones left out${Math.abs(revTotal(S.range) - T.revenue) >= 1 ? ` · ${kmoney(T.revenue)} of it from the plans below` : ''}</small></div><div class="tile"><span>Payouts to Traders</span><b>${kmoney(T.payouts)}</b><small>Paid in this period · ${pct(T.payRatio)} of revenue</small></div><div class="tile"><span>Costs</span><b>${kmoney(T.costs)}</b><small>Fees, platforms, data, checks</small></div><div class="tile"><span>Profit</span><b class="${T.profit < 0 ? 'dn' : T.profit > 0 ? 'up' : ''}">${kmoney(T.profit)}</b><small>${pct(T.margin)} margin</small></div><div class="tile"><span>Evaluations Sold</span><b>${Math.round(T.sold).toLocaleString('en-US')}</b><small>${T.sold ? money(T.profit / T.sold) + ' profit each' : 'No sales yet'}</small></div><div class="tile"><span>Reached a Payout</span><b>${pct(T.paidN / T.sold, 1)}</b><small>Of evaluations sold</small></div></div>
      <div class="two wl"><div class="card m0"><div class="ch"><h3>By Plan</h3><span class="lab"><i class="lgd lr"></i>Revenue <i class="lgd lp"></i>Payouts <i class="lgd lc"></i>Costs</span></div><div class="cb fg">${ps.map(({ p, t }) => `<button class="pbar" data-act="piOpenPlan" data-id="${p.id}"><div class="pbh"><b>${esc(p.name)}</b><span class="hint">${p.billing}</span><span class="b ${health(t.margin, t.sold)[1]}">${health(t.margin, t.sold)[0]}</span><b class="${t.profit < 0 ? 'dn' : t.profit > 0 ? 'up' : ''}">${kmoney(t.profit)}</b></div><div class="stk" title="Revenue ${kmoney(t.revenue)}"><i class="r" style="width:${t.revenue / mx * 100}%"></i></div><div class="stk"><i class="p" style="width:${t.payouts / mx * 100}%"></i><i class="c" style="width:${t.costs / mx * 100}%"></i></div><div class="pbf"><span>Revenue ${kmoney(t.revenue)}</span><span>Payouts ${kmoney(t.payouts)} · Costs ${kmoney(t.costs)}</span><span>${pct(t.margin)} margin</span></div></button>`).join('')}</div></div>
      <div class="card m0"><div class="ch"><h3>What Stands Out</h3></div><div class="cb fd">${findings().map(([k, h, d, c]) => `<div class="fnd ${k}"><i></i><div><b>${esc(h)}</b><p>${esc(d)}</p>${c ? `<div class="edact"><button class="lnk" data-act="piOpenCell" data-id="${c.p.id}" data-k="${c.z.size}">See the Numbers</button>${c.e.margin < 0.1 ? `<button class="lnk" data-act="piToLab" data-id="${c.p.id}" data-k="${c.z.size}">Try a Fix in the Price Lab</button>` : ''}</div>` : ''}</div></div>`).join('')}</div></div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Every Plan and Size</h3><span class="lab">Sorted by profit per evaluation sold</span></div><div class="tsc">${cellTable(cells().sort((a, b) => b.e.perSold - a.e.perSold))}</div></div>`;
  }
  function cellTable(list) {
    return `<table class="t"><thead><tr><th>Plan</th><th>Size</th><th class="num">Sold</th><th class="num">Revenue</th><th class="num">Payouts</th><th class="num">Costs</th><th class="num">Profit</th><th class="num">Margin</th><th class="num">Profit per Sale</th><th class="num">Payouts / Revenue</th><th>Health</th></tr></thead><tbody>${list.map(({ p, z, e }) => `<tr class="lk" data-act="piOpenCell" data-id="${p.id}" data-k="${z.size}"><td class="nw"><b>${esc(p.name)}</b></td><td class="nw">${K(z.size)}</td><td class="num">${Math.round(e.sold)}</td><td class="num">${kmoney(e.revenue)}</td><td class="num">${kmoney(e.payouts)}</td><td class="num">${kmoney(e.costs)}</td><td class="num nw ${e.profit < 0 ? 'dn' : e.profit > 0 ? 'up' : ''}"><b>${kmoney(e.profit)}</b></td><td class="num">${e.sold ? pct(e.margin) : '—'}</td><td class="num nw ${e.perSold < 0 ? 'dn' : ''}">${e.sold ? money(e.perSold) : '—'}</td><td class="num ${e.payRatio > 0.6 ? 'warnt' : ''}">${e.sold ? pct(e.payRatio) : '—'}</td><td><span class="b ${health(e.margin, e.sold)[1]}">${health(e.margin, e.sold)[0]}</span></td></tr>`).join('')}</tbody></table>`;
  }
  // ---------- matrix ----------
  function vMatrix() {
    const sizes = [...new Set(PLANS.flatMap((p) => p.sizes.map((z) => z.size)))].sort((a, b) => a - b); const metric = S.metric || 'margin';
    const val = (e) => !e.sold ? '—' : metric === 'margin' ? pct(e.margin) : metric === 'per' ? money(e.perSold) : metric === 'pay' ? pct(e.payRatio) : pct(e.paidN / e.sold, 1);
    return `<div class="ph"><div><h1>Plans and Sizes</h1><p>Every size of every plan side by side. Green makes money, amber is thin, red loses money. Click a cell for the full breakdown.</p></div><div class="act">${rangeSeg()}</div></div>
      <div class="card"><div class="ch"><h3>Heat Map</h3><div class="r"><div class="seg">${[['margin', 'Margin'], ['per', 'Profit per Sale'], ['pay', 'Payouts / Revenue'], ['reach', 'Reached a Payout']].map(([k, l]) => `<button class="${metric === k ? 'on' : ''}" data-act="piMetric" data-k="${k}">${l}</button>`).join('')}</div></div></div>
      <div class="cb tsc"><table class="hmap"><thead><tr><th></th>${sizes.map((s) => `<th>${K(s)}</th>`).join('')}<th>Whole Plan</th></tr></thead><tbody>${PLANS.map((p) => { const t = planTotal(p); return `<tr><th><b>${esc(p.name)}</b><span class="hint">${p.billing}</span></th>${sizes.map((s) => { const z = p.sizes.find((x) => x.size === s); if (!z) return '<td><div class="hc na">Not Sold</div></td>'; const e = econ(p, z); return `<td><button class="hc" style="background:${e.sold ? mcol(e.margin) : 'transparent'}" data-act="piOpenCell" data-id="${p.id}" data-k="${s}"><b>${val(e)}</b><span>${kmoney(e.profit)} profit · ${Math.round(e.sold)} sold</span></button></td>`; }).join('')}<td><div class="hc tot" style="background:${t.sold ? mcol(t.margin) : 'transparent'}"><b>${metric === 'margin' ? pct(t.margin) : metric === 'per' ? money(t.perSold) : metric === 'pay' ? pct(t.payRatio) : pct(t.paidN / t.sold, 1)}</b><span>${kmoney(t.profit)} profit</span></div></td></tr>`; }).join('')}</tbody></table></div></div>
      <div class="lgnd"><span><i style="background:rgba(95,211,155,.5)"></i>30% Margin or More</span><span><i style="background:rgba(242,196,109,.5)"></i>0% to 30%</span><span><i style="background:rgba(242,119,127,.55)"></i>Losing Money</span></div>`;
  }
  // ---------- detail ----------
  function vDetail() {
    const p = curPlan(), z = curSize(), e = econ(p, z);
    const fun = [['Evaluations Sold', e.sold], ['Passed', e.passed], ['Funded', e.funded], ['Reached a Payout', e.paidN]]; const f0 = fun[0][1];
    const water = [['Evaluation Revenue', e.evalRev, 'in'], ['Resets', e.resetRev, 'in'], ['Add-Ons', e.addonRev, 'in'], ['Activation Fees', e.actRev, 'in'], ['Refunds', -e.refunds, 'out'], ['Chargebacks', -(e.cbs + e.cbFees), 'out'], ['Card Processing', -e.proc, 'out'], ['Platform Fees', -e.platform, 'out'], ['Market Data', -e.data, 'out'], ['Identity Checks', -e.kyc, 'out'], ['Affiliate Commission', -e.aff, 'out'], ['Payouts to Traders', -e.payouts, 'out']].filter((x) => Math.round(x[1]) !== 0);
    const wmx = Math.max(...water.map((x) => Math.abs(x[1]))); const per = (v) => (e.sold > 0 ? money(v / e.sold) : '—');
    const tr = Array.from({ length: 6 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 5 + i); const ym = d.toISOString().slice(0, 7); const os = BO.orders.filter((o) => o.status === 'paid' && String(o.paid).startsWith(ym) && (o.items || []).some((it) => it.plan === p.id && +it.size === z.size)); const ac = BO.accounts.filter((a) => a.size === z.size && (a.plan === p.id || a.kind === 'funded')); const po = BO.payouts.filter((x) => x.status === 'paid' && String(x.paid).startsWith(ym) && ac.some((a) => a.id === x.account)); return [d.toLocaleDateString('en-US', { month: 'short' }), F.sum(os.map((o) => o.total)), F.sum(po.map((x) => x.amount))]; }); const tmx = Math.max(1, ...tr.flatMap((x) => [x[1], x[2]]));
    return `<div class="ph"><div><h1>${esc(p.name)} ${K(z.size)}</h1><p>${p.billing}${p.billing === 'Monthly' ? `, ${z.months} months paid on average` : ''} · list price ${money(z.price)} · average discount ${pct(z.disc)} · rule set from the Checkout Catalog.</p></div><div class="act"><select data-bind="pi.plan" aria-label="Plan">${PLANS.map((x) => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select><div class="seg">${p.sizes.map((x) => `<button class="${x.size === z.size ? 'on' : ''}" data-act="piSize" data-k="${x.size}">${K(x.size)}</button>`).join('')}</div></div></div>
      ${e.sold ? '' : `<div class="fnd"><i></i><div><b>No sales of this size in the ${(S.range === 365 ? 'last 12 months' : 'last ' + S.range + ' days')}</b><p>There is nothing to work out yet, so the figures below show — instead of percentages. Pick a size that sold, or a longer range.</p></div></div>`}
      <div class="tiles t6"><div class="tile"><span>Profit</span><b class="${e.profit < 0 ? 'dn' : e.profit > 0 ? 'up' : ''}">${kmoney(e.profit)}</b><small><span class="b ${health(e.margin, e.sold)[1]} plain">${health(e.margin, e.sold)[0]}</span></small></div><div class="tile"><span>Margin</span><b>${e.sold ? pct(e.margin) : '—'}</b><small>Profit / revenue</small></div><div class="tile"><span>Profit per Sale</span><b class="${e.perSold < 0 ? 'dn' : ''}">${e.sold ? money(e.perSold) : '—'}</b><small>Each evaluation sold</small></div><div class="tile"><span>Payouts / Revenue</span><b class="${e.payRatio > 0.6 ? 'warnt' : ''}">${e.sold ? pct(e.payRatio) : '—'}</b><small>Target under 55%</small></div><div class="tile"><span>Average Payout</span><b>${z.avgPay ? money(z.avgPay) : '—'}</b><small>Per trader who got paid</small></div><div class="tile"><span>Break-Even Price</span><b>${breakEven(p, z) == null ? '—' : money(breakEven(p, z))}</b><small>${breakEven(p, z) == null ? 'No sales yet' : 'List price ' + money(z.price)}</small></div></div>
      <div class="two"><div class="card m0"><div class="ch"><h3>From Sale to Payout</h3><span class="lab">${S.range === 365 ? '12 Months' : S.range + ' Days'}</span></div><div class="cb fg">${fun.map(([l, v], i) => `<div><div class="rowl"><span>${l}</span><b>${Math.round(v).toLocaleString('en-US')}${i ? ` <em>${f0 > 0 ? pct(v / f0, 1) : '—'}</em>` : ''}</b></div><div class="split"><i style="width:${f0 > 0 ? Math.min(100, Math.max(1.5, v / f0 * 100)) : 0}%"></i></div></div>`).join('')}<p class="hint" style="margin:4px 0 0">Pass rate ${pct(z.pass, 1)} · ${pct(z.funded)} of passed traders get funded · ${pct(z.paid)} of funded traders reach a payout.</p></div></div>
      <div class="card m0"><div class="ch"><h3>Revenue and Spend by Month</h3><span class="lab"><i class="lgd lr"></i>Revenue <i class="lgd lp"></i>Payouts and Costs</span></div><div class="cb"><div class="wbars">${tr.map(([m, a, b]) => `<div class="wb"><div class="wbb"><i style="height:${a / tmx * 100}%"></i><i class="p" style="height:${b / tmx * 100}%"></i></div><span>${m}</span><small class="${b > a ? 'dn' : ''}">${b > a ? '−' : '+'}${kmoney(Math.abs(a - b)).replace('−', '')}</small></div>`).join('')}</div></div></div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Where Each Dollar Goes</h3><span class="lab">Totals and per evaluation sold</span></div><div class="cb"><div class="wf">${water.map(([l, v, k]) => `<div class="wfr"><span>${l}</span><div class="wfb"><i class="${k}" style="width:${Math.abs(v) / wmx * 100}%"></i></div><b class="${v < 0 ? 'dn' : ''}">${money(v, 1)}</b><em>${per(v)}</em></div>`).join('')}<div class="wfr tot"><span>Profit</span><div class="wfb"></div><b class="${e.profit < 0 ? 'dn' : e.profit > 0 ? 'up' : ''}">${money(e.profit, 1)}</b><em>${per(e.profit)}</em></div></div></div></div>
      <div class="edact"><button class="pill" data-act="piToLab" data-id="${p.id}" data-k="${z.size}">Try Changes in the Price Lab</button></div>`;
  }
  function breakEven(p, z) { if (!(z.sold > 0)) return null; let lo = 0, hi = 2000; for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (econ(p, z, { price: m }).profit > 0) hi = m; else lo = m; } return Math.ceil(hi); }
  // ---------- cohorts ----------
  function vCohorts() {
    const firstBuy = {}; BO.orders.filter((o) => o.status === 'paid').forEach((o) => { if (!firstBuy[o.user] || o.paid < firstBuy[o.user]) firstBuy[o.user] = o.paid; });
    const rows = Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 6 + i); const ym = d.toISOString().slice(0, 7); const us = Object.keys(firstBuy).filter((u) => String(firstBuy[u]).startsWith(ym)).map(Number); const rev = F.sum(BO.orders.filter((o) => o.status === 'paid' && us.includes(o.user)).map((o) => o.total)); const ages = 7 - i;
      return [d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }), Array.from({ length: ages }, (_, m) => { const end = new Date(d); end.setMonth(end.getMonth() + m + 1); return rev ? Math.round(F.sum(BO.payouts.filter((x) => x.status === 'paid' && us.includes(x.user) && new Date(x.paid) < end).map((x) => x.amount)) / rev * 100) : 0; }), us.length]; });
    const col = (v) => v >= 60 ? 'rgba(242,119,127,.35)' : v >= 45 ? 'rgba(242,196,109,.28)' : v >= 25 ? 'rgba(124,196,255,.22)' : 'rgba(124,196,255,.08)';
    return `<div class="ph"><div><h1>Cohorts</h1><p>Traders grouped by the month they first bought. Each cell is payouts so far as a share of what that group paid, including resets and renewals.</p></div></div>
      <div class="card"><div class="ch"><h3>Payouts as a Share of Revenue, Over Time</h3><span class="lab">All Plans</span></div><div class="cb tsc"><table class="hmap co"><thead><tr><th class="lft">First Bought</th><th>Traders</th>${[0, 1, 2, 3, 4, 5, 6].map((m) => `<th>Month ${m + 1}</th>`).join('')}</tr></thead><tbody>${rows.map(([m, v], i) => `<tr><th><b>${m}</b></th><td class="hint">${rows[i][2]}</td>${[0, 1, 2, 3, 4, 5, 6].map((j) => `<td>${v[j] != null ? `<div class="hc sm" style="background:${col(v[j])}"><b>${v[j]}%</b></div>` : '<div class="hc sm na"></div>'}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
      <div class="two"><div class="card m0"><div class="ch"><h3>How to Read It</h3></div><div class="cb"><p class="lead">Payouts arrive weeks after a sale: traders need time to pass, get funded and trade. A group usually settles around <b>50 to 55%</b> by month six. If a newer group climbs faster than older ones did at the same age, the rules or prices for what they bought are too easy.</p></div></div>
      <div class="card m0"><div class="ch"><h3>Watch</h3></div><div class="cb">${(() => { const hot = rows.filter((x) => x[1].length >= 2).map((x) => [x[0], x[1][x[1].length - 1], x[1].length]).sort((a2, b2) => b2[1] - a2[1])[0]; return hot && hot[1] > 0 ? `<div class="fnd ${hot[1] > 55 ? 'bad' : ''}"><i></i><div><b>${hot[0]} is the highest so far</b><p>${hot[1]}% of what that group paid has gone back out as payouts by month ${hot[2]}.</p></div></div>` : '<p class="hint" style="margin:0">Nothing stands out yet. Groups need a few months of history.</p>'; })()}</div></div></div>`;
  }
  // ---------- add-ons ----------
  function vAddons() {
    const evO = BO.orders.filter((o) => o.status === 'paid' && F.within(o.paid, S.range) && (o.items || []).length && o.kind !== 'reset' && o.kind !== 'activation');
    const accOf = (o) => BO.accounts.filter((a) => (o.accounts || []).includes(a.id)); const paidPer = (os) => { const ac = [].concat(...os.map(accOf)); return ac.length ? F.sum(ac.map((a) => a.paid)) / ac.length : 0; };
    const A = Object.entries(BO.catalog.addons || {}).map(([key, ad]) => { const w = evO.filter((o) => (o.items || []).some((it) => (it.addons || []).includes(key))); const wo = evO.filter((o) => !w.includes(o)); const lines = [].concat(...w.map((o) => (o.lines || []).filter((l) => l.kind === 'addon' && (l.label || '').toLowerCase().includes((ad.name || '').toLowerCase().split(' ')[0])))); const rev = F.sum(lines.map((l) => l.amount)); const avg = lines.length ? rev / lines.length : 0; const extra = Math.max(0, paidPer(w) - paidPer(wo));
      return [ad.name, evO.length ? w.length / evO.length : 0, avg, rev, w.length ? avg - extra - avg * COST.proc / 100 : 0, ad.desc || ''] });
    const addonRev = F.sum(A.map((a) => a[3])); const attach = evO.length ? evO.filter((o) => (o.items || []).some((it) => (it.addons || []).length)).length / evO.length : 0; const resetsPer = (() => { const sold = F.sum(cells().map((c) => c.z.sold)); return sold ? F.sum(cells().map((c) => c.z.resets * c.z.sold)) / sold : 0; })();
    const PPLAN = (id) => Object.values(((BO.catalog || {}).planRules || {})[id] || {}).some((o) => o && ((o.eval && o.eval.mode === 'perps') || (o.funded && o.funded.mode === 'perps')));
    const resetRev = cells().reduce((s, c) => s + c.e.resetRev, 0);
    return `<div class="ph"><div><h1>Add-Ons and Resets</h1><p>What each extra brings in, and what it costs later in payouts. An add-on that sells well can still lose money.</p></div><div class="act">${rangeSeg()}</div></div>
      <div class="tiles"><div class="tile"><span>Reset Revenue</span><b>${kmoney(resetRev)}</b><small>${allTotal().revenue ? pct(resetRev / allTotal().revenue) : '0%'} of all revenue</small></div><div class="tile"><span>Resets per Evaluation</span><b>${resetsPer.toFixed(2)}</b><small>Average across plans</small></div><div class="tile"><span>Add-On Revenue</span><b>${kmoney(addonRev)}</b><small>All add-ons, ${rangeName()}</small></div><div class="tile"><span>Add-On Attach Rate</span><b>${pct(attach)}</b><small>Orders with at least one</small></div></div>
      <div class="card"><div class="ch"><h3>Add-Ons</h3><span class="lab">Revenue minus the extra payouts and fees they cause</span></div><div class="tsc"><table class="t"><thead><tr><th>Add-On</th><th class="num">Bought With</th><th class="num">Average Price</th><th class="num">Revenue</th><th class="num">Extra Payouts per Sale</th><th class="num">Net per Sale</th><th>Verdict</th><th>Why</th></tr></thead><tbody>${A.map(([n, att, avg, rev, netPer, why]) => { const extra = avg - netPer - avg * 0.06; return `<tr><td class="nw"><b>${n}</b></td><td class="num">${pct(att)}</td><td class="num">${money(avg)}</td><td class="num">${kmoney(rev)}</td><td class="num">${money(extra)}</td><td class="num nw ${netPer < 0 ? 'dn' : 'up'}"><b>${money(netPer, 1)}</b></td><td><span class="b ${netPer < 0 ? 'err' : 'live'}">${netPer < 0 ? 'Costs Money' : 'Pays Off'}</span></td><td class="hint why">${why}</td></tr>`; }).join('')}</tbody></table></div></div>
      <div class="card"><div class="ch"><h3>Resets by Plan and Size</h3><span class="lab">Futures plans only</span></div><div class="tsc"><table class="t"><thead><tr><th>Plan</th><th>Size</th><th class="num">Reset Price</th><th class="num">Resets per Evaluation</th><th class="num">Reset Revenue</th><th class="num">Share of Size Revenue</th></tr></thead><tbody>${(() => { const rr = cells().filter(({ p, e }) => !PPLAN(p.id) || e.resetRev > 0); return rr.length ? '' : '<tr><td colspan="6"><div class="empty">Perps plans have no resets. A breached evaluation is closed and a new one is bought.</div></td></tr>'; })()}${cells().filter(({ p, e }) => !PPLAN(p.id) || e.resetRev > 0).map(({ p, z, e }) => `<tr><td class="nw"><b>${esc(p.name)}</b></td><td>${K(z.size)}</td><td class="num">${money(z.resetP)}</td><td class="num">${z.resets.toFixed(2)}</td><td class="num">${kmoney(e.resetRev)}</td><td class="num">${pct(e.resetRev / e.revenue)}</td></tr>`).join('')}</tbody></table></div></div>
      <p class="hint">Add-on effects compare what traders who bought each add-on were paid with what everyone else was paid, ${rangeName()}.</p>`;
  }
  // ---------- promotions ----------
  function vPromos() {
    const k = 1; const W = S.range; const inW = (d) => F.within(d, W); const firstBuy = {}; BO.orders.filter((o) => o.status === 'paid').forEach((o) => { if (!firstBuy[o.user] || o.paid < firstBuy[o.user]) firstBuy[o.user] = o.paid; });
    const P = (BO.catalog.promos || []).map((pr) => { const os = BO.orders.filter((o) => o.status === 'paid' && inW(o.paid) && String(o.promo || '').toUpperCase() === pr.code.toUpperCase()); const now = new Date().toISOString().slice(0, 10); const st = !pr.active ? 'Ended' : pr.starts && pr.starts > now ? 'Scheduled' : pr.ends && pr.ends < now ? 'Ended' : 'Live'; return [pr.name, pr.code, st, os.length, F.sum(os.map((o) => o.discount || 0)), F.sum(os.map((o) => o.total)), os.length ? os.filter((o) => firstBuy[o.user] === o.paid).length / os.length : 0]; });
    const AL = (BO.lists && BO.lists.affiliates) || []; const rateOf = (x) => (x.rate ? x.rate / 100 : 0.1);
    const AF = AL.filter((x) => x.status === 'active').map((x) => { const u = F.user(x.user) || {}; const refs = BO.users.filter((y) => y.referred_by === x.user || (u.ref_code && y.referred_by === u.ref_code)).map((y) => y.id); const os = BO.orders.filter((o) => o.status === 'paid' && inW(o.paid) && refs.includes(o.user)); const r2 = F.sum(os.map((o) => o.total)); const po = F.sum(BO.payouts.filter((p) => p.status === 'paid' && refs.includes(p.user)).map((p) => p.amount)); return [F.full(u), (x.code || u.ref_code || '').toUpperCase(), os.length, r2, r2 * rateOf(x), r2 ? po / r2 : 0]; });
    return `<div class="ph"><div><h1>Discounts and Affiliates</h1><p>What each discount and affiliate cost, and whether the traders they brought in paid back more than they took out.</p></div><div class="act">${rangeSeg()}</div></div>
      <div class="card"><div class="ch"><h3>Discounts</h3></div><div class="tsc"><table class="t"><thead><tr><th>Promotion</th><th>Code</th><th>Status</th><th class="num">Orders</th><th class="num">Discount Given</th><th class="num">Revenue After Discount</th><th class="num">New Traders</th><th class="num">Cost per $1 of Revenue</th></tr></thead><tbody>${P.map(([n, c, s, o, d, r, nw]) => `<tr><td class="nw"><b>${n}</b></td><td class="mono">${c}</td><td><span class="b ${s === 'Live' ? 'live' : s === 'Scheduled' ? 'sched' : 'plain'}">${s}</span></td><td class="num">${Math.round(o * k)}</td><td class="num">${kmoney(d * k)}</td><td class="num">${kmoney(r * k)}</td><td class="num">${o ? pct(nw) : '—'}</td><td class="num ${r && d / r > 0.4 ? 'warnt' : ''}">${r ? '$' + (d / r).toFixed(2) : '—'}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card"><div class="ch"><h3>Affiliates</h3><span class="lab">Payouts ratio: payouts to their traders / revenue from their traders</span></div><div class="tsc"><table class="t"><thead><tr><th>Affiliate</th><th>Code</th><th class="num">Orders</th><th class="num">Revenue</th><th class="num">Commission</th><th class="num">Payouts Ratio</th><th>Verdict</th></tr></thead><tbody>${AF.map(([n, c, o, r, cm, pr]) => `<tr><td class="nw"><b>${n}</b></td><td class="mono">${c}</td><td class="num">${Math.round(o * k)}</td><td class="num">${kmoney(r * k)}</td><td class="num">${kmoney(cm * k)}</td><td class="num ${pr > 0.6 ? 'dn' : ''}">${pct(pr)}</td><td><span class="b ${pr > 0.6 ? 'err' : 'live'}">${pr > 0.6 ? 'Losing Money' : 'Profitable'}</span></td></tr>`).join('')}</tbody></table></div></div>
      ${(() => { const w = AF.filter((x) => x[5] > 0.6).sort((a2, b2) => b2[5] - a2[5])[0]; return w ? `<div class="fnd bad"><i></i><div><b>${esc(w[1])} traders are paid out ${Math.round(w[5] * 100)} cents per dollar they spend</b><p>Check their traders in Risk before the next commission run.</p></div></div>` : ''; })()}`;
  }
  // ---------- costs ----------
  function vCosts() {
    const T = allTotal();
    return `<div class="ph"><div><h1>Cost Assumptions</h1><p>The costs behind every number here. Change one and every plan's profit updates. Real figures replace these once billing data is connected.</p></div></div>
      <div class="two wl"><div class="card m0"><div class="ch"><h3>Costs</h3><div class="r"><button class="lnk" data-act="costReset">Reset to Defaults</button></div></div><div class="cb"><div class="fg2">${Object.entries(COST_LABELS).map(([k, [l, h]]) => `<div class="fl"><label>${l}</label><input type="number" min="0" step="0.1" value="${COST[k]}" data-bind="cost.${k}"><span class="hint">${h}</span></div>`).join('')}</div></div></div>
      <div class="card m0"><div class="ch"><h3>Where the Money Went</h3><span class="lab">${S.range === 365 ? '12 Months' : S.range + ' Days'}</span></div><div class="cb">${[['Payouts to Traders', T.payouts], ['Platform Fees', T.platform], ['Card Processing', T.proc], ['Refunds', T.refunds], ['Affiliate Commission', T.aff], ['Market Data', T.data], ['Chargebacks', T.cbs + T.cbFees], ['Identity Checks', T.kyc]].map(([l, v]) => `<div class="cbr"><div class="rowl"><span>${l}</span><b>${kmoney(v)} <em>${pct(v / T.gross, 1)}</em></b></div><div class="split"><i style="width:${T.gross ? v / T.gross * 100 : 0}%"></i></div></div>`).join('')}<div class="kv" style="margin-top:12px"><div><span>Gross Revenue</span><b>${kmoney(T.gross)}</b></div><div><span>Profit</span><b class="${T.profit < 0 ? 'dn' : T.profit > 0 ? 'up' : ''}">${kmoney(T.profit)} · ${pct(T.margin)}</b></div></div></div></div></div>`;
  }
  // ---------- price lab ----------
  function vLab() {
    const p = curPlan(), z = curSize(); const L = S.lab && S.lab.key === p.id + z.size ? S.lab : (S.lab = { key: p.id + z.size, price: z.price, disc: Math.round(z.disc * 100), act: z.act || 0, split: 90, resetP: z.resetP, pass: +(z.pass * 100).toFixed(1) });
    const cur = econ(p, z, {}); const nw = econ(p, z, { price: +L.price, disc: +L.disc / 100, act: +L.act, split: +L.split, resetP: +L.resetP, pass: +L.pass / 100, sold: z.sold * Math.pow(z.price / Math.max(1, +L.price), 0.8) });
    const inp = (k, l, h) => `<div class="fl"><label>${l}</label><input type="number" min="0" step="any" value="${L[k]}" data-bind="lab.${k}">${h ? `<span class="hint">${h}</span>` : ''}</div>`;
    const row = (l, a, b, f, goodUp) => { const d = b - a; const good = goodUp ? d > 0 : d < 0; return `<tr><td><b>${l}</b></td><td class="num">${f(a)}</td><td class="num">${f(b)}</td><td class="num ${Math.abs(d) < 1e-9 ? '' : good ? 'up' : 'dn'}">${Math.abs(d) < 1e-9 ? '—' : (d > 0 ? '+' : '−') + f(Math.abs(d))}</td></tr>`; };
    return `<div class="ph"><div><h1>Price Lab</h1><p>Try a new price, discount, split or fee for one size and see the profit before changing anything. Higher prices sell a little less; the model accounts for that.</p></div><div class="act"><select data-bind="plan" aria-label="Plan">${PLANS.map((x) => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select><div class="seg">${p.sizes.map((x) => `<button class="${x.size === z.size ? 'on' : ''}" data-act="size" data-k="${x.size}">${K(x.size)}</button>`).join('')}</div></div></div>
      <div class="two wl2"><div class="card m0"><div class="ch"><h3>Try</h3><div class="r"><button class="lnk" data-act="labReset">Back to Current</button></div></div><div class="cb fg"><div class="fg2">${inp('price', 'List Price ($)', `Now ${money(z.price)}${breakEven(p, z) == null ? ' · no sales yet' : ' · break-even ' + money(breakEven(p, z))}`)}${inp('disc', 'Average Discount (%)', `Now ${pct(z.disc)}`)}${inp('split', 'Profit Split (%)', 'Now 90%')}${inp('act', 'Activation Fee ($)', `Now ${money(z.act || 0)}`)}${inp('resetP', 'Reset Price ($)', `Now ${money(z.resetP)}`)}${inp('pass', 'Pass Rate (%)', 'Change it to test stricter or easier rules')}</div></div></div>
      <div class="card m0"><div class="ch"><h3>${esc(p.name)} ${K(z.size)}</h3><span class="lab">${S.range === 365 ? '12 Months' : S.range + ' Days'}</span></div><div class="tsc"><table class="t"><thead><tr><th></th><th class="num">Now</th><th class="num">With Changes</th><th class="num">Difference</th></tr></thead><tbody>${row('Evaluations Sold', cur.sold, nw.sold, (v) => Math.round(v).toLocaleString('en-US'), true)}${row('Revenue', cur.revenue, nw.revenue, kmoney, true)}${row('Payouts', cur.payouts, nw.payouts, kmoney, false)}${row('Costs', cur.costs, nw.costs, kmoney, false)}${row('Profit', cur.profit, nw.profit, kmoney, true)}${row('Margin', cur.margin * 100, nw.margin * 100, (v) => v.toFixed(0) + '%', true)}${row('Profit per Sale', cur.perSold, nw.perSold, money, true)}</tbody></table></div><div class="cb"><span class="b ${health(nw.margin, nw.sold)[1]}">${health(nw.margin, nw.sold)[0]}</span><div class="edact" style="margin-top:12px"><button class="pill sm" data-act="labSend">Send to Checkout Catalog as a Draft</button></div></div></div></div>`;
  }

  // ---------- render ----------
  const toast = (x) => { S.toast = x; render(); clearTimeout(toast.t); toast.t = setTimeout(() => { S.toast = ''; render(); }, 2600); };
  function render() {
    const T = allTotal(); const m = root.querySelector('.main'); const st = m ? m.scrollTop : 0;
    const views = { overview: vOverview, matrix: vMatrix, detail: vDetail, cohorts: vCohorts, addons: vAddons, promos: vPromos, costs: vCosts, lab: vLab };
    root.innerHTML = `<div class="tb"><a class="pill bk" href="AdminHome.dc.html" aria-label="Back to Admin">←<span class="lg"> Back to Admin</span></a><span class="tb-t">Plan Insights</span>
      <div class="tb-mid hm"><div class="tb-stats"><div><span>Revenue, ${S.range === 365 ? '12 Months' : S.range + ' Days'}</span><b>${kmoney(revTotal(S.range))}</b></div><div><span>Payouts</span><b>${kmoney(T.payouts)}</b></div><div><span>Profit</span><b class="${T.profit < 0 ? 'bad' : T.profit > 0 ? 'good' : ''}">${kmoney(T.profit)}</b></div><div><span>Margin</span><b>${pct(T.margin)}</b></div><div><span>Losing Sizes</span><b class="${cells().some((c) => c.e.margin < 0) ? 'bad' : ''}">${cells().filter((c) => c.e.margin < 0).length}</b></div></div></div>
      <span class="envchip hm">${S.range === 365 ? 'Last 12 Months' : 'Last ' + S.range + ' Days'}</span><button class="pill" data-act="export">Export CSV</button></div>
    <div class="body"><div class="mnav"><select id="mnavsel" aria-label="Go to section">${mnavHtml()}</select></div><nav class="nav" aria-label="Insights">${navHtml()}</nav><main class="main">${views[S.view]()}</main></div>${S.toast ? `<div class="toast" role="status">${esc(S.toast)}</div>` : ''}`;
    const m2 = root.querySelector('.main'); if (m2) m2.scrollTop = st;
  }
  root.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]'); if (!el || !root.contains(el)) return;
    const a = el.dataset.act.replace(/^pi([A-Z])/, (m0, c0) => c0.toLowerCase()), k = el.dataset.k, id = el.dataset.id;
    switch (a) {
      case 'go': F.markFrom(S.view); S.view = el.dataset.v; F.mark(S.view, true); break;
      case 'range': S.range = +k; PLANS = buildPlans(S.range); break;
      case 'metric': S.metric = k; break;
      case 'openPlan': S.plan = id; S.size = PLANS.find((p) => p.id === id).sizes[0].size; S.view = 'detail'; break;
      case 'openCell': S.plan = id; S.size = +k; S.view = 'detail'; { const m = root.querySelector('.main'); if (m) m.scrollTop = 0; } break;
      case 'toLab': S.plan = id; S.size = +k; S.view = 'lab'; break;
      case 'size': S.size = +k; break;
      case 'labReset': S.lab = null; break;
      case 'labSend': { const p = curPlan(), z = curSize(); labToCatalog(p, z, S.lab || {}); return; }
      case 'costReset': Object.assign(COST, { proc: 4.2, procFix: 0.3, platEval: 0, platFunded: 0, data: 0, kyc: 1.9, affShare: 0, affRate: 10, cbFee: 15 }); toast('Costs reset'); return;
      case 'export': { const rows = [['Plan', 'Size', 'Sold', 'Revenue', 'Payouts', 'Costs', 'Profit', 'Margin %', 'Profit per Sale']].concat(cells().map((c) => [c.p.name, c.z.size, c.z.sold, Math.round(c.e.revenue), Math.round(c.e.payouts), Math.round(c.e.costs != null ? c.e.costs : c.e.revenue - c.e.payouts - c.e.profit), Math.round(c.e.profit), Math.round(c.e.margin * 1000) / 10, Math.round(c.e.perSold)])); window.FSG.csvDl('plan-insights-' + (S.range === 365 ? '12-months' : S.range + '-days') + '.csv', rows); toast('Downloaded as CSV'); return; }
      default: return;
    }
    render();
  });
  root.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.id === 'mnavsel') { S.view = el.value; render(); const m = root.querySelector('.main'); if (m) m.scrollTop = 0; return; }
    const b = (el.dataset.bind || '').replace(/^pi\./, ''); if (!b) return;
    if (b === 'plan') { S.plan = el.value; S.size = curPlan().sizes.some((z) => z.size === S.size) ? S.size : curPlan().sizes[0].size; }
    else if (b.startsWith('cost.')) COST[b.slice(5)] = +el.value || 0;
    else if (b.startsWith('lab.')) S.lab[b.slice(4)] = el.value;
    render();
  });

  render();

}
