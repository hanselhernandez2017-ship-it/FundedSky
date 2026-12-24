// Blog covers: the branded "Split Signal" cover (design option C, Dec 2026) every article gets unless the post is set to use a photo.
// A dark text panel with the category, the title and the logo, and a sky panel with one big category icon. The split edge, the
// background pattern and the icon's placement are seeded by the slug, so each article keeps its own cover.
// Built as a plain SVG string. All text is drawn as outlines (paths) from static instances of Mona Sans in server/assets/fonts,
// so the picture looks the same everywhere and needs no font. Served by server/index.js at /blog/cover/<slug>.svg and .png.
// Ported from the design's templates (common.js + optC.js); measure() replaces the browser's canvas measureText.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// bump when the drawing changes, so every cover gets a new address (?v=) and caches let go of the old one
const DESIGN = 'c4';
const W = 1600, H = 900;
const T = { p1: '#111113', tx: '#F4F2F1', sky: '#7CC4FF', ink: '#08080A' };
// the six blog categories -> motif; an unknown or empty category gets a motif from its name's hash
const CATS = { 'getting started': 'steps', 'prop firm basics': 'candles', 'risk management': 'floor', 'trading psychology': 'calm', 'funded trader life': 'cycle', 'payouts and profit': 'payout' };
const MOTIFS = ['steps', 'candles', 'floor', 'calm', 'cycle', 'payout'];
// 24x24 line icons (the site's icon style: rounded 1.8 strokes), one per motif
const ICONS = {
  steps: 'M6 21V4M6 4.5h11l-2.4 3.8L17 12H6',
  candles: 'M3 5.5c3-1.3 6-1.1 9 1 3-2.1 6-2.3 9-1v13c-3-1.3-6-1.1-9 1-3-2.1-6-2.3-9-1zM12 6.5v13',
  floor: 'M12 3l7.5 2.8v5.7c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V5.8zM8.6 12.2l2.4 2.4 4.4-4.6',
  calm: 'M4 17a8 8 0 1 1 16 0M12 17l3.6-4.6M12 17h.01M6.2 11.2l1.2.8M12 7.5V9M17.8 11.2l-1.2.8',
  cycle: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4v4h-4M9 12.5l2 2 4-4.5',
  payout: 'M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3M4 7.5V17a2.5 2.5 0 0 0 2.5 2.5H20V8H6.5A2.5 2.5 0 0 1 4 7.5zM16.5 14h.01'
};

