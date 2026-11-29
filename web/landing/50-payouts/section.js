const INIT_payouts = { payoutsCaps: 'f', payoutsCert: 'payout', payoutsN: 30, payoutsZoom: false };
const payoutsMedal = { Bronze: 'b', Silver: 's', Gold: 'g' };
function S_payouts(c) {
  const st = c.st, n = c.n, FC = c.FC, IC = c.IC, CAT = c.CAT;
  const money = (v) => '$' + n(v);

  // 1. Payouts: rules, caps, facts
  const rules = [
    { big: String(FC.winDays), t: 'Winning Days', d: FC.winDays + ' winning days of ' + money(FC.winDayMin) + ' or more in the payout cycle.' },
    { big: FC.consistency + '%', t: 'Best Day Limit', d: 'Your best day is at or under ' + FC.consistency + '% of the profit in the cycle.' },
    { big: money(FC.payoutMin), t: 'Minimum Payout', d: 'Withdraw profit above the ' + money(FC.cushion) + ' buffer, from ' + money(FC.payoutMin) + ' per request.' },
    { big: FC.split + '%', t: 'Profit Split', d: 'You keep ' + FC.split + '% of what you withdraw. Instant accounts: ' + IC.splitFirst + '%.' }
  ];
  const capsKey = st.payoutsCaps === 'i' ? 'i' : 'f';
  const capSet = capsKey === 'i' ? CAT.instantCaps : CAT.fundedCaps;
  const maxLife = Math.max(...c.sizes.map((z) => capSet[String(z)].lifetime));
  const caps = c.sizes.map((z) => {
    const k = capSet[String(z)];
    return { size: z, label: '$' + c.K(z), first: n(k.first), later: n(k.later), life: n(k.lifetime), w: Math.round((k.lifetime / maxLife) * 100) + '%' };
  });
  const capTabs = [['f', 'Funded'], ['i', 'Instant']].map(([k, label]) => ({
    label, on: capsKey === k ? 'true' : 'false', cls: 'seg' + (capsKey === k ? ' on' : ''), pick: () => c.set({ payoutsCaps: k })
  }));
  const capNote = capsKey === 'i'
    ? 'Instant Plan caps. ' + IC.winDays + ' winning days and a ' + IC.consistency + '% best day limit apply.'
    : 'Funded caps after you pass a Prime or Essential evaluation.';

  // 2. Certificates
  const certKey = ['passed', 'funded', 'payout'].includes(st.payoutsCert) ? st.payoutsCert : 'payout';
  const payAmt = money(CAT.fundedCaps['50000'].first);
  const CERT = {
    passed: { label: 'Passed', d: 'When you pass an evaluation.' },
    funded: { label: 'Funded', d: 'When your funded account goes live.' },
    payout: { label: 'Payout', d: 'Every time a payout is sent, with the amount.' }
  };
  const certTabs = ['passed', 'funded', 'payout'].map((k) => ({
    label: CERT[k].label, on: certKey === k ? 'true' : 'false', cls: 'seg' + (certKey === k ? ' on' : ''), pick: () => c.set({ payoutsCert: k })
  }));
  const zoom = !!st.payoutsZoom;
  const cert = { kind: certKey, amount: payAmt, d: CERT[certKey].d, cls: 'cframe k-' + certKey, artCls: 'ce-art' + (zoom ? ' zoom' : ''),
    zoom, notZoom: !zoom, zoomLabel: zoom ? 'Show Whole Certificate' : 'Enlarge Certificate', zoomOn: zoom ? 'true' : 'false',
    toggle: () => c.set({ payoutsZoom: !zoom }) };

  // 3. Affiliates
  const tiers = AFF_TIERS.map(([name, how, rate, disc, bonus]) => ({
    name, how, rate, disc, bonus, hasBonus: !!bonus, ini: name[0], cls: 'tier m-' + payoutsMedal[name]
  }));
  const prime = c.plans.find((p) => p.id === 'prime') || c.plans[0];
  const z50 = prime.sizes.find((z) => z.size === 50000) || prime.sizes[0];
  const avg = c.off(prime, z50.price);
  const N = Math.min(150, Math.max(1, Number(st.payoutsN) || 1));
  const sales90 = N * 3;
  const tier = sales90 >= 250 ? AFF_TIERS[2] : sales90 >= 100 ? AFF_TIERS[1] : AFF_TIERS[0];
  const bonusUsd = tier[0] === 'Gold' ? 250 : 0;
  const comm = N * avg * tier[2] / 100;
  const total = Math.round(comm + bonusUsd);
  const onRange = (e) => c.set({ payoutsN: Number(e.target.value) });
  const setN = (v) => c.set({ payoutsN: Math.min(150, Math.max(1, v)) });
  const presets = [10, 30, 60, 100].map((v) => ({ v, on: N === v ? 'true' : 'false', cls: 'pre num' + (N === v ? ' on' : ''), pick: () => setN(v) }));
  const jump = (k) => (e) => { const r = e.currentTarget.closest('.af'); const el = r && r.querySelector('.tier.m-' + k); if (el && el.parentElement) { const sc = el.parentElement; sc.scrollBy({ left: el.getBoundingClientRect().left - sc.getBoundingClientRect().left - 20, behavior: 'smooth' }); } };
  const tierNav = AFF_TIERS.map(([name]) => ({ name, cls: 'tj m-' + payoutsMedal[name], go: jump(payoutsMedal[name]) }));
  const ladder = AFF_TIERS.map(([name, , rate]) => ({ name, rate, cls: 'lad m-' + payoutsMedal[name] + (name === tier[0] ? ' on' : '') }));
  const calc = {
    n: N, pct: ((N - 1) / 149 * 100).toFixed(2) + '%', sales90: n(sales90), tier: tier[0], rate: tier[2],
    avg: c.fmt(avg), comm: n(Math.round(comm)), total: n(total), hasBonus: !!bonusUsd, onRange, ladder, presets,
    dec: () => setN(N - 1), inc: () => setN(N + 1),
    tierCls: 'medal sm m-' + payoutsMedal[tier[0]], ini: tier[0][0]
  };
  const steps = [
    { n: '1', t: 'Share Your Code', d: 'Get your link and code from the Affiliates page and post it where traders listen to you.' },
    { n: '2', t: 'Buyers Save 5–10%', d: 'Your code takes 5% to 10% off their order, depending on your tier.' },
    { n: '3', t: 'You Earn 10–15% Cash', d: 'Cash commission on every order they pay for. Your tier goes up on its own.' }
  ];

  const img = { payout: c.img('payout'), history: c.img('history') };
  return { img, rules, caps, capTabs, capNote, certTabs, cert, tiers, calc, steps, tierNav };
}
