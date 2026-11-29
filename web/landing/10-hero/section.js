const INIT_hero = { heroMenu: false, heroPromoX: false };

const HERO_NAV = [['#top', 'Home'], ['#how', 'How It Works'], ['#platform', 'Dashboard'], ['#plans', 'Plans'], ['#packs', 'Packs'], ['#payouts', 'Payouts'], ['#faq', 'FAQ']];
const HERO_MENU = [['#top', 'Home'], ['#how', 'How It Works'], ['#platform', 'Dashboard'], ['#plans', 'Plans'], ['#packs', 'Packs'], ['#payouts', 'Payouts'], ['#rewards', 'Rewards'], ['#affiliates', 'Affiliates'], ['#faq', 'FAQ'], ['/login', 'Log In']];

// The phone menu: Esc closes it, and the page behind does not scroll while it is open
let hero_ui = { open: false, set: null };
if (typeof document !== 'undefined') document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && hero_ui.open && hero_ui.set) hero_ui.set({ heroMenu: false }); });

function S_hero(c) {
  const open = !!c.st.heroMenu;
  hero_ui = { open, set: c.set };
  if (typeof document !== 'undefined' && document.body) document.body.style.overflow = open ? 'hidden' : '';
  const promoOn = !!c.showPromo && !c.st.heroPromoX && !c.promoClosed;
  const close = () => c.set({ heroMenu: false });
  const FC = c.FC, EC = c.EC;
  const sizes = c.CAT.plans.filter((p) => p.active).flatMap((p) => p.sizes.map((z) => z.size));
  const maxK = c.K(Math.max(...sizes));
  const minK = c.K(Math.min(...sizes));
  const packMin = (c.CAT.packLadder && c.CAT.packLadder.tiers[0] && c.CAT.packLadder.tiers[0].n) || 2;
  const dayWord = (d) => (d === 1 ? 'day' : 'days');
  // per-plan rules (Essential and Prime differ): the split everyone keeps, the best first payout, the fastest pass, the winning-day range
  const all = c.plans.flatMap((p) => p.sizes.map((z) => c.R(p.id, z.size)).filter(Boolean));
  const fu = all.map((r) => r.funded || {});
  const split = fu.length ? Math.min(...fu.map((f) => f.split)) : FC.split;
  const first = fu.length ? Math.max(...fu.map((f) => f.splitFirst || f.split)) : split;
  const winDays = fu.length ? Math.max(...fu.map((f) => f.winDays || 0)) : FC.winDays;
  const wd = fu.map((f) => f.winDayMin).filter((v) => v > 0); const wdLo = wd.length ? Math.min(...wd) : FC.winDayMin, wdHi = wd.length ? Math.max(...wd) : FC.winDayMin;
  const payMin = fu.length ? Math.min(...fu.map((f) => f.payoutMin)) : FC.payoutMin;
  const ev = c.evalPlans.flatMap((p) => p.sizes.map((z) => c.R(p.id, z.size))).filter(Boolean);
  const minDays = ev.length ? Math.min(...ev.map((r) => r.minDays)) : EC.minDays;
  const firstPlan = (c.plans.find((p) => p.sizes.some((z) => { const r = c.R(p.id, z.size); return r && r.funded && r.funded.splitFirst > r.funded.split; })) || {}).short || '';
  return {
    showPromo: promoOn,
    barCls: (promoOn ? 'has-promo' : 'no-promo') + (open ? ' menu-on' : ''),
    // the offer bar can be closed; it stays closed for this promo (the checkout shares the choice)
    closePromo: () => { c.set({ heroPromoX: true }); if (c.dismissPromo) c.dismissPromo(); },
    promoTitle: c.PROMO ? c.PROMO.title : '',
    promoShort: c.PROMO ? c.PROMO.short : '',
    promoPct: c.PROMO ? c.PROMO.pct : '',
    promoCode: c.PROMO ? c.PROMO.code : '',
    nav: HERO_NAV.filter(([href]) => c.flags.packs || href !== '#packs').map(([href, label]) => ({ href, label })),
    menu: HERO_MENU.filter(([href]) => (c.flags.packs || (href !== '#packs' && href !== '#rewards'))).map(([href, label]) => (href === '/login' && c.me ? ['/app', 'Dashboard'] : [href, label])).map(([href, label]) => ({ href, label, go: close })),
    menuOpen: open,
    menuCls: open ? 'is-open' : '',
    menuLabel: open ? 'Close menu' : 'Open menu',
    toggle: () => c.set({ heroMenu: !open }),
    isLight: !!c.light,
    isDark: !c.light,
    themeTitle: c.light ? 'Switch to dark mode' : 'Switch to light mode',
    flipTheme: () => { const t = c.light ? 'dark' : 'light'; c.set({ lpTheme: t }); if (c.saveTheme) c.saveTheme(t); },
    // signed-in traders see their dashboard link instead of Log In
    acctHref: c.me ? '/app' : '/login',
    acctLabel: c.me ? 'Dashboard' : 'Log In',
    close,
    split,
    maxK,
    winDays,
    packMin,
    packTail: c.flags.packs && c.CAT.packLadder ? ', and every order of ' + packMin + ' or more accounts comes with packs.' : '.',
    fromPrice: c.fromPrice,
    dash: c.img('dash'),
    mdash: c.img('mdash'),
    stats: [
      { cls: 'is-hero', pre: '', v: String(split), unit: '%', k: 'Profit Split', s: first > split && firstPlan ? first + '% of your first ' + firstPlan + ' payout' : 'You keep it on every payout' },
      { cls: '', pre: '', v: String(winDays), unit: dayWord(winDays), k: 'To a Payout', s: 'Winning days of $' + c.n(wdLo) + (wdHi > wdLo ? '–$' + c.n(wdHi) + ', by size' : ' or more') },
      { cls: '', pre: '$', v: c.n(payMin), unit: '', k: 'Minimum Payout', s: 'The smallest payout you can request' },
      { cls: '', pre: '', v: String(minDays), unit: dayWord(minDays), k: 'Fastest Pass', s: 'Or skip it with Instant' },
      { cls: '', pre: '$', v: maxK, unit: '', k: 'Largest Account', s: 'Accounts from $' + minK + ' to $' + maxK },
    ],
  };
}
