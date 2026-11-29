const INIT_how = { howTab: 0 };

const how_TOUR = [
  { k: 'account', t: 'Live Rules', h: 'Every Rule, Live as You Trade',
    d: 'Each account shows your max loss room, daily loss limit and winning days, and they update with every fill. No spreadsheet, no guessing where the floor is.',
    pts: (plats) => ['Max loss room and daily loss limit at a glance', 'Winning days counted toward your next payout', 'Connection details for ' + plats],
    alt: 'An account page with withdrawable balance, max loss room, daily loss limit and winning days' },
  { k: 'journal', t: 'Journal', h: 'A Journal That Fills Itself In',
    d: 'Every trade is logged for you. See how the month is really going, across every account, without exporting a thing.',
    pts: () => ['Win rate and profit factor', 'Best and worst day, with dates', 'A calendar of green and red days'],
    alt: 'The Journal with win rate, best day, worst day and running total' },
  { k: 'competitions', t: 'Competitions', h: 'Compete for Funded Accounts',
    d: 'Competitions run on a free practice account, so entering costs nothing. Trade, climb the board and win real accounts.',
    pts: () => ['A free practice account to compete with', 'A live leaderboard that updates as you trade', 'Funded accounts and free evaluations as prizes'],
    alt: 'A live competition with leaderboard and prizes' },
  { k: 'rewards', t: 'Rewards', h: 'Credits for Trading Well',
    d: 'You earn credits when you buy, pass, get paid and refer a friend. Spend them in the store on things that help your next account.',
    pts: () => ['Credits from purchases, passing, payouts and referrals', 'A store with discounts, free resets and free accounts', 'A certificate for every pass and payout'],
    alt: 'The Rewards page with credits balance and store' },
  { k: 'education', t: 'Education', h: 'Learn the Rules Before They Cost You',
    d: 'Short courses on how drawdown, daily loss and payouts work, with worked examples from real account numbers.',
    pts: () => ['Drawdown and daily loss, explained with examples', 'How payouts work, step by step', '100 credits for every course you finish'],
    alt: 'The Education page with courses and progress' }
];

function S_how(c) {
  const sizes = c.sizes;
  const minS = Math.min(...sizes), maxS = Math.max(...sizes);
  const plats = c.platSet.length > 1 ? c.platSet.slice(0, -1).join(', ') + ' and ' + c.platSet[c.platSet.length - 1] : c.platSet.join('');
  const i = c.st.howTab || 0;
  const tv = how_TOUR[i] || how_TOUR[0];
  // each evaluation plan's fastest pass, and the funded split (Prime's first payout can be higher)
  const evs = c.evalPlans.map((p) => ({ p, d: Math.min(...p.sizes.map((z) => (c.R(p.id, z.size) || {}).minDays || c.EC.minDays)) }));
  const minD = evs.length ? Math.min(...evs.map((x) => x.d)) : c.EC.minDays;
  const evNames = evs.map((x) => x.p.short || x.p.name);
  const evList = evNames.length > 1 ? evNames.slice(0, -1).join(', ') + ' and ' + evNames[evNames.length - 1] : evNames.join('');
  const dayTxt = evs.length > 1 && evs.some((x) => x.d !== minD) ? evs.map((x, j) => x.d + (j ? '' : ' trading days') + ' on ' + (x.p.short || x.p.name)).join(' and ') : minD + ' trading days';
  const fus = c.plans.flatMap((p) => p.sizes.map((z) => ((c.R(p.id, z.size) || {}).funded) || null)).filter(Boolean);
  const split = fus.length ? Math.min(...fus.map((f) => f.split)) : c.FC.split;
  const winDays = fus.length ? Math.max(...fus.map((f) => f.winDays || 0)) : c.FC.winDays;
  const firstHi = c.plans.find((p) => p.sizes.some((z) => { const f = (c.R(p.id, z.size) || {}).funded; return f && f.splitFirst > f.split; }));
  const firstTxt = firstHi ? ' On ' + (firstHi.short || firstHi.name) + ', your first payout is ' + Math.max(...firstHi.sizes.map((z) => c.R(firstHi.id, z.size).funded.splitFirst)) + '% yours.' : '';
  const planList = c.plans.map((p) => p.short || p.name);
  const planTxt = planList.length > 1 ? planList.slice(0, -1).join(', ') + ' or ' + planList[planList.length - 1] : planList.join('');
  const steps = [
    { n: '1', cls: 'st st1', t: 'Choose Your Account',
      d: 'Pick ' + planTxt + ', choose a size and the platform you trade on. You pay once. There is no monthly subscription.',
      img: c.img('s1'), alt: 'Choosing a plan and account size at checkout', skip: false,
      facts: [
        { v: '$' + c.K(minS) + '–$' + c.K(maxS), l: 'Account sizes' },
        { v: String(c.platSet.length), l: 'Platforms' }
      ] },
    { n: '2', cls: 'st st2', t: 'Pass, or Go Straight to Funded',
      d: 'On ' + evList + ', hit the profit target in as few as ' + dayTxt + '. Instant has no evaluation: you start on a funded account.',
      img: c.img('s2'), alt: 'An evaluation account with profit target, max loss room and trading days', skip: true,
      facts: [
        { v: String(minD), l: 'Trading days to pass, at the fastest' },
        { v: '0', l: 'Evaluation days on Instant' }
      ] },
    { n: '3', cls: 'st st3', t: 'Get Paid',
      d: 'Keep ' + split + '% of your profit.' + firstTxt + ' Request a payout after ' + winDays + ' winning days, and it is reviewed in 1 to 2 business days.',
      img: c.img('s3'), alt: 'A payout approved after review', skip: false,
      facts: [
        { v: split + '%', l: 'Profit split' },
        { v: '1–2', l: 'Business days to review' }
      ] }
  ];
  return {
    steps,
    tabs: how_TOUR.map((x, j) => ({
      t: x.t, id: 'how-tab-' + x.k, sel: j === i ? 'true' : 'false', tix: j === i ? '0' : '-1',
      cls: 'tab' + (j === i ? ' on' : ''),
      pick: () => c.set({ howTab: j })
    })),
    tabsRef: (el) => {
      if (!el) return;
      const on = el.querySelector('.tab.on');
      if (!on || el.scrollWidth <= el.clientWidth) return;
      const l = on.offsetLeft - el.offsetLeft, r = l + on.offsetWidth;
      if (l < el.scrollLeft || r > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, l - 20);
    },
    tour: {
      k: tv.k, h: tv.h, d: tv.d, pts: tv.pts(plats), alt: tv.alt,
      img: c.img(tv.k), mimg: c.img('m' + tv.k), lab: 'how-tab-' + tv.k, t: tv.t
    }
  };
}
