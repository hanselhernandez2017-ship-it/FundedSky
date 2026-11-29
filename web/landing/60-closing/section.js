const INIT_closing = { closingTab: 'start', closingOpen: 0 };

const CLOSING_TABS = [
  ['start', 'Getting Started'],
  ['rules', 'Rules'],
  ['pay', 'Payouts'],
  ['packs', 'Packs and Credits']
];

function S_closing(c) {
  const st = c.st;
  const FC = c.FC, EC = c.EC, IC = c.IC, CAT = c.CAT;
  const n = c.n;
  const sz = c.sizes;
  const lo = sz[0], hi = sz[sz.length - 1];
  // each plan's own rules (Essential, Prime and Instant differ): see build-landing.js c.R
  const nm = (p) => p.short || String(p.name || '').replace(/\s+Plan$/i, '');
  const list = (a, w) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' ' + (w || 'and') + ' ' + a[a.length - 1] : a.join(''));
  const PR = c.plans.map((p) => ({ p, lo: c.R(p.id, p.sizes[0].size) || {}, hi: c.R(p.id, p.sizes[p.sizes.length - 1].size) || {}, lz: p.sizes[0].size, hz: p.sizes[p.sizes.length - 1].size }));
  const EV = PR.filter((x) => x.p.kind === 'evaluation');
  const FU = (x) => x.lo.funded || {};
  const actPlans = c.plans.filter((p) => p.sizes.some((z) => z.activation > 0));
  const actLo = actPlans.length ? Math.min(...actPlans.flatMap((p) => p.sizes.map((z) => z.activation).filter((v) => v > 0))) : 0;
  const split = Math.min(...PR.map((x) => FU(x).split || FC.split));
  const firstHi = PR.filter((x) => FU(x).splitFirst > FU(x).split);
  const firstTxt = firstHi.length ? ' (' + FU(firstHi[0]).splitFirst + '% of your first payout on ' + list(firstHi.map((x) => nm(x.p))) + ')' : '';
  const minDays = EV.length ? Math.min(...EV.map((x) => x.lo.minDays)) : EC.minDays;
  const daysTxt = EV.length > 1 && EV.some((x) => x.lo.minDays !== minDays) ? EV.map((x, j) => x.lo.minDays + (j ? '' : ' trading days') + ' on ' + nm(x.p)).join(' and ') : minDays + ' trading days';
  const dllP = PR.filter((x) => !x.lo.dllOff); const noDll = PR.filter((x) => x.lo.dllOff);
  const dllTxt = dllP.length
    ? list(dllP.map((x) => nm(x.p))) + (dllP.length > 1 ? ' have one' : ' has one') + ', set by account size: $' + n(dllP[0].lo.dll) + ' on a $' + c.K(dllP[0].lz) + ' account, up to $' + n(dllP[0].hi.dll) + ' on a $' + c.K(dllP[0].hz) + ' account. '
      + (dllP.every((x) => x.lo.dllMode === 'breach') ? 'Hitting it ends the account.' : 'Hitting it pauses trading until the next session. It does not fail the account.') + (noDll.length ? ' ' + list(noDll.map((x) => nm(x.p))) + ' has no daily loss limit.' : '')
    : 'No. No plan has a daily loss limit.';
  const consE = EV.map((x) => (x.lo.consistency ? x.lo.consistency + '% on ' + nm(x.p) : 'none on ' + nm(x.p)));
  const consF = PR.map((x) => (FU(x).consistency ? FU(x).consistency + '% on ' + nm(x.p) : 'none on ' + nm(x.p)));
  const consTxt = 'It limits your best day as a share of your profit. On an evaluation, no single day can be more than this share of your total profit: ' + list(consE) + '. For payouts from a funded account: ' + list(consF) + '.';
  const newsE = EV.filter((x) => x.lo.news); const newsF = PR.filter((x) => FU(x).news);
  const newsTxt = (newsE.length ? '' : 'Yes, on evaluations: there is no news rule. ') + (newsF.length ? 'On ' + (newsF.length === PR.length ? 'funded and Instant' : list(newsF.map((x) => nm(x.p)))) + ' accounts, do not trade in the ' + FU(newsF[0]).news + ' minutes before or the ' + FU(newsF[0]).news + ' minutes after a high-impact news release. Outside those windows, trade as you like.' : 'Funded accounts have no news rule either.');
  const lo0 = PR[0].lo;
  const hm = (t) => { const [h, m] = String(t || '16:55').split(':').map(Number); return (h % 12 || 12) + ':' + String(m).padStart(2, '0') + (h >= 12 ? ' PM' : ' AM') + ' ET'; };
  const otherTxt = [lo0.scalp ? 'Trades held under ' + lo0.scalp.hold + ' seconds can make up at most ' + lo0.scalp.pct + '% of your profit.' : '', lo0.overnight === false ? 'Every account must be flat by ' + hm(lo0.closeAt) + ', with no overnight or weekend holds.' : '', lo0.inactivity ? 'An account with no trade for ' + lo0.inactivity + ' days closes.' : ''].filter(Boolean).join(' ') || 'No other trading rules apply.';
  const lockAt = FU(PR[0]).lockAt;
  const winDays = Math.max(...PR.map((x) => FU(x).winDays || 0)) || FC.winDays;
  const wdLo = Math.min(...PR.map((x) => FU(x).winDayMin)), wdHi = Math.max(...PR.map((x) => (x.hi.funded || {}).winDayMin || 0));
  const pMin = Math.min(...PR.map((x) => FU(x).payoutMin)); const buf = FU(PR[0]).buffer;
  const dailyOn = c.plans.filter((p) => (p.addons || []).includes('daily'));
  const capOf = (f) => (f.capFirst === f.capLater ? '$' + n(f.capFirst) + ' per payout' : '$' + n(f.capFirst) + ' for payouts 1 to 3, then $' + n(f.capLater));
  const capsTxt = 'Yes, by plan and account size, and each account also has a lifetime cap. ' + PR.map((x) => nm(x.p) + ': on $' + c.K(x.lz) + ', ' + capOf(x.lo.funded || {}) + '; on $' + c.K(x.hz) + ', ' + capOf(x.hi.funded || {}) + '.').join(' ');
  // packs and credits can be switched off in the back office: then their answers and tab go away
  const hasPk = !!(c.flags.packs !== false && CAT.packLadder && CAT.packLadder.tiers.length && CAT.credits);
  const lad = CAT.packLadder || { packs: [], tiers: [{ n: 2, packs: [] }] };
  const shortOf = (id) => (lad.packs.find((p) => p.id === id) || {}).short || id;
  const firstTier = lad.tiers[0];
  const fullTier = lad.tiers.find((t) => t.full) || lad.tiers[lad.tiers.length - 1];
  const plats = c.platSet;
  const platTxt = plats.length > 1 ? plats.slice(0, -1).join(', ') + ' and ' + plats[plats.length - 1] : plats.join('');
  const daily = CAT.addons.daily ? CAT.addons.daily.name : 'Daily Payouts';
  const topBundle = hasPk ? CAT.credits.bundles[CAT.credits.bundles.length - 1] : { usd: 0, cr: 0, bonus: 0 };

  const FAQ = {
    start: [
      ['What Is Funded Sky?', 'A futures prop firm. You trade an evaluation, hit the profit target without breaking a rule, and get a funded account where you keep ' + split + '% of the profit' + firstTxt + '.'],
      ['How Fast Can I Get Funded?', 'On an evaluation, in as few as ' + daysTxt + '. Or pick the Instant Plan and trade a funded account from day one, with no evaluation.'],
      ['What Does It Cost?', 'A one-time payment from $' + c.fromPrice + '. There is no subscription' + (actPlans.length ? '. The ' + list(actPlans.map(nm)) + ' Plan adds a one-time activation fee when you pass, from $' + n(actLo) + '.' : ' and no activation fee.')],
      ['What Are Packs?', 'Orders of ' + firstTier.n + ' or more accounts come with packs. Each pack holds 3 cards, such as discounts, free resets, rule removals and free accounts.'],
      ['Which Platforms Can I Use?', platTxt + '. You pick the platform at checkout, and your login arrives by email.']
    ],
    rules: [
      ['When Is the Trading Day?', 'The trading day runs from 6:00 PM to 5:00 PM ET. Daily limits reset when the next session opens at 6:00 PM ET.'],
      ['What Is the Drawdown?', 'End of day trailing. Your max loss follows your highest end-of-day balance.' + (lockAt ? ' On a funded account it stops trailing once it reaches your starting balance plus $' + n(lockAt) + '.' : '')],
      ['Is There a Daily Loss Limit?', dllTxt],
      ['What Is the Consistency Rule?', consTxt],
      ['Can I Trade the News?', newsTxt],
      ['Are There Other Trading Rules?', otherTxt]
    ],
    pay: [
      ['How Much Do I Keep?', split + '% of the profit on every payout from a funded account' + (firstHi.length ? ', and ' + FU(firstHi[0]).splitFirst + '% of your first payout on ' + list(firstHi.map((x) => nm(x.p))) + '.' : '.')],
      ['When Can I Request a Payout?', 'After ' + winDays + ' winning days of $' + n(wdLo) + (wdHi > wdLo ? ' to $' + n(wdHi) + ' (by account size)' : ' or more') + '.' + (dailyOn.length ? ' With the ' + daily + ' add-on (' + list(dailyOn.map(nm)) + ') you can request one after any winning day.' : '')],
      ['What Is the Minimum Payout?', '$' + n(pMin) + ' per request.' + (buf ? ' A $' + n(buf) + ' buffer stays in the account.' : '')],
      ['How Do I Get Paid?', 'By Rise or to a USDC wallet. Payouts are reviewed in 1 to 2 business days, then sent in the next batch.'],
      ['Are Payouts Capped?', capsTxt]
    ],
    packs: [
      ['How Do I Get Packs?', 'Orders of ' + firstTier.n + ' or more accounts come with packs: ' + firstTier.n + ' accounts get a ' + shortOf(firstTier.packs[0]) + ' Pack, and ' + fullTier.n + ' or more get one of every pack. You can also open packs with credits.'],
      ['What Is in a Pack?', 'Three cards. Cards range from Common to Mythic: discounts, fewer trading days, rule removals, split boosts, free resets and free accounts.'],
      ['Do Cards Expire?', 'No. Cards wait in your collection until you choose the account they go on.'],
      ['How Do I Earn Credits?', 'From purchases (' + n(c.earnRate) + ' credit' + (c.earnRate === 1 ? '' : 's') + ' for every $1 you spend), passing an evaluation, payouts, referrals and finished courses. ' + n((CAT.credits || { perDollar: 100 }).perDollar) + ' credits are worth $1.'],
      ['Can I Buy Credits?', 'Yes. Credit bundles go up to $' + n(topBundle.usd) + ' for ' + n(topBundle.cr) + ' credits, which includes a ' + topBundle.bonus + '% bonus.']
    ]
  };

  if (!hasPk) { delete FAQ.packs; FAQ.start = FAQ.start.filter((q) => q[0] !== 'What Are Packs?'); }
  const tab = FAQ[st.closingTab] ? st.closingTab : 'start';
  const plans = { essential: 'Essential', prime: 'Prime', instant: 'Instant' };
  const slots = [
    { ini: 'TN', size: 50000, plan: 'prime' },
    { ini: 'TN', size: 100000, plan: 'instant' },
    { ini: 'TN', size: 150000, plan: 'essential' }
  ].map((t, i) => ({
    ...t,
    key: 'closing-t' + i,
    acct: '$' + c.K(t.size) + ' ' + plans[t.plan] + ' Plan',
    cls: 'tcard t' + i
  }));

  return {
    split,
    minDays,
    // no testimonials until real funded traders agree to be featured: the section stays hidden
    hasTraders: false,
    // support: traders go to their tickets; visitors get the live chat when it is loaded, else email
    supHref: c.me ? '/app/support' : 'mailto:support@fundedsky.com',
    supGo: (e) => { if (c.me || !window.$crisp || !window.CRISP_WEBSITE_ID) return; e.preventDefault(); window.$crisp.push(['do', 'chat:open']); },
    acctHref: c.me ? '/app' : '/login', acctLabel: c.me ? 'Dashboard' : 'Log In',
    plats: c.platSet,
    year: new Date().getFullYear(),
    fromPrice: c.fromPrice,
    footTail: hasPk ? ', with packs on every multi-account order.' : '.',
    slots,
    tabs: CLOSING_TABS.filter(([k]) => FAQ[k]).map(([k, l]) => ({
      label: l,
      on: tab === k,
      cls: 'ftab' + (tab === k ? ' on' : ''),
      pick: () => c.set({ closingTab: k, closingOpen: 0 })
    })),
    faqs: FAQ[tab].map(([q, a], i) => {
      const open = st.closingOpen === i;
      return {
        q, a, open,
        id: 'closing-a-' + tab + '-' + i,
        cls: 'qa' + (open ? ' open' : ''),
        toggle: () => c.set({ closingOpen: open ? -1 : i })
      };
    })
  };
}
