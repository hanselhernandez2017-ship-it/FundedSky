/* Account switcher (spec §3.2): the top-bar button, its menu (desktop popover, phone sheet) with search, All / Funded /
   Challenges tabs, rule figures per account and Reset for Practice. */

import { esc, on, h, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd } from '../core/format.js';
import { sizeBadge } from '../core/sizeart.js';
import { hasRisk, openRiskSettings } from './risk.js';
import { copyPill } from '../copy/pills.js';
import { groupFor, onCount, noOf, copyShown } from '../copy/state.js';
import { PHONE_BADGE_KEEPS_DAILY_LEFT } from '../copy/text.js';
import { phaseLabel, phaseSuffix, statusPill, readOnly, lossTone, whole, lossRoom, nameHtml, nameText, acctNo, balanceText } from './parts.js';

const TABS = [['all', 'All'], ['funded', 'Funded'], ['challenges', 'Challenges']];
const GROUPS = [['practice', 'Practice'], ['evaluation', 'Challenges'], ['funded', 'Funded']];

const pillOf = (ctx, a) => { const L = a.copy && ctx.account('T' + a.copy.leaderId); return copyPill(a, L ? acctNo(L) : ''); };
/* the badge of an account in a Copy Trading group takes the place of "Active"; any other status stays beside it */
const badges = (ctx, a) => {
  const cp = pillOf(ctx, a);
  return cp ? '<span class="ac-st">' + cp + (a.status !== 'active' ? statusPill(a) : '') + '</span>' : statusPill(a);
};
const copyKey = (a) => (a.copy ? a.copy.role + a.copy.on + a.copy.status + a.copy.scale : '');

/* the Copy Trading entry: what it does, or the state of the group of the account on screen */
function copyEntry(ctx) {
  const g = groupFor(ctx, ctx.account());
  let pill = '';
  let text = 'Copy orders between your own accounts';
  if (g && g.leader) {
    const no = noOf(ctx, g.leader);
    const n = onCount(g);
    pill = g.status === 'paused' ? '<span class="pill wa">Paused</span>' : '<span class="pill sk">On</span>';
    text = g.status !== 'paused' ? no + ' leads \u00b7 copying to ' + n + (n === 1 ? ' account' : ' accounts')
      : g.leader.accountStatus !== 'active' ? 'Paused \u00b7 ' + no + ' can\u2019t trade. Pick a new leader' : 'Paused \u00b7 ' + no + ' leads';
  }
  return ICON.copy + '<span><b>Copy Trading' + pill + '</b><small>' + esc(text) + '</small></span>' + ICON.chevr;
}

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
  const hay = [a.label, a.id, acctNo(a), a.program || '', phaseLabel(a), a.kind === 'evaluation' ? 'challenge' : a.kind, a.status.replace('-', ' ')].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

function itemHtml(ctx, a) {
  const cur = a.id === ctx.store.get().accountId;
  return '<div class="ac-line' + (readOnly(a) ? ' off' : '') + '" data-line="' + esc(a.id) + '">'
    + '<button type="button" class="ac-item" data-acc="' + esc(a.id) + '" aria-current="' + cur + '">'
    + sizeBadge(a, 28, 'menu')
    + '<span class="ac-body"><span class="ac-l1"><b class="ac-full">' + nameHtml(a, true) + '</b><span class="ac-money"><span class="ac-lab">Balance</span><b class="num ac-eq" data-eq></b></span></span>'
    + '<span class="ac-l2"><span class="mu num">' + esc(acctNo(a)) + '</span><span class="pill sk">' + phaseLabel(a) + '</span>' + badges(ctx, a) + '</span>'
    + '<span class="ac-l3" data-fig></span></span></button>'
    + (a.kind === 'practice' ? '<button type="button" class="btn sm ac-reset-btn" data-reset="' + esc(a.id) + '" aria-label="Reset ' + esc(a.label) + '">Reset</button>' : '')
    + '</div>';
}

