/* Account banner (spec §6.4, §10.3): a status that limits trading (not dismissible), or Daily Loss 75% or more used.
   The Daily Loss warning can be hidden for 1 hour. It comes back sooner if usage rises 5 points or turns red (90%), and
   after the 00:00 UTC reset. Dismissals are saved per account in localStorage "fs.t2.dlwarn". */

import { on, esc, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd, countdown, lossPct } from '../core/format.js';
import { navLinks } from '../shell/links.js';
import { WARN_AT, DANGER_AT } from './parts.js';
import { openAccountSheet } from './switcher.js';
import { watchRules } from './rulewatch.js';
import { openRiskSettings } from './risk.js';

const KEY = 'fs.t2.dlwarn';
const HOUR = 3600e3;

/* kept in memory too, for private mode */
let dismissed = null;

function load() {
  if (dismissed) return dismissed;
  try { dismissed = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { dismissed = {}; }
  return dismissed;
}

function dismiss(a, now) {
  const d = load();
  d[a.id] = { at: now, used: a.rules.dailyLoss.used / a.rules.dailyLoss.limit, resetsAt: a.rules.dailyLoss.resetsAt };
  try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) { /* ignore */ }
}

function hidden(a, used, now) {
  const d = load()[a.id];
  if (!d || d.resetsAt !== a.rules.dailyLoss.resetsAt) return false;
  if (now - d.at >= HOUR) return false;
  if (used >= d.used + 0.05 - 1e-9) return false;
  return !(d.used < DANGER_AT && used >= DANGER_AT);
}

function dashboardLink(label) {
  const l = navLinks().find((x) => x.label === 'Dashboard');
  return l ? '<a class="btn sm" href="' + esc(l.href) + '"' + (l.inert ? ' data-inert="1"' : '') + '>' + label + '</a>' : '';
}

/* -> { tone, icon, lead, body, actions, close } or null */
function model(a, now) {
  const dl = a.rules && a.rules.dailyLoss;
  const resetIn = dl ? countdown(dl.resetsAt - now) : '';
  const switchBtn = '<button type="button" class="btn sm" data-act="switch">Switch Account</button>';
  if (a.status === 'breached') return { tone: 'no', icon: ICON.warn, lead: 'Account Breached.', body: (a.statusReason || '') + ' This account is read only.', actions: switchBtn + dashboardLink('Open Dashboard') };
  if (a.status === 'passed') return { tone: 'sk', icon: ICON.check, lead: 'Account Passed.', body: (a.statusReason || '') + ' This account is read only. Your next step opens from your dashboard.', actions: switchBtn + dashboardLink('Open Dashboard') };
  if (a.status === 'halted' && a.opening) return { tone: a.opening === 'setup' ? 'no' : 'wa', icon: ICON.warn, lead: (a.opening === 'setup' ? 'Setup Problem' : 'Opening') + '.', body: a.statusReason || '', actions: dashboardLink('Open Dashboard') };
  if (a.status === 'halted') {
    return { tone: 'wa', icon: ICON.warn, lead: a.stop === 'pause' ? 'Trading Paused.' : 'Trading Halted.', body: a.statusReason || 'No new orders for now. You can still cancel orders.', actions: '' };
  }
  if (a.status === 'payout-review') return { tone: 'mu', icon: ICON.lock, lead: 'Payout Review: Close Only.', body: a.statusReason || 'You can reduce or close positions, but not open new ones.', actions: '' };
  /* the trader's own lock (Risk Settings); never a breach */
  const pl = a.status === 'close-only' && a.personal && a.personal.locked && a.personal.lock && a.statusReason === a.personal.lock.msg ? a.personal.lock : null;
  if (pl) return { tone: 'wa', icon: ICON.lock, lead: (pl.why === 'out' ? 'Lock Me Out Is On' : 'Locked By ' + pl.title) + '.', body: 'New trades are locked until ' + new Date(pl.until).toISOString().slice(11, 16) + ' UTC (in ' + countdown(pl.until - now) + '). You can still close positions, set take profit and stop loss, and cancel orders. This is your own setting and it does not fail the account.' + (a.personal.flatPending ? ' Some positions could not be closed yet; they close as soon as prices allow.' : ''), actions: '<button type="button" class="btn sm" data-act="risk">Risk Settings</button>' };
  if (a.status === 'close-only') return { tone: 'mu', icon: ICON.lock, lead: 'Close Only.', body: a.statusReason || 'You can reduce or close positions, but not open new ones.', actions: '' };
  if (!dl || dl.stale) return null;
  const used = dl.used / dl.limit;
  if (used < WARN_AT || hidden(a, used, now)) return null;
  return { tone: used >= DANGER_AT ? 'no' : 'wa', icon: ICON.warn, lead: 'Daily Loss ' + lossPct(used) + '% Used.',
    body: usd(dl.left) + ' left today. If equity falls to ' + usd(dl.floor) + ' before 00:00 UTC (in ' + resetIn + '), ' + 'the account is breached.', actions: '', close: true };
}

export function mountBanner(el, ctx, opts) {
  el.classList.add('ac-bslot');
  if (opts.variant === 'phone') el.classList.add('ph');
  let key = '';
  watchRules(ctx);
  const paint = () => {
    const a = ctx.store.get().session.signedIn ? ctx.account() : null;
    const m = a ? model(a, ctx.now()) : null;
    const next = m ? [a.id, a.status, m.tone, m.close ? 'w' : '', m.actions].join('|') : '';
    if (next !== key) {
      key = next;
      el.hidden = !m;
      el.innerHTML = m ? '<div class="ac-banner ' + m.tone + '" role="status">' + m.icon + '<div class="ac-bt"><p><b data-lead></b> <span data-body></span></p>' + (m.actions ? '<div class="ac-ba">' + m.actions + '</div>' : '') + '</div>'
        + (m.close ? '<button type="button" class="ac-bx" data-act="dismiss" aria-label="Hide this warning for 1 hour" title="Hide For 1 Hour">' + ICON.close + '</button>' : '') + '</div>' : '';
    }
    if (!m) { el.hidden = true; return; }
    setText(el.querySelector('[data-lead]'), m.lead);
    setText(el.querySelector('[data-body]'), m.body.trim());
  };
  paint();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], paint),
    on(el, 'click', '[data-act="dismiss"]', () => { const a = ctx.account(); if (a && a.rules) { dismiss(a, ctx.now()); paint(); } }),
    on(el, 'click', '[data-act="switch"]', () => openAccountSheet(ctx)),
    on(el, 'click', '[data-act="risk"]', () => openRiskSettings(ctx))
  ];
  const t = setInterval(paint, 1000);
  return () => { clearInterval(t); offs.forEach((f) => f()); };
}
