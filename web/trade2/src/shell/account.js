/* The Account sheet (phone header chip) and the Account screen (#/account): the same content. The chosen account with its
   rules in full, the other accounts to switch to, Portfolio, trading settings and theme, links to the dashboard and, in the preview, Demo
   States. It takes the place of the old bottom navigation. */

import { esc, on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd } from '../core/format.js';
import { sizeBadge } from '../core/sizeart.js';
import { mountSlots } from '../core/mounts.js';
import { phaseLabel, statusPill, nameText, acctNo } from '../accounts/parts.js';
import { navLinks } from './links.js';
import { initSettings, settingsHtml } from './screens.js';

const LINK_ICON = { Dashboard: ICON.grid, Accounts: ICON.wallet, Payouts: ICON.payout, Competitions: ICON.cup, 'Help Center': ICON.help };
const END = '<em aria-hidden="true">' + ICON.chevr + '</em>';

/* the header chip: size badge and balance, whole dollars, never rounded up */
export const chipHtml = () => '<button type="button" class="t2-acct" data-act="account" aria-haspopup="dialog"><span class="t2-acb" data-badge></span><b class="fig" data-chip></b>' + ICON.chev + '</button>';

export function initChip(root, ctx) {
  const el = root.querySelector('.t2-acct');
  if (!el) return () => {};
  const v = el.querySelector('[data-chip]');
  let drawn = null;
  const paint = () => {
    const a = ctx.account();
    const money = a ? (a.balance == null ? '\u2014' : usd(Math.trunc(a.balance), { d: 0 })) : 'Account';
    setText(v, money);
    const id = a ? a.id + a.status : '';
    if (id !== drawn) {
      drawn = id;
      el.querySelector('[data-badge]').innerHTML = a ? sizeBadge(a, 24, 'chip') : '';
    }
    el.setAttribute('aria-label', a ? 'Account: ' + nameText(a) + ', ' + acctNo(a) + ', balance ' + money : 'Account');
  };
  paint();
  return ctx.store.watch(['accounts', 'accountId'], paint);
}

export function openAccount(ctx) {
  ctx.sheet({ title: 'Account', mount: (el, c, opts) => mountAccount(el, ctx, opts) });
}

function themeRow(theme) {
  return '<div class="t2-card t2-prow"><span>Theme</span><div class="t2-seg" role="group" aria-label="Theme">' + ['dark', 'light'].map((t) => '<button data-theme-v="' + t + '" aria-pressed="' + (theme === t) + '">' + (t === 'dark' ? 'Dark' : 'Light') + '</button>').join('') + '</div></div>';
}

function linksHtml(ctx) {
  const app = navLinks().filter((l) => !l.current);
  const dash = app[0];
  const links = app.concat({ label: 'Help Center', href: dash && !dash.inert ? dash.href.replace(/\/$/, '') + '/help' : '#', inert: !dash || dash.inert });
  return '<nav class="t2-card t2-links" aria-label="FundedSky">' + links.map((l) => '<a href="' + l.href + '"' + (l.inert ? ' data-off="1"' : '') + '>' + LINK_ICON[l.label] + '<span>' + l.label + '</span>' + END + '</a>').join('')
    + (ctx.demo && ctx.demo.has(ctx) ? '<button type="button" data-am="demo">' + ICON.flask + '<span>Demo States (Preview)</span>' + END + '</button>' : '') + '</nav>';
}

/* opts.close is set in the sheet, where picking an account or a row closes it */
export function mountAccount(el, ctx, opts = {}) {
  let undoSlots = () => {};
  let undoSettings = () => {};
  let key = '';
  const close = () => { if (opts.close) opts.close(); };
  el.classList.add('t2-account');

  function build() {
    const s = ctx.store.get();
    undoSlots();
    undoSettings();
    const inn = s.session.signedIn;
    const others = s.accounts.filter((a) => a.id !== s.accountId);
    el.innerHTML = (inn
      ? '<section class="t2-card" data-mount="rules-card" data-variant="page"></section>'
        + (others.length ? '<div class="t2-card t2-accts" role="group" aria-label="Switch account"><h2>Switch Account</h2>' + others.map((a) => '<button type="button" data-pick="' + esc(a.id) + '"><span><b>' + esc(nameText(a)) + '</b><span class="mu">' + phaseLabel(a) + '</span></span><span class="t2-acv"><b class="fig" data-eq></b>' + (a.status !== 'active' ? statusPill(a) : '') + '</span></button>').join('') + '</div>' : '')
        + '<div class="t2-card t2-links"><a href="#/portfolio">' + ICON.wallet + '<span>Portfolio</span>' + END + '</a></div>'
      : '<div class="t2-card t2-out"><b>Sign In To Trade</b><p class="mu">Watch any market. Sign in to trade it with a free $50,000 Practice account.</p><button class="btn pri" data-am="signin">Sign In To Trade</button></div>')
      + settingsHtml(ctx) + themeRow(s.theme) + linksHtml(ctx);
    undoSlots = mountSlots(el, ctx);
    undoSettings = initSettings(el, ctx);
    paint();
  }

  function paint() {
    const s = ctx.store.get();
    for (const a of s.accounts) {
      const row = el.querySelector('[data-pick="' + CSS.escape(a.id) + '"]');
      if (!row) continue;
      setText(row.querySelector('[data-eq]'), usd(a.equity));
    }
  }

  const listKey = (s) => [s.session.signedIn, s.accountId].concat(s.accounts.map((a) => a.id + a.status)).join('|');
  key = listKey(ctx.store.get());
  build();
  const offs = [
    ctx.store.watch(['accounts', 'accountId', 'session'], (s) => { const k = listKey(s); if (k !== key) { key = k; build(); } else paint(); }),
    ctx.store.watch('theme', (s) => el.querySelectorAll('[data-theme-v]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeV === s.theme)))),
    on(el, 'click', '[data-pick]', (e, b) => { close(); ctx.store.set({ accountId: b.dataset.pick }); if (!opts.close) scrollTo(0, 0); }),
    on(el, 'click', '[data-theme-v]', (e, b) => ctx.store.set({ theme: b.dataset.themeV })),
    on(el, 'click', '[data-am="signin"]', () => { close(); ctx.signIn(); }),
    on(el, 'click', '[data-am="demo"]', () => { close(); if (ctx.demo) ctx.demo.open(ctx); }),
    on(el, 'click', '[data-off]', (e) => { e.preventDefault(); ctx.toast({ title: 'Not Linked In The Preview', body: 'On the live site this opens your FundedSky dashboard.' }); })
  ];
  return () => { offs.forEach((f) => f()); undoSlots(); undoSettings(); };
}