/* The menu body, used by the popover and the sheet. opts: { onPick(), onReset(id), onRisk(), autofocus } */
function mountList(el, ctx, opts) {
  let query = '';
  el.classList.add('ac-menu');
  el.innerHTML = '<div class="ac-mh"><label class="ac-search">' + ICON.search + '<input type="search" placeholder="Search Accounts" aria-label="Search accounts" autocomplete="off" spellcheck="false" enterkeyhint="go"></label>'
    + '<div class="ac-tabs" role="tablist" aria-label="Account types">' + TABS.map(([k, l]) => '<button type="button" role="tab" data-tab-acc="' + k + '" aria-selected="' + (k === memory.tab) + '">' + l + '</button>').join('') + '</div></div>'
    + '<div class="ac-list" aria-label="Accounts"></div>'
    + '<div class="ac-pinned">' + (opts.onCopy && ctx.openCopy ? '<button type="button" class="ac-copyb" data-copy></button>' : '')
    + (opts.onRisk && hasRisk(ctx, ctx.account()) ? '<button type="button" class="ac-more ac-riskb" data-risk>' + ICON.lock + '<span>Risk Settings<small class="mu">Your own loss limit, profit lock, trade limit and Lock Me Out for this account</small></span>' + ICON.chevr + '</button>' : '') + '</div>';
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
    const next = ctx.store.get().accountId + '|' + memory.tab + '|' + query + '|' + groups.map(([, g]) => g.map((a) => a.id + a.status + copyKey(a)).join()).join();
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
        setText(line.querySelector('[data-eq]'), balanceText(a));
        const f = line.querySelector('[data-fig]');
        const html = figures(a);
        if (f.dataset.html !== html) { f.dataset.html = html; f.innerHTML = html; }
      }
    }
    const entry = el.querySelector('[data-copy]');
    if (entry) { const html = copyEntry(ctx); if (entry.dataset.html !== html) { entry.dataset.html = html; entry.innerHTML = html; } entry.hidden = !copyShown(ctx); }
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
    on(el, 'click', '[data-risk]', () => opts.onRisk()),
    on(el, 'click', '[data-copy]', () => opts.onCopy()),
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
    ctx.store.watch(['accounts', 'accountId', 'copy'], paint)
  ];
  paint();
  if (opts.autofocus) setTimeout(() => input.focus({ preventScroll: true }), 0);
  return () => offs.forEach((f) => f());
}

export function openAccountSheet(ctx) {
  ctx.sheet({
    title: 'Switch Account',
    mount: (el, c, o) => mountList(el, ctx, { onPick: o.close, onReset: (id) => { o.close(); confirmReset(ctx, id); }, onRisk: () => { o.close(); openRiskSettings(ctx); }, onCopy: () => { o.close(); ctx.openCopy(); }, autofocus: ctx.store.get().layout !== 'phone' })
  });
}

/* ---------- phone: the account bar at the top of the Trade screen and the list that drops from it ---------- */
const stateSlot = (a) => (a.status !== 'active' ? statusPill(a) : '');

/* Daily Left, or Max Left on an account with no daily rule; nothing for Practice and read-only accounts */
function ruleLine(a) {
  const r = a.rules;
  if (!r || readOnly(a)) return '';
  const key = r.dailyLoss ? 'daily' : r.maxLoss ? 'max' : '';
  if (!key) return '';
  const rule = key === 'daily' ? r.dailyLoss : r.maxLoss;
  return (key === 'daily' ? 'Daily Left ' : 'Max Left ') + '<b class="num ' + lossTone(rule.used / rule.limit) + '">' + lossRoom(a, key).left + '</b>';
}

