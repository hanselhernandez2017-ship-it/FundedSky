/* Order templates (store key `templates`, saved): a row of chips at the top of the ticket. A template keeps a side-agnostic
   setup: size mode and value, leverage, TP / SL as a distance from the entry (% change of price) and the order type, never the
   side or a price. Tap applies; hold or right-click renames or deletes. Up to 8. None ship by default.
   Template: { id, name, sizeMode: 'coin'|'usd'|'risk', riskIn?: 'usd'|'pct', size|null, usdAt|null, market, base, leverage|null,
               tpPct|null, slPct|null, type } */

import { esc, on } from '../core/dom.js';
import { num, orderUsd as usd, TYPE_LABEL } from '../core/format.js';

export const MAX_TEMPLATES = 8;
const NAME_MAX = 24;
const HOLD_MS = 550;

const list = (ctx) => ctx.store.get().templates || [];

/* "0.1000 BTC · 10× · Limit · TP 2% / SL 1%" */
export function describeTemplate(t) {
  const parts = [];
  if (t.size != null) {
    if (t.sizeMode === 'usd') parts.push(usd(t.size, { d: t.size % 1 ? 2 : 0 }));
    else if (t.sizeMode === 'risk') parts.push('Risk ' + (t.riskIn === 'pct' ? num(t.size, 2) + '%' : usd(t.size, { d: t.size % 1 ? 2 : 0 })));
    else parts.push(String(t.size) + ' ' + (t.base || ''));
  }
  if (t.leverage) parts.push(t.leverage + '\u00d7');
  parts.push(TYPE_LABEL[t.type] || 'Market');
  if (t.tpPct != null || t.slPct != null) parts.push((t.tpPct != null ? 'TP ' + num(t.tpPct, 2) + '%' : '') + (t.tpPct != null && t.slPct != null ? ' / ' : '') + (t.slPct != null ? 'SL ' + num(t.slPct, 2) + '%' : ''));
  return parts.join(' · ');
}

/* A default name that fits: whole parts of the summary only. */
function shortName(summary) {
  let out = '';
  for (const part of summary.split(' · ')) {
    const next = out ? out + ' · ' + part : part;
    if (next.length > NAME_MAX) break;
    out = next;
  }
  return out || summary.slice(0, NAME_MAX);
}

export function templatesHtml(items) {
  return items.map((t) => '<button type="button" class="tk-tpl" data-tpl="' + esc(t.id) + '" title="' + esc(describeTemplate(t)) + '. Hold or right-click to rename or delete.">' + esc(t.name) + '</button>').join('');
}

/* Save sits outside the scrolling chips so it is always in reach: words while there are none, a + after that. */
export function templateAddHtml(items) {
  const full = items.length >= MAX_TEMPLATES;
  const tip = full ? 'Up to 8 templates. Delete one to save another.' : 'Save this size, leverage, TP / SL and order type as a template';
  return '<button type="button" class="tk-tpl add' + (items.length ? ' icon' : '') + '" data-act="tplsave" aria-label="Save Template" title="' + tip + '"' + (full ? ' aria-disabled="true"' : '') + '>' + (items.length ? '+' : '+ Save Template') + '</button>';
}

function nameSheet(ctx, { title, value, summary, yes, onYes, onDelete }) {
  return ctx.sheet({
    title,
    mount: (el, c, o) => {
      el.innerHTML = '<div class="tk tk-tplset"><div class="tk-in" data-f="tplname"><label for="tk-tplname">Name</label><input id="tk-tplname" data-in="tplname" type="text" maxlength="' + NAME_MAX + '" autocomplete="off" spellcheck="false" autofocus></div>'
        + '<p class="tk-note">' + esc(summary) + '</p><p class="tk-help no" data-help="tplname" hidden></p>'
        + '<div class="tk-btns">' + (onDelete ? '<button type="button" class="btn" data-del>Delete Template</button>' : '<button type="button" class="btn" data-no>Cancel</button>') + '<button type="button" class="btn pri" data-yes>' + esc(yes) + '</button></div></div>';
      const x = el.querySelector('input');
      x.value = value;
      const go = () => {
        const name = x.value.trim().slice(0, NAME_MAX);
        const h = el.querySelector('[data-help]');
        if (!name) { h.textContent = 'Give the template a name.'; h.hidden = false; x.focus(); return; }
        onYes(name);
        o.close();
      };
      const offs = [
        on(el, 'click', '[data-yes]', go),
        on(el, 'click', '[data-no]', () => o.close()),
        on(el, 'click', '[data-del]', () => { onDelete(); o.close(); }),
        on(el, 'keydown', 'input', (e) => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); go(); } })
      ];
      setTimeout(() => { if (document.activeElement !== x) x.focus({ preventScroll: true }); x.select(); }, 60);
      return () => offs.forEach((f) => f());
    }
  });
}

