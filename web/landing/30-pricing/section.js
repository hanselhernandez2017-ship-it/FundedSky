const INIT_pricing = { pricingPlan: 'prime', pricingPlat: '', pricingSize: 50000, pricingRsize: 50000, pricingRcol: 'e', pricingOpen: 0 };

function S_pricing(c) {
  const { CAT, PROMO, st, n, K, off, plans, sizes, FC, EC, IC } = c;
  const plan = plans.find((p) => p.id === st.pricingPlan) || plans.find((p) => p.badge) || plans[0];
  const plat = plan.platforms.includes(st.pricingPlat) ? st.pricingPlat : plan.platforms[0];
  const isEval = plan.kind === 'evaluation';
  const minOf = (p) => Math.min(...p.sizes.map((z) => off(p, z.price)));
  const money = (v) => '$' + n(v);
  const fmt = (v) => (Number.isInteger(v) ? n(v) : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

  // Plans: checkout "Account" options.
  const tabs = plans.map((p) => {
    const on = p.id === plan.id;
    return {
      name: p.name, short: p.short || String(p.name || '').replace(/\s+Plan$/i, ''), desc: p.desc, badge: p.badge, hasBadge: !!p.badge, on,
      cls: 'ui-opt pr-plan' + (on ? ' on' : ''), from: fmt(minOf(p)),
      pick: () => c.set({ pricingPlan: p.id, pricingOpen: 0 })
    };
  });

  // Platforms: checkout "Trading Platform" pills.
  const plats = plan.platforms.map((name) => ({
    name, on: name === plat, cls: 'ui-pill' + (name === plat ? ' on' : ''), pick: () => c.set({ pricingPlat: name })
  }));

  // Sizes
  const selSize = plan.sizes.some((z) => z.size === st.pricingSize) ? st.pricingSize : plan.sizes[Math.min(1, plan.sizes.length - 1)].size;
  const cards = plan.sizes.map((z) => {
    const zk = String(z.size);
    const pr = off(plan, z.price);
    const promo = pr !== z.price;
    let rows;
    if (isEval) {
      const r = CAT.evalRules[zk], cap = CAT.fundedCaps[zk];
      rows = [
        ['Profit Target', money(r.target)], ['Max Loss', money(r.maxLoss)], ['Daily Loss', money(r.dll)], ['Profit Split', FC.split + '%'],
        ['Drawdown', EC.drawdown], ['Max Contracts', String(r.contracts)], ['Min Trading Days', String(EC.minDays)], ['Consistency', EC.consistency + '%'],
        ['Activation Fee', z.activation ? money(z.activation) : 'None'], ['First Payout Up To', money(cap.first)]
      ];
    } else {
      const r = CAT.instantRules[zk], cap = CAT.instantCaps[zk];
      rows = [
        ['Profit Goal', money(r.goal)], ['Max Loss', money(r.maxLoss)], ['Daily Loss', money(r.dll)], ['Profit Split', IC.splitFirst + '%'],
        ['Drawdown', EC.drawdown], ['Max Contracts', String(r.contracts)], ['Min Trading Days', 'None'], ['Consistency', IC.consistency + '%'],
        ['Activation Fee', z.activation ? money(z.activation) : 'None'], ['First Payout Up To', money(cap.first)]
      ];
    }
    const open = st.pricingOpen === z.size;
    const sel = z.size === selSize;
    const row = ([k, v]) => ({ k, v });
    return {
      size: z.size, label: K(z.size), title: '$' + K(z.size) + ' ' + (isEval ? 'Evaluation' : 'Instant'), sub: plan.name + ' on ' + plat,
      cls: 'ui-panel pr-card' + (sel ? ' sel' : '') + (open ? ' open' : ''), open, rid: 'pr-rl-' + z.size,
      optCls: 'ui-opt pr-sz' + (sel ? ' on' : ''), sel, pickSize: () => c.set({ pricingSize: z.size }),
      togLabel: open ? 'Hide Rules' : 'See All Rules', togIcon: open ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6',
      toggle: () => c.set({ pricingOpen: open ? 0 : z.size }),
      keys: rows.slice(0, 4).map(row), more: rows.slice(4).map(row),
      was: n(z.price), price: fmt(pr), hasWas: promo, priceCls: 'kv num pr-now' + (promo ? ' skyc' : ''),
      offPct: promo && PROMO ? '-' + PROMO.pct + '%' : '',
      href: '/checkout?plan=' + plan.id + '&size=' + z.size + '&platform=' + encodeURIComponent(plat) + (promo && PROMO && PROMO.code ? '&promo=' + encodeURIComponent(PROMO.code) : ''),
      hasSave: promo, noSave: !promo, save: fmt(Math.round((z.price - pr) * 100) / 100), code: PROMO ? PROMO.code : ''
    };
  });

  // Buy More, Save More
  const r2 = (v) => Math.round(v * 100) / 100;
  const exZ = plan.sizes.find((z) => z.size === 50000) || plan.sizes[Math.min(1, plan.sizes.length - 1)];
  // Checkout applies the bundle to full prices; a promo only stacks on bundled accounts when it allows bundles (core.js).
  const pricingStack = !!(c.showPromo && PROMO.withBundles);
  const exUnit = pricingStack ? off(plan, exZ.price) : exZ.price;
  const pricingNoMix = c.showPromo && !PROMO.withBundles && PROMO.plans.includes(plan.id);
  const ladder = (CAT.packLadder ? CAT.packLadder.tiers : []).slice().sort((a, b) => a.n - b.n);
  const pricingPk = (lt) => (lt && lt.packs.length ? '+' + lt.packs.length + ' pack' + (lt.packs.length > 1 ? 's' : '') : '');
  const bundles = CAT.bundles.slice().sort((a, b) => a.min - b.min).map((b) => {
    const tot = r2(b.min * exUnit), pay = r2(tot * (100 - b.pct) / 100);
    const lt = ladder.filter((t) => t.n <= b.min).pop();
    return { accLabel: b.min + ' Accounts', pct: '-' + b.pct + '%', was: fmt(tot), pay: fmt(pay), save: fmt(r2(tot - pay)), pkShort: pricingPk(lt), hasPk: !!pricingPk(lt) };
  });
  const pricingAddonInfo = {
    reset: 'One free reset if an evaluation breaches',
    daily: 'Request a payout any day, not every ' + FC.winDays + ' winning days'
  };
  const addons = (plan.addons || Object.keys(CAT.addons)).filter((k) => CAT.addons[k]).map((k) => ({ name: CAT.addons[k].name, pct: '+' + CAT.addons[k].pct + '%', d: pricingAddonInfo[k] || '' }));
  const bundleNote = '$' + K(exZ.size) + ' ' + plan.short + ' at full price' + (pricingNoMix ? '. Not with ' + PROMO.code + '.' : '.');
  const bundleNoMix = pricingNoMix ? 'Bundle savings use full prices and don’t combine with code ' + PROMO.code + '.' : '';

  // Rules comparison
  const rs = sizes.includes(st.pricingRsize) ? st.pricingRsize : sizes[0];
  const sk = String(rs);
  const e = CAT.evalRules[sk], ir = CAT.instantRules[sk], fc = CAT.fundedCaps[sk], icap = CAT.instantCaps[sk];
  const na = (t) => ({ v: t, s: '', na: true });
  const cell = (v, s) => ({ v, s: s || '', na: false });
  const news = '2 minutes before and after high-impact news';
  const split2 = IC.splitFirst + '%';
  const split2s = IC.splitLater && IC.splitLater !== IC.splitFirst ? 'First ' + IC.splitFirstCount + ' payouts, then ' + IC.splitLater + '%' : '';
  const RR = [
    ['Profit Target', cell(money(e.target)), na('None'), cell(money(ir.goal), 'Profit goal before payouts')],
    ['Max Loss', cell(money(e.maxLoss)), cell(money(e.maxLoss)), cell(money(ir.maxLoss))],
    ['Drawdown', cell(EC.drawdown), cell(EC.drawdown), cell(EC.drawdown)],
    ['Daily Loss Limit', cell(money(e.dll)), cell(money(e.dll)), cell(money(ir.dll))],
    ['Max Contracts', cell(String(e.contracts)), FC.halfContractsUntilFirstPayout ? cell('Half until first payout', 'Then ' + e.contracts) : cell(String(e.contracts)), cell(String(ir.contracts))],
    ['Min Trading Days', cell(String(EC.minDays)), na('None'), na('None')],
    ['Consistency', cell(EC.consistency + '%', 'Best day vs. total profit'), cell(FC.consistency + '%'), cell(IC.consistency + '%')],
    ['News', cell(news), cell(news), cell(news)],
    ['Profit Split', na('Once funded'), cell(FC.split + '%'), cell(split2, split2s)],
    ['Payout Every', na('Once funded'), cell(FC.winDays + ' winning days', '$' + n(FC.winDayMin) + '+ each, $' + n(FC.payoutMin) + ' minimum'), cell(IC.winDays + ' winning days', '$' + n(IC.winDayMin) + '+ each, $' + n(IC.payoutMin) + ' minimum')],
    ['Payout Caps', na('Once funded'), cell(money(fc.first) + ' first', money(fc.later) + ' after, ' + money(fc.lifetime) + ' lifetime'), cell(money(icap.first) + ' first', money(icap.later) + ' after, ' + money(icap.lifetime) + ' lifetime')]
  ];
  const deco = (x) => Object.assign({}, x, { cls: 'pr-rv' + (x.na ? ' na' : ''), hasS: !!x.s });
  const cols = [['e', 'Evaluation'], ['f', 'Funded'], ['i', 'Instant']];
  const ci = { e: 1, f: 2, i: 3 }[st.pricingRcol] || 1;

  return {
    tabs, plats, cards, planDesc: (tabs.find((t) => t.on) || tabs[0] || {}).desc || '',
    bundles, bundleNote, bundleNoMix, hasNoMix: !!bundleNoMix, addons, hasAddons: addons.length > 0,
    rPick: sizes.map((x) => ({ size: x, label: '$' + K(x), on: x === rs, cls: 'ui-opt pr-rsz' + (x === rs ? ' on' : ''), pick: () => c.set({ pricingRsize: x }) })),
    rTabs: cols.map(([k, t]) => ({ t, on: k === (st.pricingRcol || 'e'), cls: 'ui-tab' + (k === (st.pricingRcol || 'e') ? ' on' : ''), pick: () => c.set({ pricingRcol: k }) })),
    rGroups: [['Risk Limits', 0, 5], ['Trading Rules', 5, 8], ['Payouts', 8, 11]].map(([t, a, b]) => ({ t, rows: RR.slice(a, b).map((r) => Object.assign({ k: r[0] }, deco(r[ci]))) })),
    rMob: 'Rules for a $' + K(rs) + ' ' + cols[ci - 1][1] + ' account.'
  };
}
