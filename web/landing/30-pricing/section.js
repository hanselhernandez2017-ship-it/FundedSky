const INIT_pricing = { pricingPlan: 'prime', pricingPlat: '', pricingSize: 50000, pricingRsize: 50000, pricingRplan: '', pricingRcol: 'e', pricingOpen: 0 };

// Profit split text for a funded account: Prime's first payout is 100%
function pricingSplit(f) { return f.splitFirst && f.splitFirst !== f.split ? f.splitFirst + '% first, then ' + f.split + '%' : f.split + '%'; }
function pricingDD(t) { return t === 'intraday' ? 'Intraday trailing' : t === 'static' ? 'Static' : 'End-of-day trailing'; }

function S_pricing(c) {
  const { CAT, PROMO, st, n, K, off, plans, sizes } = c;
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
    // this plan's own rules for the size (Essential and Prime differ)
    const r = c.R(plan.id, z.size) || {}; const f = r.funded || {};
    const capRow = f.capFirst === f.capLater ? ['Payout Cap', money(f.capFirst)] : ['Payouts 1–3 Up To', money(f.capFirst)];
    const rows = [
      [isEval ? 'Profit Target' : 'Profit Goal', money(r.target)], ['Max Loss', money(r.maxLoss)], ['Daily Loss Limit', r.dllOff ? 'None' : money(r.dll)], ['Profit Split', pricingSplit(f)],
      ['Drawdown', pricingDD(r.ddType)], ['Max Contracts', String(r.contracts)],
      isEval ? ['Min Trading Days', String(r.minDays)] : ['Winning Days per Payout', String(f.winDays)],
      ['Consistency', r.consistency ? r.consistency + '%' : 'None'], capRow, ['Lifetime Payouts', f.lifetime ? money(f.lifetime) : 'No cap']
    ];
    if (z.activation) rows.push(['Activation Fee', money(z.activation)]);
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

  // Buy More, Save More: the plans in the bundle follow each plan's Catalog switch (plan.bundle in /api/catalog, Instant included when on);
  // a plan that is not in it shows the example on the main bundle plan
  const r2 = (v) => Math.round(v * 100) / 100;
  const inBun = (p) => p.bundle !== false; const bunPlans = plans.filter(inBun);
  const bPlan = inBun(plan) ? plan : (bunPlans.find((p) => p.badge) || bunPlans[0] || plan);
  const exZ = bPlan.sizes.find((z) => z.size === 50000) || bPlan.sizes[Math.min(1, bPlan.sizes.length - 1)];
  // Checkout applies the bundle to full prices; a promo only stacks on bundled accounts when it allows bundles (core.js).
  const pricingStack = !!(c.showPromo && PROMO.withBundles);
  const exUnit = pricingStack ? off(bPlan, exZ.price) : exZ.price;
  const pricingNoMix = c.showPromo && !PROMO.withBundles && PROMO.plans.includes(bPlan.id);
  const ladder = (CAT.packLadder ? CAT.packLadder.tiers : []).slice().sort((a, b) => a.n - b.n);
  const pricingPk = (lt) => (lt && lt.packs.length ? '+' + lt.packs.length + ' pack' + (lt.packs.length > 1 ? 's' : '') : '');
  const bundles = CAT.bundles.slice().sort((a, b) => a.min - b.min).map((b) => {
    const tot = r2(b.min * exUnit), pay = r2(tot * (100 - b.pct) / 100);
    const lt = ladder.filter((t) => t.n <= b.min).pop();
    return { accLabel: b.min + ' Accounts', pct: '-' + b.pct + '%', was: fmt(tot), pay: fmt(pay), save: fmt(r2(tot - pay)), pkShort: pricingPk(lt), hasPk: !!pricingPk(lt) };
  });
  // add-on text from the catalog (Back Office › Catalog › Add-ons); Instant has none
  const pricingAddonInfo = { reset: 'One free restart if an evaluation breaches', daily: 'Request a payout after any winning day' };
  const addons = (plan.addons || []).filter((k) => CAT.addons[k]).map((k) => ({ name: CAT.addons[k].name, pct: '+' + CAT.addons[k].pct + '%', d: CAT.addons[k].desc || pricingAddonInfo[k] || '' }));
  const bunNames = bunPlans.map((p) => p.short || p.name).join(', ').replace(/, ([^,]*)$/, ' and $1');
  const bundleNote = (inBun(plan) ? '' : 'Bundles are for ' + bunNames + ' accounts. ') + 'Example: $' + K(exZ.size) + ' ' + (bPlan.short || bPlan.name) + ' at full price' + (pricingNoMix ? '. Not with ' + PROMO.code + '.' : '.');
  const bundleNoMix = pricingNoMix ? 'Bundle savings use full prices and don’t combine with code ' + PROMO.code + '. Checkout applies whichever saves more.' : 'Bundle savings apply to ' + bunNames + ' accounts and don’t combine with codes. Checkout applies whichever saves more.';

  // Rules comparison: pick a plan, then (on an evaluation plan) the evaluation or the funded account it leads to
  const rs = sizes.includes(st.pricingRsize) ? st.pricingRsize : sizes[0];
  const rPlan = plans.find((p) => p.id === st.pricingRplan) || plan;
  const rEval = rPlan.kind === 'evaluation';
  const phase = rEval && st.pricingRcol === 'f' ? 'f' : rEval ? 'e' : 'i';
  const rr = c.R(rPlan.id, rs) || {}; const rf = rr.funded || {};
  const na = (t, s) => ({ v: t, s: s || '', na: true });
  const cell = (v, s) => ({ v, s: s || '', na: false });
  const hm = (t) => { const [h, m] = String(t || '16:55').split(':').map(Number); return (h % 12 || 12) + ':' + String(m).padStart(2, '0') + (h >= 12 ? ' PM' : ' AM') + ' ET'; };
  const conduct = [
    ['Short Trades', rr.scalp ? cell('Limited', 'Trades held under ' + rr.scalp.hold + ' seconds: at most ' + rr.scalp.pct + '% of profit') : cell('Allowed')],
    ['Holding Positions', rr.overnight === false ? cell('Flat by ' + hm(rr.closeAt), 'No overnight or weekend holds') : cell('Allowed')],
    ['Inactivity', rr.inactivity ? cell(rr.inactivity + ' days', 'An account with no trade for ' + rr.inactivity + ' days closes') : na('No limit')]
  ];
  const ph = phase === 'e' ? rr : rf;
  const dllCell = ph.dllOff ? na('None') : cell(money(ph.dll), rr.dllMode === 'breach' ? 'Hitting it ends the account' : 'Pauses trading until the next session');
  const newsCell = (w) => (w ? cell('Restricted', w + ' minutes before and after high-impact news') : cell('Allowed'));
  let groups;
  if (phase === 'e') {
    groups = [
      ['Risk Limits', [['Profit Target', cell(money(rr.target))], ['Max Loss', cell(money(rr.maxLoss))], ['Drawdown', cell(pricingDD(rr.ddType))], ['Daily Loss Limit', dllCell], ['Max Contracts', cell(String(rr.contracts))]]],
      ['Trading Rules', [['Min Trading Days', cell(String(rr.minDays))], ['Consistency', rr.consistency ? cell(rr.consistency + '%', 'Best day vs. total profit') : na('None')], ['News', newsCell(rr.news)]].concat(conduct)],
      ['Payouts', [['Payouts', na('Once funded', 'See the Funded tab for split, caps and timing')]]]
    ];
  } else {
    const caps = rf.capFirst === rf.capLater ? cell(money(rf.capFirst) + ' per payout', money(rf.lifetime) + ' lifetime') : cell(money(rf.capFirst) + ' for payouts 1–3', money(rf.capLater) + ' after, ' + money(rf.lifetime) + ' lifetime');
    groups = [
      ['Risk Limits', [phase === 'i' ? ['Profit Goal', cell(money(rr.target), 'Before your first payout')] : ['Profit Target', na('None')], ['Max Loss', cell(money(rf.maxLoss))], ['Drawdown', cell(pricingDD(rf.ddType), rf.lockAt ? 'Stops trailing at your start balance + $' + n(rf.lockAt) : '')], ['Daily Loss Limit', dllCell],
        ['Max Contracts', rf.half ? cell('Half until first payout', 'Then ' + rf.contracts) : cell(String(rf.contracts))]]],
      ['Trading Rules', [['Consistency', rf.consistency ? cell(rf.consistency + '%', 'Best day vs. profit in the payout cycle') : na('None')], ['News', newsCell(rf.news)]].concat(conduct)],
      ['Payouts', [['Profit Split', rf.splitFirst && rf.splitFirst !== rf.split ? cell(rf.splitFirst + '% on the first payout', 'Then ' + rf.split + '%') : cell(rf.split + '%')],
        ['Payout Every', cell(rf.winDays + ' winning days', '$' + n(rf.winDayMin) + '+ each, $' + n(rf.payoutMin) + ' minimum')], ['Payout Caps', caps],
        ['Account Review', rf.reviewAfter ? cell('After ' + rf.reviewAfter + ' payouts') : na('None')]]]
    ];
  }
  const deco = (x) => Object.assign({}, x, { cls: 'pr-rv' + (x.na ? ' na' : ''), hasS: !!x.s });
  const phaseName = { e: 'Evaluation', f: 'Funded', i: 'Instant' }[phase];

  return {
    tabs, plats, cards, planDesc: (tabs.find((t) => t.on) || tabs[0] || {}).desc || '',
    bundles, bundleNote, bundleNoMix, hasNoMix: !!bundleNoMix, addons, hasAddons: addons.length > 0,
    rPick: sizes.map((x) => ({ size: x, label: '$' + K(x), on: x === rs, cls: 'ui-opt pr-rsz' + (x === rs ? ' on' : ''), pick: () => c.set({ pricingRsize: x }) })),
    rTabs: plans.map((p) => ({ t: p.short || p.name, on: p.id === rPlan.id, cls: 'ui-tab' + (p.id === rPlan.id ? ' on' : ''), pick: () => c.set({ pricingRplan: p.id }) })),
    rPhase: rEval, rPhases: [['e', 'Evaluation'], ['f', 'Funded']].map(([k, t]) => ({ t, on: k === phase, cls: 'ui-tab' + (k === phase ? ' on' : ''), pick: () => c.set({ pricingRcol: k }) })),
    rGroups: groups.map(([t, rows]) => ({ t, rows: rows.map(([k, v]) => Object.assign({ k }, deco(v))) })),
    rMob: 'Rules for a $' + K(rs) + ' ' + (rPlan.short || rPlan.name) + (phase === 'i' ? '' : ' ' + phaseName) + ' account.'
  };
}