function hash(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function rng(seed) { let a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function motifOf(cat) { const k = String(cat || '').trim().toLowerCase(); return CATS[k] || MOTIFS[hash(k || 'blog') % MOTIFS.length]; }
const f = (n) => Math.round(n * 10) / 10;

// ---------- fonts: static instances of Mona Sans (wdth 100) at the three weights the cover uses ----------
// Made from the variable font by tools/blog/cover-fonts.py; renamed "FS Cover Sans" as the OFL asks of modified versions.
const FONT_DIR = path.join(__dirname, 'assets', 'fonts');
const fonts = {};
function font(weight) {
  if (fonts[weight]) return fonts[weight];
  const ot = require('opentype.js');
  const buf = fs.readFileSync(path.join(FONT_DIR, 'fs-cover-sans-' + weight + '.ttf'));
  const ft = ot.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  let ligs = [];
  try { ligs = ft.substitution.getLigatures('liga', 'latn', 'dflt') || []; } catch (e) { ligs = []; }
  if (!ligs.length) { try { ligs = ft.substitution.getLigatures('liga', 'DFLT', 'dflt') || []; } catch (e) { ligs = []; } }
  ligs = ligs.slice().sort((a, b) => b.sub.length - a.sub.length);
  fonts[weight] = { ft, ligs, kern: new Map(), upem: ft.unitsPerEm };
  return fonts[weight];
}
// a character the font lacks falls back to its unaccented letter (é -> e), or is left out
function glyphIndexes(F, text) {
  const out = [];
  for (const ch of String(text)) {
    let g = F.ft.charToGlyphIndex(ch);
    if (!g) { const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, ''); g = base && base !== ch ? F.ft.charToGlyphIndex(base[0]) : 0; }
    if (g) out.push(g); else if (/\s/.test(ch)) out.push(F.ft.charToGlyphIndex(' '));
  }
  return out;
}
// standard ligatures (fi, ff, tt…), as the browser's canvas applies them when it measures
function ligate(F, gs) {
  if (!F.ligs.length) return gs;
  const out = [];
  for (let i = 0; i < gs.length;) {
    const L = F.ligs.find((l) => l.sub.every((g, k) => gs[i + k] === g));
    if (L) { out.push(L.by); i += L.sub.length; } else out.push(gs[i++]);
  }
  return out;
}
function kern(F, a, b) {
  const k = a + ',' + b; let v = F.kern.get(k);
  if (v == null) { v = F.ft.getKerningValue(a, b) || 0; F.kern.set(k, v); }
  return v;
}
// width in px at a weight, size and letter-spacing (em): the design's own formula (ink width without spacing, plus spacing per character)
function measure(text, size, weight, lsEm) {
  const F = font(weight); const gs = ligate(F, glyphIndexes(F, text));
  let u = 0; gs.forEach((g, i) => { u += F.ft.glyphs.get(g).advanceWidth + (i ? kern(F, gs[i - 1], g) : 0); });
  return u * size / F.upem + text.length * lsEm * size;
}
// glyph commands as SVG path data, to 0.1px (opentype.js's own toPathData writes NaN for values like 236.00000000000003)
const n1 = (v) => String(Math.round(v * 10) / 10);
function pathData(cmds) {
  let d = '';
  for (const c of cmds) {
    if (c.type === 'M' || c.type === 'L') d += c.type + n1(c.x) + ' ' + n1(c.y);
    else if (c.type === 'Q') d += 'Q' + n1(c.x1) + ' ' + n1(c.y1) + ' ' + n1(c.x) + ' ' + n1(c.y);
    else if (c.type === 'C') d += 'C' + n1(c.x1) + ' ' + n1(c.y1) + ' ' + n1(c.x2) + ' ' + n1(c.y2) + ' ' + n1(c.x) + ' ' + n1(c.y);
    else if (c.type === 'Z') d += 'Z';
  }
  return d;
}
// text as one path's outline data, from x on the baseline y. The browser draws letter-spaced text without ligatures, so this does too.
// Gives { d, x } where x is where the next run would start.
function outline(text, x, y, size, weight, lsPx) {
  const F = font(weight); const gs = glyphIndexes(F, text); const sc = size / F.upem; let d = '';
  gs.forEach((g, i) => {
    if (i) x += kern(F, gs[i - 1], g) * sc;
    const gl = F.ft.glyphs.get(g);
    d += pathData(gl.getPath(x, y, size).commands);
    x += gl.advanceWidth * sc + lsPx;
  });
  return { d, x };
}
const textPath = (text, x, y, size, weight, lsPx, fill) => { const o = outline(text, x, y, size, weight, lsPx); return o.d ? '<path d="' + o.d + '" fill="' + fill + '"/>' : ''; };

// ---------- layout (as common.js) ----------
function wrapAt(words, size, weight, ls, maxW) {
  const lines = []; let cur = '';
  for (const w of words) { const t = cur ? cur + ' ' + w : w; if (!cur || measure(t, size, weight, ls) <= maxW) cur = t; else { lines.push(cur); cur = w; } }
  if (cur) lines.push(cur);
  return lines;
}
// biggest size that fits in maxLines, then balanced lines (no lone last word); the smallest size with an ellipsis when nothing fits
function fitTitle(title, o) {
  const words = String(title).trim().split(/\s+/);
  for (const size of o.sizes) {
    let lines = wrapAt(words, size, o.weight, o.ls, o.maxW);
    const tooWide = lines.some((l) => measure(l, size, o.weight, o.ls) > o.maxW);
    if (lines.length > o.maxLines || tooWide) continue;
    let lo = o.maxW * 0.5, hi = o.maxW;
    for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; const t = wrapAt(words, size, o.weight, o.ls, mid); if (t.length === lines.length && !t.some((l) => measure(l, size, o.weight, o.ls) > mid)) hi = mid; else lo = mid; }
    lines = wrapAt(words, size, o.weight, o.ls, hi);
    return { size, lines };
  }
  const size = o.sizes[o.sizes.length - 1];
  const lines = wrapAt(words, size, o.weight, o.ls, o.maxW).slice(0, o.maxLines);
  lines[lines.length - 1] = lines[lines.length - 1].replace(/\s+\S+$/, '') + '…';
  return { size, lines };
}
// the title; the part up to and including a colon takes the highlight colour
function titleSVG(fit, o) {
  const lh = fit.size * 1.04; const lsPx = f(o.ls * fit.size);
  const colon = fit.lines.join(' ').indexOf(':');
  let seen = 0, hi = '', lo = '';
  fit.lines.forEach((line, i) => {
    const y = f(o.y + fit.size * 0.8 + i * lh); let x = o.x; let rest = line;
    if (colon >= 0 && seen <= colon) { const cut = Math.min(line.length, colon - seen + 1); const a = outline(line.slice(0, cut), x, y, fit.size, o.weight, lsPx); hi += a.d; x = a.x; rest = line.slice(cut); }
    if (rest) lo += outline(rest, x, y, fit.size, o.weight, lsPx).d;
    seen += line.length + 1;
  });
  return (hi ? '<path d="' + hi + '" fill="' + o.hl + '"/>' : '') + (lo ? '<path d="' + lo + '" fill="' + o.fill + '"/>' : '');
}
const titleHeight = (fit) => fit.size * 1.04 * (fit.lines.length - 1) + fit.size * 1.02;
// logo: "fundedsky" wordmark and the "perps" badge at the same size (badge always #7CC4FF with black text)
function logoSVG(x, y, size, wordFill) {
  const ww = measure('fundedsky', size, 700, -0.045);
  const bw = measure('perps', size, 650, -0.03) + size * 0.56;
  const bx = x + ww + size * 0.2, base = f(y + size * 0.86);
  // "perps" has descenders and no tall letters: centre its ink box in the badge, not the line box
  const F6 = font(650), sc = size / F6.upem, gl = glyphIndexes(F6, 'perps').map((g) => F6.ft.glyphs.get(g).getBoundingBox());
  const bb = { x1: gl[0].x1 * sc, y1: -Math.max(...gl.map((b) => b.y2)) * sc, y2: -Math.min(...gl.map((b) => b.y1)) * sc };
  // the badge box is centred on the ink of "fundedsky" (top of f/d/k to the bottom of y), as on the site
  const F7 = font(700), s7 = size / F7.upem, gw = glyphIndexes(F7, 'fundedsky').map((g) => F7.ft.glyphs.get(g).getBoundingBox());
  const wMid = base + (-Math.max(...gw.map((b) => b.y2)) * s7 - Math.min(...gw.map((b) => b.y1)) * s7) / 2;
  const top = wMid - size * 0.61;
  const bBase = f(top + size * 0.61 - (bb.y1 + bb.y2) / 2), bText = f(bx + size * 0.28 - bb.x1);
  return textPath('fundedsky', x, base, size, 700, f(-0.045 * size), wordFill) +
    '<rect x="' + f(bx) + '" y="' + f(top) + '" width="' + f(bw) + '" height="' + f(size * 1.22) + '" rx="' + f(size * 0.26) + '" fill="#7CC4FF"/>' +
    textPath('perps', bText, bBase, size, 650, f(-0.03 * size), '#08080A');
}

