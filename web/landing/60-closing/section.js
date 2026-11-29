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
  const er = CAT.evalRules, caps = CAT.fundedCaps;
  const ess = CAT.plans.find((p) => p.id === 'essential');
  const actLo = ess ? Math.min(...ess.sizes.map((z) => z.activation).filter((v) => v > 0)) : 0;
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
      ['What Is Funded Sky?', 'A futures prop firm. You trade an evaluation, hit the profit target without breaking a rule, and get a funded account where you keep ' + FC.split + '% of the profit.'],
      ['How Fast Can I Get Funded?', 'In as few as ' + EC.minDays + ' trading days on an evaluation. Or pick the Instant Plan and trade a funded account from day one, with no evaluation.'],
      ['What Does It Cost?', 'A one-time payment from $' + c.fromPrice + '. There is no subscription. The Essential Plan adds a one-time activation fee when you pass, from $' + n(actLo) + '. Prime and Instant have no activation fee.'],
      ['What Are Packs?', 'Orders of ' + firstTier.n + ' or more accounts come with packs. Each pack holds 3 cards, such as discounts, free resets, rule removals and free accounts.'],
      ['Which Platforms Can I Use?', platTxt + '. You pick the platform at checkout, and your login arrives by email.']
    ],
    rules: [
      ['When Is the Trading Day?', 'The trading day runs from 6:00 PM to 5:00 PM ET. Daily limits reset when the next session opens at 6:00 PM ET.'],
      ['What Is the Drawdown?', 'End of day trailing. Your max loss follows your highest end-of-day balance, and it stops trailing once it reaches your starting balance plus $' + n(FC.cushion) + '.'],
      ['Is There a Daily Loss Limit?', 'Yes, and it is set by account size: $' + n(er[lo].dll) + ' on a $' + c.K(lo) + ' account, up to $' + n(er[hi].dll) + ' on a $' + c.K(hi) + ' account. Hitting it pauses trading until the next session. It does not fail the account.'],
      ['What Is the Consistency Rule?', 'On an evaluation, no single day can be more than ' + EC.consistency + '% of your total profit. Funded accounts use ' + FC.consistency + '%, and Instant accounts use ' + IC.consistency + '%.'],
      ['Can I Trade the News?', 'Not in the 2 minutes before and the 2 minutes after a high-impact news release. Outside those windows, trade as you like.']
    ],
    pay: [
      ['How Much Do I Keep?', FC.split + '% of the profit on every payout from a funded account. Instant accounts also start at ' + IC.splitFirst + '%.'],
      ['When Can I Request a Payout?', 'After ' + FC.winDays + ' winning days of $' + n(FC.winDayMin) + ' or more. With the ' + daily + ' add-on you can request one every day.'],
      ['What Is the Minimum Payout?', '$' + n(FC.payoutMin) + ' per request.'],
      ['How Do I Get Paid?', 'By Rise or to a USDC wallet. Payouts are reviewed in 1 to 2 business days, then sent in the next batch.'],
      ['Are Payouts Capped?', 'Yes, by account size. On a $' + c.K(lo) + ' account the first payout is up to $' + n(caps[lo].first) + ' and later ones up to $' + n(caps[lo].later) + '. On a $' + c.K(hi) + ' account it is $' + n(caps[hi].first) + ', then $' + n(caps[hi].later) + '.']
    ],
    packs: [
      ['How Do I Get Packs?', 'Orders of ' + firstTier.n + ' or more accounts come with packs: ' + firstTier.n + ' accounts get a ' + shortOf(firstTier.packs[0]) + ' Pack, and ' + fullTier.n + ' or more get one of every pack. You can also open packs with credits.'],
      ['What Is in a Pack?', 'Three cards. Cards range from Common to Mythic: discounts, fewer trading days, rule removals, split boosts, free resets and free accounts.'],
      ['Do Cards Expire?', 'No. Cards wait in your collection until you choose the account they go on.'],
      ['How Do I Earn Credits?', 'From purchases (' + n((CAT.credits || { perDollar: 100 }).perDollar) + ' credits for every $1), passing an evaluation, payouts, referrals and finished courses.'],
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
    split: FC.split,
    minDays: EC.minDays,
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