function mountDrop(el, ctx, opts) {
  el.classList.add('ac-drop');
  let key = '';
  function paint() {
    const s = ctx.store.get();
    const groups = GROUPS.map(([kind]) => s.accounts.filter((a) => a.kind === kind).sort((a, b) => Number(readOnly(a)) - Number(readOnly(b))));
    const list = [].concat(...groups);
    const next = s.accountId + '|' + list.map((a) => a.id + a.status + copyKey(a)).join();
    if (next !== key) {
      key = next;
      el.innerHTML = '<div role="group" aria-label="Accounts">' + list.map((a) => '<button type="button" class="ac-row2" data-acc="' + esc(a.id) + '" aria-current="' + (a.id === s.accountId) + '"' + (a.id === s.accountId ? ' autofocus' : '') + '>'
        + '<span class="ac-tick" aria-hidden="true">' + (a.id === s.accountId ? ICON.check : '') + '</span>'
        + sizeBadge(a, 28, 'drop')
        + '<span class="ac-r1"><b class="ac-full">' + nameHtml(a, true) + '</b><span class="ac-money"><span class="ac-lab">Balance</span><b class="num ac-eq" data-eq></b></span></span>'
        + '<span class="ac-r2"><span class="ac-no mu num">' + esc(acctNo(a)) + '</span><span class="pill sk">' + phaseLabel(a) + '</span>' + pillOf(ctx, a) + stateSlot(a) + '<span class="ac-left mu' + (a.copy ? ' l3' : '') + '" data-left></span></span></button>').join('') + '</div>'
        + (ctx.openCopy ? '<button type="button" class="ac-copyb" data-copy></button>' : '')
        + '<button type="button" class="ac-more" data-more>Account Details And Settings' + ICON.chevr + '</button>'
        + (hasRisk(ctx, ctx.account()) ? '<button type="button" class="ac-more" data-risk>Risk Settings' + ICON.chevr + '</button>' : '');
    }
    for (const a of list) {
      const row = el.querySelector('[data-acc="' + CSS.escape(a.id) + '"]');
      setText(row.querySelector('[data-eq]'), balanceText(a));
      const left = row.querySelector('[data-left]');
      const html = a.copy && !PHONE_BADGE_KEEPS_DAILY_LEFT ? '' : ruleLine(a);
      if (left.dataset.html !== html) { left.dataset.html = html; left.innerHTML = html; }
      left.hidden = !html;
    }
    const entry = el.querySelector('[data-copy]');
    if (entry) { const html = copyEntry(ctx); if (entry.dataset.html !== html) { entry.dataset.html = html; entry.innerHTML = html; } entry.hidden = !copyShown(ctx); }
  }
  const offs = [
    on(el, 'click', '[data-acc]', (e, b) => { opts.close(); ctx.store.set({ accountId: b.dataset.acc }); }),
    on(el, 'click', '[data-more]', () => { opts.close(); if (ctx.openAccount) ctx.openAccount(); }),
    on(el, 'click', '[data-risk]', () => { opts.close(); openRiskSettings(ctx); }),
    on(el, 'click', '[data-copy]', () => { opts.close(); ctx.openCopy(); }),
    ctx.store.watch(['accounts', 'accountId', 'copy'], paint)
  ];
  paint();
  return () => offs.forEach((f) => f());
}