/* draft: a template without id and name. */
export function openSaveTemplate(ctx, draft) {
  if (list(ctx).length >= MAX_TEMPLATES) {
    ctx.toast({ title: 'Template List Full', body: 'You can keep up to 8 templates. Hold or right-click one to delete it.', tone: 'wa' });
    return () => {};
  }
  const summary = describeTemplate(draft);
  return nameSheet(ctx, {
    title: 'Save Template', value: shortName(summary), yes: 'Save Template',
    summary: 'Saves ' + summary + (draft.tpPct != null || draft.slPct != null ? ' (TP / SL as a distance from the entry)' : '') + '. The side and prices are not saved.',
    onYes: (name) => {
      const t = { ...draft, id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name };
      ctx.store.set({ templates: [...list(ctx), t].slice(0, MAX_TEMPLATES) });
      ctx.toast({ title: 'Template Saved', body: name, tone: 'ok' });
    }
  });
}

export function openEditTemplate(ctx, id) {
  const t = list(ctx).find((x) => x.id === id);
  if (!t) return () => {};
  return nameSheet(ctx, {
    title: 'Edit Template', value: t.name, yes: 'Save Name', summary: describeTemplate(t),
    onYes: (name) => ctx.store.set({ templates: list(ctx).map((x) => (x.id === id ? { ...x, name } : x)) }),
    onDelete: () => {
      ctx.store.set({ templates: list(ctx).filter((x) => x.id !== id) });
      ctx.toast({ title: 'Template Deleted', body: t.name });
    }
  });
}

/* apply(template), save(), child(close) gets the sheet's close function. */
export function bindTemplates(ctx, root, { apply, save, child }) {
  let timer = null;
  let sx = 0;
  let sy = 0;
  let held = 0;
  const stop = () => { clearTimeout(timer); timer = null; };
  /* the finger lifting after a hold makes a click on whatever is under it now (the new sheet's backdrop): swallow that one */
  const eat = (e) => { document.removeEventListener('click', eat, true); if (Date.now() - held < 1500) { e.preventDefault(); e.stopPropagation(); } };
  const edit = (id) => {
    stop();
    held = Date.now();
    document.addEventListener('click', eat, true);
    setTimeout(() => document.removeEventListener('click', eat, true), 1500);
    child(openEditTemplate(ctx, id));
  };
  const down = (e) => {
    const b = e.target.closest && e.target.closest('[data-tpl]');
    if (!b || !root.contains(b) || e.button) return;
    sx = e.clientX;
    sy = e.clientY;
    stop();
    timer = setTimeout(() => edit(b.dataset.tpl), HOLD_MS);
  };
  const move = (e) => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 8) stop(); };
  /* a mouse wheel scrolls the chip row sideways */
  const wheel = (e) => {
    const row = e.target.closest && e.target.closest('[data-tpls]');
    if (!row || row.scrollWidth <= row.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    row.scrollLeft += e.deltaY;
  };
  root.addEventListener('wheel', wheel, { passive: false });
  root.addEventListener('pointerdown', down);
  root.addEventListener('pointermove', move);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((k) => root.addEventListener(k, stop));
  const offs = [
    on(root, 'contextmenu', '[data-tpl]', (e, b) => { e.preventDefault(); if (Date.now() - held < 1000) { stop(); return; } edit(b.dataset.tpl); document.removeEventListener('click', eat, true); }),
    on(root, 'click', '[data-tpl]', (e, b) => {
      if (Date.now() - held < 800) return;
      const t = list(ctx).find((x) => x.id === b.dataset.tpl);
      if (t) apply(t);
    }),
    on(root, 'click', '[data-act="tplsave"]', save)
  ];
  return () => {
    stop();
    document.removeEventListener('click', eat, true);
    root.removeEventListener('pointerdown', down);
    root.removeEventListener('pointermove', move);
    root.removeEventListener('wheel', wheel);
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((k) => root.removeEventListener(k, stop));
    offs.forEach((f) => f());
  };
}
