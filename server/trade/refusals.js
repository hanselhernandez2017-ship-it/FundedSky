'use strict';
// Our own 429s on /api/trade/* (server/index.js limit), per limiter name, kept for the last 60 s for Back Office › Trading Engine.
const hits = []; // [ms, name]
function hit(name) { const now = Date.now(); hits.push([now, String(name).slice(0, 40)]); while (hits.length && (now - hits[0][0] > 60000 || hits.length > 5000)) hits.shift(); }
function last60() { const now = Date.now(); const out = {}; let total = 0; for (const [t, n] of hits) { if (now - t > 60000) continue; out[n] = (out[n] || 0) + 1; total++; } return { total, byName: out }; }
module.exports = { hit, last60 };
