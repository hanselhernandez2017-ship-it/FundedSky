/* AREA: accounts. Account switcher (switcher.js), rules card and phone rules strip (rules.js), status / Daily Loss banner
   (banner.js), the rules bar (rulesbar.js), the landscape pill (rulemeter.js), their notices (rulewatch.js), shared wording (parts.js) and the phone portfolio summary (below).
   Spec §3.2, §6.5, §10.2-8, §10.3, §10.5. */

import { setText } from '../core/dom.js';
import { usd } from '../core/format.js';
import { mountSwitcher } from './switcher.js';
import { mountRulesCard, mountRulesStrip } from './rules.js';
import { mountBanner } from './banner.js';
import { mountRuleMeter } from './rulemeter.js';
import { mountRulesBar } from './rulesbar.js';

/* ---------- phone portfolio summary (the shell draws the equity chart above it; Close All belongs to the tables) ---------- */
function mountSummary(el, ctx) {
  el.classList.add('ac-sum');
  el.innerHTML = '<span><span class="mu">Unrealized PnL</span><b class="num" data-u></b></span><span><span class="mu">Margin Used</span><b class="num" data-m></b></span>';
  const paint = () => {
    const a = ctx.account();
    el.hidden = !a;
    if (!a) return;
    const u = el.querySelector('[data-u]');
    setText(u, usd(a.unrealizedPnl, { sign: true }));
    u.className = 'num ' + ctx.fmt.tone(a.unrealizedPnl);
    setText(el.querySelector('[data-m]'), usd(a.marginUsed));
  };
  paint();
  return ctx.store.watch(['accounts', 'accountId'], paint);
}

export const MOUNTS = {
  'account-switcher': mountSwitcher,
  'rules-card': mountRulesCard,
  'rules-strip': mountRulesStrip,
  'rule-banner': mountBanner,
  /* desktop and phone: the rules bar; landscape: the one-number pill */
  rulemeter: (el, ctx, opts) => (['pill', 'land', 'landscape'].includes(opts.variant) ? mountRuleMeter : mountRulesBar)(el, ctx, opts),
  'portfolio-summary': mountSummary
};
