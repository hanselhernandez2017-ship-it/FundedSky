/* Draws the P&L card on a canvas: 1200x675 (landscape) or 1080x1350 (portrait), dark or light.
   Only the trade itself is drawn: never a balance, a size or an account name. */

import { tokens } from '../core/theme.js';
import { price, pct, orderUsd as usd, pairName } from '../core/format.js';

export const SHAPES = { landscape: [1200, 675], portrait: [1080, 1350] };

const SANS = '"Mona Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* the Glass X tile for the lock-up, loaded with the fonts (a canvas draws only a loaded image) */
let mark = null;
function loadMark() {
  if (mark) return Promise.resolve();
  return new Promise((done) => {
    const img = new Image();
    img.onload = () => { mark = img; done(); };
    img.onerror = () => done();
    img.src = '/static/x-word-96.png?v=2';
  });
}

/* every weight the card uses and the Glass X, loaded before the first draw (a canvas does not wait for web fonts) */
export function loadFonts() {
  if (!document.fonts || !document.fonts.load) return loadMark();
  const all = Promise.all([loadMark(), ...[500, 600, 650, 700].map((w) => document.fonts.load(w + ' 40px "Mona Sans"', 'SkyX by FundedSky 0123456789$%+\u2212'))]).catch(() => {});
  return Promise.race([all, new Promise((r) => setTimeout(r, 2500))]);
}

