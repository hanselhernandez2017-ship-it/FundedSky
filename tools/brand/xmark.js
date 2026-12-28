// FundedSky X icons: a black X on the blue #7CC4FF badge (brand direction A, "Badge X", owner Dec 28 2026), served on the trade
// host only. The FS crystal mark (tools/brand/fsmark.py) stays the icon everywhere else.
//
// 512, 192 and 180 are full-bleed squares (iOS and Android round them); 48, 32 and 16 have rounded corners (22.5%); 32 and 16
// are drawn with a larger, heavier X. The X is Mona Sans (server/assets/fonts) as a path, so nothing depends on installed fonts.
//
// Usage: node tools/brand/xmark.js [outDir]   (default web/runtime)
// Writes: x-icon-512.png, x-icon-192.png, x-apple-touch-icon.png (180), x-favicon-48/32/16.png, x-favicon.ico (16, 32, 48),
//         x-favicon.svg (the rounded icon as vector paths).
'use strict';
const fs = require('fs');
const path = require('path');
const opentype = require('opentype.js');
const { Resvg } = require('@resvg/resvg-js');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'web', 'runtime'));
const buf = fs.readFileSync(path.join(ROOT, 'server', 'assets', 'fonts', 'fs-cover-sans-700.ttf'));
const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const glyph = font.charToGlyph('X');

// size: font size of the X; bold: extra stroke (weights above 700); both as fractions (of the side, of the font size)
const FULL = { size: 0.6, bold: 0, round: 0 };
const TAB = { size: 0.6, bold: 0, round: 0.225 };
const SMALL = { size: 0.7, bold: 0.014, round: 0.225 };
const TINY = { size: 0.8, bold: 0.028, round: 0.225 };

const f = (v) => Math.round(v * 100) / 100;
function svg(n, L) {
  const size = L.size * n;
  const b = glyph.getPath(0, 0, size).getBoundingBox();
  const p = glyph.getPath((n - (b.x2 - b.x1)) / 2 - b.x1, (n - (b.y2 - b.y1)) / 2 - b.y1, size);
  const d = p.commands.map((c) => (c.type === 'Z' ? 'Z' : c.type === 'Q' ? 'Q' + [c.x1, c.y1, c.x, c.y].map(f).join(' ')
    : c.type === 'C' ? 'C' + [c.x1, c.y1, c.x2, c.y2, c.x, c.y].map(f).join(' ') : c.type + f(c.x) + ' ' + f(c.y))).join('');
  const bold = L.bold ? ' stroke="#08080A" stroke-width="' + f(L.bold * size) + '" stroke-linejoin="miter"' : '';
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + n + '" height="' + n + '" viewBox="0 0 ' + n + ' ' + n + '">'
    + '<rect width="' + n + '" height="' + n + '" rx="' + f(L.round * n) + '" fill="#7CC4FF"/><path d="' + d + '" fill="#08080A"' + bold + '/></svg>';
}
const png = (n, L) => new Resvg(svg(n, L), { font: { loadSystemFonts: false } }).render().asPng();

const PLAN = [['x-icon-512.png', 512, FULL], ['x-icon-192.png', 192, FULL], ['x-apple-touch-icon.png', 180, FULL],
  ['x-favicon-48.png', 48, TAB], ['x-favicon-32.png', 32, SMALL], ['x-favicon-16.png', 16, TINY]];
fs.mkdirSync(OUT, { recursive: true });
const made = {};
for (const [name, n, L] of PLAN) { made[name] = png(n, L); fs.writeFileSync(path.join(OUT, name), made[name]); }
fs.writeFileSync(path.join(OUT, 'x-favicon.svg'), svg(512, TAB));

// x-favicon.ico: the 16, 32 and 48 PNGs as they are (each size keeps its own drawing)
const ico = [16, 32, 48].map((n) => [n, made['x-favicon-' + n + '.png']]);
const head = Buffer.alloc(6 + 16 * ico.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(ico.length, 4);
let off = head.length;
ico.forEach(([n, data], i) => {
  const at = 6 + 16 * i;
  head.writeUInt8(n, at); head.writeUInt8(n, at + 1); head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(data.length, at + 8); head.writeUInt32LE(off, at + 12); off += data.length;
});
fs.writeFileSync(path.join(OUT, 'x-favicon.ico'), Buffer.concat([head].concat(ico.map((x) => x[1]))));
console.log('wrote FundedSky X icons to ' + OUT);