// ---------- the cover (as optC.js) ----------
function svg(post) {
  const title = String((post && post.title) || '').trim() || 'Untitled Article';
  const cat = String((post && post.cat) || '').trim();
  const slug = String((post && post.slug) || title);
  const PAD = 88, SKY = T.sky, INK = T.ink;
  const r = rng(hash(slug));
  const motif = motifOf(cat);
  const edge = Math.floor(r() * 3), sx = 1000;
  // sky panel: straight, slanted or curved edge
  let panel;
  if (edge === 0) panel = 'M' + sx + ' 0H' + W + 'V' + H + 'H' + sx + 'Z';
  else if (edge === 1) { const a = sx + 60, b = sx - 40; panel = r() > 0.5 ? 'M' + a + ' 0H' + W + 'V' + H + 'H' + b + 'Z' : 'M' + b + ' 0H' + W + 'V' + H + 'H' + a + 'Z'; }
  else panel = 'M' + (sx + 50) + ' 0H' + W + 'V' + H + 'H' + (sx + 50) + 'Q' + (sx - 70) + ' ' + (H / 2) + ' ' + (sx + 50) + ' 0Z';
  // pattern on the sky panel: dots, rings or lines
  const pat = Math.floor(r() * 3), pcx = 1300 + (r() - 0.5) * 60, pcy = 450 + (r() - 0.5) * 80;
  let bg = '';
  if (pat === 0) { let d = ''; for (let x = 980; x < W; x += 36) for (let y = 18; y < H; y += 36) d += 'M' + x + ' ' + y + 'h.01'; bg = '<path d="' + d + '" stroke="' + INK + '" stroke-opacity=".16" stroke-width="6" stroke-linecap="round"/>'; }
  else if (pat === 1) { for (let i = 1; i <= 7; i++) bg += '<circle cx="' + f(pcx) + '" cy="' + f(pcy) + '" r="' + (i * 64 + 40) + '" fill="none" stroke="' + INK + '" stroke-opacity=".12" stroke-width="4"/>'; }
  else { for (let y = 30; y < H; y += 44) bg += '<line x1="960" x2="' + W + '" y1="' + y + '" y2="' + y + '" stroke="' + INK + '" stroke-opacity=".1" stroke-width="4"/>'; }
  // the icon: the 24 grid scaled to about 380px
  const sc = 15.5 + r() * 1.5, rot = (r() - 0.5) * 10, icx = pcx + (r() - 0.5) * 40, icy = pcy + (r() - 0.5) * 40;
  const icon = '<g transform="translate(' + f(icx) + ' ' + f(icy) + ') rotate(' + f(rot) + ') scale(' + f(sc) + ') translate(-12 -12)"><path d="' + ICONS[motif] + '" fill="none" stroke="' + INK + '" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g>';
  // left: eyebrow, the title centred between eyebrow and logo, the logo
  const eyebrow = cat ? textPath(cat, PAD, PAD + 26, 32, 560, -0.3, SKY) : '';
  const fit = fitTitle(title, { sizes: [96, 90, 84, 78, 72, 66, 60, 56], weight: 650, ls: -0.035, maxW: 800, maxLines: 4 });
  const th = titleHeight(fit), areaTop = PAD + 70, areaBot = H - PAD - 80;
  const ty = areaTop + Math.max(0, (areaBot - areaTop - th) / 2);
  const logo = logoSVG(PAD, H - PAD - 34, 30, T.tx);
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '"><defs><clipPath id="cP"><path d="' + panel + '"/></clipPath></defs>' +
    '<rect width="' + W + '" height="' + H + '" fill="' + T.p1 + '"/>' +
    '<g clip-path="url(#cP)"><rect width="' + W + '" height="' + H + '" fill="' + SKY + '"/>' + bg + icon + '</g>' +
    eyebrow + logo + titleSVG(fit, { x: PAD, y: ty, weight: 650, ls: -0.035, fill: T.tx, hl: SKY }) + '</svg>';
}
// PNG for share cards (og:image), drawn from the SVG by resvg
function png(svgText, width) {
  const { Resvg } = require('@resvg/resvg-js');
  return new Resvg(svgText, { fitTo: { mode: 'width', value: width || W }, font: { loadSystemFonts: false } }).render().asPng();
}

// ---------- addresses and the memory cache ----------
// The version in a cover's address changes whenever its title, category or slug (or the design) changes, so it can be cached for a year.
const version = (post) => crypto.createHash('sha1').update([DESIGN, post.slug, post.title, post.cat || ''].join('\n')).digest('hex').slice(0, 10);
const url = (post, ext) => '/blog/cover/' + post.slug + '.' + (ext || 'svg') + '?v=' + version(post);
// keyed by slug, title and category (through the version); the oldest entry goes when it is full
const MAX = 120; const cache = new Map();
function get(post, ext) {
  const k = version(post) + '.' + post.slug + '.' + ext;
  if (cache.has(k)) { const v = cache.get(k); cache.delete(k); cache.set(k, v); return v; }
  let v;
  if (ext === 'png') v = png(get(post, 'svg').toString('utf8'));
  else v = Buffer.from(svg(post), 'utf8');
  cache.set(k, v);
  while (cache.size > MAX) cache.delete(cache.keys().next().value);
  return v;
}

module.exports = { svg, png, get, url, version, measure, fitTitle, motifOf, W, H, DESIGN, textPath, logoSVG };