export function cardDate(ms) {
  const d = new Date(ms);
  return MON[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear() + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' UTC';
}

function font(g, weight, size, spacing) {
  g.font = weight + ' ' + size + 'px ' + SANS;
  if ('letterSpacing' in g) g.letterSpacing = (spacing || 0) * size + 'px';
}

/* text at its baseline; shrinks to fit maxWidth. Returns the width used. */
function text(g, str, x, y, o) {
  let size = o.size;
  font(g, o.weight || 500, size, o.spacing);
  while (o.max && size > 12 && g.measureText(str).width > o.max) font(g, o.weight || 500, size -= 2, o.spacing);
  g.fillStyle = o.color;
  g.textAlign = o.align || 'left';
  g.textBaseline = 'alphabetic';
  g.fillText(str, x, y);
  return g.measureText(str).width;
}

function box(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function rule(g, t, x, y, w) {
  g.fillStyle = t.ln;
  g.fillRect(x, y, w, 1.5);
}

/* the SkyX share lock-up: the Glass X tile (24% corner), "SkyX" in the text colour (a card needs the name), a 1px divider, then
   "by FundedSky" in muted text at 44% of the logo size; the tile is centred on the capitals */
function wordmark(g, t, x, y, size) {
  const tile = Math.round(size);
  const mid = y - size * 0.365;
  if (mark) {
    g.save();
    box(g, x, mid - tile / 2, tile, tile, tile * 0.24);
    g.clip();
    g.drawImage(mark, x, mid - tile / 2, tile, tile);
    g.restore();
  }
  const nx = x + tile + size * 0.3;
  const w = text(g, 'SkyX', nx, y, { weight: 700, size, spacing: -0.045, color: t.tx });
  const dx = nx + w + 14;
  g.fillStyle = t.ln;
  g.fillRect(dx, mid - size * 0.45, 1.5, size * 0.9);
  text(g, 'by FundedSky', dx + 15.5, y, { weight: 500, size: Math.round(size * 0.44), spacing: -0.01, color: t.mu });
}

function pill(g, str, x, cy, size, color) {
  font(g, 650, size, 0);
  const w = g.measureText(str).width + size * 1.4;
  const h = size * 1.8;
  g.save();
  g.globalAlpha = 0.14;
  g.fillStyle = color;
  box(g, x, cy - h / 2, w, h, h / 2);
  g.fill();
  g.restore();
  text(g, str, x + size * 0.7, cy + size * 0.36, { weight: 650, size, color });
  return w;
}

function coin(g, t, logo, letter, x, y, size) {
  if (logo) {
    g.drawImage(logo, x, y, size, size);
    /* the same hairline ring the app draws round a logo */
    g.save();
    g.globalAlpha = 0.14;
    g.strokeStyle = t.tx;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(x + size / 2, y + size / 2, size / 2 - 0.75, 0, Math.PI * 2);
    g.stroke();
    g.restore();
    return;
  }
  g.fillStyle = t.p3;
  g.strokeStyle = t.ln;
  g.lineWidth = 1.5;
  g.beginPath();
  g.arc(x + size / 2, y + size / 2, size / 2 - 1, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  text(g, letter, x + size / 2, y + size * 0.68, { weight: 650, size: Math.round(size * 0.5), color: t.tx, align: 'center' });
}

/* "Entry" sits just above or below the dashed line, at the first place from the left where the price line does not cross it */
function entryLabel(g, t, vals, px, py, at) {
  font(g, 500, at.size, 0);
  const wide = g.measureText('Entry').width;
  const yAt = (x) => {
    const i = Math.max(0, Math.min(vals.length - 2, Math.floor((x - at.x) / at.w * (vals.length - 1))));
    const f = Math.max(0, Math.min(1, (x - px(i)) / (px(i + 1) - px(i))));
    return py(vals[i]) + (py(vals[i + 1]) - py(vals[i])) * f;
  };
  const clear = (x, top, bottom) => {
    for (let s = x - 8; s <= x + wide + 8; s += 4) { const y = yAt(s); if (y > top - 4 && y < bottom + 4) return false; }
    return true;
  };
  const tries = [at.base + at.size + 8, at.base - 12];
  for (let x = at.x + 16; x + wide <= at.x + at.w; x += 24) {
    const y = tries.find((b) => clear(x, b - at.size * 0.75, b + at.size * 0.25));
    if (y != null) return text(g, 'Entry', x, y, { weight: 500, size: at.size, color: t.mu });
  }
  return text(g, 'Entry', at.x + 16, tries[0], { weight: 500, size: at.size, color: t.mu });
}

/* the price line with the dashed entry level; a dot where it started (when that is known) and where it stands */
function chart(g, t, trade, color, x, y, w, h, size) {
  const vals = trade.line;
  if (vals.length < 2) return;
  let lo = Math.min(trade.entry, ...vals);
  let hi = Math.max(trade.entry, ...vals);
  const room = (hi - lo || hi * 0.001) * 0.12;
  lo -= room;
  hi += room;
  const px = (i) => x + i / (vals.length - 1) * w;
  const py = (v) => y + (hi - v) / (hi - lo) * h;
  const base = py(trade.entry);
  const path = () => {
    g.beginPath();
    vals.forEach((v, i) => (i ? g.lineTo(px(i), py(v)) : g.moveTo(px(i), py(v))));
  };
  g.save();
  path();
  g.lineTo(x + w, base);
  g.lineTo(x, base);
  g.closePath();
  g.globalAlpha = 0.12;
  g.fillStyle = color;
  g.fill();
  g.restore();
  g.save();
  g.strokeStyle = t.mu;
  g.globalAlpha = 0.6;
  g.lineWidth = 1.5;
  g.setLineDash([5, 7]);
  g.beginPath();
  g.moveTo(x, base);
  g.lineTo(x + w, base);
  g.stroke();
  g.restore();
  g.strokeStyle = color;
  g.lineWidth = 3.5;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  path();
  g.stroke();
  const dot = (cx, cy, fill) => {
    g.fillStyle = fill;
    g.strokeStyle = t.bg;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cx, cy, 9, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  };
  if (trade.openedAt) dot(px(0), py(vals[0]), t.mu);
  dot(px(vals.length - 1), py(vals[vals.length - 1]), color);
  entryLabel(g, t, vals, px, py, { x, w, base, size });
}

/* opts: { shape, theme, hide (no $ amounts), logo } */
export function drawCard(canvas, trade, opts) {
  const tall = opts.shape === 'portrait';
  const [W, H] = SHAPES[tall ? 'portrait' : 'landscape'];
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  const t = tokens(opts.theme);
  /* a figure that shows as zero is neither a gain nor a loss */
  const colorOf = (v, zero) => (Math.abs(v) < zero ? t.tx : v > 0 ? t.ok : v < 0 ? t.no : t.tx);
  const color = colorOf(trade.roe, 0.00005);
  const P = tall ? 72 : 64;
  g.fillStyle = t.bg;
  g.fillRect(0, 0, W, H);

  /* one baseline for the lock-up and the date */
  const head = tall ? 112 : 82;
  wordmark(g, t, P, head, tall ? 46 : 40);
  const stamp = (trade.open ? 'As Of ' : 'Closed ') + cardDate(trade.at);
  const stampW = text(g, stamp, W - P, head, { weight: 500, size: tall ? 24 : 20, color: t.mu, align: 'right' });
  if (trade.sample) {
    font(g, 650, tall ? 20 : 18, 0);
    const sw = g.measureText('Sample').width + (tall ? 28 : 25);
    pill(g, 'Sample', W - P - stampW - sw - 16, head - (tall ? 8 : 7), tall ? 20 : 18, t.mu);
  }
  rule(g, t, P, tall ? 160 : 120, W - P * 2);

  const icon = tall ? 80 : 60;
  const iy = tall ? 200 : 144;
  coin(g, t, opts.logo, trade.info.base.slice(0, 1), P, iy, icon);
  const side = (trade.side === 'long' ? 'Long' : 'Short') + (trade.leverage ? ' ' + trade.leverage + '\u00d7' : '');
  const mx = P + icon + (tall ? 24 : 18);
  const mw = text(g, pairName(trade.market), mx, iy + icon / 2 + (tall ? 18 : 14), { weight: 700, size: tall ? 52 : 40, spacing: -0.02, color: t.tx, max: tall ? 560 : 300 });
  pill(g, side, mx + mw + (tall ? 24 : 18), iy + icon / 2, tall ? 26 : 21, trade.side === 'long' ? t.ok : t.no);

  const bigMax = tall ? W - P * 2 : 540;
  const label = trade.leverage ? 'Simulated ROE' : 'Simulated Price Return';
  const lw = text(g, label, P, tall ? 368 : 256, { weight: 600, size: tall ? 30 : 22, color: t.mu });
  /* beside the label, where nothing else can run into it */
  if (trade.practice) pill(g, 'Practice', P + lw + (tall ? 20 : 16), tall ? 358 : 248, tall ? 22 : 18, t.mu);
  text(g, pct(trade.roe), P - 4, tall ? 544 : 376, { weight: 700, size: tall ? 200 : 138, spacing: -0.045, color, max: bigMax });
  const kind = trade.open ? 'Unrealized PnL, Before Fees' : 'Realized PnL, Before Fees And Funding';
  if (!opts.hide) {
    text(g, usd(trade.pnl, { sign: true }), P, tall ? 632 : 432, { weight: 650, size: tall ? 56 : 40, spacing: -0.02, color: colorOf(trade.pnl, 0.005), max: bigMax });
    text(g, kind, P, tall ? 680 : 464, { weight: 500, size: tall ? 26 : 19, color: t.mu });
  }

  /* the dot at the end of the line (radius 9) stays inside the right margin */
  if (tall) chart(g, t, trade, color, P, opts.hide ? 616 : 728, W - P * 2 - 10, opts.hide ? 384 : 272, 24);
  else chart(g, t, trade, color, 660, 152, W - P - 660 - 10, 304, 19);

  rule(g, t, P, tall ? 1048 : 496, W - P * 2);
  const stats = [['Entry Price', price(trade.entry, trade.info)], [trade.open ? 'Mark Price' : 'Exit Price', price(trade.exit, trade.info)]];
  const col = tall ? (W - P * 2) / 2 : 280;
  stats.forEach(([name, value], i) => {
    const x = P + i * col;
    text(g, name, x, tall ? 1104 : 528, { weight: 500, size: tall ? 26 : 19, color: t.mu });
    text(g, value, x, tall ? 1160 : 568, { weight: 650, size: tall ? 46 : 32, spacing: -0.02, color: t.tx, max: col - 24 });
  });
  rule(g, t, P, tall ? 1208 : 592, W - P * 2);
  text(g, 'Simulated account, no real money. Results are not typical.', W / 2, H - (tall ? 70 : 47), { weight: 500, size: tall ? 28 : 22, color: t.t2, align: 'center', max: W - P * 2 });
}
