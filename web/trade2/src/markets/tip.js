/* Tooltips for [data-tip] elements (mouse hover, keyboard focus, tap on touch). One fixed-position bubble on <body>, so
   scrolling strips and panels with overflow never clip it. bindTips(root) -> off(). Shared by markets/ and accounts/. */

let tip = null;
let anchor = null;
let timer = null;
let seq = 0;

function place() {
  if (!tip || !anchor) return;
  if (!anchor.isConnected) { hideTip(); return; }
  const text = anchor.getAttribute('data-tip') || '';
  if (tip.textContent !== text) tip.textContent = text;
  const r = anchor.getBoundingClientRect();
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  const x = Math.max(8, Math.min(innerWidth - w - 8, r.left));
  const below = r.bottom + 8 + h <= innerHeight - 8;
  tip.style.left = x + 'px';
  tip.style.top = (below ? r.bottom + 8 : Math.max(8, r.top - h - 8)) + 'px';
}

export function hideTip() {
  if (!tip) return;
  clearInterval(timer);
  if (anchor) anchor.removeAttribute('aria-describedby');
  tip.remove();
  tip = null;
  anchor = null;
  removeEventListener('scroll', hideTip, true);
  document.removeEventListener('keydown', escTip, true);
}

function escTip(e) {
  if (e.key === 'Escape' && tip) { e.stopPropagation(); hideTip(); }
}

function showTip(el) {
  if (anchor === el) return;
  hideTip();
  anchor = el;
  tip = document.createElement('div');
  tip.className = 'mk-tip';
  tip.id = 'mktip' + (++seq);
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  el.setAttribute('aria-describedby', tip.id);
  place();
  timer = setInterval(place, 300);
  addEventListener('scroll', hideTip, true);
  document.addEventListener('keydown', escTip, true);
}

export function bindTips(root) {
  const find = (e) => {
    const t = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    return t && root.contains(t) ? t : null;
  };
  const over = (e) => { if (e.pointerType !== 'mouse') return; const t = find(e); if (t) showTip(t); };
  const out = (e) => { if (e.pointerType !== 'mouse' || !anchor) return; if (!anchor.contains(e.relatedTarget)) hideTip(); };
  const focus = (e) => { const t = find(e); if (t && t.matches(':focus-visible')) showTip(t); };
  const blur = () => hideTip();
  const click = (e) => { const t = find(e); if (t) showTip(t); };
  const away = (e) => { if (anchor && !anchor.contains(e.target)) hideTip(); };
  root.addEventListener('pointerover', over);
  root.addEventListener('pointerout', out);
  root.addEventListener('focusin', focus);
  root.addEventListener('focusout', blur);
  root.addEventListener('click', click);
  document.addEventListener('pointerdown', away, true);
  return () => {
    if (anchor && root.contains(anchor)) hideTip();
    root.removeEventListener('pointerover', over);
    root.removeEventListener('pointerout', out);
    root.removeEventListener('focusin', focus);
    root.removeEventListener('focusout', blur);
    root.removeEventListener('click', click);
    document.removeEventListener('pointerdown', away, true);
  };
}
