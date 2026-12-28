/* The market's logo as an image a canvas can draw, taken from coinIcon() so the card shows exactly what the app shows.
   The HTML is laid out off screen, then its <svg> is copied with the computed paint written onto it, or its <img> / background
   image is used. When there is none, the card draws a lettered circle.
   - Drawn glyphs get their colours from coins.css, which follows the app's theme, not the card's: the card theme's --cbg and
     --cfg are read from the stylesheet and set on the icon.
   - A picture made from SVG cannot use the page's web fonts, so glyph letters are drawn on the canvas instead. */

import { coinIcon } from '../core/coins.js';
import { tokens } from '../core/theme.js';

const PAINT = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'color', 'stop-color', 'stop-opacity', 'font-family', 'font-weight', 'font-size', 'text-anchor', 'dominant-baseline', 'display', 'visibility'];
const SIZE = 64;
const SCALE = 4;

function load(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/* the --cbg / --cfg that coins.css gives this glyph's tint class in the wanted theme */
function tint(box, theme) {
  const cls = [...box.classList].find((c) => /^ci-/.test(c));
  if (!cls) return;
  const want = theme === 'light' ? /^html\[data-theme="?light"?\] \./ : /^\./;
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    for (const rule of rules) {
      const sel = rule.selectorText;
      if (!sel || !want.test(sel) || sel.replace(want, '') !== cls) continue;
      for (const name of ['--cbg', '--cfg']) box.style.setProperty(name, rule.style.getPropertyValue(name).trim());
    }
  }
}

/* the SVG's letters, in viewBox units */
function letters(svg) {
  return [...svg.querySelectorAll('text')].map((el) => ({
    str: el.textContent, x: Number(el.getAttribute('x')) || 0, y: Number(el.getAttribute('y')) || 0,
    size: Number(el.getAttribute('font-size')) || 14, anchor: el.getAttribute('text-anchor'), fill: getComputedStyle(el).fill
  }));
}

function drawLetters(g, list, view, x, y, width, height) {
  const k = Math.min(width / view.width, height / view.height);
  for (const t of list) {
    g.font = '700 ' + t.size * k + 'px "Mona Sans", system-ui, sans-serif';
    g.textAlign = t.anchor === 'middle' ? 'center' : t.anchor === 'end' ? 'right' : 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = t.fill;
    g.fillText(t.str, x + (t.x - view.x) * k, y + (t.y - view.y) * k);
  }
}

function svgUrl(svg, width, height) {
  const copy = svg.cloneNode(true);
  const from = [svg, ...svg.querySelectorAll('*')];
  const to = [copy, ...copy.querySelectorAll('*')];
  from.forEach((el, i) => {
    const cs = getComputedStyle(el);
    for (const p of PAINT) {
      const v = cs.getPropertyValue(p);
      if (v) to[i].style.setProperty(p, v);
    }
  });
  /* a sprite reference points outside the copy: bring the symbol along */
  copy.querySelectorAll('use').forEach((use) => {
    const id = (use.getAttribute('href') || use.getAttribute('xlink:href') || '').replace(/^#/, '');
    const target = id && document.getElementById(id);
    if (!target || copy.querySelector('#' + CSS.escape(id))) return;
    copy.insertBefore(target.cloneNode(true), copy.firstChild);
  });
  copy.querySelectorAll('text').forEach((el) => el.remove());
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', width);
  copy.setAttribute('height', height);
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy));
}

/* coinIcon without its engine logo (the glyph), for a logo that failed */
function glyphOnly(market, theme) {
  const html = coinIcon(market, SIZE).replace(/<img class="ext"[^>]*>/, '').replace(' ld"', '"');
  return marketLogo(market, theme, html);
}

/* -> a SIZE*SCALE square canvas, or null */
export async function marketLogo(market, theme, html) {
  const t = tokens(theme);
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-9999px;top:0;width:' + SIZE + 'px;height:' + SIZE + 'px;color:' + t.tx;
  for (const [k, v] of Object.entries(t)) host.style.setProperty('--' + k, v);
  host.innerHTML = html || coinIcon(market, SIZE);
  document.body.appendChild(host);
  try {
    const box = host.firstElementChild;
    if (!box) return null;
    /* a logo file lies over its letter glyph: take the file */
    const art = box.matches('svg,img') ? box : box.querySelector('img') || box.querySelector('svg');
    tint(box, theme);
    const cs = getComputedStyle(box);
    const bg = /^url\("?(data:[^]*?)"?\)$/.exec(cs.backgroundImage);
    if (!art && !bg) return null;
    const wrap = box.getBoundingClientRect();
    const inner = art ? art.getBoundingClientRect() : wrap;
    /* an unsized inline wrapper is only a line high: the art itself is the frame then */
    const outer = wrap.height + 0.5 < inner.height ? inner : wrap;
    const unit = SIZE * SCALE / (Math.max(outer.width, outer.height) || SIZE);
    const w = (inner.width || SIZE) * unit;
    const h = (inner.height || SIZE) * unit;
    const src = !art ? bg[1].replace(/\\"/g, '"') : art.tagName.toLowerCase() === 'img' ? art.getAttribute('src') : svgUrl(art, w, h);
    /* only bundled art or our own logo route: an outside address would taint the canvas */
    if (!/^(?:data:|\/static\/coins\/|\/api\/trade\/logo\/)/.test(src)) return null;
    const ext = /^\/api\/trade\/logo\//.test(src);
    const img = await load(src);
    /* an engine logo that does not load: the glyph under it instead */
    if (!img && ext) return glyphOnly(market, theme);
    if (!img) return null;
    const out = document.createElement('canvas');
    out.width = out.height = SIZE * SCALE;
    const g = out.getContext('2d');
    const fill = ext ? '#fff' : cs.backgroundColor;
    if (art && fill && fill !== 'transparent' && !/, 0\)$/.test(fill)) {
      g.fillStyle = fill;
      g.beginPath();
      if (parseFloat(cs.borderRadius) > 0) g.arc(out.width / 2, out.height / 2, out.width / 2, 0, Math.PI * 2);
      else g.rect(0, 0, out.width, out.height);
      g.fill();
    }
    const x = art ? (inner.left - outer.left) * unit : 0;
    const y = art ? (inner.top - outer.top) * unit : 0;
    g.drawImage(img, x, y, w, h);
    if (art && art.tagName.toLowerCase() === 'svg') {
      const view = art.viewBox.baseVal;
      drawLetters(g, letters(art), view && view.width ? view : { x: 0, y: 0, width: w / unit, height: h / unit }, x, y, w, h);
    }
    return out;
  } finally {
    host.remove();
  }
}
