/* Account switcher (spec §3.2): the top-bar button, its menu (desktop popover, phone sheet) with search, All / Funded /
   Challenges tabs, rule figures per account and Reset for Practice. */

import { esc, on, h, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd } from '../core/format.js';
import { paintEquity, hasEquity, dropEquity, isSample } from './equity.js';
import { phaseLabel, phaseSuffix, statusPill, readOnly, lossTone, whole, lossRoom } from './parts.js';

const TABS = [['all', 'All'], ['funded', 'Funded'], ['challenges', 'Challenges']];
const GROUPS = [['practice', 'Practice'], ['evaluation', 'Challenges'], ['funded', 'Funded']];

/* The chosen tab is remembered until the page is reloaded. */
const memory = { tab: 'all' };

export function confirmReset(ctx, id) {
  const a = ctx.account(id);
  if (!a) return;
  ctx.confirm({
    title: 'Reset Practice Account',
    body: 'Close all positions, cancel all orders and start again with ' + esc(usd(a.startBalance, { d: 0 })) + ' simulated?',
    yes: 'Reset',
    onYes: async () => {
      const r = await ctx.engine.resetPractice({ accountId: id });
      dropEquity(id);
      if (!r.ok) ctx.toast({ title: 'Could Not Reset', body: r.message, tone: 'no' });
      else if (id !== ctx.store.get().accountId) ctx.toast({ title: 'Practice Account Reset', tone: 'ok' });
    }
  });
}

function figures(a) {
  if (a.kind === 'practice') return 'No Rules';
  if (readOnly(a)) return 'Read Only';
  const r = a.rules;
  if (!r) return '';
  const fig = (label, value, tone) => '<span>' + label + ' <b class="num ' + tone + '">' + value + '</b></span>';
  return (r.dailyLoss ? fig('Daily Left', lossRoom(a, 'daily').left, lossTone(r.dailyLoss.used / r.dailyLoss.limit)) : '')
    + (r.maxLoss ? fig('Max Left', lossRoom(a, 'max').left, lossTone(r.maxLoss.used / r.maxLoss.limit)) : '')
    + (r.profitTarget ? fig('Target', whole(r.profitTarget.progress) + ' / ' + whole(r.profitTarget.target), '') : '');
}

