/* AREA: share. The P&L card: a sheet that previews one trade as an image and copies, shares or downloads it.
   openShare(ctx, { accountId, market }) for an open position, openShare(ctx, { accountId, fillId }) for a closed trade.
   shareButton(label) is the icon the tables draw; its click is data-act="share".
   Files: index.js (button and sheet), data.js (the trade's numbers), card.js (canvas), logo.js (coin logo for the canvas). */

import { esc, on } from '../core/dom.js';
import { pct, pairName } from '../core/format.js';
import { inFrame } from '../core/env.js';
import { loadTrade } from './data.js';
import { drawCard, loadFonts, SHAPES } from './card.js';
import { marketLogo } from './logo.js';

const ICON_SHARE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4M8 7.5L12 3.5l4 4M6 11H5.5A1.5 1.5 0 0 0 4 12.5V19a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-6.5a1.5 1.5 0 0 0-1.5-1.5H18"/></svg>';

export function shareButton(label) {
  return '<button type="button" class="sh-btn" data-act="share" aria-haspopup="dialog" aria-label="Share ' + esc(label) + '" title="Share">' + ICON_SHARE + '</button>';
}

/* the choices last made, kept for this visit. theme '' = the app's theme */
const chosen = { shape: 'landscape', theme: '', hide: true };

const seg = (name, label, list) => '<div class="t2-seg sh-seg" role="group" aria-label="' + label + '">' + list.map(([v, l]) => '<button type="button" data-' + name + '="' + v + '">' + l + '</button>').join('') + '</div>';

function mountCard(el, ctx, trade) {
  const canvas = document.createElement('canvas');
  const canShare = !!(navigator.canShare && navigator.share && window.File);
  const canCopy = !!(navigator.clipboard && navigator.clipboard.write && window.ClipboardItem);
  const logos = {};
  let blob = null;
  let turn = 0;
  let gone = false;
  const theme = () => chosen.theme || ctx.store.get().theme;
  const name = () => 'fundedsky-' + pairName(trade.market).toLowerCase() + '-' + trade.side + '.png';
  const file = () => new File([blob], name(), { type: 'image/png' });
  const share = canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], 'card.png', { type: 'image/png' })] });
  const acts = [share && ['share', 'Share'], canCopy && ['copy', 'Copy Image'], !inFrame && ['download', 'Download PNG']].filter(Boolean);

  el.innerHTML = '<div class="sh"><div class="sh-view"><img class="sh-img" alt=""></div>'
    + '<div class="sh-opts">' + seg('shape', 'Card shape', [['landscape', 'Landscape'], ['portrait', 'Portrait']]) + seg('card', 'Card theme', [['dark', 'Dark'], ['light', 'Light']]) + '</div>'
    + '<label class="tb-check sh-hide"><input type="checkbox" data-hide' + (chosen.hide ? ' checked' : '') + '>Hide $ Amounts</label>'
    + '<p class="sh-tell mu">If FundedSky pays or rewards you for posting, say so in your post, for example #ad.</p>'
    + (acts.length ? '<div class="sh-act">' + acts.map(([a, l], i) => '<button type="button" class="btn' + (i ? '' : ' pri') + '" data-sh="' + a + '" disabled>' + l + '</button>').join('') + '</div>' : '')
    + '<p class="sh-note mu"' + (acts.length && !inFrame ? ' hidden' : '') + '>Press and hold, or right-click, the image to save it.</p></div>';
  const img = el.querySelector('.sh-img');
  const buttons = [...el.querySelectorAll('[data-sh]')];

  async function render() {
    const mine = ++turn;
    blob = null;
    buttons.forEach((b) => { b.disabled = true; });
    el.querySelectorAll('[data-shape]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.shape === chosen.shape)));
    el.querySelectorAll('[data-card]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.card === theme())));
    const look = theme();
    await loadFonts();
    if (logos[look] === undefined) logos[look] = await marketLogo(trade.market, look).catch(() => null);
    if (gone || mine !== turn) return;
    drawCard(canvas, trade, { shape: chosen.shape, theme: look, hide: chosen.hide, logo: logos[look] });
    const [w, h] = SHAPES[chosen.shape];
    img.width = w;
    img.height = h;
    img.src = canvas.toDataURL('image/png');
    img.alt = 'PnL card: ' + pairName(trade.market) + ' ' + (trade.side === 'long' ? 'Long' : 'Short') + ', ' + (trade.leverage ? 'simulated ROE ' : 'simulated price return ') + pct(trade.roe);
    canvas.toBlob((b) => {
      if (gone || mine !== turn) return;
      blob = b;
      buttons.forEach((x) => { x.disabled = !b; });
    }, 'image/png');
  }

  /* called straight from the click: share and clipboard need the user's gesture, so the image is already made */
  function act(kind) {
    if (!blob) return;
    if (kind === 'share') {
      navigator.share({ files: [file()] }).catch((e) => {
        if (e && e.name !== 'AbortError') ctx.toast({ title: 'Could Not Share', body: 'Try Copy Image instead.', tone: 'wa' });
      });
    } else if (kind === 'copy') {
      const fail = () => ctx.toast({ title: 'Could Not Copy', body: 'Press and hold, or right-click, the image to save it.', tone: 'wa' });
      try {
        navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(() => ctx.toast({ title: 'Image Copied', tone: 'ok' }), fail);
      } catch (e) { fail(); }
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
  }

  const offs = [
    on(el, 'click', '[data-shape]', (e, b) => { chosen.shape = b.dataset.shape; render(); }),
    on(el, 'click', '[data-card]', (e, b) => { chosen.theme = b.dataset.card; render(); }),
    on(el, 'change', '[data-hide]', (e, c) => { chosen.hide = c.checked; render(); }),
    on(el, 'click', '[data-sh]', (e, b) => act(b.dataset.sh))
  ];
  render();
  return () => {
    gone = true;
    offs.forEach((f) => f());
  };
}

let loading = false;

export async function openShare(ctx, ref) {
  if (loading) return;
  loading = true;
  try {
    const trade = await loadTrade(ctx, ref);
    if (!trade) { ctx.toast({ title: 'Cannot Share This Trade', body: ref.fillId ? 'Its entry price is not available.' : 'This position is no longer open.', tone: 'wa' }); return; }
    ctx.sheet({ title: 'Share Trade', wide: true, mount: (el) => mountCard(el, ctx, trade) });
  } catch (e) {
    console.warn(e);
    ctx.toast({ title: 'Cannot Share This Trade', body: 'No connection. Try again.', tone: 'no' });
  } finally {
    loading = false;
  }
}
