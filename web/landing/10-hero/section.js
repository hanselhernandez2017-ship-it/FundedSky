const INIT_hero = { heroMenu: false, heroPromoX: false };

const HERO_NAV = [['#top', 'Home'], ['#how', 'How It Works'], ['#platform', 'Dashboard'], ['#plans', 'Plans'], ['#packs', 'Packs'], ['#payouts', 'Payouts'], ['#faq', 'FAQ']];
const HERO_MENU = [['#top', 'Home'], ['#how', 'How It Works'], ['#platform', 'Dashboard'], ['#plans', 'Plans'], ['#packs', 'Packs'], ['#payouts', 'Payouts'], ['#rewards', 'Rewards'], ['#affiliates', 'Affiliates'], ['#faq', 'FAQ'], ['/login', 'Log In']];

function S_hero(c) {
  const open = !!c.st.heroMenu;
  const promoOn = !!c.showPromo && !c.st.heroPromoX && !c.promoClosed;
  const close = () => c.set({ heroMenu: false });
  const FC = c.FC, EC = c.EC;
  const sizes = c.CAT.plans.filter((p) => p.active).flatMap((p) => p.sizes.map((z) => z.size));
  const maxK = c.K(Math.max(...sizes));
  const minK = c.K(Math.min(...sizes));
  const packMin = (c.CAT.packLadder && c.CAT.packLadder.tiers[0] && c.CAT.packLadder.tiers[0].n) || 2;
  const dayWord = (d) => (d === 1 ? 'day' : 'days');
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
    split: FC.split,
    maxK,
    winDays: FC.winDays,
    packMin,
    packTail: c.flags.packs && c.CAT.packLadder ? ', and every order of ' + packMin + ' or more accounts comes with packs.' : '.',
    fromPrice: c.fromPrice,
    dash: c.img('dash'),
    mdash: c.img('mdash'),
    stats: [
      { cls: 'is-hero', pre: '', v: String(FC.split), unit: '%', k: 'Profit Split', s: 'You keep it on every payout' },
      { cls: '', pre: '', v: String(FC.winDays), unit: dayWord(FC.winDays), k: 'To a Payout', s: 'Winning days of $' + c.n(FC.winDayMin) + ' or more' },
      { cls: '', pre: '$', v: c.n(FC.payoutMin), unit: '', k: 'Minimum Payout', s: 'The smallest payout you can request' },
      { cls: '', pre: '', v: String(EC.minDays), unit: dayWord(EC.minDays), k: 'Fastest Pass', s: 'Or skip it with Instant' },
      { cls: '', pre: '$', v: maxK, unit: '', k: 'Largest Account', s: 'Accounts from $' + minK + ' to $' + maxK },
    ],
  };
}