function matches(a, q) {
  if (memory.tab === 'funded' && a.kind !== 'funded') return false;
  if (memory.tab === 'challenges' && a.kind !== 'evaluation') return false;
  if (!q) return true;
  const hay = [a.label, a.id, a.program || '', phaseLabel(a), a.kind === 'evaluation' ? 'challenge' : a.kind, a.status.replace('-', ' ')].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

function itemHtml(ctx, a) {
  const cur = a.id === ctx.store.get().accountId;
  return '<div class="ac-line' + (readOnly(a) ? ' off' : '') + '" data-line="' + esc(a.id) + '">'
    + '<button type="button" class="ac-item" data-acc="' + esc(a.id) + '" aria-current="' + cur + '">'
    + '<span class="ac-l1"><span class="pill sk">' + phaseLabel(a) + '</span><b class="ac-nm">' + esc(a.label) + '</b><b class="num ac-eq" data-eq></b></span>'
    + '<span class="ac-l2"><span class="mu num">' + esc(a.id) + '</span>' + statusPill(a) + '</span>'
    + '<span class="ac-l4"><span class="ac-l3" data-fig></span>' + (hasEquity(ctx) ? '<span class="ac-mini" data-graph></span>' : '') + '</span></button>'
    + (a.kind === 'practice' ? '<button type="button" class="btn sm ac-reset-btn" data-reset="' + esc(a.id) + '" aria-label="Reset ' + esc(a.label) + '">Reset</button>' : '')
    + '</div>';
}

/* The menu body, used by the popover and the sheet. opts: { onPick(), onReset(id), autofocus } */
function mountList(el, ctx, opts) {
  let query = '';
  el.classList.add('ac-menu');
  el.innerHTML = '<div class="ac-mh"><label class="ac-search">' + ICON.search + '<input type="search" placeholder="Search Accounts" aria-label="Search accounts" autocomplete="off" spellcheck="false" enterkeyhint="go"></label>'
    + '<div class="ac-tabs" role="tablist" aria-label="Account types">' + TABS.map(([k, l]) => '<button type="button" role="tab" data-tab-acc="' + k + '" aria-selected="' + (k === memory.tab) + '">' + l + '</button>').join('') + '</div></div>'
    + '<div class="ac-list" aria-label="Accounts"></div>' + (isSample(ctx) ? '<p class="ac-foot mu">Sample history in the small charts.</p>' : '');
  const listEl = el.querySelector('.ac-list');
  const input = el.querySelector('input');
  let key = '';

  function shown() {
    const all = ctx.store.get().accounts;
    const q = query.trim();
    const out = [];
    for (const [kind, label] of GROUPS) {
      const g = all.filter((a) => a.kind === kind && matches(a, q)).sort((a, b) => Number(readOnly(a)) - Number(readOnly(b)));
      if (g.length) out.push([label, g]);
    }
    return out;
  }

  function paint() {
    const groups = shown();
    const next = ctx.store.get().accountId + '|' + memory.tab + '|' + query + '|' + groups.map(([, g]) => g.map((a) => a.id + a.status).join()).join();
    if (next !== key) {
      key = next;
      const focused = listEl.contains(document.activeElement) ? document.activeElement.getAttribute('data-acc') : null;
      listEl.innerHTML = groups.length
        ? groups.map(([label, g]) => '<div class="ac-grp">' + label + '</div>' + g.map((a) => itemHtml(ctx, a)).join('')).join('')
        : '<div class="empty"><b>' + (query.trim() ? 'No Accounts Match \u2018' + esc(query.trim()) + '\u2019' : memory.tab === 'funded' ? 'No Funded Accounts Yet' : 'No Challenges Yet') + '</b></div>';
      if (focused) { const f = listEl.querySelector('[data-acc="' + CSS.escape(focused) + '"]'); if (f) f.focus(); }
    }
    for (const [, g] of groups) {
      for (const a of g) {
        const line = listEl.querySelector('[data-line="' + CSS.escape(a.id) + '"]');
        if (!line) continue;
        setText(line.querySelector('[data-eq]'), usd(a.equity));
        paintEquity(ctx, line.querySelector('[data-graph]'), a, { w: 76, h: 24 });
        const f = line.querySelector('[data-fig]');
        const html = figures(a);
        if (f.dataset.html !== html) { f.dataset.html = html; f.innerHTML = html; }
      }
    }
  }

  function pick(id) {
    ctx.store.set({ accountId: id });
    opts.onPick();
  }

  const items = () => [...listEl.querySelectorAll('.ac-item')];
  const offs = [
    on(el, 'input', 'input', () => { query = input.value; paint(); }),
    on(el, 'click', '[data-tab-acc]', (e, b) => { memory.tab = b.dataset.tabAcc; el.querySelectorAll('[data-tab-acc]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); paint(); }),
    on(el, 'click', '[data-acc]', (e, b) => pick(b.dataset.acc)),
    on(el, 'click', '[data-reset]', (e, b) => opts.onReset(b.dataset.reset)),
    on(el, 'keydown', 'input', (e) => { if (e.key === 'Enter') { e.preventDefault(); const f = items()[0]; if (f) pick(f.dataset.acc); } }),
    on(el, 'keydown', '.ac-menu, input, .ac-item', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const all = items();
      if (!all.length) return;
      e.preventDefault();
      const i = all.indexOf(document.activeElement);
      if (i <= 0 && e.key === 'ArrowUp') { input.focus(); return; }
      all[i < 0 ? 0 : Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))].focus();
    }),
    ctx.store.watch(['accounts', 'accountId'], paint)
  ];
  paint();
  if (opts.autofocus) setTimeout(() => input.focus({ preventScroll: true }), 0);
  return () => offs.forEach((f) => f());
}

export function openAccountSheet(ctx) {
  ctx.sheet({
    title: 'Switch Account',
    mount: (el, c, o) => mountList(el, ctx, { onPick: o.close, onReset: (id) => { o.close(); confirmReset(ctx, id); }, autofocus: ctx.store.get().layout !== 'phone' })
  });
}

export function mountSwitcher(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  el.classList.add('ac-sw');
  let pop = null;
  let popUndo = () => {};
  const btnHtml = (a) => (a
    ? (phone ? '<span class="pill sk">' + phaseLabel(a) + '</span><b class="ac-nm">' + esc(a.label) + '</b><b data-v></b><span class="mu num ac-id">' + esc(a.id) + '</span>' : '<span class="ac-bl"><span class="ac-nm">' + esc(a.label) + '</span>' + (phaseSuffix(a) ? '<span class="ac-ph">\u00b7 ' + phaseSuffix(a) + '</span>' : '') + '</span><b data-v></b>') + (a.status !== 'active' ? statusPill(a) : '')
    : '<b>No Account</b>') + ICON.chev;
  el.innerHTML = '<button type="button" class="ac-btn' + (phone ? ' ph' : '') + '" aria-haspopup="dialog" aria-expanded="false"></button>';
  const btn = el.querySelector('.ac-btn');
  let key = null;
  const paint = () => {
    const a = ctx.account();
    const next = a ? a.id + a.status : '';
    if (next !== key) { key = next; btn.innerHTML = btnHtml(a); btn.title = a ? a.label + ' · ' + a.id : ''; }
    if (a) setText(btn.querySelector('[data-v]'), usd(a.equity));
  };
  paint();
  const close = (refocus) => {
    if (!pop) return;
    popUndo();
    pop.remove();
    pop = null;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', esckey, true);
    if (refocus) btn.focus();
  };
  const outside = (e) => { if (pop && !el.contains(e.target)) close(); };
  const esckey = (e) => { if (e.key === 'Escape' && pop) { e.preventDefault(); e.stopPropagation(); close(true); } };
  const offs = [
    on(el, 'click', '.ac-btn', () => {
      if (phone) { openAccountSheet(ctx); return; }
      if (pop) { close(); return; }
      pop = h('<div class="ac-pop" role="dialog" aria-label="Switch account"><div></div></div>');
      el.appendChild(pop);
      btn.setAttribute('aria-expanded', 'true');
      popUndo = mountList(pop.firstElementChild, ctx, { onPick: () => close(true), onReset: (id) => { close(true); confirmReset(ctx, id); }, autofocus: true });
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', esckey, true);
    }),
    on(el, 'focusout', '.ac-pop', (e) => { if (pop && e.relatedTarget && !el.contains(e.relatedTarget)) close(); }),
    ctx.store.watch(['accounts', 'accountId'], paint)
  ];
  return () => { close(); offs.forEach((f) => f()); };
}