function mountBar(el, ctx) {
  el.classList.add('ac-barslot');
  let close = null;
  let key = null;
  const inn = ctx.store.get().session.signedIn;
  el.innerHTML = inn ? '<button type="button" class="ac-bar2" aria-haspopup="dialog" aria-expanded="false"></button>'
    : '<div class="ac-bar2 out"><span class="logo" role="img" aria-label="SkyX"><img class="skx" src="/static/x-word-48.png?v=2" srcset="/static/x-word-48.png?v=2 1x, /static/x-word-72.png?v=2 2x, /static/x-word-96.png?v=2 3x" alt=""></span><button type="button" class="btn sm pri" data-act="signin">Sign In</button></div>';
  if (!inn) return () => {};
  const btn = el.querySelector('.ac-bar2');
  const paint = () => {
    const a = ctx.account();
    const next = a ? a.id + a.status : '';
    if (next !== key) {
      key = next;
      btn.innerHTML = (a ? sizeBadge(a, 32, 'bar') + '<span class="ac-who"><b class="ac-full">' + nameHtml(a, true) + '</b><span class="ac-idl"><span class="ac-no mu num">' + esc(acctNo(a)) + '</span>' + (a.status !== 'active' ? statusPill(a) : '<span class="ac-ph2 mu">\u00b7 ' + phaseLabel(a) + '</span>') + '</span></span><span class="ac-money col"><span class="ac-lab">Balance</span><b class="num ac-bal" data-v></b></span>' : '<span class="ac-who"><b>No Account</b></span>') + ICON.chev;
    }
    if (a) setText(btn.querySelector('[data-v]'), balanceText(a));
  };
  paint();
  /* turning the phone moves the bar, so the list is put away */
  const turn = matchMedia('(orientation: landscape)');
  const turned = () => { if (close) close(); };
  turn.addEventListener('change', turned);
  const offs = [
    on(el, 'click', 'button.ac-bar2', () => {
      if (close) { close(); return; }
      btn.setAttribute('aria-expanded', 'true');
      close = ctx.sheet({ title: 'Switch Account', drop: el, mount: (body, c, o) => mountDrop(body, ctx, o), onClose: () => { close = null; btn.setAttribute('aria-expanded', 'false'); } });
    }),
    ctx.store.watch(['accounts', 'accountId'], paint)
  ];
  return () => { turn.removeEventListener('change', turned); if (close) close(); offs.forEach((f) => f()); };
}

export function mountSwitcher(el, ctx, opts) {
  if (opts.variant === 'bar') return mountBar(el, ctx);
  const phone = opts.variant === 'phone';
  el.classList.add('ac-sw');
  let pop = null;
  let popUndo = () => {};
  const btnHtml = (a) => (a
    ? sizeBadge(a, phone ? 32 : 24, phone ? 'port' : 'btn')
      + '<span class="ac-who"><span class="ac-bl"><b class="ac-full">' + nameHtml(a, phone) + '</b>' + (!phone && phaseSuffix(a) ? '<span class="ac-ph">\u00b7 ' + phaseSuffix(a) + '</span>' : '') + '</span>'
      + '<span class="ac-idl"><span class="ac-no mu num">' + esc(acctNo(a)) + '</span>' + (phone && a.status === 'active' ? '<span class="ac-ph2 mu">\u00b7 ' + phaseLabel(a) + '</span>' : '') + '</span></span>'
      + '<span class="ac-money' + (phone ? ' col' : '') + '"><span class="ac-lab">Balance</span><b class="num" data-v></b></span>' + (a.status !== 'active' ? statusPill(a) : '')
    : '<b>No Account</b>') + ICON.chev;
  el.innerHTML = '<button type="button" class="ac-btn' + (phone ? ' ph' : '') + '" aria-haspopup="dialog" aria-expanded="false"></button>';
  const btn = el.querySelector('.ac-btn');
  let key = null;
  const paint = () => {
    const a = ctx.account();
    const next = a ? a.id + a.status : '';
    if (next !== key) { key = next; btn.innerHTML = btnHtml(a); btn.title = a ? nameText(a) + ' · ' + acctNo(a) : ''; }
    if (a) setText(btn.querySelector('[data-v]'), balanceText(a));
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
      popUndo = mountList(pop.firstElementChild, ctx, { onPick: () => close(true), onReset: (id) => { close(true); confirmReset(ctx, id); }, onRisk: () => { close(false); openRiskSettings(ctx); }, onCopy: () => { close(false); ctx.openCopy(); }, autofocus: true });
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', esckey, true);
    }),
    on(el, 'focusout', '.ac-pop', (e) => { if (pop && e.relatedTarget && !el.contains(e.relatedTarget)) close(); }),
    ctx.store.watch(['accounts', 'accountId'], paint)
  ];
  return () => { close(); offs.forEach((f) => f()); };
}
