const INIT_payouts = { payoutsCaps: '', payoutsCert: 'payout', payoutsN: 30, payoutsZoom: false };
const payoutsMedal = { Bronze: 'b', Silver: 's', Gold: 'g' };
function S_payouts(c) {
  const st = c.st, n = c.n, FC = c.FC, IC = c.IC, CAT = c.CAT;
  const money = (v) => '$' + n(v);

  // 1. Payouts: rules, caps, facts, from each plan's own funded rules (Essential, Prime and Instant differ)
  const list = (a) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a.join(''));
  const nm = (p) => p.short || String(p.name || '').replace(/\s+Plan$/i, '');
  const FU = c.plans.map((p) => ({ p, f: p.sizes.map((z) => ((c.R(p.id, z.size) || {}).funded) || null).filter(Boolean) })).filter((x) => x.f.length);
  const allF = FU.flatMap((x) => x.f);
  const lo = (k) => Math.min(...allF.map((f) => f[k] || 0)), hi = (k) => Math.max(...allF.map((f) => f[k] || 0));
  const winDays = allF.length ? hi('winDays') : FC.winDays;
  const wdTxt = allF.length && lo('winDayMin') !== hi('winDayMin') ? money(lo('winDayMin')) + ' to ' + money(hi('winDayMin')) + ' (by account size)' : money(allF.length ? lo('winDayMin') : FC.winDayMin) + ' or more';
  const cons = FU.map((x) => ({ p: x.p, v: x.f[0].consistency }));
  const withC = cons.filter((x) => x.v); const noC = cons.filter((x) => !x.v);
  const consBig = withC.length ? Math.max(...withC.map((x) => x.v)) + '%' : 'None';
  const consD = (withC.length ? 'Your best day is at most ' + withC.map((x, i) => x.v + '%' + (i ? '' : ' of the profit in the cycle') + ' on ' + nm(x.p)).join(', ') + '.' : 'No best-day limit on funded accounts.') + (withC.length && noC.length ? ' ' + list(noC.map((x) => nm(x.p))) + ' has none.' : '');
  const split = allF.length ? lo('split') : FC.split;
  const firsts = FU.filter((x) => x.f[0].splitFirst > x.f[0].split);
  const splitD = 'You keep ' + split + '% of what you withdraw.' + (firsts.length ? ' Your first ' + list(firsts.map((x) => nm(x.p))) + ' payout is ' + firsts[0].f[0].splitFirst + '% yours.' : '');
  const buf = allF.length ? hi('buffer') : FC.cushion; const pMin = allF.length ? lo('payoutMin') : FC.payoutMin;
  const rules = [
    { big: String(winDays), t: 'Winning Days', d: winDays + ' winning days of ' + wdTxt + ' in the payout cycle.' },
    { big: consBig, t: 'Best Day Limit', d: consD },
    { big: money(pMin), t: 'Minimum Payout', d: 'Withdraw profit above the ' + money(buf) + ' buffer, from ' + money(pMin) + ' per request.' },
    { big: split + '%', t: 'Profit Split', d: splitD }
  ];
  const capPlan = FU.find((x) => x.p.id === st.payoutsCaps) || FU.find((x) => x.p.badge) || FU[0];
  const capOf = (z) => (c.R(capPlan.p.id, z) || {}).funded || {};
  const capSizes = capPlan.p.sizes.map((z) => z.size);
  const maxLife = Math.max(...capSizes.map((z) => capOf(z).lifetime || 0)) || 1;
  const caps = capSizes.map((z) => {
    const k = capOf(z);
    return { size: z, label: '$' + c.K(z), first: n(k.capFirst), later: n(k.capLater), life: k.lifetime ? n(k.lifetime) : 'No cap', w: Math.round(((k.lifetime || maxLife) / maxLife) * 100) + '%' };
  });
  const capTabs = FU.map((x) => ({
    label: nm(x.p), on: capPlan.p.id === x.p.id ? 'true' : 'false', cls: 'seg' + (capPlan.p.id === x.p.id ? ' on' : ''), pick: () => c.set({ payoutsCaps: x.p.id })
  }));
  const cf = capPlan.f[0];
  const capNote = (capPlan.p.kind === 'evaluation' ? nm(capPlan.p) + ' funded accounts, after you pass the evaluation.' : capPlan.p.name + ' caps, funded from day one.')
    + (cf.capFirst !== cf.capLater ? ' The first cap applies to payouts 1 to 3.' : ' The same cap applies to every payout.') + ' ' + cf.winDays + ' winning days' + (cf.consistency ? ' and a ' + cf.consistency + '% best day limit apply.' : ' apply, with no best day limit.');

  // 2. Certificates
  const certKey = ['passed', 'funded', 'payout'].includes(st.payoutsCert) ? st.payoutsCert : 'payout';
  const pz = (c.R('prime', 50000) || c.R(capPlan.p.id, capSizes[Math.min(1, capSizes.length - 1)]) || {}).funded || {};
  const payAmt = money(pz.capFirst || 0);
  const CERT = {
    passed: { label: 'Passed', d: 'When you pass an evaluation.' },
    funded: { label: 'Funded', d: 'When your funded account goes live.' },
    payout: { label: 'Payout', d: 'Every time a payout is sent, with the amount.' }
  };
  const certTabs = ['passed', 'funded', 'payout'].map((k) => ({
    label: CERT[k].label, on: certKey === k ? 'true' : 'false', cls: 'seg' + (certKey === k ? ' on' : ''), pick: () => c.set({ payoutsCert: k })
  }));
  const zoom = !!st.payoutsZoom;
  const cert = { kind: certKey, amount: payAmt, what: certKey === 'passed' ? '$50K Prime Evaluation' : '$50K Prime Funded Account', d: CERT[certKey].d, cls: 'cframe k-' + certKey, artCls: 'ce-art' + (zoom ? ' zoom' : ''),
    zoom, notZoom: !zoom, zoomLabel: zoom ? 'Show Whole Certificate' : 'Enlarge Certificate', zoomOn: zoom ? 'true' : 'false',
    toggle: () => c.set({ payoutsZoom: !zoom }) };

  // 3. Affiliates: tiers from Back Office › Affiliates. The sales needed for a tier is the "N+" in its description, as in server/affiliates.js.
  // No tier bonus is shown or counted: commission is the only thing paid.
  const need = (how) => { const m = String(how || '').match(/(\d[\d,]*)\s*\+/); return m ? Number(m[1].replace(/,/g, '')) : 0; };
  const T = AFF_TIERS.map((t) => ({ name: t[0], how: t[1], rate: t[2], disc: t[3], need: need(t[1]) }));
  const medal = (name, i) => payoutsMedal[name] || ['b', 's', 'g'][Math.min(i, 2)];
  const tiers = T.map((t, i) => ({ name: t.name, how: t.how, rate: t.rate, disc: t.disc, bonus: '', hasBonus: false, ini: t.name[0], cls: 'tier m-' + medal(t.name, i) }));
  const prime = c.plans.find((p) => p.id === 'prime') || c.plans[0];
  const z50 = prime.sizes.find((z) => z.size === 50000) || prime.sizes[0];
  const avg = c.off(prime, z50.price);
  const N = Math.min(150, Math.max(1, Number(st.payoutsN) || 1));
  const sales90 = N * 3;
  const ti = T.reduce((best, t, i) => (sales90 >= t.need ? i : best), 0);
  const tier = T[ti] || { name: '', rate: 0 };
  const comm = N * avg * tier.rate / 100;
  const total = Math.round(comm);
  const onRange = (e) => c.set({ payoutsN: Number(e.target.value) });
  const setN = (v) => c.set({ payoutsN: Math.min(150, Math.max(1, v)) });
  const presets = [10, 30, 60, 100].map((v) => ({ v, on: N === v ? 'true' : 'false', cls: 'pre num' + (N === v ? ' on' : ''), pick: () => setN(v) }));
  const jump = (k) => (e) => { const r = e.currentTarget.closest('.af'); const el = r && r.querySelector('.tier.m-' + k); if (el && el.parentElement) { const sc = el.parentElement; sc.scrollBy({ left: el.getBoundingClientRect().left - sc.getBoundingClientRect().left - 20, behavior: 'smooth' }); } };
  const tierNav = T.map((t, i) => ({ name: t.name, cls: 'tj m-' + medal(t.name, i), go: jump(medal(t.name, i)) }));
  const ladder = T.map((t, i) => ({ name: t.name, rate: t.rate, cls: 'lad m-' + medal(t.name, i) + (i === ti ? ' on' : '') }));
  const calc = {
    n: N, pct: ((N - 1) / 149 * 100).toFixed(2) + '%', sales90: n(sales90), tier: tier.name, rate: tier.rate,
    avg: c.fmt(avg), comm: n(Math.round(comm)), total: n(total), hasBonus: false, onRange, ladder, presets,
    dec: () => setN(N - 1), inc: () => setN(N + 1),
    tierCls: 'medal sm m-' + medal(tier.name, ti), ini: (tier.name || '?')[0]
  };
  const rng = (k) => { const v = T.map((t) => t[k]); const a = Math.min(...v), b = Math.max(...v); return a === b ? a + '%' : a + '–' + b + '%'; };
  const rngW = (k) => { const v = T.map((t) => t[k]); const a = Math.min(...v), b = Math.max(...v); return a === b ? a + '%' : a + '% to ' + b + '%'; };
  const steps = [
    { n: '1', t: 'Share Your Code', d: 'Get your link and code from the Affiliates page and post it where traders listen to you.' },
    { n: '2', t: 'Buyers Save ' + rng('disc'), d: 'Your code takes ' + rngW('disc') + ' off their order' + (T.length > 1 ? ', depending on your tier.' : '.') },
    { n: '3', t: 'You Earn ' + rng('rate') + ' Cash', d: 'Cash commission on every order they pay for.' + (T.length > 1 ? ' Your tier goes up on its own.' : '') }
  ];

  const img = { payout: c.img('payout'), history: c.img('history') };
  return { img, rules, caps, capTabs, capNote, certTabs, cert, tiers, calc, steps, tierNav };
}
