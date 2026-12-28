/*LIVE*/

function startAnalytics(root) {

  // ===== shared visuals (VZ) =====
  const VZ = (() => {
    const E = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const W = ["x.b.1.k.d.5.q.3.w", "o.2.b.4.4.j.e.1.y.1.u", "r.2.3.8.9.f.u.2.b.a.a.3.1.1.c", "m.2.1.3.1.1.1.2.1.1.1.4.a.d.u.1.6.1.3.k.4.2.e", "7.8.a.7.2.1.3.2.1.4.5.d.h.4.f.2.1.y.4.1.3", "0.2.4.m.1.a.2.1.1.3.5.8.j.a.3.a.1.16", "2.1.2.w.1.1.2.4.6.5.7.3.a.4.2.4.2.1k", "6.t.3.1.5.1.7.3.j.5.1.1l.1.6", "5.8.2.j.7.3.u.5.2.1.2.1e.3.2.5", "9.2.8.g.6.6.n.1.6.2.3.1a.7.2.7", "6.1.d.j.2.8.l.1.4.1.4.1a.8.3.7", "l.i.2.9.i.1.1.3.1.1j.5.1.9", "l.o.4.1.m.1k.1.1.e", "m.o.4.1.k.1l.g", "m.n.1.1.o.6.1.6.1.1.1.4.2.y.h", "m.m.o.5.2.3.1.4.6.2.2.v.4.1.f", "m.k.q.4.3.1.2.1.1.2.1.9.1.r.1.2.5.1.f", "n.i.r.4.5.1.5.9.2.r.2.1.3.1.g", "o.i.r.7.9.z.5.3.g", "p.f.s.a.2.1.5.y.4.1.j", "r.9.2.1.t.n.1.t.n", "q.1.1.5.6.1.r.i.1.6.1.r.o", "r.1.1.4.x.k.1.6.1.1.4.m.n", "u.3.5.2.p.m.1.8.4.8.1.9.q", "u.3.3.1.4.1.n.m.1.7.6.5.3.5.u", "v.6.t.l.2.5.7.4.5.5.5.1.n", "z.4.q.n.1.3.a.2.7.5.4.1.n", "11.2.q.o.d.2.7.1.1.3.4.1.n", "12.1.3.1.1.3.j.q.a.2.7.1.2.1.4.1.o", "15.8.i.p.c.1.h.1.l", "15.a.h.2.1.1.2.h.j.1.1.1.5.2.o", "15.b.o.e.l.1.1.1.3.2.p", "14.c.o.d.n.2.2.3.p", "14.f.l.c.o.2.2.3.1.1.4.3.g", "13.i.k.b.13.3.e", "14.i.j.b.r.2.a.4.d", "15.h.j.b.x.1.9.1.c", "15.g.k.b.10.3.h", "16.e.l.b.3.1.u.4.3.1.e", "17.d.l.a.3.2.t.9.e", "18.c.l.9.4.1.t.b.d", "18.b.n.8.3.2.q.f.c", "18.9.p.8.4.1.q.g.b", "18.9.p.7.x.f.b", "17.9.r.5.y.f.b", "17.8.s.4.z.4.4.7.b", "17.6.26.5.c", "17.6.27.4.c", "17.4.2n.1.1", "16.5.2b.1.9.1.3", "16.4.2l.1.4", "16.4.2q", "16.3.2r", "16.2.2s", "18.2.2q"]; const ST = 2.5; const L0 = 80; const COLS = 144;
    let DOTS = null;
    const dots = () => { if (DOTS) return DOTS; const out = []; W.forEach((row, y) => { let x = 0, land = false; row.split('.').forEach((r) => { const n = parseInt(r, 36); if (land) for (let k = 0; k < n; k++) out.push([x + k, y]); x += n; land = !land; }); }); return (DOTS = out); };
    const CC = { 'United States': [39, -98], 'United Kingdom': [53, -1.5], India: [21, 78], Mexico: [23, -102], Nigeria: [9, 8], Japan: [36.5, 138], Spain: [40, -3.7], Canada: [56, -106], Australia: [-25, 134], Germany: [51, 10], UAE: [24, 54], Singapore: [1.35, 103.8], Brazil: [-10, -52], 'South Korea': [36, 128], Poland: [52, 19], Argentina: [-34, -64], Kenya: [0, 38], Netherlands: [52.2, 5.3], Philippines: [12, 122], Italy: [42.8, 12.5], Ireland: [53.3, -8], Turkey: [39, 35], Sweden: [62, 15], Chile: [-33, -71], France: [46.5, 2.5], Czechia: [49.8, 15.5], Portugal: [39.5, -8], Ghana: [7.9, -1], Norway: [61, 9], Colombia: [4.6, -74], Cyprus: [35, 33], 'South Africa': [-29, 24], Egypt: [27, 30], Vietnam: [16, 107], Indonesia: [-2, 118], Thailand: [15, 101], Pakistan: [30, 70], Russia: [58, 60], China: [35, 104], Morocco: [32, -6], Peru: [-9, -75], 'New Zealand': [-41, 174], Switzerland: [46.8, 8.2], Romania: [45.9, 25], Ukraine: [49, 32], Israel: [31.5, 34.9], 'Saudi Arabia': [24, 45], Malaysia: [3.5, 102], 'Hong Kong': [22.3, 114.2] };
    const XY = (lat, lon) => [((lon + 180) / ST) * 10, ((L0 - lat) / ST) * 10];
    // points: [{n, v, lab, c (optional color var), lat, lon}]  opt: {h, live, arcs:[[from,to]], act, legend}
    function map(points, opt = {}) {
      const w = COLS * 10, h = W.length * 10; const mx = Math.max(1, ...points.map((p) => p.v));
      const pts = points.map((p) => { const ll = p.lat != null ? [p.lat, p.lon] : CC[p.n]; if (!ll) return ''; const [x, y] = XY(ll[0], ll[1]); const r = 6 + Math.sqrt(p.v / mx) * 26; const col = p.c || 'var(--sky)';
        return `<g class="vzpt${opt.live ? ' live' : ''}"${opt.act ? ` data-act="${opt.act}" data-k="${E(p.n)}"` : ''} style="--c:${col}"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r * 1.9).toFixed(1)}" class="halo"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" class="core"/><title>${E(p.n)}: ${E(p.lab != null ? p.lab : p.v)}</title></g>`; }).join('');
      const arcs = (opt.arcs || []).map(([a, b2]) => { const A = CC[a], B = CC[b2]; if (!A || !B) return ''; const [x1, y1] = XY(A[0], A[1]); const [x2, y2] = XY(B[0], B[1]); const mxp = (x1 + x2) / 2, myp = Math.min(y1, y2) - Math.abs(x2 - x1) * 0.25 - 20; return `<path class="vzarc" d="M${x1.toFixed(0)},${y1.toFixed(0)} Q${mxp.toFixed(0)},${myp.toFixed(0)} ${x2.toFixed(0)},${y2.toFixed(0)}"/>`; }).join('');
            return `<div class="vzmap"${opt.mw ? ` style="max-width:${opt.mw}px;margin:0 auto"` : ''}><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${E(opt.label || 'World map')}">${arcs}${pts}</svg></div>`;
    }
    // sparkline
    function spark(v, opt = {}) { const w = opt.w || 120, h = opt.h || 32; const mn = Math.min(...v), mx = Math.max(...v), d = mx - mn || 1; const P = v.map((y, i) => [(i / (v.length - 1)) * w, h - 3 - ((y - mn) / d) * (h - 6)]);
      const line = P.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(''); const col = opt.c || 'var(--sky)';
      return `<svg class="vzsp" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${line}L${w},${h}L0,${h}Z" fill="${col}" opacity=".12"/><path d="${line}" fill="none" stroke="${col}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`; }
    // heatmap: rows [label], cols [label], m[r][c], fmt
    function heat(rows, cols, m, fmt, opt = {}) { const mx = Math.max(1, ...m.flat()); const col = opt.c || '124,196,255';
      return `<div class="vzhw"><div class="vzheat${opt.cls ? ' ' + opt.cls : ''}" style="grid-template-columns:${opt.lw || 44}px repeat(${cols.length},minmax(0,1fr))"><span></span>${cols.map((c, i) => `<span class="ch">${opt.skip && i % opt.skip ? '' : E(c)}</span>`).join('')}${rows.map((r, i) => `<span class="rh">${E(r)}</span>${m[i].map((v, j) => `<i style="background:rgba(${col},${(0.06 + 0.94 * (v / mx)).toFixed(2)});color:${v / mx > 0.45 ? '#08080A' : 'var(--t2)'}" title="${E(r)} · ${E(cols[j])}: ${fmt(v)}">${opt.show ? fmt(v) : ''}</i>`).join('')}`).join('')}</div></div>`; }
    // gauge (semicircle) p 0..100
    function gauge(p, big, small, opt = {}) { const R = 52, C = Math.PI * R; const col = opt.c || (p >= (opt.bad || 80) ? 'var(--no)' : p >= (opt.warn || 60) ? 'var(--wa)' : 'var(--sky)');
      return `<div class="vzg"><svg viewBox="0 0 124 70" aria-hidden="true"><path d="M10,64 A52,52 0 0 1 114,64" class="trk"/><path d="M10,64 A52,52 0 0 1 114,64" stroke="${col}" stroke-dasharray="${(C * Math.min(100, p) / 100).toFixed(1)} ${C.toFixed(1)}" class="val"/></svg><b>${big}</b><span>${small || ''}</span></div>`; }
    // ring p 0..100
    function ring(p, big, small, opt = {}) { const R = 40, C = 2 * Math.PI * R; const col = opt.c || 'var(--sky)'; const s = opt.s || 104;
      return `<div class="vzr${s < 80 ? ' sm' : ''}" style="width:${s}px;height:${s}px"><svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${R}" class="trk"/><circle cx="50" cy="50" r="${R}" class="val" stroke="${col}" stroke-dasharray="${(C * Math.min(100, p) / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 50 50)"/></svg><div><b>${big}</b>${small ? `<span>${small}</span>` : ''}</div></div>`; }
    // flow (sankey). nodes: [{id, n, col, v(optional), c}], links [{s,t,v}]
    function flow(nodes, links, fmt, opt = {}) { const Wd = 1000, H = opt.h || 300, NW = 12, GAP = opt.gap || 22; const cols = Math.max(...nodes.map((n) => n.col)) + 1; const pw = opt.pow || 1; const sc = (x) => Math.pow(x, pw);
      nodes.forEach((n) => { n._in = links.filter((l) => l.t === n.id).reduce((a, l) => a + l.v, 0); n._out = links.filter((l) => l.s === n.id).reduce((a, l) => a + l.v, 0); n._v = n.v || Math.max(n._in, n._out); });
      const tot = Math.max(...Array.from({ length: cols }, (_, c) => nodes.filter((n) => n.col === c).reduce((a, n) => a + sc(n._v), 0)));
      const maxN = Math.max(...Array.from({ length: cols }, (_, c) => nodes.filter((n) => n.col === c).length)); const k = (H - 20 - GAP * (maxN - 1)) / tot;
      for (let c = 0; c < cols; c++) { let y = 10; nodes.filter((n) => n.col === c).forEach((n) => { n._x = 6 + c * ((Wd - NW - 12) / (cols - 1)); n._y = y; n._h = Math.max(3, sc(n._v) * k); n._so = 0; n._to = 0; y += n._h + GAP; }); }
      const N = Object.fromEntries(nodes.map((n) => [n.id, n]));
      const lp = links.map((l) => { const a = N[l.s], b2 = N[l.t]; const h1 = a._h * l.v / (a._out || 1), h2 = b2._h * l.v / (b2._in || 1); const x1 = a._x + NW, x2 = b2._x, ya = a._y + a._so, yb = b2._y + b2._to; a._so += h1; b2._to += h2; const mx2 = (x1 + x2) / 2;
        return `<path class="vzfl${l.c ? ' ' + l.c : ''}" d="M${x1},${ya.toFixed(1)} C${mx2},${ya.toFixed(1)} ${mx2},${yb.toFixed(1)} ${x2},${yb.toFixed(1)} L${x2},${(yb + h2).toFixed(1)} C${mx2},${(yb + h2).toFixed(1)} ${mx2},${(ya + h1).toFixed(1)} ${x1},${(ya + h1).toFixed(1)} Z"><title>${E(a.n)} → ${E(b2.n)}: ${fmt(l.v)}</title></path>`; }).join('');
      const np = nodes.map((n) => `<rect class="vzfn ${n.c || ''}" x="${n._x}" y="${n._y.toFixed(1)}" width="${NW}" height="${n._h.toFixed(1)}" rx="2"/>`).join('');
      const lab = nodes.map((n) => { const last = n.col === cols - 1; const lx = (last ? n._x - 8 : n._x + NW + 8) / Wd * 100; return `<div class="vzfll ${last ? 'r' : ''}" style="left:${lx.toFixed(2)}%;top:${((n._y + n._h / 2) / H * 100).toFixed(2)}%"><span>${E(n.n)}</span><b>${fmt(n._v)}</b></div>`; }).join('');
      return `<div class="vzflow" style="height:${H}px"><svg viewBox="0 0 ${Wd} ${H}" preserveAspectRatio="none" role="img" aria-label="${E(opt.label || 'Flow')}">${lp}${np}</svg>${lab}</div>`; }
    // funnel steps [[label, value]]
    function funnel(steps, fmt) { const mx = steps[0][1] || 1;
      return `<div class="vzfun">${steps.map(([l, v], i) => `<div class="st"><div class="lb"><span>${E(l)}</span><b>${fmt(v)}</b></div><div class="bar"><i style="width:${(v / mx * 100).toFixed(1)}%"></i></div>${i ? `<em>${(v / steps[i - 1][1] * 100).toFixed(1)}% of previous</em>` : '<em>Start</em>'}</div>`).join('')}</div>`; }
    // network graph. nodes [{id, n, t:'trader'|'device'|'ip'|'card'|'addr', flag}], edges [[a,b]]
    const LAY = {};
    function graph(key, nodes, edges, opt = {}) { const Wd = opt.w || 980, H = opt.h || 420;
      if (!LAY[key]) { let s = 7; const R = () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; const P = {}; nodes.forEach((n) => { P[n.id] = [Wd / 2 + (R() - 0.5) * Wd * 0.6, H / 2 + (R() - 0.5) * H * 0.6]; });
        for (let it = 0; it < 320; it++) { const F = {}; nodes.forEach((n) => { F[n.id] = [0, 0]; });
          for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) { const a = P[nodes[i].id], b2 = P[nodes[j].id]; let dx = a[0] - b2[0], dy = a[1] - b2[1]; const d2 = Math.max(80, dx * dx + dy * dy); const f = 5200 / d2; const d = Math.sqrt(d2); F[nodes[i].id][0] += dx / d * f; F[nodes[i].id][1] += dy / d * f; F[nodes[j].id][0] -= dx / d * f; F[nodes[j].id][1] -= dy / d * f; }
          edges.forEach(([u, v]) => { const a = P[u], b2 = P[v]; const dx = b2[0] - a[0], dy = b2[1] - a[1]; const d = Math.sqrt(dx * dx + dy * dy) || 1; const f = (d - 74) * 0.05; F[u][0] += dx / d * f; F[u][1] += dy / d * f; F[v][0] -= dx / d * f; F[v][1] -= dy / d * f; });
          nodes.forEach((n) => { const p = P[n.id]; const t = 1 - it / 340; p[0] += Math.max(-12, Math.min(12, F[n.id][0] + (Wd / 2 - p[0]) * 0.0025)) * t; p[1] += Math.max(-12, Math.min(12, F[n.id][1] + (H / 2 - p[1]) * 0.006)) * t; p[0] = Math.max(70, Math.min(Wd - 70, p[0])); p[1] = Math.max(34, Math.min(H - 34, p[1])); }); }
        LAY[key] = P; }
      const P = LAY[key]; const sel = opt.sel;
      const ed = edges.map(([u, v]) => `<line x1="${P[u][0].toFixed(0)}" y1="${P[u][1].toFixed(0)}" x2="${P[v][0].toFixed(0)}" y2="${P[v][1].toFixed(0)}" class="${sel && (u === sel || v === sel) ? 'hot' : ''}"/>`).join('');
      const nd = nodes.map((n) => { const [x, y] = P[n.id]; const tr = n.t === 'trader'; const cls = `vzgn ${n.t}${n.flag ? ' ' + n.flag : ''}${sel === n.id ? ' sel' : ''}`;
        return `<g class="${cls}"${opt.act ? ` data-act="${opt.act}" data-id="${E(n.id)}"` : ''} transform="translate(${x.toFixed(0)},${y.toFixed(0)})">${tr ? '<circle r="13"/>' : '<rect x="-7" y="-7" width="14" height="14" rx="3"/>'}<text y="${tr ? 28 : -13}">${E(n.n)}</text><title>${E(n.n)}</title></g>`; }).join('');
      return `<div class="vzgraph"><svg viewBox="0 0 ${Wd} ${H}" role="img" aria-label="${E(opt.label || 'Network')}">${ed}${nd}</svg></div>`; }
    // bubble chart: items [{n, x, y, v, c}], axes labels
    function bubbles(items, xl, yl, fx, fy, opt = {}) { const H = opt.h || 260; const xs = items.map((i) => i.x), ys = items.map((i) => i.y); const x0 = Math.min(0, ...xs), x1 = Math.max(...xs) * 1.15, y0 = Math.min(0, ...ys) * 1.4, y1 = Math.max(...ys) * 1.3; const mv = Math.max(...items.map((i) => i.v));
      return `<div class="vzbub" style="height:${H}px"><div class="ar">${y0 < 0 ? `<div class="zero" style="top:${(y1 / (y1 - y0) * 100).toFixed(1)}%"></div>` : ''}${items.map((i) => { const s = 18 + Math.sqrt(i.v / mv) * 54; return `<div class="bb ${i.c || ''}" style="left:${((i.x - x0) / (x1 - x0) * 100).toFixed(1)}%;top:${((y1 - i.y) / (y1 - y0) * 100).toFixed(1)}%;width:${s.toFixed(0)}px;height:${s.toFixed(0)}px" title="${E(i.n)}: ${fx(i.x)} · ${fy(i.y)}"><span>${E(i.n)}</span></div>`; }).join('')}${[y1, 0, y0].filter((t, i) => i !== 2 || y0 < 0).map((t) => `<span class="yt" style="top:${((y1 - t) / (y1 - y0) * 100).toFixed(1)}%">${fy(t)}</span>`).join('')}${[0, 0.5, 1].map((f) => `<span class="xt" style="left:${(f * 100).toFixed(0)}%">${fx(x0 + (x1 - x0) * f)}</span>`).join('')}</div><div class="xl">${E(xl)}</div><div class="yl">${E(yl)}</div></div>`; }
    return { map, spark, heat, gauge, ring, flow, funnel, graph, bubbles, CC };
  })();
  const ME = '[Your Name]';
  const rng = (seed) => { let h = 2166136261; for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 10000) / 10000; }; };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const F = window.FSG; const BO = F.BO; const AN = window.__AN || { start: new Date().toISOString().slice(0, 10), visits: [], users: [], orders: [], accts: [], pays: [], disputes: [], tickets: [] };
  const N = 730; const NOWH = +new Date().toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }) % 24;
  const START = new Date(AN.start + 'T12:00:00');
  const dateOf = (i) => new Date(START.getFullYear(), START.getMonth(), START.getDate() + i);
  const TODAY = dateOf(N - 1);
  const fmtD = (d, y) => `${MON[d.getMonth()]} ${d.getDate()}${y ? ', ' + d.getFullYear() : ''}`;
  const PLAN = {}; BO.catalog.plans.forEach((p) => { PLAN[p.id] = [p.name.replace(/ Plan$/, ''), p.kind === 'funded' ? 'Instant Funding' : 'One-Time']; });
  const SKUS = []; BO.catalog.plans.forEach((p) => (p.sizes || []).forEach((z) => SKUS.push([p.id, z.size, 0, z.price])));
  const PRICE = {}; SKUS.forEach((k) => { if (PRICE[k[1]] == null) PRICE[k[1]] = k[3]; });
  const skuIx = (plan, size) => SKUS.findIndex((k) => k[0] === plan && k[1] === size);
  const CH = [['organic', 'Search, Unpaid', 0, 1], ['paid', 'Search Ads', 0, 1], ['social', 'Social Media', 0, 1], ['youtube', 'YouTube', 0, 1], ['aff', 'Affiliate and Referral Links', 0, 1], ['email', 'Email', 0, 1], ['direct', 'Direct', 0, 1], ['discord', 'Discord Communities', 0, 1]];
  const chIx = (k) => { const i = CH.findIndex((c) => c[0] === k); return i < 0 ? 6 : i; };
  const CAMPS = (F.st('content.campaigns', null) || ((BO.catalog || {}).campaigns) || []);
  const dayIx = (iso) => Math.round((new Date(String(iso).slice(0, 10) + 'T12:00:00') - START) / 864e5);
  const PROMOS = ((BO.catalog || {}).promos || []).filter((p) => p.starts).map((p) => [dayIx(p.starts), p.ends ? dayIx(p.ends) - dayIx(p.starts) + 1 : 1, p.name || p.code, (p.pct || 0) / 100, 1]).filter((p) => p[0] >= 0 && p[0] < N);
  const NOTES = PROMOS.map((p) => [p[0], p[2]]);
  // The next sale on the catalog's calendar (today or later)
  const NEXTSALE = () => ((BO.catalog || {}).promos || []).filter((p) => p.starts && dayIx(p.starts) >= N - 1 && p.active !== false).sort((a, b) => String(a.starts).localeCompare(String(b.starts)))[0] || null;
  const FUTNOTES = (from, len) => ((BO.catalog || {}).promos || []).filter((p) => p.starts).map((p) => [dayIx(p.starts) - from, p.name || p.code]).filter((q) => q[0] >= 0 && q[0] < len);
  const promoAt = (i) => PROMOS.find((p) => i >= p[0] && i < p[0] + p[1]);
  const SPEND = F.st('analytics.spend', {});
  const USERS = {}; AN.users.forEach((u) => { USERS[u.id] = u; });
  const isTest = (uid) => S.set.test && USERS[uid] && USERS[uid].demo;
  // where an account came from (server: paid, free or comeback); data from before the field read as paid
  const paidOrg = (x) => !x.org || x.org === 'paid'; const ORGOF = {}; (AN.accts || []).forEach((x) => { ORGOF[x.id] = x.org || 'paid'; });
  const srcOfU = (u) => { if (!u) return 'direct'; const t = S.set.attr === 'first' ? u.src : u.lsrc || u.src; return t && t.s ? t.s : u.referred_by ? 'aff' : 'direct'; };
  const ACCPLAN = {}; AN.accts.forEach((a) => { if (a.id) ACCPLAN[a.id] = a.plan; });
  const blank = () => ({ vis: 0, signups: 0, sku: SKUS.map(() => 0), skuAmt: SKUS.map(() => 0), orders: 0, gross: 0, discAmt: 0, checkout: 0, refunds: 0, refundAmt: 0, cbs: 0, cbAmt: 0, resets: 0, resetRev: 0, renew: 0, act: 0, cred: 0, rfp: 0, breaches: 0, passes: 0, funded: 0, payN: 0, payAmt: 0, spend: 0, chv: CH.map(() => 0), cho: CH.map(() => 0), chr: CH.map(() => 0), pp: {}, promo: '' });
  let D = [];
  function buildD() {
    D = Array.from({ length: N }, (_, i) => Object.assign(blank(), { i, dt: dateOf(i) }));
    const at = (d) => (d != null && d >= 0 && d < N ? D[d] : null);
    const pp = (x, plan) => (x.pp[plan] = x.pp[plan] || { passes: 0, breaches: 0, funded: 0, payN: 0, payAmt: 0, refunds: 0, refundAmt: 0, rfp: 0, resets: 0, resetRev: 0, checkout: 0 });
    AN.visits.forEach((v) => { const x = at(v.d); if (x) { x.vis += v.n; x.chv[chIx(v.src)] += v.n; } });
    AN.users.forEach((u) => { if (S.set.test && u.demo) return; const x = at(u.d); if (x) x.signups++; });
    AN.orders.forEach((o) => { if (isTest(o.u) || (S.set.test && o.pv === 'test' && !USERS[o.u])) return;
      const c = at(o.c); const plan0 = ((o.items || [])[0] || {}).plan; if (c) { c.checkout++; if (plan0) pp(c, plan0).checkout++; }
      const x = at(o.p); if (x && ['paid', 'refunded'].includes(o.status)) {
        const pl = (o.lines || []).filter((l) => l.kind === 'plan'); let g = 0;
        if (['evaluation', 'instant', 'mixed'].includes(o.kind)) { (o.items || []).forEach((it, j) => { const k = skuIx(it.plan, it.size); const amt = pl[j] ? pl[j].amount : (it.unit || 0) * (it.qty || 1); if (k >= 0) { x.sku[k] += it.qty || 1; x.skuAmt[k] += amt; } g += amt; });
          const addon = (o.lines || []).filter((l) => l.kind === 'addon').reduce((a, l) => a + l.amount, 0); const k0 = skuIx(((o.items || [])[0] || {}).plan, ((o.items || [])[0] || {}).size); if (k0 >= 0) x.skuAmt[k0] += addon; g += addon; x.gross += g; x.discAmt += o.disc; x.addon = (x.addon || 0) + addon; x.cho[chIx(srcOfU(USERS[o.u]))] += (o.items || []).reduce((a, it) => a + (it.qty || 1), 0); }
        else if (o.kind === 'reset') { x.resets++; x.resetRev += o.tot; }
        else if (o.kind === 'renewal') x.renew += o.tot;
        else if (o.kind === 'credits') x.cred += o.tot;
        else x.act += o.tot;
        // Revenue leaves out orders that were refunded later (the same as Home and Finance); they are counted here by the day they were paid
        if (o.status === 'refunded') { x.rfp += o.tot; if (plan0) pp(x, plan0).rfp += o.tot; } else x.chr[chIx(srcOfU(USERS[o.u]))] += o.tot; }
      const r = at(o.rf); if (r && o.status === 'refunded') { r.refunds++; r.refundAmt += o.tot; if (plan0) { pp(r, plan0).refunds++; pp(r, plan0).refundAmt += o.tot; } } });
    // pass, breach, funded and payout figures count paid accounts only; free and Comeback accounts (org, server packs_launch.ORIGIN) are shown apart
    AN.accts.forEach((a) => { if (isTest(a.u) || !paidOrg(a)) return; if (a.kind === 'funded' || a.par) { const x = at(a.c); if (x && a.kind === 'funded') { x.funded++; pp(x, a.plan).funded++; } }
      if (a.kind !== 'funded') { const p2 = at(a.pa); if (p2) { p2.passes++; pp(p2, a.plan).passes++; } } const b2 = at(a.br); if (b2) { b2.breaches++; pp(b2, a.plan).breaches++; } });
    AN.pays.forEach((p) => { if (isTest(p.u) || ORGOF[p.ac] === 'free' || ORGOF[p.ac] === 'comeback') return; const x = at(p.d); if (x) { x.payN++; x.payAmt += p.a; const pl = ACCPLAN[p.ac]; if (pl) { pp(x, pl).payN++; pp(x, pl).payAmt += p.a; } } });
    AN.disputes.forEach((c) => { const x = at(c.d); if (x) { x.cbs++; x.cbAmt += c.a; } });
    D.forEach((d) => { d.orders = d.sku.reduce((a, b) => a + b, 0); d.disc = d.gross ? d.discAmt / d.gross : 0; d.net = d.gross - d.discAmt; d.rev = d.net + d.resetRev + d.renew + d.act + d.cred - d.rfp; const mk = `${d.dt.getFullYear()}-${String(d.dt.getMonth() + 1).padStart(2, '0')}`; const sp = SPEND[mk] || {}; const dim = new Date(d.dt.getFullYear(), d.dt.getMonth() + 1, 0).getDate(); d.spend = Object.values(sp).reduce((a, v) => a + (+v || 0), 0) / dim; d.sp = CH.map((c) => (+sp[c[0]] || 0) / dim); });
  }
  const COUNTRIES = []; const PLATS = []; const BREACH = []; const CODES = []; const AFFS = []; const CAMPAIGNS = [];
  const REPORTS = F.st('analytics.reports', []).map((r) => Object.assign({}, r));
  const GOALS = F.st('analytics.goals', [{ k: 'revenue', n: 'Revenue', t: 0, f: 'money' }, { k: 'orders', n: 'Evaluations Sold', t: 0, f: 'num' }, { k: 'signups', n: 'New Sign-Ups', t: 0, f: 'num' }, { k: 'refundRate', n: 'Refund Rate Below', t: 3, f: 'pct', inv: true }, { k: 'payoutRatio', n: 'Payouts as Share of Revenue Below', t: 55, f: 'pct', inv: true }, { k: 'conv', n: 'Visitor to Buyer', t: 2, f: 'pct' }]).map((g) => Object.assign({}, g));

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const XL = (board, hash, label, cls) => `<a class="${cls || 'lnk'}" href="/admin/${board.toLowerCase()}${hash ? '#' + hash : ''}">${label}</a>`;
  const money = (v) => (v < 0 ? '−' : '') + '$' + Math.abs(Math.round(v)).toLocaleString('en-US');
  const kmoney = (v) => { const a = Math.abs(v); const s = v < 0 ? '−' : ''; return a >= 1e6 ? `${s}$${(a / 1e6).toFixed(2)}M` : a >= 1e4 ? `${s}$${(a / 1e3).toFixed(1)}K` : money(v); };
  const num = (v) => Math.round(v).toLocaleString('en-US');
  const pct = (v, d = 1) => (v == null || !isFinite(v) ? '—' : v.toFixed(d) + '%');
  const S = { cmpMode: 'prev', dashEdit: false, view: 'overview', range: 30, cmp: true, plan: 'all', metric: 'revenue', toast: '', drawer: null, cohort: 'again', sortCh: 'revenue', live: { vis: (BO.live || {}).online || 0, chk: (BO.live || {}).checkout || 0 }, feed: [],
    b: { m: 'revenue', g: 'week', c: 'bar', range: 90, name: '' }, set: Object.assign({ tz: 'Eastern Time', cur: 'USD', attr: 'last', win: 30, test: false, staff: true, refunds: true, week: 'Monday' }, F.st('analytics.settings', {})) };
  buildD(); F.watch(() => S.set, 'analytics.settings');
  const SCHED = F.st('analytics.sched', []).map((x) => Object.assign({}, x)).filter((x) => REPORTS.some((r) => r.id === x.id));
  const HW = Array.from({ length: 24 }, () => 1); AN.orders.forEach((o) => { if (o.p != null && o.p > N - 60 && o.hr != null) HW[o.hr] += 1; }); const HWS = HW.reduce((a, b) => a + b, 0);
  const hourShare = (day) => { const h = Array(24).fill(0); AN.orders.forEach((o) => { if (o.p === day && o.hr != null && !isTest(o.u)) h[o.hr] += o.tot; }); const t = h.reduce((a, b) => a + b, 0); return t ? h.map((v) => v / t) : h.map(() => 1 / 24); };
  const todayFrac = (() => { const y = hourShare(N - 2); return y.slice(0, NOWH + 1).reduce((a, b) => a + b, 0) || 1; })();

  // ---------- aggregation ----------
  const PK = Object.keys(PLAN);
  function agg(a, b, scale = 1) {
    const T = { vis: 0, signups: 0, orders: 0, gross: 0, discAmt: 0, net: 0, resets: 0, resetRev: 0, renew: 0, act: 0, cred: 0, rfp: 0, refunds: 0, refundAmt: 0, cbs: 0, cbAmt: 0, passes: 0, breaches: 0, funded: 0, payN: 0, payAmt: 0, spend: 0, checkout: 0, sku: SKUS.map(() => 0), chv: CH.map(() => 0), cho: CH.map(() => 0), chr: CH.map(() => 0), sp: CH.map(() => 0), days: 0 };
    const all = S.plan === 'all'; const pk = (d, k) => (all ? d[k] : ((d.pp[S.plan] || {})[k] || 0));
    for (let i = Math.max(0, a); i <= Math.min(N - 1, b); i++) { const d = D[i]; T.days++;
      const sel = d.sku.map((c, k) => (all || SKUS[k][0] === S.plan ? c : 0)); const so = sel.reduce((x, y) => x + y, 0); const sh = d.orders ? so / d.orders : 0;
      const sg = d.skuAmt.reduce((x, c, k) => x + (all || SKUS[k][0] === S.plan ? c : 0), 0);
      T.vis += d.vis * scale; T.signups += d.signups * scale; T.orders += so * scale; T.gross += sg * scale; T.discAmt += sg * d.disc * scale; T.net += sg * (1 - d.disc) * scale;
      T.resets += (all ? d.resets : d.resets * sh) * scale; T.resetRev += (all ? d.resetRev : d.resetRev * sh) * scale; T.renew += (all ? d.renew : 0) * scale; T.act += (all ? d.act : 0) * scale; T.cred += (all ? d.cred : 0) * scale; T.rfp += pk(d, 'rfp') * scale;
      T.refunds += pk(d, 'refunds') * scale; T.refundAmt += pk(d, 'refundAmt') * scale; T.cbs += (all ? d.cbs : d.cbs * sh) * scale; T.cbAmt += (all ? d.cbAmt : d.cbAmt * sh) * scale;
      T.passes += pk(d, 'passes') * scale; T.breaches += pk(d, 'breaches') * scale; T.funded += pk(d, 'funded') * scale; T.payN += pk(d, 'payN') * scale; T.payAmt += pk(d, 'payAmt') * scale;
      T.spend += d.spend * scale; T.checkout += pk(d, 'checkout') * scale;
      sel.forEach((c, k) => { T.sku[k] += c * scale; }); d.chv.forEach((c, k) => { T.chv[k] += c * scale; T.cho[k] += d.cho[k] * sh * scale; T.chr[k] += d.chr[k] * sh * scale; T.sp[k] += d.sp[k] * scale; }); }
    T.sales = T.net + T.resetRev + T.renew + T.act + T.cred; T.revenue = T.sales - T.rfp; T.customers = custIn(a, b) * scale; T.netAfter = T.revenue - T.cbAmt - T.payAmt;
    return T;
  }
  // Revenue by Plan: what was actually paid (after discounts) in the range, split over plans by the server (orders[].pa), for the same orders
  // Revenue counts (paid in the range and not refunded since), so the rows sum to the Revenue tile. Credit packs have no plan.
  function revByPlan(a, b) { const by = {};
    AN.orders.forEach((o) => { if (isTest(o.u) || (S.set.test && o.pv === 'test' && !USERS[o.u])) return; if (o.p == null || o.p < a || o.p > b || o.status !== 'paid') return;
      Object.entries(o.pa || {}).forEach(([k, v]) => { if (S.plan !== 'all' && k !== S.plan) return; by[k] = (by[k] || 0) + v; }); });
    return Object.entries(by).map(([k, v]) => [PLAN[k] ? esc(PLAN[k][0]) : k === 'credits' ? 'Credit Packs' : 'Other', v]).filter((x) => x[1] > 0).sort((x, y) => y[1] - x[1]); }
  // first-time buyers whose first paid order falls in the range
  const FIRST = (() => { const f = {}; AN.orders.forEach((o) => { if (o.p != null && ['paid', 'refunded'].includes(o.status) && (f[o.u] == null || o.p < f[o.u].p)) f[o.u] = o; }); return f; })();
  function custIn(a, b) { let n = 0; Object.entries(FIRST).forEach(([u, o]) => { if (isTest(+u)) return; if (o.p >= a && o.p <= b && (S.plan === 'all' || ((o.items || [])[0] || {}).plan === S.plan)) n++; }); return n; }

  const M = {
    revenue: ['Revenue', kmoney, (T) => T.revenue], net: ['Net After Payouts', kmoney, (T) => T.netAfter], orders: ['Evaluations Sold', num, (T) => T.orders], customers: ['New Customers', num, (T) => T.customers],
    aov: ['Average Order', money, (T) => (T.orders ? T.net / T.orders : 0)], conv: ['Visitor to Buyer', (v) => pct(v, 2), (T) => (T.vis && T.vis >= T.orders ? T.orders / T.vis * 100 : null)], vis: ['Visitors', num, (T) => T.vis], signups: ['Sign-Ups', num, (T) => T.signups],
    passrate: ['Pass Rate', pct, (T) => (T.passes + T.breaches ? T.passes / (T.passes + T.breaches) * 100 : 0)], payouts: ['Payouts Paid', kmoney, (T) => T.payAmt], payoutRatio: ['Payouts as Share of Revenue', pct, (T) => (T.revenue ? T.payAmt / T.revenue * 100 : 0)],
    refundRate: ['Refund Rate', pct, (T) => (T.orders ? T.refunds / T.orders * 100 : 0)], refunds: ['Refunds', kmoney, (T) => T.refundAmt], spend: ['Marketing Spend', kmoney, (T) => T.spend], cac: ['Cost per New Customer', money, (T) => (T.customers ? T.spend / T.customers : 0)] };
  const INV = { refundRate: 1, payoutRatio: 1, spend: 1, cac: 1, refunds: 1, payouts: 'n' };
  const SH = () => (S.cmpMode === 'year' ? 364 : null);
  const rng2 = () => { if (S.range === 'today') return SH() ? [N - 1, N - 1, N - 365, N - 365] : [N - 1, N - 1, N - 2, N - 2]; const L = S.range; const sh = SH() || L; return [N - L, N - 1, N - L - sh, N - 1 - sh]; };
  const cur = () => { const [a, b] = rng2(); return agg(a, b, 1); };
  const prev = () => { const [, , c, d] = rng2(); return agg(c, d, S.range === 'today' ? todayFrac : 1); };
  const rangeLabel = () => ({ today: 'Today', 7: 'Last 7 Days', 30: 'Last 30 Days', 90: 'Last 90 Days', 365: 'Last 12 Months' }[S.range]);
  const prevLabel = () => (S.cmpMode === 'year' ? 'the same time last year' : S.range === 'today' ? 'yesterday at this time' : 'the ' + rangeLabel().toLowerCase().replace('last', 'previous'));
  function buckets(range) {
    range = range || S.range;
    if (range === 'today') { const th = hourShare(N - 1), yh = hourShare(SH() ? N - 365 : N - 2); return Array.from({ length: 24 }, (_, h) => ({ l: `${h % 12 || 12}${h < 12 ? ' AM' : ' PM'}`, a: N - 1, b: N - 1, s: h <= NOWH ? th[h] : null, pa: SH() ? N - 365 : N - 2, pb: SH() ? N - 365 : N - 2, ps: yh[h] })); }
    if (range <= 90) return Array.from({ length: range }, (_, k) => { const i = N - range + k; return { l: fmtD(D[i].dt), a: i, b: i, s: 1, pa: i - (SH() || range), pb: i - (SH() || range), ps: 1, i }; });
    return Array.from({ length: 52 }, (_, k) => { const b = N - 1 - (51 - k) * 7; return { l: fmtD(D[b - 6].dt), a: b - 6, b, s: 1, pa: b - 6 - 364, pb: b - 364, ps: 1, i: b }; });
  }
  const series = (k, range) => { const bs = buckets(range); return { labels: bs.map((x) => x.l), cur: bs.map((x) => (x.s == null ? null : M[k][2](agg(x.a, x.b, x.s)))), prev: bs.map((x) => M[k][2](agg(x.pa, x.pb, x.ps))), bs }; };
  const delta = (c, p, inv) => { if (!p) return '<span class="dl">New</span>'; const d = (c - p) / Math.abs(p) * 100; const good = inv ? d < 0 : d > 0; return `<span class="dl ${Math.abs(d) < 0.5 || inv === 'n' ? '' : good ? 'up' : 'dn'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(1)}%</span>`; };

  // ---------- live helpers ----------
  const inR = (d, a, b) => d != null && d >= a && d <= b;
  const planOk = (o) => S.plan === 'all' || ((o.items || [])[0] || {}).plan === S.plan;
  const paidIn = (a, b) => AN.orders.filter((o) => ['paid', 'refunded'].includes(o.status) && inR(o.p, a, b) && !isTest(o.u) && planOk(o));
  const acctOk = (x) => !isTest(x.u) && paidOrg(x) && (S.plan === 'all' || x.plan === S.plan);
  const RG = () => rng2().slice(0, 2);
  let DN = null; try { DN = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) { /* old browser */ }
  const regionName = (c) => (!c ? 'Unknown' : c.length === 2 && DN ? (DN.of(c.toUpperCase()) || c) : c);
  const median = (arr) => { const v = arr.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const dd = (v) => (v == null ? '—' : v < 1 ? 'Same Day' : `${v.toFixed(v < 10 ? 1 : 0).replace('.0', '')} Day${v >= 1.05 || v < 0.95 ? 's' : ''}`);
  function geoRows(a, b) { const g = {}; const row = (n) => (g[n] = g[n] || { n, vis: 0, buyers: new Set(), orders: 0, rev: 0, refunds: 0, refundAmt: 0, passes: 0, breaches: 0 });
    AN.visits.forEach((v) => { if (inR(v.d, a, b) && v.country) row(regionName(v.country)).vis += v.n; });
    paidIn(a, b).forEach((o) => { const r = row(regionName((USERS[o.u] || {}).country)); r.buyers.add(o.u); r.orders++; r.rev += o.status === 'paid' ? o.tot : 0; if (o.status === 'refunded') { r.refunds++; r.refundAmt += o.tot; } });
    AN.accts.forEach((x) => { if (!acctOk(x)) return; const n = regionName((USERS[x.u] || {}).country); if (inR(x.pa, a, b) && x.kind !== 'funded') row(n).passes++; if (inR(x.br, a, b)) row(n).breaches++; });
    return Object.values(g).map((r) => ({ ...r, buyers: r.buyers.size })).sort((x, y) => y.rev - x.rev || y.vis - x.vis); }
  const spent = (() => { const m = {}; AN.orders.forEach((o) => { if (['paid', 'refunded'].includes(o.status) && o.p != null) { (m[o.u] = m[o.u] || []).push(o); } }); return m; })();
  const ltvOf = (u, days) => (spent[u] || []).filter((o) => o.status === 'paid' && (days == null || o.p - FIRST[u].p <= days)).reduce((a, o) => a + o.tot, 0);
  const COST = Object.assign({ proc: 4.2, procFix: 0.3, platEval: 0, platFunded: 0, data: 0, kyc: 1.9, affShare: 0, affRate: 10, cbFee: 15 }, F.st('risk.costs', {}));
  ['proc', 'procFix', 'platEval', 'platFunded', 'data', 'kyc', 'affRate', 'cbFee'].forEach((k) => { COST[k] = +COST[k] || 0; });
  // ---------- charts ----------
  const CHARTS = {};
  const nice = (v) => { if (v <= 0) return 1; const e = Math.pow(10, Math.floor(Math.log10(v))); const f = v / e; return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => f <= s)) * e; };
  function lineChart(id, labels, sers, fmt, opt = {}) {
    const H = opt.h || 260; const vals = sers.flatMap((s) => s.v.filter((x) => x != null)); const max = nice(Math.max(...vals, 0) * 1.08); const n = labels.length;
    const X = (i) => (n === 1 ? 50 : i / (n - 1) * 100); const Y = (v) => 100 - v / max * 100;
    CHARTS[id] = { labels, sers, fmt };
    const path = (v) => v.map((y, i) => (y == null ? null : `${X(i).toFixed(2)},${Y(y).toFixed(2)}`)).filter(Boolean).join(' ');
    const nt = n <= 7 ? n : 6; const xt = Array.from({ length: nt }, (_, k) => Math.round(k * (n - 1) / Math.max(1, nt - 1)));
    const notes = (opt.notes || []).filter((q) => q[0] >= 0 && q[0] < n);
    return `<div class="chw" data-chart="${id}" style="height:${H + 26}px"><div class="cha" style="height:${H}px">${[0, 1, 2, 3, 4].map((g) => `<div class="gl" style="top:${g * 25}%"><span>${fmt(max * (1 - g / 4))}</span></div>`).join('')}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" class="lc">${sers.map((s, k) => `${k === 0 && !s.dash ? `<polygon class="ar" points="0,100 ${path(s.v)} ${X(s.v.map((y, i) => (y == null ? -1 : i)).reduce((a, b) => Math.max(a, b), 0))},100"/>` : ''}<polyline class="ln ${s.cls || ''}" points="${path(s.v)}" vector-effect="non-scaling-stroke"/>`).join('')}</svg>
      ${notes.map((q) => `<div class="an ${X(q[0]) > 50 ? 'rt' : ''}" style="left:${X(q[0])}%"><i title="${esc(q[1])}"></i><span>${esc(q[1])}</span></div>`).join('')}<div class="chx" style="display:none"></div><div class="tip" style="display:none"></div></div>
      <div class="xl">${xt.map((i) => `<span style="left:${X(i)}%">${esc(labels[i])}</span>`).join('')}</div></div>`;
  }
  function vbars(items, fmt, opt = {}) { const mx = Math.max(1, ...items.map((x) => Math.max(x[1], x[2] || 0)));
    return `<div class="vb" style="height:${opt.h || 200}px">${items.map((x) => `<div title="${esc(x[0])}: ${fmt(x[1])}${x[2] != null ? ' · ' + (opt.n2 || '') + ' ' + fmt(x[2]) : ''}"><div class="vbb"><i style="height:${x[1] / mx * 100}%"></i>${x[2] != null ? `<i class="b2" style="height:${x[2] / mx * 100}%"></i>` : ''}</div><span>${esc(x[0])}</span></div>`).join('')}</div>`; }
  function stack(cols, names, fmt, h) { const mx = Math.max(1, ...cols.map((c) => c.v.reduce((a, b) => a + b, 0)));
    return `<div class="stk" style="height:${h || 220}px">${cols.map((c) => `<div title="${esc(c.l)}: ${c.v.map((v, k) => names[k] + ' ' + fmt(v)).join(', ')}"><div class="stb">${c.v.map((v, k) => `<i class="s${k}" style="height:${v / mx * 100}%"></i>`).join('')}</div><span>${esc(c.lab || '')}</span></div>`).join('')}</div><div class="stx"><span>${esc(cols[0] ? cols[0].l : '')}</span><span>${esc(cols.length ? cols[cols.length - 1].l : '')}</span></div>
      <div class="lgd2">${names.map((nm, k) => `<span><i class="s${k}"></i>${esc(nm)}</span>`).join('')}</div>`; }
  const hbars = (items, fmt, color) => { const mx = Math.max(1, ...items.map((x) => x[1])); return items.map((x) => `<div><div class="rowl"><span>${x[0]}</span><b>${fmt(x[1])}${x[2] ? `<em class="hint"> · ${x[2]}</em>` : ''}</b></div><div class="split"><i style="width:${x[1] / mx * 100}%${color ? ';background:' + color : ''}"></i></div></div>`).join(''); };
  const card = (title, lab, body, extra = '') => `<div class="card m0"><div class="ch"><h3>${title}</h3>${lab ? `<span class="lab">${lab}</span>` : ''}${extra}</div>${body}</div>`;
  const tiles = (arr, cls = 't4') => `<div class="tiles ${cls}">${arr.map(([l, v, d, s, act]) => `<${act ? `button class="tile lk ${act === S.metric ? 'sel' : ''}" data-act="metric" data-k="${act}"` : 'div class="tile"'}><span>${l}</span><b>${v}</b><small>${d || ''}${s ? ` <span class="hint">${s}</span>` : ''}</small></${act ? 'button' : 'div'}>`).join('')}</div>`;
  const kt = (k, T, P, act) => [M[k][0], M[k][1](M[k][2](T)), S.cmp ? delta(M[k][2](T), M[k][2](P), INV[k]) : '', S.cmp ? 'vs ' + M[k][1](M[k][2](P)) : '', act ? k : null];

  // ---------- nav ----------
  const AREAS = [{ h: 'Analytics' },
    { id: 'ov', n: 'Overview', b: () => ALERTS.filter((x) => x.st === 'new').length || null, bad: true, tabs: [['overview', 'Overview'], ['live', 'Live'], ['mydash', 'My Dashboard'], ['alerts', 'Alerts', () => ALERTS.filter((x) => x.st === 'new').length || null]] },
    { id: 'rev', n: 'Revenue', tabs: [['sales', 'Sales'], ['mix', 'Plans and Sizes'], ['addons', 'Resets and Renewals'], ['refunds', 'Refunds and Chargebacks'], ['discounts', 'Discount Codes']] },
    { id: 'money', n: 'Money', tabs: [['forecast', 'Forecast'], ['cash', 'Cash Flow'], ['liab', 'Payout Liability'], ['unit', 'Unit Economics']] },
    { id: 'cus', n: 'Customers', tabs: [['funnel', 'Customer Journey'], ['cohorts', 'Cohorts'], ['ltv', 'Lifetime Value'], ['geo', 'Countries'], ['segments', 'Segments'], ['churn', 'Churn Risk']] },
    { id: 'mkt', n: 'Marketing', tabs: [['seo', 'SEO'], ['channels', 'Traffic Sources'], ['campaigns', 'Campaigns'], ['affiliates', 'Affiliates'], ['checkout', 'Checkout'], ['attrib', 'Attribution'], ['promos', 'Sales and Promos']] },
    { id: 'trd', n: 'Trading', tabs: [['pass', 'Pass Rates'], ['breach', 'Why Accounts Breach'], ['funded', 'Funded and Payouts'], ['plat', 'Platforms'], ['styles', 'Trader Styles'], ['market', 'Market Conditions']] },
    { id: 'prod', n: 'Product', b: () => EXPS.filter((x) => x.st === 'running').length, tabs: [['exps', 'Experiments'], ['pricing', 'Pricing'], ['pages', 'Website Pages']] },
    { h: 'Tools' },
    { id: 'rep', n: 'Reports', b: () => SCHED.filter((x) => x.on).length, tabs: [['reports', 'Saved Reports'], ['builder', 'Report Builder'], ['sched', 'Scheduled']] },
    { id: 'goals', n: 'Goals', tabs: [['goals', 'Goals']] },
    { id: 'set', n: 'Data Settings', tabs: [['sources', 'Data Sources'], ['setts', 'Settings']] }];
  const TOOL = ['reports', 'builder', 'sched', 'goals', 'sources', 'setts'];
  const areaOf = (v) => AREAS.find((x) => x.tabs && x.tabs.some((t) => t[0] === v)) || AREAS[1];
  const lastTab = {};
  const navHtml = () => { const c = areaOf(S.view); return AREAS.map((x) => { if (x.h) return `<h6>${x.h}</h6>`; const b = x.b && x.b(); return `<button class="ni ${c === x ? 'on' : ''}" data-act="area" data-k="${x.id}">${x.n}${b != null ? `<i class="${x.bad ? 'bad' : ''}">${b}</i>` : ''}</button>`; }).join(''); };
  const mnavHtml = () => { const c = areaOf(S.view); let o = ''; let open = false; AREAS.forEach((x) => { if (x.h) { if (open) o += '</optgroup>'; o += `<optgroup label="${x.h}">`; open = true; } else o += `<option value="a:${x.id}" ${c === x ? 'selected' : ''}>${x.n}</option>`; }); return o + '</optgroup>'; };
  const subtabs = () => { const x = areaOf(S.view); lastTab[x.id] = S.view; if (x.tabs.length < 2) return ''; return `<div class="subt" role="tablist" aria-label="${x.n}">${x.tabs.map((t) => { const c = t[2] && t[2](); return `<button role="tab" aria-selected="${S.view === t[0]}" class="${S.view === t[0] ? 'on' : ''}" data-act="go" data-v="${t[0]}">${t[1]}${c != null ? `<i class="bad">${c}</i>` : ''}</button>`; }).join('')}</div>`; };
  const filterBar = () => `<div class="fbar"><div class="seg">${[['today', 'Today'], [7, '7 Days'], [30, '30 Days'], [90, '90 Days'], [365, '12 Months']].map(([k, l]) => `<button class="${S.range === k ? 'on' : ''}" data-act="range" data-k="${k}">${l}</button>`).join('')}</div>
    <label class="il cmpl"><button class="sw ${S.cmp ? 'on' : ''}" role="switch" aria-checked="${S.cmp}" aria-label="Compare to previous period" data-act="cmp"></button>Compare</label>${S.cmp ? `<select data-bind="cmpMode" aria-label="Compare with" class="cmps"><option value="prev" ${S.cmpMode !== 'year' ? 'selected' : ''}>Previous Period</option><option value="year" ${S.cmpMode === 'year' ? 'selected' : ''}>Same Time Last Year</option></select>` : ''}
    <select data-bind="plan" aria-label="Plan">${[['all', 'All Plans'], ...PK.map((k) => [k, PLAN[k][0]])].map(([k, l]) => `<option value="${esc(k)}" ${S.plan === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
    <span class="fbr"><span class="hint">${rangeLabel()} · Eastern Time · ${AN.at ? 'Updated ' + (F.ago(AN.at) === 'Just now' ? 'just now' : F.ago(AN.at) + ' ago') : 'Not loaded'}${S.set.test ? ' · Demo traders left out' : ''}</span><button class="pill sm" data-act="export">Export</button></span></div>`;
  const REVHINT = 'Revenue is what paid orders brought in, by the day they were paid, leaving out orders that were refunded. Home and Finance count it the same way.';
  const ph = (t, p, act = '') => `<div class="ph"><div><h1>${t}</h1><p>${p}</p></div>${act ? `<div class="act">${act}</div>` : ''}</div>`;

  // ---------- overview ----------

  const geoPts = (T, key) => geoRows(...RG()).slice(0, 14).filter((r) => r.n !== 'Unknown').map((r) => { const v = key === 'vis' ? r.vis : key === 'refund' ? (r.orders ? r.refunds / r.orders * 100 : 0) : key === 'pass' ? (r.passes + r.breaches ? r.passes / (r.passes + r.breaches) * 100 : 0) : r.rev;
    const lab = key === 'vis' ? num(r.vis) + ' visitors' : key === 'refund' ? pct(v) + ' refunds' : key === 'pass' ? pct(v) + ' pass rate' : kmoney(r.rev) + ' revenue'; return { n: r.n, v, lab, c: key === 'refund' && v > 3 ? 'var(--no)' : undefined }; });
  const hourHeat = () => { const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']; const hrs = Array.from({ length: 24 }, (_, h) => `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`);
    const m = days.map(() => hrs.map(() => 0)); AN.orders.forEach((o) => { if (o.p != null && o.p > N - 91 && o.dw && o.hr != null && !isTest(o.u)) m[o.dw - 1][o.hr]++; }); return VZ.heat(days, hrs, m, (v) => v + ' orders', { skip: 3, cls: 'tall' }); };
  const busiest = () => { const c = {}; AN.orders.forEach((o) => { if (o.p != null && o.p > N - 91 && o.hr != null) c[o.hr] = (c[o.hr] || 0) + 1; }); const top = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return top ? `Busiest hour over the last 90 days: ${(+top[0]) % 12 || 12} ${+top[0] < 12 ? 'AM' : 'PM'} Eastern.` : 'No orders in the last 90 days yet.'; };
  const journeyFlow = (T) => { const L = (n) => Math.max(1, Math.round(n));
    const nodes = [{ id: 's', n: 'Signed Up', col: 0 }, { id: 'c', n: 'Started Checkout', col: 1 }, { id: 'sl', n: 'Did Not Start', col: 1, c: 'out' }, { id: 'o', n: 'Bought', col: 2 }, { id: 'ab', n: 'Left Checkout', col: 2, c: 'out' }, { id: 'p', n: 'Passed', col: 3, c: 'ok' }, { id: 'f', n: 'Failed or Still Trading', col: 3, c: 'out' }, { id: 'fu', n: 'Funded', col: 4, c: 'ok' }, { id: 'pw', n: 'Waiting on KYC', col: 4, c: 'out' }];
    const links = [{ s: 's', t: 'c', v: L(T.checkout) }, { s: 's', t: 'sl', v: L(T.signups - T.checkout), c: 'out' }, { s: 'c', t: 'o', v: L(T.orders) }, { s: 'c', t: 'ab', v: L(T.checkout - T.orders), c: 'out' }, { s: 'o', t: 'p', v: L(T.passes), c: 'ok' }, { s: 'o', t: 'f', v: L(T.orders - T.passes), c: 'out' }, { s: 'p', t: 'fu', v: L(T.funded), c: 'ok' }, { s: 'p', t: 'pw', v: L(T.passes - T.funded), c: 'out' }];
    return VZ.flow(nodes, links, (v) => num(v), { h: 320, pow: 0.6, gap: 40, label: 'Customer journey flow' }); };
  function vOverview() {
    const T = cur(), P = prev(); const s = series(S.metric); const idxNote = (i) => s.bs.findIndex((b) => b.i != null && i >= b.a && i <= b.b);
    const notes = S.range === 'today' ? [] : [...NOTES, ...UNOTES.map((u) => [u.i, u.t])].map((q) => [idxNote(q[0]), q[1]]).filter((q) => q[0] >= 0);
    const byPlan = revByPlan(...rng2().slice(0, 2));
    const chRev = CH.map((c, k) => [c[1], T.chr[k]]).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const goalsM = goalProgress().slice(0, 3);
    const ins = insights(T, P);
    return `${ph('Overview', `How FundedSky is doing, ${rangeLabel().toLowerCase()}${S.cmp ? ', compared with ' + prevLabel() : ''}. ${REVHINT}`)}${filterBar()}
      ${tiles([kt('revenue', T, P, 1), kt('orders', T, P, 1), kt('customers', T, P, 1), kt('aov', T, P, 1)])}${tiles([kt('conv', T, P, 1), kt('passrate', T, P, 1), kt('payouts', T, P, 1), kt('net', T, P, 1)])}
      <div class="two wl" style="margin-bottom:14px">${card('Buyers Around the World', 'Revenue · ' + rangeLabel(), `<div class="cb">${VZ.map(geoPts(T, 'rev'), { label: 'Revenue by country' })}</div>`, '<div class="r"><button class="lnk" data-act="go" data-v="geo">All Countries</button></div>')}${card('When People Buy', 'Orders by hour, Eastern Time', `<div class="cb">${hourHeat()}<p class="hint" style="margin:12px 0 0">${busiest()}</p></div>`)}</div>
      <div class="two wl2 eq"><div class="card m0"><div class="ch"><h3>${M[S.metric][0]}</h3><span class="lab">${S.range === 'today' ? 'By Hour' : S.range === 365 ? 'By Week' : 'By Day'}</span><div class="r lgl"><span><i class="l1"></i>${rangeLabel()}</span>${S.cmp ? `<span><i class="l2"></i>${S.cmpMode === 'year' ? 'Last Year' : 'Previous'}</span>` : ''}<button class="lnk" data-act="noteNew">Add Note</button></div></div><div class="cb">${lineChart('main', s.labels, [{ v: s.cur }, ...(S.cmp ? [{ v: s.prev, cls: 'cmp', dash: 1 }] : [])], M[S.metric][1], { h: 392, notes })}</div></div>
      <div class="card m0"><div class="ch"><h3>Live Now</h3><span class="livec"><i></i>Live</span></div><div class="cb"><div class="lvg"><div><span>Logged In Now</span><b id="lv-vis">${S.live.vis}</b></div><div><span>In Checkout</span><b id="lv-chk">${S.live.chk}</b></div><div><span>Evaluations Sold Today</span><b>${num(agg(N - 1, N - 1, 1).orders)}</b></div><div><span>Revenue Today</span><b>${kmoney(agg(N - 1, N - 1, 1).revenue)}</b></div></div>
        <div style="margin:12px 0 4px">${VZ.map(geoRows(N - 1, N - 1).filter((r) => r.vis && r.n !== 'Unknown').slice(0, 10).map((r) => ({ n: r.n, v: r.vis, lab: r.vis + ' visitors today' })), { live: true, label: 'Visitors today', mw: 440 })}</div><h4 class="sh">Latest Orders</h4><div class="feed" id="lv-feed">${feedHtml()}</div></div></div></div>
      <div class="three"><div class="card m0"><div class="ch"><h3>Revenue by Plan</h3><div class="r">${XL('Risk', 'pi_overview', 'Profit per Plan in Risk')}</div></div><div class="cb fg">${hbars(byPlan.map((x) => [x[0], x[1], pct(x[1] / Math.max(1, byPlan.reduce((a, b) => a + b[1], 0)) * 100, 0)]), kmoney)}</div></div>
      ${card('Top Traffic Sources', 'By Revenue', `<div class="cb fg">${hbars(chRev, kmoney)}</div>`, '<div class="r"><button class="lnk" data-act="go" data-v="channels">All Sources</button></div>')}
      ${card('This Month\'s Goals', '', `<div class="cb fg">${goalsM.map(goalMini).join('')}</div>`, '<div class="r"><button class="lnk" data-act="area" data-k="goals">All Goals</button></div>')}</div>
      <div class="two" style="margin-top:14px">${card('Customer Journey', rangeLabel(), `<div class="cb">${funnelHtml(T, true)}</div>`, '<div class="r"><button class="lnk" data-act="go" data-v="funnel">Details</button></div>')}
      ${card('What Changed', S.cmp ? 'vs ' + prevLabel() : '', ins.length ? ins.map((x) => `<button class="ali" data-act="go" data-v="${x[3]}"><span class="b ${x[2]}">${x[2] === 'live' ? 'Better' : x[2] === 'err' ? 'Worse' : /unchanged|No change/.test(x[0] + x[1]) ? 'No Change' : 'Note'}</span><div><b>${x[0]}</b><div class="hint">${x[1]}</div></div><span class="chev">›</span></button>`).join('') : '<div class="empty">Turn on Compare to see what changed.</div>')}</div>`;
  }
  function insights(T, P) { if (!S.cmp) return []; const out = [];
    // Only real changes are listed: channels with no sales in either period are skipped, a channel new this period says so, and equal numbers read "No change" (never "Better")
    const chg = CH.map((c, k) => [c[1], T.cho[k], P.cho[k], k]).filter((c) => c[1] || c[2]).map(([n, a, b, k]) => [n, b ? (a - b) / b * 100 : null, k, a, b]).sort((x, y) => (y[1] == null ? 1e9 : Math.abs(y[1])) - (x[1] == null ? 1e9 : Math.abs(x[1])));
    chg.slice(0, 2).forEach(([n, d, , a]) => { if (d == null) out.push([`${n} sales new this period`, `${n} brought ${a} ${a === 1 ? 'buyer' : 'buyers'}, none in ${prevLabel()}.`, 'live', 'channels']); else if (Math.round(d) === 0) out.push([`${n} sales unchanged`, `Same as ${prevLabel()}.`, 'plain', 'channels']); else out.push([`${n} sales ${d > 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(0)}%`, `${n} brought ${d > 0 ? 'more' : 'fewer'} buyers than ${prevLabel()}.`, d > 0 ? 'live' : 'err', 'channels']); });
    const rr = M.refundRate[2](T), pr = M.refundRate[2](P); if (rr || pr) out.push([`Refund rate ${pct(rr)}`, rr > pr ? `Up from ${pct(pr)}. Check the reasons.` : rr < pr ? `Down from ${pct(pr)}.` : `No change from ${prevLabel()}.`, rr > pr + 0.3 ? 'err' : rr < pr ? 'live' : 'plain', 'refunds']);
    const po = M.payoutRatio[2](T); out.push([`Payouts took ${pct(po, 0)} of revenue`, po > 55 ? 'Above the 55% goal. See which plans pay out most in Risk.' : 'Inside the 55% goal.', po > 55 ? 'err' : 'plain', 'funded']);
    const cv = M.conv[2](T), cp = M.conv[2](P); if (cv != null && isFinite(cv)) out.push([`Visitor to buyer ${pct(cv, 2)}`, cp != null && isFinite(cp) ? (cv === cp ? `Same as ${prevLabel()}.` : `${cv > cp ? 'Up' : 'Down'} from ${pct(cp, 2)}.`) : 'Nothing to compare with yet.', cp == null || !isFinite(cp) || cv === cp ? 'plain' : cv > cp ? 'live' : 'err', 'checkout']);
    return out; }
  function feedHtml() { const L = (BO.orders || []).filter((o) => o.status === 'paid' && o.paid && !isTest(o.user)).sort((a, b) => new Date(b.paid) - new Date(a.paid)).slice(0, 5);
    return L.length ? L.map((o) => { const nm = String(o.name || '').split(' ')[0] + ' ' + (String(o.name || '').split(' ')[1] || '').slice(0, 1) + '.'; return `<div><span class="uavx">${esc(nm.split(' ').map((x) => x[0]).join(''))}</span><div><b>${esc(nm)}</b><span class="hint">${esc(((o.lines || []).find((l) => l.kind === 'plan') || o.lines[0] || { label: o.kind }).label)} · ${F.ago(o.paid)}</span></div><b class="nw">${money(o.total)}</b></div>`; }).join('') : '<div class="empty">No orders yet.</div>'; }
  // Visits are counted once per browser per day on public pages; when fewer visits than sign-ups were recorded the visitor step can't be right, so it is left out
  const visLow = (T, next) => T.vis < next;
  const visNote = (T, next) => `<p class="hint" style="margin:10px 0 0">Visits look under-counted: ${num(T.vis)} recorded, fewer than the ${num(next)} that came after. The visitor step is hidden until tracking covers every page people land on.</p>`;
  function funnelHtml(T, mini) { const steps = [...(visLow(T, T.signups) ? [] : [['Visited the Site', T.vis]]), ['Signed Up', T.signups], ['Started Checkout', T.checkout], ['Bought an Evaluation', T.orders], ['Passed', T.passes], ['Funded After KYC', T.funded], ['Got a Payout', T.payN]];
    const mx = Math.max(1, ...steps.map((x) => x[1])); return `<div class="fnl ${mini ? 'mini' : ''}">${steps.map(([n, v], i) => `<div><span class="fn">${n}</span><div class="fb"><i style="width:${Math.min(100, Math.max(0.6, v / mx * 100))}%"></i></div><b>${num(v)}</b><span class="hint">${i ? (steps[i - 1][1] && v <= steps[i - 1][1] ? pct(v / steps[i - 1][1] * 100, 1) + ' of step before' : '—') : '100%'}</span></div>`).join('')}</div>${visLow(T, T.signups) && !mini ? visNote(T, T.signups) : ''}`; }

  // ---------- revenue ----------
  function vSales() { const T = cur(), P = prev(); const bs = buckets(); const cols = bs.filter((b) => b.s != null).map((b, k, arr) => { const A = agg(b.a, b.b, b.s); return { l: b.l, lab: k % Math.ceil(arr.length / 8) ? '' : b.l, v: [A.net, A.resetRev, A.renew, A.act + A.cred] }; });
    return `${ph('Sales', 'Where revenue comes from: evaluations, resets after a breach, renewals, activation fees and credit bundles, less discounts and refunded orders.')}${filterBar()}
      ${tiles([['Gross Sales', kmoney(T.gross), S.cmp ? delta(T.gross, P.gross) : '', 'Before discounts'], ['Discounts Given', kmoney(T.discAmt), S.cmp ? delta(T.discAmt, P.discAmt, 1) : '', pct(T.discAmt / Math.max(1, T.gross) * 100) + ' of gross'], ['Evaluation Sales', kmoney(T.net), S.cmp ? delta(T.net, P.net) : '', num(T.orders) + ' sold'], ['Total Revenue', kmoney(T.revenue), S.cmp ? delta(T.revenue, P.revenue) : '', 'After refunded orders']])}
      <div class="card m0"><div class="ch"><h3>Revenue by Source</h3><span class="lab">${S.range === 'today' ? 'By Hour' : S.range === 365 ? 'By Week' : 'By Day'}</span></div><div class="cb">${stack(cols, ['Evaluation Sales', 'Resets After Breach', 'Monthly Renewals', 'Activation Fees and Credits'], kmoney, 240)}</div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Revenue Statement</h3><span class="lab">${rangeLabel()}</span></div><div class="tsc"><table class="t"><thead><tr><th>Line</th><th class="num">${rangeLabel()}</th>${S.cmp ? '<th class="num">Previous</th><th class="num">Change</th>' : ''}</tr></thead><tbody>${[['Gross Evaluation Sales', 'gross'], ['Discounts', 'discAmt', -1], ['Evaluation Sales', 'net', 0, 1], ['Resets After Breach', 'resetRev'], ['Monthly Renewals', 'renew'], ['Activation Fees', 'act'], ['Credit Bundles', 'cred'], ['Sales Before Refunds', 'sales', 0, 1], ['Refunded Orders', 'rfp', -1], ['Total Revenue', 'revenue', 0, 1], ['Chargebacks', 'cbAmt', -1], ['Payouts to Traders', 'payAmt', -1], ['Net After Payouts', 'netAfter', 0, 1]].map(([l, k, neg, bold]) => `<tr class="${bold ? 'tot' : ''}"><td class="nw">${l}</td><td class="num nw">${neg ? '−' : ''}${money(T[k])}</td>${S.cmp ? `<td class="num nw hint">${neg ? '−' : ''}${money(P[k])}</td><td class="num nw">${delta(T[k], P[k], neg)}</td>` : ''}</tr>`).join('')}</tbody></table></div><p class="hint" style="margin:0;padding:12px 16px">${REVHINT} Refunded Orders are the orders paid in this period that were refunded later. The Refunds tab counts refunds by the day they were made.</p></div>`; }
  const passRate = (f) => { let p2 = 0, b2 = 0; AN.accts.forEach((x) => { if (x.kind === 'funded' || isTest(x.u) || !paidOrg(x) || !f(x)) return; if (x.pa != null) p2++; else if (x.br != null) b2++; }); return p2 + b2 ? p2 / (p2 + b2) * 100 : null; };
  function vMix() { const T = cur(), P = prev(); const tot = T.orders || 1;
    const rows = SKUS.map((sk, j) => { const o = T.sku[j], po = P.sku[j]; const rev = o * sk[3] * (T.gross ? T.net / T.gross : 1); return { n: `${PLAN[sk[0]][0]} ${sk[1] / 1000}K`, b: PLAN[sk[0]][1], o, po, rev, pr: sk[3], pass: passRate((x) => x.plan === sk[0] && x.size === sk[1]) }; }).filter((r) => r.o > 0 || r.po > 0);
    const bs = buckets(S.range === 'today' ? 7 : S.range).filter((b, k, a) => S.range === 365 || a.length <= 31 || k % 3 === 0);
    return `${ph('Plans and Sizes', 'Which evaluations sell. Profit per plan after payouts lives in the Risk board.', XL('Risk', 'pi_overview', 'Plan Profitability in Risk', 'pill'))}${filterBar()}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Plan and Size</th><th>Billing</th><th class="num">Price</th><th class="num">Sold</th>${S.cmp ? '<th class="num">Change</th>' : ''}<th>Share of Sales</th><th class="num">Revenue</th><th class="num">Pass Rate</th></tr></thead><tbody>${rows.sort((a, b) => b.o - a.o).map((r) => `<tr><td class="nw"><b>${esc(r.n)}</b></td><td class="hint nw">${r.b}</td><td class="num">${money(r.pr)}</td><td class="num">${num(r.o)}</td>${S.cmp ? `<td class="num nw">${delta(r.o, r.po)}</td>` : ''}<td style="min-width:180px"><div class="mtw"><div class="mt"><i style="width:${r.o / tot * 100}%;background:var(--sky)"></i></div><span>${pct(r.o / tot * 100, 0)}</span></div></td><td class="num nw">${kmoney(r.rev)}</td><td class="num">${r.pass == null ? '<span class="hint">—</span>' : pct(r.pass, 0)}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Sales by Plan Over Time</h3></div><div class="cb">${stack(bs.map((b, k, a) => { const A = agg(b.a, b.b, 1); return { l: b.l, lab: k % Math.ceil(a.length / 8) ? '' : b.l, v: PK.map((p) => SKUS.reduce((s, sk, j) => s + (sk[0] === p ? A.sku[j] : 0), 0)) }; }), PK.map((p) => esc(PLAN[p][0])), num, 220)}</div></div>`; }
  function vAddons() { const T = cur(), P = prev(); 
    return `${ph('Resets and Renewals', 'Money after the first sale: traders who reset after a breach, and monthly plans that renew.')}${filterBar()}
      ${tiles([['Resets Sold', num(T.resets), S.cmp ? delta(T.resets, P.resets) : ''], ['Reset Revenue', kmoney(T.resetRev), S.cmp ? delta(T.resetRev, P.resetRev) : ''], ['Breached Traders Who Reset', pct(T.resets / Math.max(1, T.breaches) * 100, 0), 'Take rate'], ['Monthly Renewals', kmoney(T.renew), S.cmp ? delta(T.renew, P.renew) : '']])}
      <div class="two">${card('Reset Revenue', S.range === 365 ? 'By Week' : 'By Day', `<div class="cb">${(() => { const s = series('revenue'); const bs = s.bs; return lineChart('rst', s.labels, [{ v: bs.map((b) => (b.s == null ? null : agg(b.a, b.b, b.s).resetRev)) }], kmoney, { h: 200 }); })()}</div>`)}
      ${(() => { const [a, b] = RG(); const os = paidIn(a, b).filter((o) => ['evaluation', 'instant', 'mixed'].includes(o.kind)); const wa = os.filter((o) => (o.lines || []).some((l) => l.kind === 'addon')); const by = {}; wa.forEach((o) => o.lines.filter((l) => l.kind === 'addon').forEach((l) => { const n = l.label.replace(/ × \d+$/, ''); by[n] = (by[n] || 0) + l.amount; })); const top = Object.entries(by).sort((x, y) => y[1] - x[1]); const act = paidIn(a, b).filter((o) => o.kind === 'activation'); return card('Add-Ons and Activation', rangeLabel(), `<div class="cb"><div class="kv"><div><span>Orders With an Add-On</span><b>${pct(os.length ? wa.length / os.length * 100 : 0, 0)}</b></div><div><span>Add-On Revenue</span><b>${kmoney(top.reduce((x, y) => x + y[1], 0))}</b></div><div><span>Most Popular Add-On</span><b>${esc(top[0] ? top[0][0] : '—')}</b></div><div><span>Activation Fees Paid</span><b>${num(act.length)}</b></div><div><span>Activation Revenue</span><b>${kmoney(act.reduce((x, o) => x + o.tot, 0))}</b></div><div><span>Monthly Plans</span><b class="hint">None in the catalog</b></div></div></div>`); })()}</div>`; }
  function vRefunds() { const T = cur(), P = prev(); const s = series('refundRate');
    return `${ph('Refunds and Chargebacks', 'Money given back, and why. Card networks flag merchants above 1% chargebacks.', XL('Finance', 'refunds', 'Refunds in Finance', 'pill'))}${filterBar()}
      ${tiles([kt('refundRate', T, P), ['Refunded', kmoney(T.refundAmt), S.cmp ? delta(T.refundAmt, P.refundAmt, 1) : '', num(T.refunds) + ' orders'], ['Chargebacks', num(T.cbs), S.cmp ? delta(T.cbs, P.cbs, 1) : '', kmoney(T.cbAmt)], ['Chargeback Rate', pct(T.cbs / Math.max(1, T.orders) * 100, 2), '', 'Limit 1%']])}
      <div class="two wl">${card('Refund Rate', S.range === 365 ? 'By Week' : 'By Day', `<div class="cb">${lineChart('rr', s.labels, [{ v: s.cur }, ...(S.cmp ? [{ v: s.prev, cls: 'cmp', dash: 1 }] : [])], (v) => pct(v), { h: 220 })}</div>`)}
      ${card('Why People Asked for a Refund', '', `<div class="cb fg">${(() => { const [a, b] = RG(); const g = {}; AN.orders.forEach((o) => { if (o.status === 'refunded' && inR(o.rf, a, b) && !isTest(o.u) && planOk(o)) { const k = String(o.rn || 'No reason given').replace(/ · .*$/, '').replace(/#\d+/, '#').slice(0, 48); g[k] = (g[k] || 0) + 1; } }); const t = Object.values(g).reduce((x, y) => x + y, 0); const rows = Object.entries(g).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([k, v]) => [k, v / t * 100]); return rows.length ? hbars(rows, (v) => pct(v, 0)) : '<div class="empty">No refunds in this period.</div>'; })()}</div>`)}</div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Refund Rate by Country</h3></div><div class="tsc"><table class="t"><thead><tr><th>Country</th><th class="num">Orders</th><th class="num">Refund Rate</th><th class="num">Chargebacks</th></tr></thead><tbody>${(() => { const cbU = {}; (BO.disputes || []).forEach((x) => { const c2 = regionName(((USERS[x.user]) || {}).country); cbU[c2] = (cbU[c2] || 0) + 1; }); const rows = geoRows(...RG()).filter((c) => c.orders).sort((a, b) => b.refunds / b.orders - a.refunds / a.orders).slice(0, 8); return rows.length ? rows.map((c) => { const rr = c.refunds / c.orders * 100; return `<tr><td>${esc(c.n)}</td><td class="num">${num(c.orders)}</td><td class="num ${rr > 3 ? 'warnt' : ''}">${pct(rr)}</td><td class="num">${num(cbU[c.n] || 0)}</td></tr>`; }).join('') : '<tr><td colspan="4" class="empty">No orders in this period.</td></tr>'; })()}</tbody></table></div></div>`; }
  function vDiscounts() { const T = cur(); const [a, b] = RG(); const os = paidIn(a, b).filter((o) => ['evaluation', 'instant', 'mixed'].includes(o.kind)); const promos = ((BO.catalog || {}).promos || []);
    // A code only gets credit when its own discount line is on the order (a better automatic sale can win instead, and the code is then not used)
    const codeOff = (o) => { const c = String(o.promo || '').toUpperCase(); if (!c) return null; const L = (o.lines || []).filter((l) => l.kind === 'discount'); if (!L.length) return o.disc > 0 ? o.disc : null; const p2 = promos.find((x) => String(x.code || '').toUpperCase() === c); const mine = L.filter((l) => { const t = String(l.label || ''); return t.toUpperCase().includes(c) || (p2 && p2.name && t.startsWith(p2.name)); }); return mine.length ? -mine.reduce((x, l) => x + (+l.amount || 0), 0) : null; };
    const wc = os.filter((o) => codeOff(o) != null); const nc = os.filter((o) => codeOff(o) == null); const affs = (BO.users || []).filter((u) => u.ref_code).map((u) => String(u.ref_code).toUpperCase());
    const g = {}; wc.forEach((o) => { const k = String(o.promo).toUpperCase(); const r = (g[k] = g[k] || { code: k, uses: 0, rev: 0, disc: 0, gross: 0, newc: 0, ref: 0 }); const cd = codeOff(o); r.uses++; r.rev += o.status === 'paid' ? o.tot : 0; r.disc += cd; r.gross += o.tot + o.disc; if (FIRST[o.u] === o) r.newc++; if (o.status === 'refunded') r.ref++; });
    const rows = Object.values(g).sort((x, y) => y.uses - x.uses); const typeOf = (c) => { const p2 = promos.find((x) => String(x.code || '').toUpperCase() === c); return p2 ? (p2.name || 'Promo Code') : affs.includes(c) ? 'Affiliate' : 'Code'; };
    const aov = (L) => (L.length ? L.reduce((x, o) => x + o.tot, 0) / L.length : 0);
    return `${ph('Discount Codes', 'Which codes are used, what they cost, and whether they bring new buyers.', XL('Catalog', '', 'Manage Codes in Catalog', 'pill'))}${filterBar()}
      ${tiles([['Orders With a Code', pct(os.length ? wc.length / os.length * 100 : 0, 0), '', num(wc.length) + ' orders'], ['Discount Given', kmoney(T.discAmt), '', pct(T.discAmt / Math.max(1, T.gross) * 100) + ' of gross'], ['New Customers From Codes', pct(wc.length ? wc.filter((o) => FIRST[o.u] === o).length / wc.length * 100 : 0, 0), '', 'First purchase'], ['Average Order With a Code', money(aov(wc)), '', 'Without: ' + money(aov(nc))]])}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Code</th><th>Type</th><th class="num">Off</th><th class="num">Uses</th><th class="num">Revenue</th><th class="num">Discount Given</th><th class="num">New Customers</th><th class="num">Refund Rate</th></tr></thead><tbody>${rows.length ? rows.map((c) => `<tr><td class="mono nw">${esc(c.code)}</td><td class="nw hint">${esc(typeOf(c.code))}</td><td class="num">${pct(c.gross ? c.disc / c.gross * 100 : 0, 0)}</td><td class="num">${num(c.uses)}</td><td class="num nw">${kmoney(c.rev)}</td><td class="num nw">${kmoney(c.disc)}</td><td class="num">${pct(c.newc / c.uses * 100, 0)}</td><td class="num ${c.ref / c.uses > 0.04 ? 'warnt' : ''}">${pct(c.ref / c.uses * 100)}</td></tr>`).join('') : '<tr><td colspan="8" class="empty">No codes used in this period.</td></tr>'}</tbody></table></div></div>`; }
  // ---------- customers ----------
  function stepTimes() { const [a, b] = RG(); const us = AN.users.filter((u) => !(S.set.test && u.demo));
    const visit = median(us.filter((u) => inR(u.d, a, b) && u.src && u.src.at).map((u) => Math.max(0, Math.round((dateOf(u.d) - new Date(u.src.at + 'T12:00:00')) / 864e5))));
    const buy = median(Object.entries(FIRST).filter(([u, o]) => USERS[u] && inR(o.p, a, b) && !isTest(+u)).map(([u, o]) => o.p - USERS[u].d));
    const ev = AN.accts.filter((x) => acctOk(x) && x.kind !== 'funded'); const pass = median(ev.filter((x) => inR(x.pa, a, b)).map((x) => x.pa - x.c)); const brk = median(ev.filter((x) => inR(x.br, a, b)).map((x) => x.br - x.c));
    const byId = {}; AN.accts.forEach((x) => { byId[x.id] = x; }); const fund = median(AN.accts.filter((x) => x.kind === 'funded' && x.par && byId[x.par] && inR(x.c, a, b) && acctOk(x)).map((x) => x.c - byId[x.par].pa));
    const firstPay = {}; AN.pays.forEach((p2) => { if (firstPay[p2.ac] == null || p2.d < firstPay[p2.ac]) firstPay[p2.ac] = p2.d; }); const fp = median(AN.accts.filter((x) => x.kind === 'funded' && firstPay[x.id] != null && inR(firstPay[x.id], a, b)).map((x) => firstPay[x.id] - x.c));
    return [['First Visit to Sign-Up', dd(visit)], ['Sign-Up to First Purchase', dd(buy)], ['Purchase to Breach', dd(brk)], ['Purchase to Pass', dd(pass)], ['Pass to Funded', dd(fund)], ['Funded to First Payout', dd(fp)]]; }
  function vFunnel() { const T = cur(), P = prev();
    return `${ph('Customer Journey', 'From first visit to first payout. Later steps lag: a trader who buys today passes in about 2 weeks.', XL('Users', 'kycq', 'KYC Queue in Users', 'pill'))}${filterBar()}
      <div class="card m0" style="margin-bottom:14px"><div class="ch"><h3>Where Everyone Goes</h3><span class="lab">${rangeLabel()} · ${visLow(T, T.signups) ? `${num(T.signups)} sign-ups · visits under-counted` : `from ${num(T.vis)} visitors, ${pct(T.signups / Math.max(1, T.vis) * 100, 1)} signed up`}</span></div><div class="cb" style="padding:20px 24px">${journeyFlow(T)}</div></div><div class="card m0"><div class="ch"><h3>Every Step</h3><span class="lab">${rangeLabel()}</span></div><div class="cb">${funnelHtml(T)}</div></div>
      <div class="two" style="margin-top:14px">${card('Time Between Steps', 'Median', `<div class="cb"><div class="kv">${stepTimes().map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div></div>`)}
      ${card('Biggest Drop-Offs', S.cmp ? 'vs ' + prevLabel() : '', `<div class="cb fg">${[['Sign-Up to Checkout', T.checkout / Math.max(1, T.signups), P.checkout / Math.max(1, P.signups), 'Send a reminder email 1 hour after sign-up'], ['Checkout to Purchase', T.orders / Math.max(1, T.checkout), P.orders / Math.max(1, P.checkout), 'Most leave at the payment step. See Checkout.'], ['Passed to Funded', T.funded / Math.max(1, T.passes), P.funded / Math.max(1, P.passes), 'KYC is where passed traders stall']].map(([n, v, p, tip]) => `<div class="drop"><div class="rowl"><span>${n}</span><b>${pct(v * 100, 1)}${S.cmp ? ' ' + delta(v, p) : ''}</b></div><div class="hint">${tip}</div></div>`).join('')}</div>`)}</div><div style="margin-top:14px">${pathsHtml()}</div>`; }
  function vCohorts() { const months = 12; const mOf = (d) => { const x = dateOf(d); return x.getFullYear() * 12 + x.getMonth(); }; const nowM = TODAY.getFullYear() * 12 + TODAY.getMonth();
    const rows = Array.from({ length: months }, (_, k) => { const mm = nowM - (months - 1 - k); const age = months - 1 - k; const us = Object.entries(FIRST).filter(([u, o]) => !isTest(+u) && mOf(o.p) === mm && planOk(o)).map(([u]) => +u);
      const vals = Array.from({ length: months }, (_, j) => { if (j > age || !us.length) return j > age ? null : 0; const endD = (mi) => { const y = Math.floor(mi / 12), mo = mi % 12; return Math.round((new Date(y, mo + 1, 0, 12) - START) / 864e5); };
        if (S.cohort === 'again') return us.filter((u) => (spent[u] || []).some((o) => o !== FIRST[u] && mOf(o.p) <= mm + j)).length / us.length * 100;
        if (S.cohort === 'rev') return us.reduce((a, u) => a + (spent[u] || []).filter((o) => o.status === 'paid' && mOf(o.p) <= mm + j).reduce((x, o) => x + o.tot, 0), 0) / us.length;
        const e = endD(mm + j); return us.filter((u) => AN.accts.some((x) => x.u === u && x.c <= e && (x.br == null || x.br > e) && x.phase !== 'closed')).length / us.length * 100; });
      const m = new Date(Math.floor(mm / 12), mm % 12, 1); return { l: `${MON[m.getMonth()]} ${m.getFullYear()}`, n: us.length, vals }; });
    const fmt = S.cohort === 'rev' ? (v) => '$' + Math.round(v) : (v) => Math.round(v) + '%'; const mx = S.cohort === 'rev' ? Math.max(1, ...rows.flatMap((r) => r.vals.filter((v) => v != null))) : S.cohort === 'again' ? 50 : 100;
    return `${ph('Cohorts', 'Customers grouped by the month they first bought, and what they did after.')}
      <div class="card m0"><div class="ch lgf"><div class="seg">${[['again', 'Bought Again'], ['rev', 'Revenue per Customer'], ['active', 'Still Trading']].map(([k, l]) => `<button class="${S.cohort === k ? 'on' : ''}" data-act="cohort" data-k="${k}">${l}</button>`).join('')}</div><span class="lab">${S.cohort === 'again' ? 'Share who bought another evaluation or a reset by month' : S.cohort === 'rev' ? 'Total spent per customer, by month since first purchase' : 'Share with an active account'}</span></div>
      <div class="tsc"><table class="t coh"><thead><tr><th>First Bought</th><th class="num">Customers</th>${Array.from({ length: months }, (_, j) => (S.cohort === 'again' && j === 0 ? '' : `<th class="cen">Month ${j}</th>`)).join('')}</tr></thead><tbody>${rows.map((rw) => `<tr><td class="nw">${rw.l}</td><td class="num">${num(rw.n)}</td>${rw.vals.filter((v, j) => !(S.cohort === 'again' && j === 0)).map((v) => (v == null || !rw.n ? '<td></td>' : `<td class="cen hc" style="background:rgba(124,196,255,${(0.06 + Math.min(1, v / mx) * 0.6).toFixed(2)})">${fmt(v)}</td>`)).join('')}</tr>`).join('')}</tbody></table></div></div>
      <p class="hint">Read across a row to follow one group of customers over time. Read down a column to compare groups at the same age.</p>`; }
  function vLtv() { const T = cur(); const [a, b] = RG(); const cu = Object.keys(FIRST).map(Number).filter((u) => !isTest(u));
    const avg = (L) => (L.length ? L.reduce((x, y) => x + y, 0) / L.length : 0); const life = cu.map((u) => ltvOf(u)); const f90 = cu.map((u) => ltvOf(u, 90));
    const evs = cu.map((u) => (spent[u] || []).filter((o) => ['evaluation', 'instant', 'mixed', 'reset'].includes(o.kind)).length);
    const chL = CH.map((c, k) => { const us = cu.filter((u) => inR(FIRST[u].p, a, b) && srcOfU(USERS[u]) === c[0]); const spend = c[0] === 'aff' ? T.chr[k] * COST.affRate / 100 : T.sp[k]; return [c[1], avg(us.map((u) => ltvOf(u))), us.length ? spend / us.length : 0, us.length]; }).filter((r) => r[3]);
    const bk = [['$1–99', 0, 99], ['$100–199', 100, 199], ['$200–399', 200, 399], ['$400–799', 400, 799], ['$800+', 800, 1e12]].map(([l, lo, hi]) => [l, cu.length ? life.filter((v) => v >= lo && v <= hi + 0.99).length / cu.length * 100 : 0]);
    return `${ph('Lifetime Value', 'How much a customer is worth over time, and how that compares with what it cost to get them.')}${filterBar()}
      ${tiles([['Average Lifetime Value', money(avg(life)), '', num(cu.length) + ' customers'], ['Value in First 90 Days', money(avg(f90)), '', pct(avg(life) ? avg(f90) / avg(life) * 100 : 0, 0) + ' of lifetime'], ['Bought More Than Once', pct(cu.length ? cu.filter((u) => (spent[u] || []).length > 1).length / cu.length * 100 : 0, 0), '', 'Repeat customers'], ['Evaluations per Customer', avg(evs).toFixed(1), '', 'Including resets']])}
      <div class="two wl"><div class="card m0"><div class="ch"><h3>Value vs Cost by Source</h3><span class="lab">${rangeLabel()}</span></div><div class="tsc"><table class="t"><thead><tr><th>Source</th><th class="num">New Customers</th><th class="num">Lifetime Value</th><th class="num">Cost per Customer</th><th class="num">Value for Each $1</th></tr></thead><tbody>${chL.length ? chL.map(([n, l, c, cu2]) => `<tr><td class="nw">${n}</td><td class="num">${num(cu2)}</td><td class="num">${money(l)}</td><td class="num">${c ? money(c) : '<span class="hint">Free</span>'}</td><td class="num ${c && l / c < 3 ? 'warnt' : ''}">${c ? '$' + (l / c).toFixed(1) : '—'}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">No new customers in this period.</td></tr>'}</tbody></table></div></div>
      ${card('How Much Customers Spend', 'Lifetime', `<div class="cb">${vbars(bk, (v) => pct(v, 0), { h: 210 })}</div>`)}</div>
      <p class="hint">Above $3 of value for each $1 spent is healthy. Enter ad spend in Settings to see cost per customer.</p>`; }
  function vGeo() { const rows = geoRows(...RG());
    return `${ph('Countries', 'Where visitors and buyers are, and how each country converts, refunds and passes.')}${filterBar()}
      ${card('Map', '', `<div class="cb">${VZ.map(geoPts(cur(), S.geoM || 'rev'), { label: 'Countries map', mw: 1200 })}</div>`, `<div class="seg" style="margin-left:auto">${[['rev', 'Revenue'], ['vis', 'Visitors'], ['pass', 'Pass Rate'], ['refund', 'Refunds']].map(([k, l]) => `<button class="${(S.geoM || 'rev') === k ? 'on' : ''}" data-act="geoM" data-k="${k}">${l}</button>`).join('')}</div>`, 'mapc')}
      <div class="two wl"><div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Country</th><th class="num">Visitors</th><th class="num">Buyers</th><th class="num">Visitor to Buyer</th><th class="num">Revenue</th><th class="num">Average Order</th><th class="num">Refund Rate</th></tr></thead><tbody>${rows.length ? rows.map((c) => { const rr = c.orders ? c.refunds / c.orders * 100 : 0; return `<tr><td class="nw">${esc(c.n)}</td><td class="num">${c.vis ? num(c.vis) : '<span class="hint">—</span>'}</td><td class="num">${num(c.buyers)}</td><td class="num">${c.vis ? pct(c.buyers / c.vis * 100, 2) : '<span class="hint">—</span>'}</td><td class="num nw">${kmoney(c.rev)}</td><td class="num">${money(c.orders ? c.rev / c.orders : 0)}</td><td class="num ${rr > 3 ? 'warnt' : ''}">${pct(rr)}</td></tr>`; }).join('') : '<tr><td colspan="7" class="empty">No buyers in this period.</td></tr>'}</tbody></table></div></div>
      ${card('Revenue Share', '', `<div class="cb fg">${(() => { const t = rows.reduce((a, r) => a + r.rev, 0); return t ? hbars(rows.slice(0, 9).map((r) => [r.n, r.rev / t * 100]), (v) => pct(v, 0)) : '<div class="empty">No revenue in this period.</div>'; })()}</div>`)}</div>`; }
  // ---------- marketing ----------
  function vChannels() { const T = cur(), P = prev(); const aov = T.orders ? T.revenue / T.orders : 0;
    const sp = CH.map((c, k) => (c[0] === 'aff' ? T.chr[k] * COST.affRate / 100 : T.sp[k])); const [ra, rb] = RG(); const su = CH.map((c) => AN.users.filter((u) => inR(u.d, ra, rb) && !(S.set.test && u.demo) && srcOfU(u) === c[0]).length);
    let rows = CH.map((c, k) => ({ n: c[1], v: T.chv[k], s: su[k], o: T.cho[k], po: P.cho[k], rev: T.chr[k], sp: sp[k] }));
    const key = { revenue: (r) => -r.rev, visits: (r) => -r.v, conv: (r) => -(r.o / Math.max(1, r.v)), roas: (r) => -(r.sp ? r.rev / r.sp : 99) }[S.sortCh]; rows = rows.sort((a, b) => key(a) - key(b));
    const bs = buckets(S.range === 'today' ? 7 : S.range).filter((b, k, a) => S.range === 365 || a.length <= 31 || k % 3 === 0);
    return `${ph('Traffic Sources', `Where visitors come from and which sources bring buyers. Credit goes to the ${S.set.attr === 'last' ? 'last' : S.set.attr === 'first' ? 'first' : 'every'} source a buyer used.`)}${filterBar()}
      ${tiles([kt('vis', T, P), kt('spend', T, P), kt('cac', T, P), ['Revenue for Each $1 Spent', T.spend ? '$' + (T.revenue / T.spend).toFixed(2) : '—', '', T.spend ? 'All paid sources' : 'Add ad spend in Settings']])}
      <div class="card m0"><div class="ch"><h3>Every Source</h3><div class="r"><select data-bind="sortCh" aria-label="Sort">${[['revenue', 'Most Revenue'], ['visits', 'Most Visitors'], ['conv', 'Best Conversion'], ['roas', 'Best Return on Spend']].map(([k, l]) => `<option value="${k}" ${S.sortCh === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div><div class="tsc"><table class="t"><thead><tr><th>Source</th><th class="num">Visitors</th><th class="num">Sign-Ups</th><th class="num">Buyers</th>${S.cmp ? '<th class="num">Change</th>' : ''}<th class="num">Visitor to Buyer</th><th class="num">Revenue</th><th class="num">Spend</th><th class="num">Return on Spend</th></tr></thead><tbody>${rows.map((r) => `<tr><td class="nw"><b>${r.n}</b></td><td class="num">${num(r.v)}</td><td class="num">${num(r.s)}</td><td class="num">${num(r.o)}</td>${S.cmp ? `<td class="num nw">${delta(r.o, r.po)}</td>` : ''}<td class="num">${r.v && r.v >= r.o ? pct(r.o / r.v * 100, 2) : '<span class="hint">—</span>'}</td><td class="num nw">${kmoney(r.rev)}</td><td class="num nw">${r.sp ? kmoney(r.sp) : '<span class="hint">—</span>'}</td><td class="num ${r.sp && r.rev / r.sp < 2 ? 'warnt' : ''}">${r.sp ? (r.rev / r.sp).toFixed(1) + '×' : '<span class="hint">—</span>'}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Visitors by Source Over Time</h3></div><div class="cb">${stack(bs.map((b, k, a) => { const A = agg(b.a, b.b, 1); const top = [0, 1, 4, 2]; return { l: b.l, lab: k % Math.ceil(a.length / 8) ? '' : b.l, v: [...top.map((t) => A.chv[t]), A.chv.reduce((s, x, j) => s + (top.includes(j) ? 0 : x), 0)] }; }), ['Search, Unpaid', 'Search Ads', 'Affiliate and Referral Links', 'Social Media', 'Everything Else'], num, 220)}</div></div>`; }
  function vCampaigns() { const [a, b] = RG(); const g = {}; const row = (c, src) => (g[c] = g[c] || { c, src, v: 0, o: 0, rev: 0 });
    AN.visits.forEach((v) => { if (v.camp && inR(v.d, a, b)) row(v.camp, v.src).v += v.n; });
    paidIn(a, b).forEach((o) => { const u = USERS[o.u]; const t = u && (S.set.attr === 'first' ? u.src : u.lsrc || u.src); if (t && t.c) { const r = row(t.c, t.s); r.o++; r.rev += o.tot; } });
    const rows = Object.values(g).sort((x, y) => y.rev - x.rev || y.v - x.v); const lab = (k) => (CH.find((c) => c[0] === k) || [0, 'Direct'])[1];
    return `${ph('Campaigns', 'Every tagged link and ad campaign, by the campaign name in the link.')}${filterBar()}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Campaign</th><th>Source</th><th class="num">Visitors</th><th class="num">Buyers</th><th class="num">Revenue</th><th class="num">Visitor to Buyer</th></tr></thead><tbody>${rows.length ? rows.map((c) => `<tr><td class="nw"><b class="mono">${esc(c.c)}</b></td><td class="nw">${lab(c.src)}</td><td class="num">${num(c.v)}</td><td class="num">${num(c.o)}</td><td class="num nw">${kmoney(c.rev)}</td><td class="num">${c.v ? pct(c.o / c.v * 100, 2) : '<span class="hint">—</span>'}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No tagged visits in this period.</td></tr>'}</tbody></table></div></div>
      <p class="hint">Tag links with utm_source, utm_medium and utm_campaign. Visits are counted once per browser per day.</p>`; }
  // Affiliates are the approved partners in the Affiliates board; commission uses their tier, the same math as that board
  const AFL = ((BO.lists && BO.lists.affiliates) || []).filter((x) => x && x.user && x.status !== 'declined');
  const ATIERS = F.st('affiliates.tiers', [['Bronze', 'Starting tier', '10%', '5%', '$0'], ['Silver', '100+ sales in 90 days', '12%', '8%', '$0'], ['Gold', '250+ sales in 90 days', '15%', '10%', '$0']]);
  const affRateOf = (x) => (x.rate ? +x.rate : parseFloat((ATIERS.find((t) => t[0] === (x.tier || 'Bronze')) || ATIERS[0])[2]) || 0);
  function affRows(a, b) { const U = {}; (BO.users || []).forEach((u) => { U[u.id] = u; });
    const DEMO = {}; AN.users.forEach((u) => { if (u.demo) DEMO[u.id] = 1; });
    // The same definitions as the Affiliates board: an affiliate's orders are the ones the server credited to them (code typed at checkout, or their referred buyer),
    // a sale is a paid order that was not refunded, and quality and net value use the shared formulas (F.affQuality, F.affNet)
    const rows = AFL.map((x) => { const au = U[x.user] || {}; const r = { id: x.user, us: [], sales: 0, rev: 0, ref: 0, refAmt: 0, pay: 0, com: 0, rate: affRateOf(x) }; const cust = new Set(); const buyers = new Set();
      AN.orders.forEach((o) => { if (o.af !== x.user || o.p == null || !['paid', 'refunded'].includes(o.status) || (S.set.test && DEMO[o.u])) return; cust.add(o.u); if (!inR(o.p, a, b)) return; if (o.status === 'refunded') { r.ref++; r.refAmt += o.tot; } else { r.sales++; r.rev += o.tot; r.com += o.com || 0; buyers.add(o.u); } });
      r.us = [...cust]; r.buyers = buyers.size; AN.pays.forEach((p2) => { if (cust.has(p2.u) && inR(p2.d, a, b)) r.pay += p2.a; }); r.cbs = (BO.disputes || []).filter((d) => cust.has(d.user)).length;
      r.code = String(x.code || au.ref_code || '').toUpperCase(); r.name = au.first ? `${au.first} ${String(au.last || '').slice(0, 1)}.` : 'Affiliate'; r.where = x.where || (au.settings || {}).affWhere || '—'; r.clicks = F.clicksOf([r.code, au.ref_code]); r.paused = x.status === 'paused';
      r.refRate = r.sales + r.ref ? r.ref / (r.sales + r.ref) * 100 : 0; r.net = F.affNet(r); r.q = F.affQuality({ refundRate: r.refRate, cbs: r.cbs, rev: r.rev, pay: r.pay }); return r; });
    return rows.sort((x, y) => y.rev - x.rev); }
  function vAffiliates() { const T = cur(), P = prev(); const [a, b] = RG(); const rows = affRows(a, b); const aRev = rows.reduce((x, r) => x + r.rev, 0); const aCom = rows.reduce((x, r) => x + r.com, 0); const [pa, pb] = rng2().slice(2); const pRev = affRows(pa, pb).reduce((x, r) => x + r.rev, 0); const sales = rows.reduce((x, r) => x + r.sales, 0); const refs = rows.reduce((x, r) => x + r.ref, 0);
    return `${ph('Affiliates', 'Sales brought by affiliate codes and links, what they earn, and how good those customers are.', XL('Affiliates', 'all', 'Manage in Affiliates', 'pill'))}${filterBar()}
      ${tiles([['Affiliate Revenue', kmoney(aRev), S.cmp ? delta(aRev, pRev) : '', pct(aRev / Math.max(1, T.revenue) * 100, 0) + ' of all revenue'], ['Commission Earned', kmoney(aCom), '', 'At each affiliate\'s tier rate'], ['Active Affiliates', num(rows.filter((r) => !r.paused).length), '', num(rows.filter((r) => r.sales).length) + ' made a sale this period'], ['Refund Rate on Affiliate Sales', pct(sales + refs ? refs / (sales + refs) * 100 : 0), '', 'Store average ' + pct(M.refundRate[2](T))]])}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Code</th><th>Affiliate</th><th>Where They Post</th><th class="num">Clicks</th><th class="num">Sales</th><th class="num">Click to Sale</th><th class="num">Revenue</th><th class="num">Commission</th><th class="num">Refund Rate</th><th class="num">Net Value per Customer</th><th>Quality</th></tr></thead><tbody>${rows.length ? rows.map((r) => `<tr><td class="mono nw">${esc(r.code)}</td><td class="nw">${esc(r.name)}</td><td class="nw hint">${esc(r.where)}</td><td class="num">${num(r.clicks)}</td><td class="num">${num(r.sales)}</td><td class="num">${r.clicks && r.sales <= r.clicks ? pct(r.sales / r.clicks * 100, 2) : '<span class="hint">—</span>'}</td><td class="num nw">${kmoney(r.rev)}</td><td class="num nw">${kmoney(r.com)}</td><td class="num ${r.refRate > 4 ? 'warnt' : ''}">${pct(r.refRate)}</td><td class="num ${r.net < 0 ? 'warnt' : ''}">${money(r.net)}</td><td><span class="sc ${r.q < 30 ? 'hi' : r.q < 60 ? 'md' : ''}">${r.q}</span></td></tr>`).join('') : '<tr><td colspan="11" class="empty">No approved affiliates yet.</td></tr>'}</tbody></table></div></div>
      <p class="hint">Approved affiliates only, with the same definitions as the Affiliates board, for the period you picked. A sale is a paid order that was not refunded, and revenue leaves refunded orders out. Refund rate is refunded orders out of all their orders. Quality starts at 100 and drops with refunds, chargebacks and payout cost. Net value is revenue minus payouts and commission, for each customer who bought. Clicks are all-time link clicks, so Click to Sale shows a dash when a period has more sales than counted clicks. What owed today, after the 30-day hold and payments, is in the Affiliates board.</p>`; }
  function vCheckout() { const T = cur(); const [a, b] = RG(); const cre = AN.orders.filter((o) => inR(o.c, a, b) && !isTest(o.u) && planOk(o)); const paid = cre.filter((o) => ['paid', 'refunded'].includes(o.status));
    const low = visLow(T, cre.length); const steps = [...(low ? [] : [['Visited the Site', T.vis]]), ['Started Checkout', cre.length], ['Paid', paid.length]]; const s0 = Math.max(1, ...steps.map((x) => x[1]));
    const meth = {}; paid.forEach((o) => { const k = o.pv === 'confirmo' ? 'Crypto' : o.pv === 'free' ? 'Free (Points or Coupon)' : /apple/i.test(o.m) ? 'Apple Pay' : /google/i.test(o.m) ? 'Google Pay' : o.pv === 'test' ? 'Test Payment' : 'Card'; meth[k] = (meth[k] || 0) + 1; });
    const unp = {}; cre.filter((o) => !['paid', 'refunded'].includes(o.status)).forEach((o) => { const k = o.status === 'failed' ? 'Payment Failed' : o.pv ? 'Left at Payment' : 'Left Before Paying'; unp[k] = (unp[k] || 0) + 1; });
    const dv = { phone: 0, desktop: 0 }; AN.visits.forEach((v) => { if (inR(v.d, a, b)) dv[v.dev === 'phone' ? 'phone' : 'desktop'] += v.n; }); const dvt = dv.phone + dv.desktop;
    const sh = (o2) => { const t = Object.values(o2).reduce((x, y) => x + y, 0); return Object.entries(o2).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, v / t * 100]); };
    return `${ph('Checkout', 'Where buyers drop out between choosing a plan and paying.', XL('Catalog', '', 'Edit Checkout in Catalog', 'pill'))}${filterBar()}
      <div class="card m0"><div class="ch"><h3>Checkout Steps</h3><span class="lab">${rangeLabel()}</span></div><div class="cb"><div class="fnl">${steps.map(([n, v], i) => `<div><span class="fn">${n}</span><div class="fb"><i style="width:${Math.max(0.6, v / s0 * 100)}%"></i></div><b>${num(v)}</b><span class="hint">${i && steps[i - 1][1] ? `${pct(Math.max(0, 100 - v / steps[i - 1][1] * 100), 0)} left here` : ''}</span></div>`).join('')}</div>${low ? visNote(T, cre.length) : ''}</div></div>
      <div class="three">${card('How They Paid', '', `<div class="cb fg">${paid.length ? hbars(sh(meth), (v) => pct(v, 0)) : '<div class="empty">No paid orders in this period.</div>'}</div>`)}
      ${card('Unpaid Checkouts', num(cre.length - paid.length) + ' of ' + num(cre.length), `<div class="cb fg">${cre.length - paid.length ? hbars(sh(unp), (v) => pct(v, 0), 'var(--wa)') : '<div class="empty">Every checkout was paid.</div>'}</div>`)}
      ${card('Phone vs Computer', '', `<div class="cb"><div class="kv"><div><span>Visitors on Phones</span><b>${dvt ? pct(dv.phone / dvt * 100, 0) : '—'}</b></div><div><span>Visitors on Computers</span><b>${dvt ? pct(dv.desktop / dvt * 100, 0) : '—'}</b></div><div><span>Visitor to Buyer</span><b>${T.vis ? pct(M.conv[2](T), 2) : '—'}</b></div></div><p class="hint" style="margin:12px 0 0">Counted once per browser per day on public pages.</p></div>`)}</div>`; }
  // ---------- trading ----------
  function vPass() { const T = cur(), P = prev(); const s = series('passrate', S.range === 'today' ? 30 : S.range);
    return `${ph('Pass Rates', 'How many evaluations pass, by plan and size. Outcomes lag sales by about 2 weeks.', XL('Risk', 'breaches', 'Breaches in Risk', 'pill'))}${filterBar()}
      ${tiles([kt('passrate', T, P), ['Passed', num(T.passes), S.cmp ? delta(T.passes, P.passes) : ''], ['Breached', num(T.breaches), S.cmp ? delta(T.breaches, P.breaches, 1) : ''], (() => { const L = AN.accts.filter((x) => acctOk(x) && x.kind !== 'funded' && inR(x.pa, ...RG())).map((x) => x.pa - x.c); return ['Median Days to Pass', L.length ? String(median(L)) : '—', '', L.length ? 'Fastest ' + Math.min(...L) + ' days' : 'No passes in this period']; })()])}
      <div class="two wl">${card('Pass Rate', S.range === 365 ? 'By Week' : 'By Day', `<div class="cb">${lineChart('pr', s.labels, [{ v: s.cur }, ...(S.cmp ? [{ v: s.prev, cls: 'cmp', dash: 1 }] : [])], (v) => pct(v, 0), { h: 220 })}</div>`)}
      ${card('By Plan and Size', '', `<div class="cb fg">${(() => { const L = SKUS.filter((sk) => S.plan === 'all' || sk[0] === S.plan).map((sk) => [`${PLAN[sk[0]][0]} ${sk[1] / 1000}K`, passRate((x) => x.plan === sk[0] && x.size === sk[1])]).filter((x) => x[1] != null); return L.length ? hbars(L, (v) => pct(v, 0)) : '<div class="empty">No finished evaluations yet.</div>'; })()}</div>`)}</div>
      ${(() => { const [a, b] = RG(); const row = (k, n) => { const L = AN.accts.filter((x) => (x.org || 'paid') === k && !isTest(x.u) && (S.plan === 'all' || x.plan === S.plan)); const ev = L.filter((x) => x.kind !== 'funded'); const ps = ev.filter((x) => inR(x.pa, a, b)).length, bs = ev.filter((x) => inR(x.br, a, b)).length; const fu = L.filter((x) => x.kind === 'funded' && inR(x.c, a, b)); const paid = fu.filter((x) => x.pc > 0).length;
        return `<div><span>${n}</span><b>${ps + bs ? pct(ps / (ps + bs) * 100, 0) : '—'}<em class="hint"> · ${num(ps)} passed, ${num(bs)} breached · ${num(fu.length)} funded, ${num(paid)} paid out</em></b></div>`; };
        return `<div class="card" style="margin-top:14px"><div class="ch"><h3>Free and Comeback Accounts</h3></div><div class="cb"><div class="kv">${row('free', 'Free Accounts (cards, free codes, competitions, staff)')}${row('comeback', 'Bought With a Comeback Pass')}</div><p class="hint" style="margin:10px 0 0">Counted apart: the pass rate, breaches, funded and payout figures above are paid accounts only.</p></div></div>`; })()}`; }
  function vBreach() { const T = cur(); const [a, b] = RG(); const br = AN.accts.filter((x) => acctOk(x) && inR(x.br, a, b));
    const g = {}; br.forEach((x) => { const k = String(x.why || 'Other').split(/[:.(]/)[0].trim() || 'Other'; g[k] = (g[k] || 0) + 1; }); const rs = Object.entries(g).sort((x, y) => y[1] - x[1]); const mx = rs.length ? rs[0][1] : 1;
    const bk = [['Day 1', 0, 0], ['Day 2', 1, 1], ['Days 3–5', 2, 4], ['Days 6–10', 5, 9], ['Days 11–20', 10, 19], ['Day 21+', 20, 1e9]].map(([l, lo, hi]) => [l, br.length ? br.filter((x) => x.br - x.c >= lo && x.br - x.c <= hi).length / br.length * 100 : 0]);
    const again = br.filter((x) => (spent[x.u] || []).some((o) => ['evaluation', 'instant', 'mixed'].includes(o.kind) && o.p > x.br && o.p <= x.br + 30)).length;
    const rr = T.breaches ? T.resets / T.breaches * 100 : 0; const ar = br.length ? again / br.length * 100 : 0;
    return `${ph('Why Accounts Breach', 'Which rule ends evaluations, and when. Useful for rules, education and reset offers.')}${filterBar()}
      <div class="two">${card('Rule That Ended the Account', num(br.length) + ' Breaches', `<div class="cb fg">${rs.length ? rs.map(([n, v]) => `<div><div class="rowl"><span>${esc(n)}</span><b>${pct(v / br.length * 100, 0)}<em class="hint"> · ${num(v)}</em></b></div><div class="split"><i style="width:${v / mx * 100}%"></i></div></div>`).join('') : '<div class="empty">No breaches in this period.</div>'}</div>`)}
      ${card('Day of the Evaluation It Happened', '', `<div class="cb">${vbars(bk, (v) => pct(v, 0), { h: 230 })}<p class="hint" style="margin:10px 0 0">${br.length ? pct(bk[0][1], 0) + ' of breaches in this period happened on the first day.' : 'Counted from the day the account was created.'}</p></div>`)}</div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>After a Breach</h3></div><div class="cb"><div class="kv"><div><span>Bought a Reset</span><b>${pct(rr, 0)}</b></div><div><span>Bought a New Evaluation Within 30 Days</span><b>${pct(ar, 0)}</b></div><div><span>Did Not Come Back</span><b>${pct(Math.max(0, 100 - rr - ar), 0)}</b></div></div></div></div>`; }
  function vFunded() { const T = cur(), P = prev(); const months = Array.from({ length: 12 }, (_, k) => { const m = new Date(TODAY.getFullYear(), TODAY.getMonth() - (11 - k), 1); const ds = D.filter((d) => d.dt.getMonth() === m.getMonth() && d.dt.getFullYear() === m.getFullYear()); const A = ds.length ? agg(ds[0].i, ds[ds.length - 1].i) : agg(0, -1); return [MON[m.getMonth()], A.revenue, A.payAmt]; });
    return `${ph('Funded and Payouts', 'Traders who passed and got funded, and what they were paid. Payout limits and reviews are in Risk.')}${filterBar()}
      ${tiles([['Newly Funded', num(T.funded), S.cmp ? delta(T.funded, P.funded) : '', S.cmp ? 'vs ' + num(P.funded) : ''], kt('payouts', T, P), ['Average Payout', money(T.payN ? T.payAmt / T.payN : 0), '', num(T.payN) + ' payouts'], kt('payoutRatio', T, P)])}
      <div class="two wl">${card('Revenue and Payouts by Month', '<i class="lgs"></i>Revenue<i class="lgp"></i>Payouts', `<div class="cb">${vbars(months.map((m) => [m[0], m[1], m[2]]), kmoney, { h: 230, n2: 'Payouts' })}</div>`)}
      ${(() => { const fa = AN.accts.filter((x) => x.kind === 'funded' && acctOk(x)); const open = fa.filter((x) => !['breached', 'closed'].includes(x.phase)); const paid1 = fa.filter((x) => x.pc > 0); const fp = {}; AN.pays.forEach((p2) => { if (fp[p2.ac] == null || p2.d < fp[p2.ac]) fp[p2.ac] = p2.d; }); const dfp = median(fa.filter((x) => fp[x.id] != null).map((x) => fp[x.id] - x.c)); const lost = fa.filter((x) => x.br != null && !x.pc); const tr = new Set(fa.map((x) => x.u)).size; return card('Funded Traders', '', `<div class="cb"><div class="kv"><div><span>Funded Accounts Open</span><b>${num(open.length)}</b></div><div><span>Got at Least One Payout</span><b>${pct(fa.length ? paid1.length / fa.length * 100 : 0, 0)}</b></div><div><span>Days From Funded to First Payout</span><b>${dfp == null ? '—' : dfp}</b></div><div><span>Payouts per Funded Trader</span><b>${tr ? (fa.reduce((a2, x) => a2 + x.pc, 0) / tr).toFixed(1) : '—'}</b></div><div><span>Lost Funded Account Before Payout</span><b class="${fa.length && lost.length / fa.length > 0.3 ? 'warnt' : ''}">${pct(fa.length ? lost.length / fa.length * 100 : 0, 0)}</b></div></div></div>`); })()}</div>`; }
  function vPlat() { const [a, b] = RG(); const L = AN.accts.filter((x) => acctOk(x) && inR(x.c, a, b)); const g = {}; L.forEach((x) => { g[x.platform] = (g[x.platform] || 0) + 1; }); const tk = {}; (AN.tickets || []).forEach((t) => { tk[t.platform] = (tk[t.platform] || 0) + 1; }); const allA = {}; AN.accts.forEach((x) => { if (acctOk(x)) allA[x.platform] = (allA[x.platform] || 0) + 1; });
    const rows = Object.entries(g).sort((x, y) => y[1] - x[1]);
    return `${ph('Platforms', 'Which trading platform buyers choose, and how traders do on each.', XL('Platforms', 'overview', 'Trading Platforms Board', 'pill'))}${filterBar()}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Platform</th><th>Share of Accounts</th><th class="num">Accounts</th><th class="num">Pass Rate</th><th class="num">Support Tickets per 100</th></tr></thead><tbody>${rows.length ? rows.map(([p2, v]) => { const pr = passRate((x) => x.platform === p2); return `<tr><td class="nw"><b>${esc(p2 === 'FundedSky Trade' ? 'FundedSky X' : p2)}</b></td><td style="min-width:200px"><div class="mtw"><div class="mt"><i style="width:${v / L.length * 100}%;background:var(--sky)"></i></div><span>${pct(v / L.length * 100, 0)}</span></div></td><td class="num">${num(v)}</td><td class="num">${pr == null ? '<span class="hint">—</span>' : pct(pr, 0)}</td><td class="num">${allA[p2] ? ((tk[p2] || 0) / allA[p2] * 100).toFixed(1) : '—'}</td></tr>`; }).join('') : '<tr><td colspan="5" class="empty">No accounts opened in this period.</td></tr>'}</tbody></table></div></div>
      <p class="hint">Every account trades on the simulated feed until a platform is connected. Tickets are from the last 90 days.</p>`; }
  // ---------- tools ----------
  const GROUPS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['plan', 'Plan'], ['channel', 'Traffic Source'], ['country', 'Country']];
  function grouped(m, g, range) {
    const L = range === 'today' ? 1 : range; const a = N - L, b = N - 1;
    if (g === 'day' || g === 'week' || g === 'month') { const out = []; const step = g === 'day' ? 1 : g === 'week' ? 7 : 30; for (let e = b; e >= a; e -= step) out.unshift([fmtD(D[Math.max(a, e - step + 1)].dt), M[m][2](agg(Math.max(a, e - step + 1), e))]); return out.slice(-60); }
    const T = agg(a, b); const tot = M[m][2](T);
    if (g === 'plan') return PK.map((p) => { const keep = S.plan; S.plan = p; const v = M[m][2](agg(a, b)); S.plan = keep; return [PLAN[p][0], v]; });
    if (g === 'channel') return CH.map((c, k) => [c[1], m === 'vis' ? T.chv[k] : m === 'conv' ? (T.chv[k] ? T.cho[k] / T.chv[k] * 100 : 0) : ['passrate', 'refundRate', 'payoutRatio', 'aov', 'cac'].includes(m) ? tot : tot * T.cho[k] / Math.max(1, T.orders)]);
    return geoRows(a, b).map((c) => [c.n, m === 'vis' ? c.vis : m === 'refundRate' ? (c.orders ? c.refunds / c.orders * 100 : 0) : m === 'passrate' ? (c.passes + c.breaches ? c.passes / (c.passes + c.breaches) * 100 : 0) : m === 'aov' ? (c.orders ? c.rev / c.orders : 0) : m === 'conv' ? (c.vis ? c.buyers / c.vis * 100 : 0) : m === 'orders' ? c.orders : m === 'customers' ? c.buyers : tot * c.rev / Math.max(1, T.revenue)]);
  }
  function vReports() {
    return `${ph('Saved Reports', 'Reports your team built. Open one to change it, export it or send it on a schedule.', '<button class="pill pri" data-act="newRep">New Report</button>')}
      <div class="rgrid">${REPORTS.map((r) => { const d = grouped(r.m, r.g, r.range).slice(-14); return `<button class="rcard" data-act="openRep" data-id="${r.id}"><div class="rh"><b>${esc(r.n)}</b>${r.sched ? '<span class="b sched">Scheduled</span>' : ''}</div><div class="hint">${M[r.m][0]} by ${GROUPS.find((x) => x[0] === r.g)[1].toLowerCase()} · ${{ 30: 'Last 30 Days', 90: 'Last 90 Days', 365: 'Last 12 Months', 7: 'Last 7 Days' }[r.range]}</div><div class="spk">${d.map((x) => `<i style="height:${x[1] / Math.max(1, ...d.map((y) => y[1])) * 100}%"></i>`).join('')}</div><div class="hint">By ${esc(r.owner)}${r.sched ? ' · ' + esc(r.sched) : ''}</div></button>`; }).join('')}</div>`; }
  function vBuilder() { const B = S.b; const d = grouped(B.m, B.g, B.range); const f = M[B.m][1]; const timeG = ['day', 'week', 'month'].includes(B.g);
    const sel = (k, opts, lab) => `<div class="fl"><label for="b-${k}">${lab}</label><select id="b-${k}" data-bind="b.${k}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(B[k]) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
    return `${ph(B.name || 'Report Builder', 'Pick what to measure and how to split it. The preview updates as you go.', `<button class="pill" data-act="export">Export CSV</button><button class="pill" data-act="schedNew">Schedule</button><button class="pill pri" data-act="saveRep">Save Report</button>`)}
      <div class="card m0"><div class="cb bgrid">${sel('m', Object.entries(M).map(([k, v]) => [k, v[0]]), 'Measure')}${sel('g', GROUPS, 'Split By')}${sel('c', [['bar', 'Bars'], ['line', 'Line'], ['table', 'Table Only']], 'Show As')}${sel('range', [[7, 'Last 7 Days'], [30, 'Last 30 Days'], [90, 'Last 90 Days'], [365, 'Last 12 Months']], 'Dates')}<div class="fl"><label for="b-name">Report Name</label><input id="b-name" value="${esc(B.name)}" placeholder="Untitled Report" data-bind="b.name"></div></div></div>
      <div class="two wl eq" style="margin-top:14px"><div class="card m0"><div class="ch"><h3>${M[B.m][0]} by ${GROUPS.find((x) => x[0] === B.g)[1]}</h3></div><div class="cb">${B.c === 'table' ? '<div class="empty">Table only. See the table on the right.</div>' : B.c === 'line' && timeG ? lineChart('bld', d.map((x) => x[0]), [{ v: d.map((x) => x[1]) }], f, { h: 260 }) : vbars(d.slice(-24).map((x) => [esc(timeG ? x[0].replace(/^\w+ /, (s) => s) : x[0].replace('[', '').replace(']', '').replace(' Name', '')), x[1]]), f, { h: 260 })}</div></div>
      <div class="card m0"><div class="ch"><h3>Data</h3><span class="lab">${d.length} Rows</span></div><div class="tsc tall"><table class="t"><thead><tr><th>${GROUPS.find((x) => x[0] === B.g)[1]}</th><th class="num">${M[B.m][0]}</th></tr></thead><tbody>${d.map((x) => `<tr><td class="nw">${esc(x[0])}</td><td class="num">${f(x[1])}</td></tr>`).join('')}</tbody></table></div></div></div>`; }
  function vSched() {
    return `${ph('Scheduled Reports', 'Reports sent by email on a schedule. Each email has the numbers in the body and the file attached.')}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Report</th><th>When and to Whom</th><th>Next Send</th><th>On</th><th></th></tr></thead><tbody>${SCHED.map((s, k) => { const r = REPORTS.find((x) => x.id === s.id); return `<tr><td class="nw"><b>${esc(r.n)}</b></td><td class="hint">${esc(r.sched)}</td><td class="nw">${s.on ? s.next : '<span class="hint">Paused</span>'}</td><td><button class="sw ${s.on ? 'on' : ''}" role="switch" aria-checked="${s.on}" aria-label="Send ${esc(r.n)}" data-act="schedT" data-i="${k}"></button></td><td class="num nw"><div class="il"><button class="pill sm" data-act="sendNow" data-i="${k}">Send Now</button><button class="pill sm" data-act="openRep" data-id="${r.id}">Open</button></div></td></tr>`; }).join('')}</tbody></table></div></div>`; }
  function goalProgress() { const day = TODAY.getDate(), dim = new Date(TODAY.getFullYear(), TODAY.getMonth() + 1, 0).getDate(); const A = agg(N - day, N - 1); return GOALS.map((g) => { const v = g.k === 'revenue' ? A.revenue : g.k === 'orders' ? A.orders : g.k === 'signups' ? A.signups : M[g.k][2](A); const additive = ['revenue', 'orders', 'signups'].includes(g.k); const proj = additive ? v / day * dim : v; const set = +g.t > 0; const ok = set && (g.inv ? proj <= g.t : proj >= g.t); return { ...g, v, proj, ok, set, p: !set ? 0 : additive ? v / g.t * 100 : g.inv ? Math.min(100, g.t / Math.max(0.01, v) * 100) : v / g.t * 100 }; }); }
  const gf = (g, v) => (g.f === 'money' ? kmoney(v) : g.f === 'pct' ? pct(v, g.k === 'conv' ? 2 : 1) : num(v));
  const goalMini = (g) => `<div><div class="rowl"><span>${g.n}</span><b>${gf(g, g.v)}<em class="hint">${g.set ? ' of ' + gf(g, g.t) : ' · No goal set'}</em></b></div><div class="split"><i style="width:${Math.min(100, g.p)}%;background:${g.ok ? 'var(--ok)' : 'var(--wa)'}"></i></div></div>`;
  function vGoals() { const gs = goalProgress();
    return `${ph('Goals', `Targets for ${MON[TODAY.getMonth()]} ${TODAY.getFullYear()}. Day ${TODAY.getDate()} of ${new Date(TODAY.getFullYear(), TODAY.getMonth() + 1, 0).getDate()}. Totals are projected to the end of the month at the current pace.`, '<button class="pill" data-act="addGoal">Add Goal</button>')}
      <div class="ggrid">${gs.map((g, k) => `<div class="card m0 gc"><div class="ch"><h3>${g.n}</h3><span class="b ${!g.set ? 'plain' : g.ok ? 'live' : 'draft'}">${!g.set ? 'No Goal Set' : g.ok ? 'On Track' : 'Behind'}</span></div><div class="cb"><div class="gv"><b>${gf(g, g.v)}</b><span class="hint">so far</span></div><div class="split big"><i style="width:${Math.min(100, g.p)}%;background:${g.ok ? 'var(--ok)' : 'var(--wa)'}"></i>${['revenue', 'orders', 'signups'].includes(g.k) ? `<em style="left:${Math.min(100, TODAY.getDate() / new Date(TODAY.getFullYear(), TODAY.getMonth() + 1, 0).getDate() * 100)}%" title="Where you should be today"></em>` : ''}</div>
        <div class="kv"><div><span>Target</span><b><input type="number" class="gin" value="${g.t}" data-goal="${k}" aria-label="Target for ${g.n}"></b></div><div><span>${['revenue', 'orders', 'signups'].includes(g.k) ? 'Projected by ' + MON[TODAY.getMonth()] + ' ' + new Date(TODAY.getFullYear(), TODAY.getMonth() + 1, 0).getDate() : 'This Month'}</span><b class="${g.ok ? 'up' : 'warnt'}">${gf(g, g.proj)}</b></div></div></div></div>`).join('')}</div>`; }
  function vSources() { const it = (id) => F.integ(id); const ago = (x) => (x && (x.lastOk || x.updated) ? F.ago(x.lastOk || x.updated) : '');
    const L = [['Website Visits', 'FundedSky', true, 'Live', 'Visitors and traffic sources, counted on our own pages', ''], ['Product Analytics', 'PostHog', F.on('posthog'), ago(it('posthog')), 'Page views and sessions in PostHog', 'posthog'], ['Payments', F.on('tailoredpay') ? 'TailoredPay' : 'Stripe', F.on('tailoredpay') || F.on('stripe'), 'Live', 'Orders, refunds, chargebacks. The source of truth for revenue.', F.on('tailoredpay') ? 'tailoredpay' : 'stripe'], ['Crypto Payments', 'Confirmo', F.on('confirmo'), 'Live', 'Crypto orders', 'confirmo'], ['Email', 'Resend', F.on('resend'), 'Live', 'Sends, opens and clicks', 'resend'], ['Ad Spend', 'Entered by Hand', Object.keys(SPEND).length > 0, Object.keys(SPEND).length ? Object.keys(SPEND).length + ' months entered' : '', 'Monthly spend per source, in Settings below', ''], ['Trading Data', 'Simulated Feed', true, 'Live', 'Passes, breaches, payouts. No trading platform is connected yet.', '']];
    return `${ph('Data Sources', 'Where these numbers come from. Revenue always comes from the payment processor, not from website tracking.', XL('Settings', 'int', 'Manage Connections in Settings', 'pill'))}
      <div class="card m0">${L.map((s2, k) => `<div class="srow pad src"><span><b>${s2[0]}</b> <span class="hint">${s2[1]} · ${s2[4]}</span></span><span class="il">${s2[2] ? `<span class="b live">Connected</span>${s2[3] ? `<span class="hint">${s2[3]}</span>` : ''}` : `<span class="b ended">Not Connected</span>${s2[5] ? `<button class="pill sm" data-act="connect" data-i="${k}">Connect</button>` : ''}`}</span></div>`).join('')}</div>`; }
  function vSetts() { const C = S.set; const sw = (k, l, sub) => `<div class="srow"><span>${l}${sub ? `<small class="hint" style="display:block;margin-top:2px">${sub}</small>` : ''}</span><button class="sw ${C[k] ? 'on' : ''}" role="switch" aria-checked="${!!C[k]}" aria-label="${l}" data-act="setT" data-k="${k}"></button></div>`;
    return `${ph('Settings', 'How numbers are counted across every report. These settings are shared: a change here changes Analytics for every staff member.')}
      <div class="two"><div class="card m0"><div class="ch"><h3>Counting</h3></div><div class="cb fg">${sw('test', 'Leave Out Demo Traders', 'Home and Finance always count them, so their totals differ while this is on')}${sw('staff', 'Leave Out Staff Accounts')}<div class="srow"><span>Refunds<small class="hint" style="display:block;margin-top:2px">Revenue always leaves out refunded orders, the same as Home and Finance. They are shown as their own line.</small></span></div><div class="srow"><span>Time Zone</span><select data-bind="set.tz" style="width:180px">${['Eastern Time', 'UTC', 'London'].map((v) => `<option ${C.tz === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div class="srow"><span>Weeks Start On</span><select data-bind="set.week" style="width:180px">${['Monday', 'Sunday'].map((v) => `<option ${C.week === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div></div>
      <div class="card m0"><div class="ch"><h3>Who Gets Credit for a Sale</h3></div><div class="cb fg"><div class="seg">${[['last', 'Last Source'], ['first', 'First Source'], ['split', 'Split Evenly']].map(([k, l]) => `<button class="${C.attr === k ? 'on' : ''}" data-act="setV" data-k="attr" data-v="${k}">${l}</button>`).join('')}</div><p class="hint" style="margin:0">${C.attr === 'last' ? 'The source of the visit that ended in a purchase gets all the credit.' : C.attr === 'first' ? 'The source that first brought the person gets all the credit.' : 'Every source the person used before buying gets an equal share.'}</p><div class="srow"><span>Look Back</span><span class="il"><input type="number" min="1" max="90" value="${C.win}" data-bind="set.win" style="width:90px" aria-label="Days">Days</span></div></div></div></div>`; }

  // ---------- saving and files ----------
  const saveReps = () => F.put('analytics.reports', REPORTS).catch((x) => toast(x.message));
  const saveSched = () => F.put('analytics.sched', SCHED).catch((x) => toast(x.message));
  const saveDash = () => { try { localStorage.setItem('fs_an_dash', JSON.stringify(S.dash)); } catch (e) { /* storage blocked */ } };
  const csvDl = (name, rows) => window.FSG.csvDl(name.replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'report', rows);
  const viewCsv = () => { if (S.view === 'builder') { const d = grouped(S.b.m, S.b.g, S.b.range); return [[GROUPS.find((x) => x[0] === S.b.g)[1], M[S.b.m][0]], ...d.map((x) => [x[0], Math.round(x[1] * 100) / 100])]; } const bs = buckets(); const keys = ['revenue', 'orders', 'customers', 'vis', 'signups', 'conv', 'passrate', 'payouts', 'refundRate']; return [['Period', ...keys.map((k) => M[k][0])], ...bs.filter((b) => b.s != null).map((b) => { const A = agg(b.a, b.b, b.s); return [b.l, ...keys.map((k) => Math.round(M[k][2](A) * 100) / 100)]; })]; };
  const peopleCsv = (ids) => { const U = {}; (BO.users || []).forEach((u) => { U[u.id] = u; }); return [['Trader ID', 'First', 'Last', 'Email', 'Country', 'Lifetime Spent'], ...ids.map((u) => U[u]).filter(Boolean).map((u) => [u.tid, u.first, u.last, u.email, u.country || '', Math.round(ltvOf(u.id))])]; };
  const reportText = (r) => { const d = grouped(r.m, r.g, r.range); return `${r.n}\n${M[r.m][0]} by ${GROUPS.find((x) => x[0] === r.g)[1].toLowerCase()}\n\n` + d.map((x) => `${x[0]}: ${M[r.m][1](x[1])}`).join('\n'); };
  // ---------- drawer ----------
  function drawer() { if (!S.drawer) return ''; const r = S.drawer.rep;
    return `<div class="drw-bg" data-act="closeDrw"></div><div class="drw" role="dialog" aria-label="Schedule Report"><div class="drw-h"><h3>Schedule ${esc(r)}</h3><button class="ic" data-act="closeDrw" style="margin-left:auto" aria-label="Close">✕</button></div><div class="drw-b fg">
      <div class="fl"><label for="sc-f">How Often</label><select id="sc-f">${['Every Day at 8:00 AM', 'Every Monday at 8:00 AM', 'Every Friday at 5:00 PM', '1st of Every Month'].map((v) => `<option>${v}</option>`).join('')}</select></div>
      <div class="fl"><label for="sc-to">Send To</label><input id="sc-to" value="founders@[your-domain]" placeholder="Emails, separated by commas"></div>
      <div class="fl"><label for="sc-fmt">Attach As</label><select id="sc-fmt"><option>PDF</option><option>CSV</option><option>Both</option></select></div>
      <p class="hint" style="margin:0">The email shows the main numbers and the chart. Anyone on the list can unsubscribe.</p></div>
      <div class="drw-f"><button class="pill" data-act="closeDrw">Cancel</button><button class="pill pri" data-act="doSched">Schedule</button></div></div>`; }

  // ---------- render ----------
  const toast = (x) => { S.toast = x; render(); clearTimeout(toast.t); toast.t = setTimeout(() => { S.toast = ''; render(); }, 2600); };
  function render() {
    const keep = {}; ['.main', '.drw-b', '.tsc.tall'].forEach((s) => { const el = root.querySelector(s); if (el) keep[s] = el.scrollTop; });
    const views = { overview: vOverview, sales: vSales, mix: vMix, addons: vAddons, refunds: vRefunds, discounts: vDiscounts, funnel: vFunnel, cohorts: vCohorts, ltv: vLtv, geo: vGeo, channels: vChannels, campaigns: vCampaigns, affiliates: vAffiliates, checkout: vCheckout, pass: vPass, breach: vBreach, funded: vFunded, plat: vPlat, reports: vReports, builder: vBuilder, sched: vSched, goals: vGoals, sources: vSources, setts: vSetts, ...X.views };
    const T = agg(N - 30, N - 1);
    root.innerHTML = `<div class="tb"><a class="pill bk" href="AdminHome.dc.html" aria-label="Back to Admin">←<span class="lg"> Back to Admin</span></a><span class="tb-t">Analytics</span>
      <div class="tb-mid hm"><div class="tb-stats"><div><span>Revenue, 30 Days</span><b>${kmoney(T.revenue)}</b></div><div><span>Evaluations Sold</span><b>${num(T.orders)}</b></div><div><span>Visitor to Buyer</span><b>${pct(M.conv[2](T), 2)}</b></div><div><span>Payouts Share</span><b class="${M.payoutRatio[2](T) > 55 ? 'warnt' : ''}">${pct(M.payoutRatio[2](T), 0)}</b></div></div></div>
      <span class="livec hm"><i></i><span id="tbvis">${S.live.vis}</span> Logged In</span><button class="pill" data-act="go" data-v="builder">Report Builder</button></div>
    <div class="body"><div class="mnav"><select id="mnavsel" aria-label="Go to section">${mnavHtml()}</select></div><nav class="nav" aria-label="Analytics">${navHtml()}</nav><main class="main">${subtabs()}${(views[S.view] || views[(S.view = 'overview')])()}</main></div>
    ${drawer()}${S.toast ? `<div class="toast" role="status">${esc(S.toast)}</div>` : ''}`;
    Object.entries(keep).forEach(([s, v]) => { const el = root.querySelector(s); if (el) el.scrollTop = v; });
  }
  const liveT = setInterval(() => { if (!root.isConnected) { clearInterval(liveT); return; }
    F.api('/boot').then((b) => { S.live.vis = (b.live || {}).online || 0; S.live.chk = (b.live || {}).checkout || 0; set('lv-vis', S.live.vis); set('lv-chk', S.live.chk); set('tbvis', S.live.vis); }).catch(() => {});
    const set = (id, v) => { const el = root.querySelector('#' + id); if (el) el.textContent = v; }; set('lv-vis', S.live.vis); set('lv-chk', S.live.chk); set('tbvis', S.live.vis);
  }, 30000);

  // ---------- events ----------
  root.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]'); if (!el || !root.contains(el)) return;
    if (el.tagName === 'INPUT') return;
    const a = el.dataset.act, k = el.dataset.k, id = el.dataset.id;
    switch (a) {
      case 'go': F.markFrom(S.view); S.view = el.dataset.v; F.mark(S.view, true); break;
      case 'area': { const x = AREAS.find((y) => y.id === k); F.markFrom(S.view); S.view = lastTab[x.id] || x.tabs[0][0]; F.mark(S.view, true); const m = root.querySelector('.main'); if (m) m.scrollTop = 0; break; }
      case 'range': S.range = k === 'today' ? 'today' : +k; break;
      case 'cmp': S.cmp = !S.cmp; break;
      case 'metric': S.metric = k; break;
      case 'cohort': S.cohort = k; break;
      case 'geoM': S.geoM = k; break;
      case 'export': csvDl((S.view === 'builder' ? S.b.name || 'report' : areaOf(S.view).n) + ' ' + rangeLabel(), viewCsv()); toast('Downloaded as CSV'); return;
      case 'newRep': S.b = { m: 'revenue', g: 'week', c: 'bar', range: 90, name: '' }; S.view = 'builder'; break;
      case 'openRep': { const r = REPORTS.find((x) => x.id === id); S.b = { m: r.m, g: r.g, c: r.c, range: r.range, name: r.n, id: r.id }; S.view = 'builder'; break; }
      case 'saveRep': { const nm = (root.querySelector('#b-name') || {}).value || ''; if (!nm.trim()) { toast('Give the report a name first.'); root.querySelector('#b-name').focus(); return; } S.b.name = nm.trim(); const ex = REPORTS.find((x) => x.id === S.b.id); if (ex) Object.assign(ex, { n: S.b.name, m: S.b.m, g: S.b.g, c: S.b.c, range: S.b.range }); else { const nid = 'R' + Date.now().toString(36); REPORTS.unshift({ id: nid, n: S.b.name, m: S.b.m, g: S.b.g, c: S.b.c, range: S.b.range, owner: ME, sched: '' }); S.b.id = nid; } saveReps(); toast('Saved to Saved Reports'); break; }
      case 'schedNew': S.drawer = { rep: S.b.name || 'This Report' }; break;
      case 'doSched': { const f = root.querySelector('#sc-f').value, to = root.querySelector('#sc-to').value; let r = REPORTS.find((x) => x.id === S.b.id); if (!r) { const nid = 'R' + Date.now().toString(36); r = { id: nid, n: S.b.name || 'Untitled Report', m: S.b.m, g: S.b.g, c: S.b.c, range: S.b.range, owner: ME, sched: '' }; REPORTS.unshift(r); S.b.id = nid; } r.sched = `${f} to ${to}`; r.to = to; r.freq = f; if (!SCHED.find((x) => x.id === r.id)) SCHED.unshift({ id: r.id, on: true, next: f }); saveReps(); saveSched(); S.drawer = null; toast(`Scheduled: ${f}`); break; }
      case 'schedT': { const s2 = SCHED[+el.dataset.i]; s2.on = !s2.on; saveSched(); toast(s2.on ? 'Resumed' : 'Paused'); break; }
      case 'sendNow': { const s2 = SCHED[+el.dataset.i]; const r = REPORTS.find((x) => x.id === s2.id); F.api('/analytics/send', { to: r.to || (BO.me || {}).email, subject: r.n, body: reportText(r), csv: grouped(r.m, r.g, r.range).map((x) => [x[0], Math.round(x[1] * 100) / 100]) }).then((x) => toast('Sent to ' + x.to)).catch((x) => toast(x.message)); return; }
      case 'addGoal': { const used = GOALS.map((g) => g.k); const k2 = Object.keys(M).find((x) => !used.includes(x)); if (!k2) { toast('Every measure already has a goal.'); return; } GOALS.push({ k: k2, n: M[k2][0], t: 0, f: ['revenue', 'net', 'payouts', 'refunds', 'spend'].includes(k2) ? 'money' : ['conv', 'passrate', 'payoutRatio', 'refundRate'].includes(k2) ? 'pct' : 'num', inv: !!INV[k2] }); F.put('analytics.goals', GOALS).catch(() => {}); toast('Goal added. Set its target below.'); break; }
      case 'sync': toast('Refreshing…'); setTimeout(() => location.reload(), 400); return;
      case 'connect': location.href = '/admin/settings#int'; return;
      case 'closeDrw': S.drawer = null; break;
      case 'setT': S.set[k] = !S.set[k]; break;
      case 'setV': S.set[k] = el.dataset.v; break;
      default: { const r = X.click(a, el); if (!r) return; }
    }
    render();
  });
  root.addEventListener('change', (ev) => { const el = ev.target;
    if (el.id === 'mnavsel') { const x = AREAS.find((y) => 'a:' + y.id === el.value); if (!x) return; S.view = lastTab[x.id] || x.tabs[0][0]; render(); const m = root.querySelector('.main'); if (m) m.scrollTop = 0; return; }
    if (el.dataset.goal) { GOALS[+el.dataset.goal].t = +el.value; F.put('analytics.goals', GOALS).then(() => toast('Target saved')).catch((x) => toast(x.message)); render(); return; }
    if (X.change(el)) { render(); return; }
    const b = el.dataset.bind; if (!b) return;
    if (b === 'plan') S.plan = el.value; else if (b === 'sortCh') S.sortCh = el.value; else if (b === 'cmpMode') S.cmpMode = el.value;
    else if (b.startsWith('b.')) { const k = b.slice(2); if (k === 'name') { S.b.name = el.value; return; } S.b[k] = k === 'range' ? +el.value : el.value; }
    else if (b.startsWith('set.')) { const k = b.slice(4); S.set[k] = el.type === 'number' ? +el.value : el.value; }
    render(); });
  root.addEventListener('mousemove', (ev) => { const w = ev.target.closest('.chw'); if (!w) return; const c = CHARTS[w.dataset.chart]; if (!c) return; const area = w.querySelector('.cha'); const r = area.getBoundingClientRect();
    const n = c.labels.length; const f = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)); const i = Math.round(f * (n - 1)); const x = n === 1 ? 50 : i / (n - 1) * 100;
    const ln = area.querySelector('.chx'), tp = area.querySelector('.tip'); ln.style.display = 'block'; ln.style.left = x + '%';
    const vals = c.sers.map((s, k) => s.v[i] == null ? '' : `<div><i class="${k ? 'l2' : 'l1'}"></i>${k ? 'Previous' : 'This Period'}<b>${c.fmt(s.v[i])}</b></div>`).join('');
    tp.innerHTML = `<span>${esc(c.labels[i])}</span>${vals}`; tp.style.display = 'block'; tp.style.left = x + '%'; tp.classList.toggle('lft', x > 65); });
  root.addEventListener('mouseleave', (ev) => { if (!ev.target.closest || !ev.target.closest('.chw')) return; }, true);
  root.addEventListener('mouseout', (ev) => { const w = ev.target.closest && ev.target.closest('.chw'); if (!w || w.contains(ev.relatedTarget)) return; w.querySelectorAll('.chx,.tip').forEach((e) => { e.style.display = 'none'; }); });
  document.addEventListener('keydown', (ev) => { if (!root.isConnected) return; if (ev.key === 'Escape' && S.drawer) { S.drawer = null; render(); } });

  
  // ===================== analytics extensions =====================
  const UNOTES = F.st('analytics.notes', []).map((u) => Object.assign({}, u, { i: u.d ? dayIx(u.d) : u.i }));
  // Alerts: yesterday and today against the 4 weeks before, worked out here from the same numbers
  const ALST = F.st('analytics.alerts', {});
  const ALERTS = (() => { const out = []; const base = agg(N - 29, N - 2); const day = agg(N - 2, N - 2); const avg = (k) => base[k] / Math.max(1, base.days); const when = fmtD(dateOf(N - 2));
    const chk = (id, label, v, a2, go, m, inv, minA) => { if (a2 < (minA || 1)) return; const r = v / a2; if ((inv ? r > 2 : r < 0.4) || (!inv && r > 2.5)) out.push({ id, sev: (inv ? r > 3 : r < 0.25 || r > 3.5) ? 'hi' : 'md', t: `${label} ${r >= 1 ? 'up ' + r.toFixed(1) + '×' : 'down ' + Math.round((1 - r) * 100) + '%'}`, d: `${num(v)} on ${when}, normal is about ${num(a2)} a day.`, go, m, when }); };
    chk('rev' + (N - 2), 'Revenue', day.revenue, avg('revenue'), 'sales', 'Revenue', false, 50); chk('ord' + (N - 2), 'Orders', day.orders, avg('orders'), 'mix', 'Orders', false, 2); chk('sig' + (N - 2), 'Sign-ups', day.signups, avg('signups'), 'funnel', 'Sign-Ups', false, 2); chk('vis' + (N - 2), 'Visitors', day.vis, avg('vis'), 'channels', 'Traffic', false, 20); chk('ref' + (N - 2), 'Refunds', day.refunds, avg('refunds'), 'refunds', 'Refunds', true, 0.5);
    return out.map((x) => Object.assign(x, ALST[x.id] || { st: 'new' })); })();
  const SUM = Object.assign({ on: false, time: '8:00 AM', to: (BO.me || {}).email || '', email: true, slack: false, sens: 'normal' }, F.st('analytics.summary', {}));
  const EXPS = F.st('analytics.experiments', []);
  const SEGS = (() => { const cu = Object.keys(FIRST).map(Number).filter((u) => !isTest(u)); const acc = {}; AN.accts.forEach((x) => { (acc[x.u] = acc[x.u] || []).push(x); }); const lastPay = {}; AN.pays.forEach((p) => { lastPay[p.u] = Math.max(lastPay[p.u] || -1, p.d); });
    const val = (L) => (L.length ? Math.round(L.reduce((a, u) => a + ltvOf(u), 0) / L.length) : 0); const mk = (id, n, rule, L, tip) => ({ id, n, rule, size: L.length, val: val(L), tr: null, tip, ids: L });
    const s1 = cu.filter((u) => (spent[u] || []).filter((o) => ['evaluation', 'instant', 'mixed'].includes(o.kind)).length >= 3 && !(acc[u] || []).some((x) => x.pa != null));
    const s2 = cu.filter((u) => (acc[u] || []).some((x) => x.kind === 'funded' && !['breached', 'closed'].includes(x.phase)) && (lastPay[u] == null || lastPay[u] < N - 31));
    const s3 = cu.filter((u) => (acc[u] || []).some((x) => x.br != null && x.br >= N - 7) && !(spent[u] || []).some((o) => o.kind === 'reset' && o.p >= N - 7));
    const s4 = cu.filter((u) => ltvOf(u) >= 800); const s5 = AN.users.filter((u) => !(S.set.test && u.demo) && !FIRST[u.id]).map((u) => u.id);
    const s6 = cu.filter((u) => (acc[u] || []).some((x) => x.pa != null && x.kind !== 'funded') && !(acc[u] || []).some((x) => x.kind === 'funded'));
    return [mk('S1', 'Bought 3+, Never Passed', 'Evaluations bought ≥ 3 · Passed = 0', s1, 'Offer a coaching guide or a smaller size'), mk('S2', 'Funded, No Payout in 30 Days', 'Funded · Last payout > 30 days', s2, 'Remind them how payouts work'), mk('S3', 'Breached This Week, No Reset', 'Breached in 7 days · No reset', s3, 'Send the reset offer'), mk('S4', 'Spent $800 or More', 'Lifetime spent ≥ $800', s4, 'VIP perks, early access'), mk('S5', 'Signed Up, Never Bought', 'Signed up · Orders = 0', s5, 'Welcome series with a first-purchase code'), mk('S6', 'Passed, Not Funded Yet', 'Passed · No funded account', s6, 'Help them finish KYC and the agreement')]; })();
  const DASHW = [['kpis', 'Headline Numbers'], ['main', 'Revenue Chart'], ['alerts', 'Open Alerts'], ['liab', 'Payout Liability'], ['fc', 'Forecast'], ['live', 'Live Now'], ['funnel', 'Customer Journey'], ['goals', 'Goals'], ['sources', 'Top Traffic Sources'], ['exps', 'Running Experiments']];
  S.dash = (() => { try { const v = JSON.parse(localStorage.getItem('fs_an_dash') || 'null'); if (Array.isArray(v)) return v; } catch (e) { /* storage blocked */ } return ['kpis', 'alerts', 'liab', 'fc', 'goals', 'sources']; })();
  S.fc = Object.assign({ growth: 0, bf: 2, po: 50, cash: 0 }, F.st('analytics.forecast', {}));
  S.promo = { disc: 30, days: 4, size: 'all' };
  S.price = 2;

  // ---------- money helpers ----------
  const T30 = () => agg(N - 30, N - 1);
  const dowAvg = (() => { const s = Array(7).fill(0), c = Array(7).fill(0); for (let i = N - 28; i < N; i++) { const d = D[i]; s[d.dt.getDay()] += d.rev; c[d.dt.getDay()]++; } return s.map((v, k) => v / c[k]); })();
  function forecast(days) { const out = []; for (let j = 1; j <= days; j++) { const dt = dateOf(N - 1 + j); const bf = promoAt(N - 1 + j) ? S.fc.bf : 1; const v = dowAvg[dt.getDay()] * Math.pow(1 + S.fc.growth / 100, j / 30) * bf; const w = 0.07 + j * 0.0016; out.push({ j, dt, v, lo: v * (1 - w), hi: v * (1 + w), po: v * S.fc.po / 100 }); } return out; }
  const costs = (T) => { const fees = T.sales * COST.proc / 100 + (T.orders + T.resets) * COST.procFix, plat = T.orders * (COST.platEval + COST.data) + T.funded * COST.platFunded, kyc = T.passes * COST.kyc, aff = T.net * COST.affShare / 100 * COST.affRate / 100; return { fees, plat, kyc, aff, ads: T.spend }; };
  // Share of revenue that goes on fees, platforms, checks, commission and ads, from the last 30 days and the saved Cost Assumptions
  const costShare = () => { const T = agg(N - 30, N - 1); const c = costs(T); return T.revenue > 0 ? (c.fees + c.plat + c.kyc + c.aff + c.ads) / T.revenue : 0; };
  const LIABH = F.st('analytics.liab', []); const LIAB = (() => { const out = Array.from({ length: 90 }, (_, k) => { const d = dateOf(N - 90 + k); const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; const x = LIABH.find((y) => y.d === iso); return x ? x.v : null; }); const now = F.liability().total; /* shared definition (prelude.js): withdrawable now + requested and approved, not yet paid */ out[89] = now; let last = null; return out.map((v) => (v == null ? last : (last = v))); })();

  // ---------- views: overview additions ----------
  function alertRow(x) { return `<div class="alr ${x.st}"><span class="b ${x.sev === 'hi' ? 'err' : x.sev === 'md' ? 'draft' : 'plain'}">${{ hi: 'High', md: 'Medium', lo: 'Low' }[x.sev]}</span><div><b>${esc(x.t)}</b><p class="hint">${esc(x.d)}</p><span class="hint">${x.when} · ${x.m}${x.who ? ' · ' + esc(x.who) : ''}</span></div><div class="il">${x.st === 'resolved' ? '<span class="b live">Resolved</span>' : `${x.st === 'new' ? `<button class="pill sm" data-act="alLook" data-id="${x.id}">I'm Looking</button>` : '<span class="b sched">Looking</span>'}<button class="pill sm" data-act="alDone" data-id="${x.id}">Resolve</button>`}<button class="pill sm" data-act="go" data-v="${x.go}">Open</button>${x.x ? XL(x.x[0], x.x[1], x.x[2], 'pill sm') : ''}</div></div>`; }
  function vAlerts() { const open = ALERTS.filter((x) => x.st !== 'resolved');
    return `${ph('Alerts', 'Changes far outside normal, found automatically every 15 minutes against the last 4 weeks.', `<div class="seg">${[['low', 'Fewer Alerts'], ['normal', 'Normal'], ['high', 'More Alerts']].map(([k, l]) => `<button class="${SUM.sens === k ? 'on' : ''}" data-act="alSens" data-k="${k}">${l}</button>`).join('')}</div>`)}
      <div class="two wl2 eq"><div class="card m0"><div class="ch"><h3>Open</h3><span class="lab">${open.length}</span></div>${open.map(alertRow).join('') || '<div class="empty">Nothing unusual right now.</div>'}<div class="ch sub"><h3>Resolved</h3></div>${ALERTS.filter((x) => x.st === 'resolved').map(alertRow).join('')}</div>
      <div class="card m0"><div class="ch"><h3>Daily Summary</h3><button class="sw ${SUM.on ? 'on' : ''}" role="switch" aria-checked="${SUM.on}" aria-label="Send the daily summary" data-act="sumT" style="margin-left:auto"></button></div><div class="cb fg">
        <div class="srow"><span>Send At</span><select data-x="sum.time" style="width:140px">${['7:00 AM', '8:00 AM', '9:00 AM'].map((v) => `<option ${SUM.time === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div class="fl"><label for="sumto">Send To</label><input id="sumto" value="${esc(SUM.to)}" data-x="sum.to"></div>
        <div class="srow"><span>Email</span><button class="sw ${SUM.email ? 'on' : ''}" role="switch" aria-checked="${SUM.email}" aria-label="Email" data-act="sumC" data-k="email"></button></div><div class="srow"><span>Slack #analytics</span><button class="sw ${SUM.slack ? 'on' : ''}" role="switch" aria-checked="${SUM.slack}" aria-label="Slack" data-act="sumC" data-k="slack"></button></div>
        <div class="mail"><span class="hint">Preview · ${TODAY.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span><b>Yesterday at FundedSky</b>${(() => { const Y = agg(N - 2, N - 2), P = agg(N - 9, N - 9); return [['Revenue', kmoney(Y.revenue), delta(Y.revenue, P.revenue)], ['Evaluations Sold', num(Y.orders), delta(Y.orders, P.orders)], ['Payouts Paid', kmoney(Y.payAmt), ''], ['Visitor to Buyer', pct(M.conv[2](Y), 2), delta(M.conv[2](Y), M.conv[2](P))]].map(([k, v, d]) => `<div class="rowl"><span>${k}</span><b>${v} ${d}</b></div>`).join(''); })()}<p class="hint" style="margin:8px 0 0">Plus ${open.length} open alerts and this month's goals. Compared with the same day last week.</p></div>
        <button class="pill" data-act="sumTest">Send Test</button></div></div></div>`; }
  function widget(id) { const T = cur(), P = prev();
    const W = { kpis: () => `<div class="dwk">${tiles([kt('revenue', T, P), kt('orders', T, P), kt('conv', T, P), kt('payoutRatio', T, P)])}</div>`,
      main: () => card('Revenue', rangeLabel(), `<div class="cb">${(() => { const s = series('revenue'); return lineChart('dw-main', s.labels, [{ v: s.cur }, ...(S.cmp ? [{ v: s.prev, cls: 'cmp', dash: 1 }] : [])], kmoney, { h: 200 }); })()}</div>`),
      alerts: () => card('Open Alerts', ALERTS.filter((x) => x.st !== 'resolved').length, ALERTS.filter((x) => x.st !== 'resolved').slice(0, 3).map((x) => `<button class="ali" data-act="go" data-v="alerts"><span class="b ${x.sev === 'hi' ? 'err' : x.sev === 'md' ? 'draft' : 'plain'}">${{ hi: 'High', md: 'Medium', lo: 'Low' }[x.sev]}</span><div><b>${esc(x.t)}</b><div class="hint">${x.when}</div></div><span class="chev">›</span></button>`).join('') || '<div class="empty">Nothing unusual.</div>'),
      liab: () => card(`<span title="${F.LIAB_TIP}">Payout Liability</span>`, 'Withdrawable Now + Asked For', `<div class="cb"><div class="gv"><b>${kmoney(LIAB[89])}</b>${LIAB[59] ? delta(LIAB[89], LIAB[59], 'n') : ''}</div>${lineChart('dw-liab', LIAB.map((_, k) => fmtD(D[N - 90 + k].dt)), [{ v: LIAB }], kmoney, { h: 120 })}</div>`),
      fc: () => { const f = forecast(30); return card('Next 30 Days', 'Forecast', `<div class="cb"><div class="kv"><div><span>Revenue</span><b>${kmoney(f.reduce((s, x) => s + x.v, 0))}</b></div><div><span>Payouts</span><b>${kmoney(f.reduce((s, x) => s + x.po, 0))}</b></div><div><span>Range</span><b class="hint">${kmoney(f.reduce((s, x) => s + x.lo, 0))} to ${kmoney(f.reduce((s, x) => s + x.hi, 0))}</b></div></div></div>`); },
      live: () => card('Live Now', '', `<div class="cb"><div class="lvg"><div><span>Logged In Now</span><b>${S.live.vis}</b></div><div><span>In Checkout</span><b>${S.live.chk}</b></div></div></div>`),
      funnel: () => card('Customer Journey', rangeLabel(), `<div class="cb">${funnelHtml(T, true)}</div>`),
      goals: () => card('Goals', MON[TODAY.getMonth()], `<div class="cb fg">${goalProgress().slice(0, 4).map(goalMini).join('')}</div>`),
      sources: () => card('Top Traffic Sources', 'By Buyers', `<div class="cb fg">${hbars(CH.map((c, k) => [c[1], T.cho[k]]).sort((a, b) => b[1] - a[1]).slice(0, 5), num)}</div>`),
      exps: () => card('Running Experiments', '', EXPS.filter((e) => e.st === 'running').map((e) => `<button class="ali" data-act="go" data-v="exps"><span class="b sched">Day ${e.days}</span><div><b>${esc(e.n)}</b><div class="hint">${pct((e.b[1] / e.a[1] - 1) * 100)} · ${chance(e)}% chance B is better</div></div><span class="chev">›</span></button>`).join('')) };
    return W[id](); }
  function vMyDash() {
    return `${ph('My Dashboard', 'The charts you care about, in your order. Only you see this layout.', `<button class="pill ${S.dashEdit ? 'pri' : ''}" data-act="dashEdit">${S.dashEdit ? 'Done' : 'Edit Dashboard'}</button>`)}${filterBar()}
      ${S.dashEdit ? `<div class="card m0 dadd"><div class="ch"><h3>Add a Chart</h3></div><div class="cb il" style="flex-wrap:wrap;white-space:normal">${DASHW.filter((w) => !S.dash.includes(w[0])).map((w) => `<button class="pill sm" data-act="dashAdd" data-k="${w[0]}">+ ${w[1]}</button>`).join('') || '<span class="hint">Every chart is already on your dashboard.</span>'}</div></div>` : ''}
      <div class="dgrid">${S.dash.map((id, k) => `<div class="dw ${id === 'kpis' || id === 'main' ? 'full' : ''}">${S.dashEdit ? `<div class="dctl"><span>${DASHW.find((w) => w[0] === id)[1]}</span><button class="ic" data-act="dashMv" data-k="${k}" data-d="-1" aria-label="Move up" ${k ? '' : 'disabled'}>↑</button><button class="ic" data-act="dashMv" data-k="${k}" data-d="1" aria-label="Move down" ${k < S.dash.length - 1 ? '' : 'disabled'}>↓</button><button class="ic" data-act="dashRm" data-k="${k}" aria-label="Remove">✕</button></div>` : ''}${widget(id)}</div>`).join('')}</div>`; }

  // ---------- money ----------
  function vForecast() { const hist = Array.from({ length: 60 }, (_, k) => D[N - 60 + k]); const f = forecast(90);
    const labels = [...hist.map((d) => fmtD(d.dt)), ...f.map((x) => fmtD(x.dt))]; const H = hist.map((d) => d.rev);
    const tot = (n, k) => f.slice(0, n).reduce((s, x) => s + x[k], 0); const cs = costShare(); const cst = (n) => tot(n, 'v') * cs;
    return `${ph('Forecast', 'Revenue, payouts and cash for the next 90 days, from the current pace, weekly patterns and any sale scheduled in the catalog.')}
      <div class="card m0"><div class="cb bgrid fc">${[['growth', 'Monthly Growth (%)', -20, 30], ['bf', 'Sale Lift (×)', 1, 5], ['po', 'Payouts as Share of Revenue (%)', 20, 90], ['cash', 'Cash Today ($)', 0, 9e6]].map(([k, l, mn, mx]) => `<div class="fl"><label for="fc-${k}">${l}</label><input id="fc-${k}" type="number" step="${k === 'bf' ? 0.1 : 1}" min="${mn}" max="${mx}" value="${S.fc[k]}" data-x="fc.${k}"></div>`).join('')}</div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Daily Revenue</h3><span class="lab">Last 60 Days and Next 90</span><div class="r lgl"><span><i class="l1"></i>Actual</span><span><i class="l3"></i>Forecast</span><span><i class="l4"></i>Likely Range</span></div></div><div class="cb">${lineChart('fc', labels, [{ v: [...H, ...f.map(() => null)] }, { v: [...H.map(() => null), ...f.map((x) => x.hi)], cls: 'band', dash: 1 }, { v: [...H.map(() => null), ...f.map((x) => x.lo)], cls: 'band', dash: 1 }, { v: [...H.map((v, k) => (k === 59 ? v : null)), ...f.map((x) => x.v)], cls: 'fcl', dash: 1 }], kmoney, { h: 260, notes: FUTNOTES(N - 60, 150) })}</div></div>
      <div class="card"><div class="tsc"><table class="t"><thead><tr><th></th><th class="num">Next 30 Days</th><th class="num">Next 60 Days</th><th class="num">Next 90 Days</th></tr></thead><tbody>${[['Revenue', (n) => tot(n, 'v')], ['Low to High', (n) => null, (n) => `${kmoney(tot(n, 'lo'))} – ${kmoney(tot(n, 'hi'))}`], ['Payouts', (n) => -tot(n, 'po')], ['Other Costs', (n) => -cst(n), null, `Fees, platforms, ads, commission: ${pct(cs * 100, 0)} of revenue, from Cost Assumptions`], ['Net Cash', (n) => tot(n, 'v') - tot(n, 'po') - cst(n), null, '', 1], ['Cash at the End', (n) => S.fc.cash + tot(n, 'v') - tot(n, 'po') - cst(n), null, '', 1]].map(([l, fn, txt, sub, bold]) => `<tr class="${bold ? 'tot' : ''}"><td class="nw">${l}${sub ? `<div class="hint">${sub}</div>` : ''}</td>${[30, 60, 90].map((n) => `<td class="num nw ${txt ? 'hint' : ''}">${txt ? txt(n) : kmoney(fn(n))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
      <p class="hint">The range widens further out. Change the inputs above to try a slower month or a bigger sale.</p>`; }
  function vCash() { const wk = Array.from({ length: 12 }, (_, k) => { const b = N - 1 - (11 - k) * 7; const T = agg(b - 6, b); const c = costs(T); const inn = T.sales; const out = T.payAmt + T.refundAmt + T.cbAmt + c.fees + c.plat + c.kyc + c.aff + c.ads; return { l: fmtD(D[b - 6].dt), inn, out, T, c }; });
    const f = forecast(28); const fw = Array.from({ length: 4 }, (_, k) => { const s = f.slice(k * 7, k * 7 + 7); const inn = s.reduce((a, x) => a + x.v, 0); const out = s.reduce((a, x) => a + x.po, 0) + inn * costShare(); return { l: fmtD(s[0].dt), inn, out, fc: 1 }; });
    let bal = S.fc.cash - wk.reduce((s, w) => s + w.inn - w.out, 0); const all = [...wk, ...fw].map((w) => { bal += w.inn - w.out; return { ...w, bal }; });
    return `${ph('Cash Flow', 'Money in and out each week, as cash: every payment received comes in, and refunds go out on the day they are made. The last 4 weeks are forecast. Fees use the saved Cost Assumptions.', XL('Finance', 'ledger', 'Ledger in Finance', 'pill'))}
      <div class="card m0"><div class="ch"><h3>In and Out by Week</h3><div class="r lab"><i class="lgs"></i>Money In<i class="lgp"></i>Money Out</div></div><div class="cb">${vbars(all.map((w) => [w.l + (w.fc ? ' ·F' : ''), w.inn, w.out]), kmoney, { h: 220, n2: 'Out' })}</div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Last 4 Weeks in Detail</h3></div><div class="tsc"><table class="t"><thead><tr><th>Line</th>${wk.slice(-4).map((w) => `<th class="num">${w.l}</th>`).join('')}</tr></thead><tbody>${[['Evaluation Sales', (w) => w.T.net], ['Resets and Renewals', (w) => w.T.resetRev + w.T.renew], ['Activation Fees and Credits', (w) => w.T.act + w.T.cred], ['Money In', (w) => w.inn, 1], ['Payouts', (w) => -w.T.payAmt], ['Refunds Made', (w) => -w.T.refundAmt], ['Chargebacks', (w) => -w.T.cbAmt], ['Payment Fees', (w) => -w.c.fees], ['Platform and Data Fees', (w) => -w.c.plat], ['Affiliate Commission', (w) => -w.c.aff], ['Ad Spend', (w) => -w.c.ads], ['KYC Checks', (w) => -w.c.kyc], ['Net', (w) => w.inn - w.out, 1]].map(([l, fn, b]) => `<tr class="${b ? 'tot' : ''}"><td class="nw">${l}</td>${wk.slice(-4).map((w) => `<td class="num nw ${fn(w) < 0 && b ? 'dn' : ''}">${money(fn(w))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
      <div class="tiles t4" style="margin-top:14px">${[['Cash Today', kmoney(S.fc.cash), 'Set in Forecast'], ['Cash in 4 Weeks', kmoney(all[all.length - 1].bal), 'Forecast'], [`<span title="${F.LIAB_TIP}">Payout Liability</span>`, kmoney(LIAB[89]), 'Withdrawable now + asked for, not yet paid'], ['Cash Covers Liability', S.fc.cash && LIAB[89] ? (S.fc.cash / LIAB[89]).toFixed(1) + '×' : '—', !S.fc.cash ? 'Enter cash in Forecast' : !LIAB[89] ? 'Nothing owed' : S.fc.cash / LIAB[89] < 1.5 ? 'Below the 1.5× safety line' : 'Above the 1.5× safety line']].map(([l, v, s]) => `<div class="tile"><span>${l}</span><b class="${l.startsWith('Cash Covers') && S.fc.cash && LIAB[89] && S.fc.cash / LIAB[89] < 1.5 ? 'warn' : ''}">${v}</b><small>${s}</small></div>`).join('')}</div>`; }
  function vLiab() { const FA = (BO.accounts || []).filter((a) => a.kind === 'funded' && !['breached', 'closed'].includes(a.phase) && !(S.set.test && a.demo)); const pend = new Set((BO.payouts || []).filter((p) => ['requested', 'approved'].includes(p.status)).map((p) => p.account));
    const top = FA.filter((a) => a.avail > 0).sort((a, b) => b.avail - a.avail).slice(0, 8).map((a) => [a.id, (String(a.name || '').split(' ')[0] + ' ' + (String(a.name || '').split(' ')[1] || '').slice(0, 1) + '.'), a.size / 1000, a.avail, pend.has(a.id) ? 'Requested' : a.ready ? 'Can Request' : 'Not Yet']);
    const asked = (BO.payouts || []).filter((p) => p.status === 'paid' && F.within(p.paid, 90)).reduce((a, p) => a + p.amount, 0); const L = LIAB[89]; const sizes = {}; const SZ = {}; (BO.accounts || []).forEach((a) => { SZ[a.id] = a.size; }); FA.forEach((a) => { sizes[a.size] = (sizes[a.size] || 0) + Math.max(0, a.avail || 0); });
    (BO.payouts || []).filter((p) => ['requested', 'approved'].includes(p.status)).forEach((p) => { const z = SZ[p.account]; if (z) sizes[z] = (sizes[z] || 0) + p.amount; }); const sizeTot = Object.values(sizes).reduce((a, v) => a + v, 0);
    const OPENF = FA.filter((a) => a.phase === 'active' || a.phase === 'review');
    return `${ph('Payout Liability', 'What you would owe if every funded trader asked for their profit today, after the split, plus payouts already asked for and not yet sent. The number to keep cash against.', XL('Finance', 'overview', 'Cash in Finance', 'pill'))}
      ${tiles([['If Everyone Asked Today', kmoney(L), LIAB[59] ? delta(L, LIAB[59], 'n') : '', 'vs 30 days ago'], ['Paid Out, Last 90 Days', kmoney(asked), '', 'What traders actually asked for'], ['Funded Accounts in Profit', num(OPENF.filter((a) => a.bal > a.start).length), '', `of ${num(OPENF.length)} open, the same count as Home`], ['Cash Covers It', S.fc.cash && L ? (S.fc.cash / L).toFixed(1) + '×' : '—', '', S.fc.cash ? 'Cash today ' + kmoney(S.fc.cash) : 'Enter cash in Forecast']])}
      <div class="two wl">${card('Over Time', 'Daily', `<div class="cb">${lineChart('liab', LIAB.map((_, k) => fmtD(D[N - 90 + k].dt)), [{ v: LIAB }], kmoney, { h: 220 })}</div>`)}
      ${card('By Account Size', '', `<div class="cb fg">${sizeTot ? hbars(Object.entries(sizes).filter(([, v]) => v > 0).sort((a, b) => a[0] - b[0]).map(([z, v]) => ['$' + z / 1000 + 'K', v, pct(v / sizeTot * 100, 0)]), kmoney) + '<p class="hint" style="margin:0">Profit owed at the split plus payouts asked for and not yet sent.</p>' : '<div class="empty">Nothing owed right now.</div>'}</div>`)}</div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Largest Amounts Owed</h3><div class="r">${XL('Risk', 'payouts', 'Reviews in Risk')}${XL('Finance', 'queue', 'Send in Finance')}</div></div><div class="tsc"><table class="t"><thead><tr><th>Account</th><th>Trader</th><th class="num">Size</th><th class="num">Owed at Split</th><th>Status</th></tr></thead><tbody>${top.length ? top.map((r) => `<tr><td class="mono nw">${esc(r[0])}</td><td class="nw">${esc(r[1])}</td><td class="num">$${r[2]}K</td><td class="num nw">${money(r[3])}</td><td><span class="b ${r[4] === 'Requested' ? 'sched' : r[4] === 'Can Request' ? 'live' : 'plain'}">${r[4]}</span></td></tr>`).join('') : '<tr><td colspan="5" class="empty">No funded account is in profit.</td></tr>'}</tbody></table></div></div>`; }
  function vUnit() { const T = agg(N - 90, N - 1); const cu = T.customers || 1; const c = costs(T);
    const steps = [['Paid for Evaluations', T.gross / cu], ['Discounts', -T.discAmt / cu], ['Resets and Renewals', (T.resetRev + T.renew) / cu], ['Activation Fees and Credits', (T.act + T.cred) / cu], ['Refunded Orders', -T.rfp / cu], ['Chargebacks', -T.cbAmt / cu], ['Payment Fees', -c.fees / cu], ['Platform and Data Fees', -c.plat / cu], ['KYC Checks', -c.kyc / cu], ['Affiliate Commission', -c.aff / cu], ['Cost to Get the Customer', -c.ads / cu], ['Payouts', -T.payAmt / cu]];
    const profit = steps.reduce((s, x) => s + x[1], 0); let run = 0; const runs = steps.map((x) => (run += x[1])); run = 0; const lo = Math.min(0, ...runs), hi = Math.max(...runs, steps[0][1]); const mx = hi - lo; const P = (v) => (v - lo) / mx * 100; const sm = (v) => (Math.abs(v) < 10 ? '$' + Math.abs(v).toFixed(2) : money(Math.abs(v)));
    return `${ph('Unit Economics', 'What one average customer brings in and costs over the last 90 days, step by step.')}
      <div class="two wl"><div class="card m0"><div class="ch"><h3>One Customer, Start to Finish</h3><span class="lab">Last 90 Days</span></div><div class="cb wf">${steps.map(([l, v]) => { const from = run; run += v; const a = Math.min(from, run), w = Math.abs(v); return `<div><span>${l}</span><div class="wfb"><i class="${v < 0 ? 'neg' : ''}" style="left:${P(a)}%;width:${Math.max(0.4, w / mx * 100)}%"></i></div><b class="${v < 0 ? 'dn' : ''}">${v < 0 ? '−' : '+'}${sm(v)}</b></div>`; }).join('')}<div class="tot"><span>Profit per Customer</span><div class="wfb"><i class="${profit < 0 ? 'neg' : 'pos'}" style="left:${P(Math.min(0, profit))}%;width:${Math.abs(profit) / mx * 100}%"></i></div><b class="${profit < 0 ? 'dn' : 'up'}">${money(profit)}</b></div></div></div>
      ${card('By First Plan Bought', '', `<div class="tsc"><table class="t"><thead><tr><th>Plan</th><th class="num">Revenue</th><th class="num">Payouts</th><th class="num">Profit</th></tr></thead><tbody>${PK.map((p, k) => { const us = Object.entries(FIRST).filter(([u, o]) => !isTest(+u) && ((o.items || [])[0] || {}).plan === p).map(([u]) => +u); if (!us.length) return ''; const rv = us.reduce((a, u) => a + ltvOf(u), 0) / us.length; const po = AN.pays.filter((x) => us.includes(x.u)).reduce((a, x) => a + x.a, 0) / us.length; const ot = rv * COST.proc / 100; return `<tr><td class="nw">${esc(PLAN[p][0])}</td><td class="num">${money(rv)}</td><td class="num">${money(po)}</td><td class="num ${rv - po - ot < 30 ? 'warnt' : ''}">${money(rv - po - ot)}</td></tr>`; }).join('')}</tbody></table></div><p class="hint" style="margin:0;padding:12px 16px">Per customer, lifetime. Full plan detail is in Risk.</p>`)}</div>`; }

  // ---------- customers ----------
  function vSegments() {
    return `${ph('Segments', 'Saved groups of customers. Sizes update every hour. Send any group to an email campaign.', '<button class="pill pri" data-act="segNew">New Segment</button>')}
      <div class="rgrid">${SEGS.map((s) => `<div class="rcard nb"><div class="rh"><b>${esc(s.n)}</b>${s.tr == null ? '' : `<span class="dl ${s.tr > 0 ? 'up' : 'dn'}">${s.tr > 0 ? '▲' : '▼'} ${Math.abs(s.tr)}%</span>`}</div><span class="hint mono">${esc(s.rule)}</span><div class="kv"><div><span>People</span><b>${num(s.size)}</b></div><div><span>Average Spent</span><b>${money(s.val)}</b></div></div><span class="hint">Idea: ${esc(s.tip)}</span><div class="il"><button class="pill sm" data-act="segSend" data-id="${s.id}">Send to Email Campaign</button>${XL('Emails', 'flow', 'Emails', 'pill sm')}<button class="pill sm" data-act="segExp" data-id="${s.id}">Export</button></div></div>`).join('')}</div>`; }
  function vChurn() { const cu = Object.keys(FIRST).map(Number).filter((u) => !isTest(u)); const acc = {}; AN.accts.forEach((x) => { (acc[x.u] = acc[x.u] || []).push(x); });
    const BU = {}; (BO.users || []).forEach((u) => { BU[u.id] = u; }); const tk = {}; (BO.tickets || []).forEach((t) => { tk[t.user] = (tk[t.user] || 0) + 1; });
    const sc = cu.map((u) => { const os = spent[u] || []; const lastO = Math.max(...os.map((o) => o.p)); const A = acc[u] || []; const live = A.some((x) => !['breached', 'closed'].includes(x.phase)); const lastBr = Math.max(-1, ...A.filter((x) => x.br != null).map((x) => x.br)); const resetAfter = os.some((o) => o.kind === 'reset' && o.p >= lastBr);
      const f = { idle: N - 1 - lastO > 30 && !live, breach: lastBr >= 0 && !resetAfter && !live, refund: os.some((o) => o.status === 'refunded'), noacct: !live, ticket: (tk[u] || 0) >= 3 };
      const score = Math.min(99, (f.idle ? 35 : 0) + (f.breach ? 30 : 0) + (f.refund ? 15 : 0) + (f.noacct ? 10 : 0) + (f.ticket ? 9 : 0) + Math.min(20, Math.max(0, N - 1 - lastO) / 3));
      const why = [f.breach && 'Breached, no reset', f.idle && `No purchase for ${N - 1 - lastO} days`, f.refund && 'Asked for a refund', f.ticket && 'Several support tickets'].filter(Boolean)[0] || 'No open account';
      return { u, score: Math.round(score), val: ltvOf(u), why, f, name: BU[u] ? `${BU[u].first} ${String(BU[u].last || '').slice(0, 1)}.` : 'Trader' }; }).filter((x) => x.f.noacct);
    const hi = sc.filter((x) => x.score >= 60), md = sc.filter((x) => x.score >= 35 && x.score < 60), lo = cu.length - hi.length - md.length;
    const back = cu.filter((u) => { const os = (spent[u] || []).map((o) => o.p).sort((a, b) => a - b); return os.some((d, k) => k && d >= N - 30 && d - os[k - 1] > 30); }).length;
    window.__churnHi = hi.map((x) => x.u); const L = hi.concat(md).sort((a, b) => b.score - a.score).slice(0, 8); const fac = [['Breached Without Reset', 'breach'], ['No Purchase in 30+ Days', 'idle'], ['Refund Requested', 'refund'], ['Several Support Tickets', 'ticket']].map(([l, k]) => [l, sc.length ? sc.filter((x) => x.f[k]).length / sc.length * 100 : 0]);
    return `${ph('Churn Risk', 'Customers likely to stop buying, scored from breaches, purchases, refunds and support tickets.')}
      ${tiles([['High Risk', num(hi.length), '', kmoney(hi.reduce((a, x) => a + x.val, 0)) + ' spent so far'], ['Medium Risk', num(md.length), '', ''], ['Low Risk', num(Math.max(0, lo)), '', ''], ['Came Back Last 30 Days', num(back), '', 'Bought again after 30+ days away']])}
      <div class="two wl"><div class="card m0"><div class="ch"><h3>Highest Risk</h3></div><div class="tsc"><table class="t"><thead><tr><th>Customer</th><th class="num">Risk</th><th class="num">Spent</th><th>Main Reason</th></tr></thead><tbody>${L.length ? L.map((x) => `<tr><td class="nw"><b>${esc(x.name)}</b></td><td class="num"><span class="sc ${x.score >= 60 ? 'hi' : 'md'}">${x.score}</span></td><td class="num">${money(x.val)}</td><td class="hint">${esc(x.why)}</td></tr>`).join('') : '<tr><td colspan="4" class="empty">No one at risk right now.</td></tr>'}</tbody></table></div></div>
      ${card('What Predicts Leaving', 'Share of at-risk customers', `<div class="cb fg">${sc.length ? hbars(fac, (v) => pct(v, 0)) : '<div class="empty">No one at risk right now.</div>'}</div>`)}</div>`; }
  function pathsHtml() { const acc = {}; AN.accts.forEach((x) => { (acc[x.u] = acc[x.u] || []).push(x); }); const g = {};
    Object.keys(FIRST).map(Number).filter((u) => !isTest(u)).forEach((u) => { const ev = []; (spent[u] || []).forEach((o) => ev.push([o.p, o.kind === 'reset' ? 'Reset' : o === FIRST[u] ? 'Buy' : ['evaluation', 'instant', 'mixed'].includes(o.kind) ? 'Buy Again' : null])); (acc[u] || []).forEach((x) => { if (x.kind === 'funded') ev.push([x.c, 'Funded']); else { if (x.pa != null) ev.push([x.pa, 'Pass']); if (x.br != null) ev.push([x.br, 'Breach']); } if (x.kind === 'funded' && x.br != null) ev.push([x.br, 'Lost Account']); }); AN.pays.filter((p2) => p2.u === u).forEach((p2) => ev.push([p2.d, 'Paid']));
      const seq = ev.filter((e) => e[1]).sort((a, b) => a[0] - b[0]).map((e) => e[1]).filter((x, k, a) => x !== a[k - 1]).slice(0, 6); const live = (acc[u] || []).some((x) => !['breached', 'closed'].includes(x.phase)); if (!live && seq[seq.length - 1] !== 'Paid') seq.push('Gone'); const k = seq.join(' → '); const r = (g[k] = g[k] || [k, 0, 0, seq.some((x) => x === 'Buy Again' || x === 'Reset') ? 1 : 0]); r[1]++; r[2] += ltvOf(u); });
    const tot = Object.values(g).reduce((a, x) => a + x[1], 0); const P = Object.values(g).sort((a, b) => b[1] - a[1]).slice(0, 7).map((x) => [x[0], x[1] / Math.max(1, tot) * 100, x[2] / x[1], x[3]]);
    return card('Most Common Paths', 'After First Purchase', `<div class="tsc"><table class="t"><thead><tr><th>Path</th><th class="num">Customers</th><th class="num">Average Spent</th></tr></thead><tbody>${P.length ? P.map((p) => `<tr><td class="pthc"><span class="path">${p[0].split(' → ').map((s2) => `<span>${s2}</span>`).join('<i>›</i>')}${p[3] ? '<em class="b live">Comes Back</em>' : ''}</span></td><td class="num">${pct(p[1], 0)}</td><td class="num">${money(p[2])}</td></tr>`).join('') : '<tr><td colspan="3" class="empty">No customers yet.</td></tr>'}</tbody></table></div>`); }
  // ---------- marketing ----------
  function vAttrib() { const T = cur(); const aov = T.orders ? T.revenue / T.orders : 0; const [aa, ab] = RG(); const cr = CH.map(() => ({ l: 0, f: 0, s: 0 })); paidIn(aa, ab).filter((o) => ['evaluation', 'instant', 'mixed'].includes(o.kind)).forEach((o) => { const u = USERS[o.u]; const f0 = u && u.src ? u.src.s : u && u.referred_by ? 'aff' : 'direct'; const l0 = u && (u.lsrc || u.src) ? (u.lsrc || u.src).s : f0; cr[chIx(l0)].l += o.tot; cr[chIx(f0)].f += o.tot; cr[chIx(l0)].s += o.tot / 2; cr[chIx(f0)].s += o.tot / 2; }); const mod = { first: CH.map((c, k) => (cr[k].l ? cr[k].f / cr[k].l : 0)), split: CH.map((c, k) => (cr[k].l ? cr[k].s / cr[k].l : 0)) };
    return `${ph('Attribution', 'The same sales, credited three ways. Sources that start journeys look better with First Source; sources that close them look better with Last Source.')}${filterBar()}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Source</th><th class="num">Last Source</th><th class="num">First Source</th><th class="num">Split Evenly</th><th>Role</th></tr></thead><tbody>${CH.map((c, k) => { const l = cr[k].l, f = cr[k].f, s = cr[k].s; return `<tr><td class="nw"><b>${c[1]}</b></td><td class="num nw">${kmoney(l)}</td><td class="num nw ${f > l * 1.2 ? 'up' : f < l * 0.8 ? 'dn' : ''}">${kmoney(f)}</td><td class="num nw">${kmoney(s)}</td><td class="nw hint">${f > l * 1.2 ? 'Starts journeys' : f < l * 0.8 ? 'Closes sales' : 'Both'}</td></tr>`; }).join('')}</tbody></table></div></div>
      <p class="hint">First Source is where the buyer first came from. Last Source is the most recent tagged visit before they signed up.</p>`; }
  function vPromos() { const T = agg(N - 30, N - 1); const base = T.revenue / 30; const sz = S.promo.size; const el = sz === '150' ? 2.4 : sz === '25' ? 1.4 : 1.9;
    const lift = 1 + (S.promo.disc / 100) * el * 2.2; const days = S.promo.days; const rev = base * days * lift * (1 - S.promo.disc / 100 * 0.6); const baseRev = base * days; const extraPo = (rev - baseRev) * 0.47 * 0.8; const net = rev - baseRev - extraPo;
    return `${ph('Sales and Promos', 'How past sales did, and what the next one could do.')}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Sale</th><th>Dates</th><th class="num">Off</th><th class="num">Orders vs Normal</th><th class="num">Revenue vs Normal</th><th class="num">Discount Given</th><th class="num">New Customers</th><th class="num">Refunds After</th></tr></thead><tbody>${PROMOS.map((p) => { const A = agg(p[0], p[0] + p[1] - 1), B = agg(p[0] - 28, p[0] - 1); const ol = A.orders / p[1] / (B.orders / 28), rl = A.revenue / p[1] / (B.revenue / 28); return `<tr><td class="nw"><b>${esc(p[2])}</b></td><td class="nw hint">${fmtD(D[p[0]].dt, 1)}, ${p[1]} days</td><td class="num">${pct(p[3] * 100, 0)}</td><td class="num ${ol > 1 ? 'up' : ''}">${isFinite(ol) ? ol.toFixed(1) + '×' : '—'}</td><td class="num ${rl > 1.3 ? 'up' : ''}">${isFinite(rl) ? rl.toFixed(1) + '×' : '—'}</td><td class="num nw">${kmoney(A.discAmt)}</td><td class="num">${num(A.customers)}</td><td class="num">${pct(A.orders ? A.refunds / A.orders * 100 : 0)}</td></tr>`; }).join('')}</tbody></table></div></div>
      <div class="two" style="margin-top:14px"><div class="card m0"><div class="ch"><h3>Plan the Next Sale</h3><span class="lab">${(() => { const nx = NEXTSALE(); return nx ? esc(nx.name || nx.code) + ', ' + fmtD(new Date(String(nx.starts).slice(0, 10) + 'T12:00:00')) : 'No sale scheduled in the Catalog'; })()}</span><div class="r">${XL('Content', 'ann', 'Sale Banner in Content')}</div></div><div class="cb bgrid pp">${[['disc', 'Discount (%)', 5, 70], ['days', 'Days', 1, 14]].map(([k, l, a, b]) => `<div class="fl"><label for="pp-${k}">${l}</label><input id="pp-${k}" type="number" min="${a}" max="${b}" value="${S.promo[k]}" data-x="promo.${k}"></div>`).join('')}<div class="fl"><label for="pp-size">On</label><select id="pp-size" data-x="promo.size"><option value="all" ${sz === 'all' ? 'selected' : ''}>Every Size</option><option value="25" ${sz === '25' ? 'selected' : ''}>$25K Only</option><option value="150" ${sz === '150' ? 'selected' : ''}>$150K Only</option></select></div></div></div>
      ${card('What It Would Do', 'Estimate', `<div class="cb"><div class="kv"><div><span>Orders vs Normal</span><b>${lift.toFixed(1)}×</b></div><div><span>Revenue During the Sale</span><b>${kmoney(rev)}</b></div><div><span>Normal Revenue for ${days} Days</span><b class="hint">${kmoney(baseRev)}</b></div><div><span>Extra Payouts Later</span><b class="dn">−${kmoney(extraPo)}</b></div><div><span>Net Effect</span><b class="${net < 0 ? 'dn' : 'up'}">${net < 0 ? '−' : '+'}${kmoney(Math.abs(net))}</b></div></div><p class="hint" style="margin:12px 0 0">${S.promo.disc > 40 ? 'Above 40% off, refunds and payout costs usually eat the extra sales.' : 'Based on how the last 4 sales went.'}</p></div>`)}</div>`; }
  const AQ = [[82, 141], [41, 38], [77, 128], [64, 96], [71, 112], [52, 61], [60, 88]];

  // ---------- trading ----------
  function vStyles() { const STY = (() => { const by = {}; (AN.styles || []).forEach((x) => { by[x.ac] = x; }); const defs = [['Scalpers', 'Hold under 2 minutes', (x) => x.hold < 2], ['News Traders', 'Most trades around big news', (x) => x.news > 0.5], ['Day Traders', 'In and out the same day', (x) => x.hold < 240], ['Swing Traders', 'Hold for hours, rarely overnight', () => true]]; const g = defs.map((d) => ({ d, acc: [] })); AN.accts.forEach((a) => { const x = by[a.id]; if (!x || !acctOk(a)) return; const k = defs.findIndex((d) => d[2](x)); g[k].acc.push(a); }); const tot = g.reduce((a, x) => a + x.acc.length, 0) || 1; return g.map(({ d, acc: L }) => { const ev = L.filter((a) => a.kind !== 'funded'); const pr = ev.filter((a) => a.pa != null).length; const fin = ev.filter((a) => a.pa != null || a.br != null).length; const us = new Set(L.map((a) => a.u)); const rev = [...us].reduce((a, u) => a + ltvOf(u), 0); const po = AN.pays.filter((p) => L.some((a) => a.id === p.ac)).reduce((a, p) => a + p.a, 0); return [d[0], d[1], L.length / tot, fin ? pr / fin : 0, rev ? po / rev : 0]; }); })(); const ST = STY.filter((x) => x[2] > 0); const smax = Math.max(0.01, ...ST.map((x) => x[2]));
    return `${ph('Trader Styles', 'Traders grouped by how they trade, from their trade history. Shows which styles pass and which cost the most in payouts.')}${filterBar()}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Style</th><th>How They Trade</th><th>Share of Traders</th><th class="num">Pass Rate</th><th class="num">Payouts per $1 of Revenue</th><th>For the Firm</th></tr></thead><tbody>${ST.length ? '' : '<tr><td colspan="6" class="empty">No trades yet.</td></tr>'}${ST.map((s) => `<tr><td class="nw"><b>${s[0]}</b></td><td class="hint nw">${s[1]}</td><td style="min-width:170px"><div class="mtw"><div class="mt"><i style="width:${s[2] / smax * 100}%;background:var(--sky)"></i></div><span>${pct(s[2] * 100, 0)}</span></div></td><td class="num">${pct(s[3] * 100, 0)}</td><td class="num ${s[4] > 0.6 ? 'warnt' : ''}">$${s[4].toFixed(2)}</td><td>${s[4] > 0.7 ? '<span class="b err">Costs Money</span>' : s[4] > 0.55 ? '<span class="b draft">Thin</span>' : s[4] ? '<span class="b live">Profitable</span>' : '<span class="b plain">Too Early</span>'}</td></tr>`).join('')}</tbody></table></div></div>
      <p class="hint">Styles come from each account's trades in the last 180 days. Rules on news trading are in Risk.</p>`; }
  function vMarket() { const wk = Array.from({ length: 26 }, (_, k) => { const b = N - 1 - (25 - k) * 7; const A = agg(b - 6, b); return [fmtD(D[b - 6].dt), A.breaches, A.passes + A.breaches ? A.passes / (A.passes + A.breaches) * 100 : null, A.passes]; });
    const worst = wk.filter((w) => w[1]).slice().sort((a, b) => b[1] - a[1]).slice(0, 5);
    return `${ph('Market Conditions', 'Pass rate and breaches week by week. A week with many breaches across every plan usually means a wild market, not a problem with your rules.')}
      <div class="card m0"><div class="ch"><h3>Pass Rate by Week</h3><span class="lab">Last 26 Weeks</span><div class="r lgl"><span><i class="l1"></i>Pass Rate</span></div></div><div class="cb">${lineChart('mkt', wk.map((w) => w[0]), [{ v: wk.map((w) => w[2]) }], (v) => pct(v, 0), { h: 240 })}</div></div>
      <div class="two" style="margin-top:14px">${card('Weeks With the Most Breaches', '', `<div class="tsc"><table class="t"><thead><tr><th>Week</th><th class="num">Breaches</th><th class="num">Passes</th><th class="num">Pass Rate</th></tr></thead><tbody>${worst.length ? worst.map((w) => `<tr><td class="nw">${w[0]}</td><td class="num">${num(w[1])}</td><td class="num">${num(w[3])}</td><td class="num">${w[2] == null ? '—' : pct(w[2], 0)}</td></tr>`).join('') : '<tr><td colspan="4" class="empty">No breaches yet.</td></tr>'}</tbody></table></div>`)}
      ${card('Market Data', '', `<div class="cb"><p class="lead">Volatility is not shown because no market data feed is connected. Accounts trade on the simulated feed, so pass rates here reflect it.</p></div>`)}</div>`; }
  // ---------- product ----------
  function chance(e) { const pa = e.a[1] / 100, pb = e.b[1] / 100; const se = Math.sqrt(pa * (1 - pa) / e.a[0] + pb * (1 - pb) / e.b[0]); const z = (pb - pa) / se; const c = 0.5 * (1 + Math.tanh(z * 0.7978845608 * (1 + 0.044715 * z * z))); return Math.round(c * 100); }
  function vExps() {
    return `${ph('Experiments', 'Tests that show two versions to different visitors. Call a winner when one is at least 95% likely to be better.')}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Test</th><th>Where</th><th>Measures</th><th class="num">Visitors</th><th class="num">A</th><th class="num">B</th><th class="num">Change</th><th>Chance B Is Better</th><th>Status</th><th></th></tr></thead><tbody>${EXPS.length ? '' : '<tr><td colspan="10" class="empty">No experiments yet. Tests need a split-testing tool on the website.</td></tr>'}${EXPS.map((e) => { const c = chance(e); const ch = (e.b[1] / e.a[1] - 1) * 100; return `<tr><td class="nw"><b>${esc(e.n)}</b><div class="hint">Day ${e.days}</div></td><td class="nw hint">${e.page}</td><td class="nw hint">${e.goal}</td><td class="num">${num(e.a[0] + e.b[0])}</td><td class="num">${pct(e.a[1])}</td><td class="num">${pct(e.b[1])}</td><td class="num ${ch > 0 ? 'up' : 'dn'}">${ch > 0 ? '+' : ''}${ch.toFixed(1)}%</td><td style="min-width:150px"><div class="mtw"><div class="mt"><i style="width:${c}%;background:${c >= 95 ? 'var(--ok)' : c <= 5 ? 'var(--no)' : 'var(--sky)'}"></i></div><span>${c}%</span></div></td><td>${e.st === 'running' ? (c >= 95 || c <= 5 ? '<span class="b live">Ready</span>' : '<span class="b sched">Running</span>') : `<span class="b plain">Done · ${e.win.toUpperCase()} Won</span>`}</td><td class="num nw">${e.st === 'running' ? `<button class="pill sm" data-act="expStop" data-id="${e.id}">${c >= 95 ? 'Pick B' : c <= 5 ? 'Keep A' : 'Stop'}</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div></div>
      <p class="hint">Stopping a test early, before 95%, often picks the wrong winner. Most tests need about 2 weeks.</p>`; }
  function vPricing() { const sizes = Object.keys(PRICE).map(Number).sort((a, b) => a - b); const el = sizes.map((z, j) => 0.7 + j * 0.3); if (S.price >= sizes.length) S.price = 0; const k = S.price; const p0 = PRICE[sizes[k]]; const opt = (j) => PRICE[sizes[j]] * (1 + el[j]) / (2 * el[j]);
    const pts = Array.from({ length: 13 }, (_, j) => { const p = p0 * (0.7 + j * 0.05); const q = Math.max(0, 1 - el[k] * (p / p0 - 1)); return [p, p * q]; }); const best = pts.reduce((a, b) => (b[1] > a[1] ? b : a));
    return `${ph('Pricing', 'An estimate of how sales of each size could change with price. Revenue only: payouts rise with sales too. Sensitivity is an assumption until there are enough sales and tests to measure it.')}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Size</th><th class="num">Price Now</th><th class="num">Sales Change if 10% Cheaper</th><th>Sensitivity</th><th class="num">Price With Most Revenue</th></tr></thead><tbody>${sizes.map((s, j) => `<tr class="lk ${j === k ? 'rsel' : ''}" data-act="priceSel" data-k="${j}"><td class="nw"><b>$${s / 1000}K</b></td><td class="num">${money(PRICE[s])}</td><td class="num">+${Math.round(el[j] * 10)}%</td><td>${el[j] > 1.4 ? '<span class="b draft">High</span>' : el[j] > 0.9 ? '<span class="b plain">Medium</span>' : '<span class="b live">Low</span>'}</td><td class="num ${Math.abs(opt(j) / PRICE[s] - 1) > 0.08 ? 'warnt' : ''}">${money(Math.round(opt(j)))}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Revenue at Each Price, $${sizes[k] / 1000}K</h3><span class="lab">Click a size above</span></div><div class="cb">${vbars(pts.map((x) => [money(x[0]), x[1]]), (v) => (v / pts[6][1] * 100).toFixed(0) + '% of today', { h: 200 })}<p class="hint" style="margin:10px 0 0">Today ${money(p0)}. Most revenue near ${money(best[0])}. Test before changing: a lower price also brings more traders and more payouts.</p></div></div>`; }
  function vPages() { const [a, b] = RG(); const g = {}; (AN.pages || []).forEach((x) => { if (inR(x.d, a, b)) g[x.path] = (g[x.path] || 0) + x.n; }); const NM = { '/': 'Home', '/checkout': 'Checkout', '/checkout/payment': 'Payment', '/signup': 'Sign Up', '/login': 'Log In', '/terms': 'Terms', '/privacy': 'Privacy', '/refund-policy': 'Refund Policy', '/rules': 'Rules', '/faq': 'Help Center', '/status': 'Status' };
    const P = Object.entries(g).sort((x, y) => y[1] - x[1]); const tot = P.reduce((x, y) => x + y[1], 0); const T = cur();
    return `${ph('Website Pages', 'Which public pages people open. Counted on every page load, bots left out.')}${filterBar()}
      <div class="card m0"><div class="tsc"><table class="t"><thead><tr><th>Page</th><th class="num">Page Views</th><th>Share</th></tr></thead><tbody>${P.length ? P.map(([pth, v]) => `<tr><td class="nw"><b>${NM[pth] || pth}</b><div class="hint mono">${esc(pth)}</div></td><td class="num">${num(v)}</td><td style="min-width:200px"><div class="mtw"><div class="mt"><i style="width:${v / tot * 100}%;background:var(--sky)"></i></div><span>${pct(v / tot * 100, 0)}</span></div></td></tr>`).join('') : '<tr><td colspan="3" class="empty">No page views in this period.</td></tr>'}</tbody></table></div></div>
      ${card('Visits to Orders', rangeLabel(), `<div class="cb"><div class="kv"><div><span>Visitors</span><b>${num(T.vis)}</b></div><div><span>Started Checkout</span><b>${num(T.checkout)}</b></div><div><span>Evaluations Sold</span><b>${num(T.orders)}</b></div><div><span>Visitor to Buyer</span><b>${T.vis ? pct(M.conv[2](T), 2) : '—'}</b></div></div><p class="hint" style="margin:12px 0 0">Bounce and load times need PostHog page tracking.</p></div>`)}`; }
  // ---------- live (PostHog) ----------
  // Who is on the site right now and what they are doing, read back from PostHog by the server (GET /analytics/live).
  // Refreshes every 20 seconds while this view is open; the server caches and shares the answer.
  let LIVE = null, LIVE_ERR = '', LIVE_BUSY = false;
  const PGN = { '/': 'Home', '/checkout': 'Checkout', '/checkout/payment': 'Payment', '/checkout/confirmed': 'Order Confirmed', '/signup': 'Sign Up', '/login': 'Log In', '/terms': 'Terms', '/privacy': 'Privacy', '/refund-policy': 'Refund Policy', '/rules': 'Rules', '/faq': 'Help Center', '/status': 'Status', '/leaderboard': 'Leaderboard', '/app': 'Dashboard' };
  const pgName = (p) => { p = String(p || '/'); if (PGN[p]) return PGN[p]; const m = /^\/app\/?([a-z-]+)/.exec(p); if (m) return 'Dashboard · ' + m[1].replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()); return p; };
  const secAgo = (t) => { const s2 = Math.max(0, Math.round((Date.now() - new Date(t)) / 1000)); return s2 < 60 ? s2 + 's ago' : Math.round(s2 / 60) + 'm ago'; };
  const dur = (a, b) => { const s2 = Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000)); return s2 < 60 ? s2 + 's' : Math.floor(s2 / 60) + 'm ' + String(s2 % 60).padStart(2, '0') + 's'; };
  const flag = (cc) => (cc && cc.length === 2 ? String.fromCodePoint(...cc.toUpperCase().split('').map((c) => 127397 + c.charCodeAt(0))) : '');
  const evText = (e) => e.ev === '$pageview' ? `Opened <b>${esc(pgName(e.path))}</b>` : e.ev === '$autocapture' ? `${e.kind === 'submit' ? 'Submitted a form' : 'Clicked'}${e.text ? ` <b>“${esc(e.text)}”</b>` : ''} on ${esc(pgName(e.path))}` : e.ev === '$rageclick' ? `Rage-clicked on ${esc(pgName(e.path))}` : `<b>${esc(String(e.ev).replace(/^\$/, '').replace(/[_:]/g, ' '))}</b>${e.path ? ' on ' + esc(pgName(e.path)) : ''}`;
  function liveLoad() { if (LIVE_BUSY) return; LIVE_BUSY = true;
    F.api('/analytics/live').then((r) => { LIVE = r; LIVE_ERR = ''; }).catch((e) => { LIVE_ERR = e.message || 'Could not reach PostHog'; }).finally(() => { LIVE_BUSY = false; if (S.view === 'live' && root.isConnected) render(); }); }
  setInterval(() => { if (S.view === 'live' && root.isConnected && !document.hidden) liveLoad(); }, 20000);
  function vLive() {
    if (!LIVE && !LIVE_ERR) { liveLoad(); return `${ph('Live', 'Who is on the site right now.')}<div class="card m0"><div class="cb"><p class="hint">Asking PostHog…</p></div></div>`; }
    if (LIVE && LIVE.ready === false) return `${ph('Live', 'Who is on the site right now and what they are doing.')}<div class="card m0"><div class="cb"><p style="margin:0 0 10px">Live visitors come from PostHog. Tracking is ${F.on('posthog') ? 'on' : 'off'}; to read it back here, add two things to PostHog in ${XL('Settings', 'int', 'Settings › Integrations')}:</p><p class="hint" style="margin:0 0 6px"><b>Project ID</b>: the number in PostHog › Settings › Project.</p><p class="hint" style="margin:0">A <b>personal API key</b> with the Query Read permission: PostHog › your profile › Personal API keys.</p></div></div>`;
    // PostHog did not answer and there is nothing to show yet: say so, instead of zero tiles marked "updated just now"
    if (LIVE_ERR && !(LIVE && LIVE.live)) return `${ph('Live', 'Who is on the site right now and what they are doing, from PostHog.')}<div class="card m0"><div class="cb" role="alert"><p style="margin:0 0 6px;color:var(--wa);font-weight:600">${esc(LIVE_ERR)}</p><p class="hint" style="margin:0">The numbers are unavailable until PostHog answers. This page asks again every 20 seconds. ${XL('Settings', 'int', 'PostHog in Settings')}</p></div></div>`;
    const L2 = (LIVE && LIVE.live) || { visitors: [], minutes: [], feed: [], online: 0 }, D2 = (LIVE && LIVE.today) || {};
    const V = L2.visitors || [];
    const mins = (() => { const m = {}; (L2.minutes || []).forEach((x) => { m[new Date(x.m).getTime()] = x.n; }); const end = Math.floor(Date.now() / 60000) * 60000; return Array.from({ length: 30 }, (_, i) => { const t = end - (29 - i) * 60000; return [new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }), m[t] || 0]; }); })();
    const mx = Math.max(1, ...mins.map((x) => x[1]));
    const bars = `<div style="display:flex;align-items:flex-end;gap:3px;height:120px;padding-top:6px">${mins.map(([l, n]) => `<div title="${l}: ${n} visitor${n === 1 ? '' : 's'}" style="flex:1;height:${Math.max(2, n / mx * 100)}%;background:${n ? 'var(--sky)' : 'var(--ln)'};border-radius:3px 3px 0 0"></div>`).join('')}</div><div class="rowl hint" style="margin-top:6px"><span>30 minutes ago</span><span>Now</span></div>`;
    const byC = {}; V.forEach((v) => { if (v.country) byC[v.country] = (byC[v.country] || 0) + 1; });
    const pts = Object.entries(byC).map(([n, v]) => ({ n, v, lab: v + ' online' }));
    const who = (v) => v.email ? `<b>${esc(v.email)}</b>` : `<b>Visitor</b> <span class="hint mono">${esc(v.id.slice(0, 6))}</span>`;
    const rows = V.map((v) => `<tr><td class="nw">${who(v)}<div class="hint">${esc(v.device || '')}${v.browser ? ' · ' + esc(v.browser) : ''}</div></td><td><b>${esc(pgName(v.path))}</b><div class="hint mono">${esc(v.path)}</div></td><td class="nw">${esc(v.source)}</td><td class="nw">${flag(v.cc)} ${esc(v.city ? v.city + ', ' : '')}${esc(v.country || '—')}</td><td class="num">${num(v.views)}</td><td class="num nw">${dur(v.first, v.last)}</td><td class="num nw hint">${secAgo(v.last)}</td></tr>`).join('');
    const feed = (L2.feed || []).map((e) => `<div style="display:flex;gap:10px;align-items:baseline;padding:8px 0;border-bottom:1px solid var(--ln2)"><span class="hint nw" style="min-width:52px">${secAgo(e.at)}</span><span style="flex:1">${evText(e)}</span><span class="nw">${flag(e.cc)}</span></div>`).join('');
    const list = (arr, f) => (arr && arr.length ? hbars(arr.map(f), num) : '<p class="hint" style="margin:0">Nothing yet today.</p>');
    return `${ph('Live', `Who is on the site right now and what they are doing. From PostHog, updated ${L2.at ? secAgo(L2.at) : 'just now'}; refreshes every 20 seconds.`)}
      ${LIVE_ERR ? `<div class="card m0" style="margin-bottom:14px"><div class="cb"><p style="margin:0;color:var(--wa)">${esc(LIVE_ERR)}</p></div></div>` : ''}
      ${tiles([[`<i style="width:8px;height:8px;border-radius:50%;background:${L2.online ? '#5FD39B' : 'var(--fa)'};display:inline-block;margin-right:7px;vertical-align:1px"></i>Online Now`, num(L2.online || 0), 'Active in the last 5 minutes'], ['Visitors Today', num(D2.visitors || 0), 'Since midnight ET'], ['Page Views Today', num(D2.pageviews || 0), ''], ['Visits Today', num(D2.sessions || 0), 'Separate sessions']])}
      <div class="two wl" style="margin:14px 0">${card('Visitors per Minute', 'Last 30 minutes', `<div class="cb">${bars}</div>`)}${card('Where They Are', 'Online now', `<div class="cb">${pts.length ? VZ.map(pts, { label: 'Visitors online now by country' }) : '<p class="hint" style="margin:0">Nobody online right now.</p>'}</div>`)}</div>
      ${card('On the Site Now', `${num(V.length)} ${V.length === 1 ? 'person' : 'people'}`, `<div class="tsc"><table class="t"><thead><tr><th>Who</th><th>Page Now</th><th>Came From</th><th>Where</th><th class="num">Pages</th><th class="num">Time on Site</th><th class="num">Last Seen</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="empty">Nobody on the site in the last 5 minutes.</td></tr>'}</tbody></table></div>`)}
      <div class="two" style="margin-top:14px">${card('What They Are Doing', 'Last 30 minutes', `<div class="cb" style="max-height:420px;overflow:auto">${feed || '<p class="hint" style="margin:0">No activity in the last 30 minutes.</p>'}</div>`)}${card('Top Pages Today', 'Page views', `<div class="cb">${list(D2.pages, (x) => [esc(pgName(x.path)), x.views, num(x.visitors) + ' people'])}</div>`)}</div>
      <div class="three" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin-top:14px">${card('Traffic Sources Today', 'Visitors', `<div class="cb">${list(D2.sources, (x) => [esc(x.name), x.n])}</div>`)}${card('Countries Today', 'Visitors', `<div class="cb">${list(D2.countries, (x) => [esc(x.name), x.n])}</div>`)}${card('Devices Today', 'Visitors', `<div class="cb">${list(D2.devices, (x) => [esc(x.name), x.n])}</div>`)}</div>`; }
  // ---------- SEO: Google Search Console + page titles and descriptions ----------
  let SEO_P = null, SEO_S = null, SEO_ERR = '', SEO_BUSY = false;
  const seoLoad = (force) => { if (SEO_BUSY) return; SEO_BUSY = true; S.seoDays = S.seoDays || 28;
    Promise.all([F.api('/seo/pages').then((r) => { SEO_P = r.pages; }), F.api('/seo/search?days=' + S.seoDays).then((r) => { SEO_S = r; SEO_ERR = r && r.failed ? (r.msg || 'Search Console did not answer.') : ''; }).catch((e) => { SEO_S = { ready: true, failed: true }; SEO_ERR = e.message; })])
      .catch((e) => { SEO_ERR = e.message; }).finally(() => { SEO_BUSY = false; if (S.view === 'seo' && root.isConnected) render(); }); };
  const chg = (a, b, inv) => { if (b == null || !isFinite(b) || !b || a == null) return ''; const d = (a - b) / b * 100; if (!isFinite(d) || Math.abs(d) < 0.5) return '<span class="hint">no change</span>'; const good = inv ? d < 0 : d > 0; return `<span style="color:${good ? 'var(--ok, #5FD39B)' : 'var(--wa)'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(0)}%</span> <span class="hint">vs previous</span>`; };
  const posFmt = (p) => (p == null ? '—' : p.toFixed(1));
  const seoLen = (n, max) => `<span class="hint" style="${n > max ? 'color:var(--wa)' : ''}">${n} / ${max}</span>`;
  function seoPageCard(pg) {
    const t = pg.title || pg.defTitle, d = pg.desc || pg.defDesc, ed = S.seoEdit === pg.path;
    const host = (location.hostname.replace(/^(admin|app|checkout|www)\./, '') || 'fundedsky.com');
    const crumb = host + (pg.path === '/' ? '' : ' › ' + pg.path.slice(1));
    const preview = `<div style="max-width:600px;font-family:Arial,sans-serif"><div style="font-size:12px;color:var(--mu)">${esc(crumb)}</div><div style="font-size:19px;line-height:1.3;color:#8AB4F8;margin:2px 0 3px">${esc(t.length > 60 ? t.slice(0, 59) + '…' : t)}</div><div style="font-size:13.5px;line-height:1.5;color:var(--tx)">${esc(d.length > 160 ? d.slice(0, 157) + '…' : d)}</div></div>`;
    const head = `<div class="ch"><h3>${esc(pg.name)}</h3><span class="lab mono">${esc(pg.path)}</span><div class="r" style="display:flex;gap:8px;align-items:center">${pg.index ? '' : '<span class="b err plain">Hidden from Google</span>'}${pg.title || pg.desc ? '<span class="b plain">Edited</span>' : ''}${ed ? '' : `<button class="pill sm" data-act="seoEdit" data-k="${esc(pg.path)}">Edit</button>`}</div></div>`;
    if (!ed) return `<div class="card m0" style="margin-bottom:12px">${head}<div class="cb">${preview}<div style="margin-top:8px;display:flex;gap:16px">${seoLen(t.length, 60)}<span class="hint">title</span>${seoLen(d.length, 160)}<span class="hint">description</span></div></div></div>`;
    return `<div class="card m0" style="margin-bottom:12px">${head}<div class="cb">
      <div class="fl"><label>Title <span data-cnt="t">${seoLen(t.length, 60)}</span></label><input data-seo="t" value="${esc(pg.title)}" placeholder="${esc(pg.defTitle)}" maxlength="120"></div>
      <div class="fl" style="margin-top:10px"><label>Description <span data-cnt="d">${seoLen(d.length, 160)}</span></label><textarea data-seo="d" rows="3" maxlength="320" placeholder="${esc(pg.defDesc)}" style="width:100%">${esc(pg.desc)}</textarea></div>
      <label class="il" style="margin-top:10px;gap:8px;display:flex;align-items:center"><input type="checkbox" data-seo="i" ${pg.index ? 'checked' : ''}> Show this page in Google</label>
      <p class="hint" style="margin:8px 0 12px">Leave a box empty to use the default shown in grey. Google shows about 60 characters of a title and 160 of a description.</p>
      <div style="display:flex;gap:8px"><button class="pill pri" data-act="seoSave" data-k="${esc(pg.path)}">Save</button><button class="pill" data-act="seoCancel">Cancel</button>${pg.title || pg.desc || !pg.index ? `<button class="pill" data-act="seoReset" data-k="${esc(pg.path)}">Use Defaults</button>` : ''}</div></div></div>`;
  }
  function vSeo() {
    if (!SEO_P && !SEO_BUSY) seoLoad();
    if (!SEO_P) return `${ph('SEO', 'How FundedSky shows up on Google.')}<div class="card m0"><div class="cb"><p class="hint">Loading…</p></div></div>`;
    const R = SEO_S || {};
    let search;
    if (R.ready === false) search = card('Google Search Console', 'Not connected', `<div class="cb"><p style="margin:0 0 8px">Connect Google Search Console to see what people search on Google to find you, how often you show up, how many click, and where you rank.</p><p class="hint" style="margin:0">Add it with the Google Search Console badge at the top of this board, or in ${XL('Settings', 'int', 'Settings › Integrations')}.</p></div>`);
    else if (R.failed) search = card('Google Search Console', '', `<div class="cb"><p style="margin:0;color:var(--wa)">${esc(SEO_ERR)}</p></div>`);
    else {
      const T = R.total || {}, P = R.prev || {}; const mx = Math.max(1, ...(R.byDay || []).map((x) => x.clicks));
      const bars = `<div style="display:flex;align-items:flex-end;gap:2px;height:120px">${(R.byDay || []).map((x) => `<div title="${x.d}: ${x.clicks} clicks, ${x.impressions} impressions" style="flex:1;height:${Math.max(2, x.clicks / mx * 100)}%;background:var(--sky);border-radius:2px 2px 0 0"></div>`).join('')}</div><div class="rowl hint" style="margin-top:6px"><span>${esc(R.from || '')}</span><span>${esc(R.to || '')}</span></div>`;
      const tbl = (rows, first, fmt) => `<div class="tsc"><table class="t"><thead><tr><th>${first}</th><th class="num">Clicks</th><th class="num">Impressions</th><th class="num">Click Rate</th><th class="num">Position</th></tr></thead><tbody>${rows && rows.length ? rows.map((r) => `<tr><td>${fmt(r.key)}</td><td class="num">${num(r.clicks)}</td><td class="num">${num(r.impressions)}</td><td class="num">${pct(r.ctr * 100)}</td><td class="num">${posFmt(r.position)}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">No data yet. Google needs a few days after a site is added.</td></tr>'}</tbody></table></div>`;
      const sm = (R.sitemaps || []).map((m) => `<div class="rowl" style="padding:6px 0"><span class="mono" style="font-size:12px">${esc(m.path)}</span><span>${m.errors ? `<span class="b err plain">${m.errors} errors</span>` : m.pending ? '<span class="b plain">Pending</span>' : '<span class="b live">Read by Google</span>'} <span class="hint">${m.urls ? esc(m.urls) + ' pages · ' : ''}${m.downloaded ? 'last read ' + esc(String(m.downloaded).slice(0, 10)) : ''}</span></span></div>`).join('');
      search = `<div class="fbar"><div class="seg">${[[7, '7 Days'], [28, '28 Days'], [90, '3 Months']].map(([k, l]) => `<button class="${(S.seoDays || 28) === k ? 'on' : ''}" data-act="seoDays" data-k="${k}">${l}</button>`).join('')}</div><span class="hint">Google Search Console · ${esc(R.property || '')} · data is 1 to 2 days behind</span></div>
        ${tiles([['Clicks From Google', num(T.clicks || 0), chg(T.clicks, P.clicks)], ['Times Shown on Google', num(T.impressions || 0), chg(T.impressions, P.impressions)], ['Click Rate', pct((T.ctr || 0) * 100), chg(T.ctr, P.ctr)], ['Average Position', posFmt(T.position), chg(T.position, P.position, true)]])}
        <div class="two wl" style="margin:14px 0">${card('Clicks per Day', `Last ${R.days} days`, `<div class="cb">${bars}</div>`)}${card('Sitemap', '', `<div class="cb">${sm || '<p class="hint" style="margin:0 0 10px">Google has not been sent the sitemap yet.</p>'}<button class="pill sm" data-act="seoSitemap" style="margin-top:8px">Send Sitemap to Google</button></div>`)}</div>
        ${card('What People Search', 'Top searches that showed FundedSky', tbl(R.queries, 'Search', (k) => `<b>${esc(k)}</b>`))}
        <div class="two" style="margin-top:14px">${card('Top Pages on Google', '', tbl(R.pages, 'Page', (k) => `<span class="mono" style="font-size:12px">${esc(String(k).replace(/^https?:\/\/[^/]+/, '') || '/')}</span>`))}${card('Countries and Devices', 'Clicks', `<div class="cb">${hbars((R.countries || []).map((r) => [esc(String(r.key).toUpperCase()), r.clicks]), num)}<div style="height:10px"></div>${hbars((R.devices || []).map((r) => [esc(String(r.key).replace(/^./, (c) => c.toUpperCase())), r.clicks]), num)}</div>`)}</div>`;
    }
    return `${ph('SEO', 'How FundedSky shows up on Google: searches, clicks and rankings, and the title and description of every public page.')}
      ${search}
      <h2 style="margin:26px 0 4px;font-size:17px">Page Titles and Descriptions</h2><p class="hint" style="margin:0 0 14px">What Google shows for each page, and the text used when a link is shared. Changes go live within a minute.</p>
      ${SEO_P.map(seoPageCard).join('')}`;
  }
  root.addEventListener('input', (ev) => { const el = ev.target; if (!el.dataset || !el.dataset.seo || el.dataset.seo === 'i') return; const pg = (SEO_P || []).find((x) => x.path === S.seoEdit); if (!pg) return;
    const v = el.value.trim() || (el.dataset.seo === 't' ? pg.defTitle : pg.defDesc); const c = root.querySelector(`[data-cnt="${el.dataset.seo}"]`); if (c) c.innerHTML = seoLen(v.length, el.dataset.seo === 't' ? 60 : 160); });
  // ---------- extension plumbing ----------
  const X = {
    views: { seo: vSeo, live: vLive, alerts: vAlerts, mydash: vMyDash, forecast: vForecast, cash: vCash, liab: vLiab, unit: vUnit, segments: vSegments, churn: vChurn, attrib: vAttrib, promos: vPromos, styles: vStyles, market: vMarket, exps: vExps, pricing: vPricing, pages: vPages },
    click(a, el) { const id = el.dataset.id, k = el.dataset.k;
      switch (a) {
        case 'seoEdit': S.seoEdit = k; return 1;
        case 'seoCancel': S.seoEdit = null; return 1;
        case 'seoDays': S.seoDays = +k; SEO_S = null; seoLoad(); return 1;
        case 'seoSave': case 'seoReset': { const q = (x) => root.querySelector(`[data-seo="${x}"]`); const body = a === 'seoReset' ? { path: k, title: '', desc: '', index: true } : { path: k, title: q('t').value, desc: q('d').value, index: q('i').checked };
          F.api('/seo/pages', body, 'PUT').then((r) => { SEO_P = r.pages; S.seoEdit = null; toast(a === 'seoReset' ? 'Back to the defaults' : 'Saved. Live within a minute'); render(); }).catch((x) => toast(x.message)); return 0; }
        case 'seoSitemap': F.api('/seo/sitemap', {}).then((r) => { toast('Sent ' + r.url + ' to Google'); SEO_S = null; seoLoad(); }).catch((x) => toast(x.message)); return 0;
        case 'alLook': { const x = ALERTS.find((y) => y.id === id); x.st = 'looking'; x.who = ME; F.put('analytics.alerts', Object.assign({}, ALST, { [id]: { st: 'looking', who: ME } })).catch(() => {}); return 1; }
        case 'alDone': { const x = ALERTS.find((y) => y.id === id); x.st = 'resolved'; x.who = ME; F.put('analytics.alerts', Object.assign({}, ALST, { [id]: { st: 'resolved', who: ME } })).catch(() => {}); toast('Resolved'); return 1; }
        case 'alSens': SUM.sens = k; F.put('analytics.summary', SUM).catch(() => {}); toast(k === 'low' ? 'Only big changes will alert.' : k === 'high' ? 'Smaller changes will alert too.' : 'Normal sensitivity'); return 1;
        case 'sumT': SUM.on = !SUM.on; F.put('analytics.summary', SUM).catch(() => {}); return 1;
        case 'sumC': SUM[k] = !SUM[k]; F.put('analytics.summary', SUM).catch(() => {}); return 1;
        case 'sumTest': { const T = agg(N - 2, N - 2); F.api('/analytics/send', { to: SUM.to, subject: 'Daily summary: ' + fmtD(dateOf(N - 2), 1), body: [['Revenue', kmoney(T.revenue)], ['Evaluations Sold', num(T.orders)], ['New Sign-Ups', num(T.signups)], ['Refunds', kmoney(T.refundAmt)], ['Payouts', kmoney(T.payAmt)]].map((x) => x.join(': ')).join('\n') + (ALERTS.filter((x) => x.st !== 'resolved').length ? '\n\nAlerts:\n' + ALERTS.filter((x) => x.st !== 'resolved').map((x) => '- ' + x.t).join('\n') : ''), slack: SUM.slack }).then((x) => toast('Test summary sent to ' + x.to + (SUM.slack ? ' and Slack' : ''))).catch((x) => toast(x.message)); return 0; }
        case 'dashEdit': S.dashEdit = !S.dashEdit; return 1;
        case 'dashAdd': S.dash.push(k); saveDash(); return 1;
        case 'dashRm': S.dash.splice(+k, 1); saveDash(); return 1;
        case 'dashMv': { const i = +k, j = i + +el.dataset.d; [S.dash[i], S.dash[j]] = [S.dash[j], S.dash[i]]; saveDash(); return 1; }
        case 'noteNew': S.drawer = { note: 1 }; return 1;
        case 'noteSave': { const t = (root.querySelector('#nt-t') || {}).value || ''; if (!t.trim()) { toast('Write the note first.'); return 0; } const di = +root.querySelector('#nt-d').value; const dt0 = dateOf(di); const rec = { i: di, d: `${dt0.getFullYear()}-${String(dt0.getMonth() + 1).padStart(2, '0')}-${String(dt0.getDate()).padStart(2, '0')}`, t: t.trim(), by: ME }; F.drawerSave(F.put('analytics.notes', UNOTES.concat([rec])), () => { UNOTES.push(rec); S.drawer = null; toast('Note added to every chart'); }, '#nt-t'); return 0; }
        case 'noteDel': UNOTES.splice(+k, 1); F.put('analytics.notes', UNOTES).catch(() => {}); return 1;
        case 'segSend': case 'segExp': { const sg = SEGS.find((x) => x.id === id); csvDl(sg.n, peopleCsv(sg.ids || [])); toast(`${sg.n}: ${num(sg.size)} people downloaded as CSV`); return 0; }
        case 'segNew': S.view = 'builder'; toast('Build a report, then save it to watch any group over time.'); return 1;
        case 'winback': { const L = (window.__churnHi || []); csvDl('high-risk-customers', peopleCsv(L)); toast(`${L.length} high-risk customers downloaded as CSV`); return 0; }
        case 'expStop': { const e = EXPS.find((x) => x.id === id); const c = chance(e); e.st = 'done'; e.win = c >= 50 ? 'b' : 'a'; toast(`${e.n}: version ${e.win.toUpperCase()} now shows to everyone.`); return 1; }
        case 'priceSel': S.price = +k; return 1;
        default: return 0;
      } },
    change(el) { const x = el.dataset.x; if (!x) return 0; const [g, k] = x.split('.');
      if (g === 'fc') { S.fc[k] = +el.value; F.put('analytics.forecast', S.fc).catch(() => {}); } else if (g === 'promo') S.promo[k] = k === 'size' ? el.value : +el.value; else if (g === 'sum') { SUM[k] = el.value; F.put('analytics.summary', SUM).catch(() => {}); return 0; }
      return 1; }
  };
  const _drawer0 = drawer;
  drawer = function () { if (S.drawer && S.drawer.note) { const bs = Array.from({ length: 60 }, (_, k) => N - 1 - k);
    return `<div class="drw-bg" data-act="closeDrw"></div><div class="drw" role="dialog" aria-label="Add a Chart Note"><div class="drw-h"><h3>Add a Chart Note</h3><button class="ic" data-act="closeDrw" style="margin-left:auto" aria-label="Close">✕</button></div><div class="drw-b fg">
      <div class="fl"><label for="nt-d">Date</label><select id="nt-d">${bs.map((i) => `<option value="${i}">${fmtD(D[i].dt, 1)}</option>`).join('')}</select></div><div class="fl"><label for="nt-t">Note</label><input id="nt-t" placeholder="For example: Price change, ad account paused"></div><p class="hint" style="margin:0">Shows on every chart for your whole team, so everyone knows why a line moved.</p>
      ${UNOTES.length ? `<h4 class="sh">Your Team's Notes</h4>${UNOTES.map((u, k) => `<div class="srow"><span>${fmtD(D[u.i].dt)} · ${esc(u.t)} <span class="hint">${esc(u.by)}</span></span><button class="lnk" data-act="noteDel" data-k="${k}">Remove</button></div>`).join('')}` : ''}</div>
      <div class="drw-f"><button class="pill" data-act="closeDrw">Cancel</button><button class="pill pri" data-act="noteSave">Add Note</button></div></div>`; } return _drawer0(); };

  // ---------- Traffic (cookieless web analytics): Realtime, Overview, Acquisition, Pages, Audience, Technology ----------
  // Data comes from /api/admin/wa/*. State lives in TR and in the address: #traffic-overview?from=..&to=..&compare=prev&interval=day&f_channel=organic
  const TR_TABS = [['traffic-realtime', 'Realtime'], ['traffic-overview', 'Traffic Overview'], ['traffic-acquisition', 'Acquisition'], ['traffic-pages', 'Pages'], ['traffic-audience', 'Audience'], ['traffic-tech', 'Technology']];
  AREAS.splice(2, 0, { id: 'traffic', n: 'Traffic', tabs: TR_TABS });
  const isTr = (v) => /^traffic-/.test(String(v));
  const TR_DIMS = [['channel', 'Channel'], ['source', 'Source'], ['medium', 'Medium'], ['campaign', 'Campaign'], ['path', 'Page'], ['entry', 'Entry Page'], ['country', 'Country'], ['city', 'City'], ['device', 'Device'], ['browser', 'Browser'], ['os', 'OS'], ['lang', 'Language'], ['host', 'Site']];
  const TR_DIML = Object.fromEntries(TR_DIMS);
  const TR_TABBY = { 'traffic-acquisition': ['channel', 'source', 'medium', 'campaign', 'referrer', 'term'], 'traffic-pages': ['page', 'entry', 'exit', 'notfound'], 'traffic-audience': ['country', 'region', 'city', 'lang', 'newret'], 'traffic-tech': ['device', 'browser', 'os', 'screen'] };
  const TR_BYL = { channel: 'Channel', source: 'Source', medium: 'Medium', campaign: 'Campaign', referrer: 'Referrer', term: 'Search Term', page: 'Top Pages', entry: 'Entry Pages', exit: 'Exit Pages', notfound: '404 Pages', country: 'Country', region: 'Region', city: 'City', lang: 'Language', newret: 'New vs Returning', device: 'Device', browser: 'Browser', os: 'Operating System', screen: 'Screen Size' };
  const TR_INTV = [['hour', 'Hour'], ['day', 'Day'], ['week', 'Week'], ['month', 'Month']];
  const trToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const trAdd = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const TR = { from: trAdd(trToday(), -29), to: trToday(), cmp: true, interval: 'day', f: {}, by: {}, sort: {}, path: '', metric: 'visitors', cache: {}, busy: {}, csv: {}, at: 0 };
  const trPresets = () => { const t = trToday(); return [['today', 'Today', t, t], ['yday', 'Yesterday', trAdd(t, -1), trAdd(t, -1)], ['7', '7 Days', trAdd(t, -6), t], ['30', '30 Days', trAdd(t, -29), t], ['90', '90 Days', trAdd(t, -89), t], ['365', '12 Months', trAdd(t, -364), t]]; };
  const trBy = () => (TR_TABBY[S.view] ? (TR.by[S.view] && TR_TABBY[S.view].includes(TR.by[S.view]) ? TR.by[S.view] : TR_TABBY[S.view][0]) : '');
  const trNz = (f) => (v) => (v == null || (typeof v === 'number' && !isFinite(v)) ? '—' : f(v));
  const trPct = trNz((v) => pct(v));
  const trDur = trNz((s) => { s = Math.round(s); return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'; });
  const trNum = trNz(num);
  const trDec = trNz((v) => v.toFixed(2));
  const trCountry = (c) => { c = String(c == null ? '' : c); return c.length === 2 ? regionName(c) : c || 'Unknown'; };
  const trKeyL = (k) => (k === '' || k == null ? '(Not Set)' : String(k));
  const trLab = (t, iv) => { const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d))?/.exec(String(t)); if (!m) return String(t); const mo = MON[+m[2] - 1], d = +m[3];
    if (iv === 'hour') { const h = +(m[4] || 0); return `${mo} ${d}, ${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`; }
    if (iv === 'month') return `${mo} ${m[1]}`;
    if (iv === 'week') return `Week of ${mo} ${d}`;
    return `${mo} ${d}`; };
  const trRangeL = () => { const p = trPresets().find((x) => x[2] === TR.from && x[3] === TR.to); const f = (s) => trLab(s, 'day') + ', ' + s.slice(0, 4); return p ? p[1] : TR.from === TR.to ? f(TR.from) : f(TR.from) + ' to ' + f(TR.to); };

  // query string: range (unless norange), the extra params and the section's filters
  function trQS(extra, o) {
    const p = [];
    if (!(o && o.norange)) p.push('from=' + TR.from, 'to=' + TR.to);
    Object.entries(extra || {}).forEach(([k, v]) => { if (v != null && v !== '') p.push(k + '=' + encodeURIComponent(v)); });
    Object.entries(TR.f).forEach(([k, v]) => p.push('f_' + k + '=' + encodeURIComponent(v)));
    return p.join('&');
  }
  function trFetch(key, ep, q) {
    if (TR.busy[key]) return;
    TR.busy[key] = 1;
    F.api('/wa/' + ep + '?' + q).then((d) => { TR.cache[key] = { d, at: Date.now() }; })
      .catch((e) => { const old = TR.cache[key]; TR.cache[key] = old && old.d ? Object.assign({}, old, { stale: e.message || 'Could not refresh' }) : { err: e.message || 'Could not load this report.' }; })
      .finally(() => { delete TR.busy[key]; const c = TR.cache[key]; if (c && c.err && /busy|try again/i.test(c.err)) setTimeout(() => { if (TR.cache[key] && TR.cache[key].err) { delete TR.cache[key]; if (root.isConnected && isTr(S.view)) render(); } }, 5000); if (root.isConnected && isTr(S.view)) render(); });
  }
  function trGet(ep, extra, o) {
    const q = trQS(extra, o), key = ep + '?' + q;
    const c = TR.cache[key];
    if (c) return c;
    if (Object.keys(TR.cache).length > 80) TR.cache = {};
    trFetch(key, ep, q);
    return null;
  }
  const trHash = () => {
    const p = [];
    if (S.view !== 'traffic-realtime') p.push('from=' + TR.from, 'to=' + TR.to);
    if (S.view === 'traffic-overview') p.push('compare=' + (TR.cmp ? 'prev' : 'none'), 'interval=' + TR.interval);
    if (TR_TABBY[S.view]) p.push('by=' + trBy());
    if (S.view === 'traffic-pages' && TR.path) p.push('path=' + encodeURIComponent(TR.path));
    Object.entries(TR.f).forEach(([k, v]) => p.push('f_' + k + '=' + encodeURIComponent(v)));
    return S.view + (p.length ? '?' + p.join('&') : '');
  };
  function trFromHash() {
    const raw = (location.hash || '').slice(1), qi = raw.indexOf('?');
    if (qi < 0) { if (S.view === 'traffic-pages') TR.path = ''; return; }
    const P = {};
    raw.slice(qi + 1).split('&').forEach((kv) => { const i = kv.indexOf('='); if (i < 1) return; try { P[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' ')); } catch (e) { P[kv.slice(0, i)] = kv.slice(i + 1); } });
    const ok = (s) => /^\d{4}-\d\d-\d\d$/.test(s || '');
    if (ok(P.from)) TR.from = P.from;
    if (ok(P.to)) TR.to = P.to;
    if (TR.from > TR.to) { const t = TR.from; TR.from = TR.to; TR.to = t; }
    if (S.view === 'traffic-overview') { TR.cmp = P.compare !== 'none'; if (TR_INTV.some((x) => x[0] === P.interval)) TR.interval = P.interval; }
    if (TR_TABBY[S.view] && TR_TABBY[S.view].includes(P.by)) TR.by[S.view] = P.by;
    if (S.view === 'traffic-pages') TR.path = P.path || '';
    TR.f = {};
    Object.keys(P).forEach((k) => { if (/^f_/.test(k) && TR_DIML[k.slice(2)] && P[k] !== '') TR.f[k.slice(2)] = P[k]; });
  }
  const trMark = (push) => { F.mark(trHash(), !!push); render(); };

  // ----- pieces -----
  const trKey = (dim, val, label) => {
    const l = esc(label == null ? trKeyL(val) : label);
    if (!dim || val == null || val === '') return `<span>${l}</span>`;
    const on = TR.f[dim] === String(val);
    return `<button class="trv${on ? ' on' : ''}" data-act="trf" data-d="${dim}" data-v="${esc(val)}" title="${on ? 'Remove the' : 'Filter by'} ${esc(TR_DIML[dim])}: ${esc(val)}" aria-pressed="${on}">${l}</button>`;
  };
  function trTable(id, cols, rows, o = {}) {
    const so = TR.sort[id];
    let rs = rows.slice();
    if (so) { const c = cols.find((x) => x.k === so.k); if (c) rs.sort((a, b) => { const x = c.v(a), y = c.v(b); const r = typeof x === 'string' || typeof y === 'string' ? String(x == null ? '' : x).localeCompare(String(y == null ? '' : y)) : (x == null ? -Infinity : x) - (y == null ? -Infinity : y); return so.dir === 'asc' ? r : -r; }); }
    const cv = (c, r) => { const v = c.v(r); return v == null ? '' : typeof v === 'number' ? Math.round(v * 100) / 100 : v; };
    const cc = cols.filter((c) => !c.nocsv);
    TR.csv[id] = { name: o.name || id, rows: [cc.map((c) => c.l), ...rs.map((r) => cc.map((c) => cv(c, r)))] };
    const bc = cols.find((c) => c.bar);
    const mx = bc ? Math.max(1, ...rs.map((r) => +bc.v(r) || 0)) : 1;
    const sum = bc ? (o.total && o.total[bc.k] != null ? o.total[bc.k] : rs.reduce((a, r) => a + (+bc.v(r) || 0), 0)) : 0;
    const th = cols.map((c) => { const on = so && so.k === c.k; return `<th class="${c.num ? 'num' : ''}" aria-sort="${on ? (so.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button class="trsb${on ? ' on' : ''}" data-act="trsort" data-id="${id}" data-k="${c.k}">${esc(c.l)}<i>${on ? (so.dir === 'asc' ? '▲' : '▼') : ''}</i></button></th>`; }).join('');
    const cell = (c, r) => { const v = c.v(r); const t = c.h ? c.h(r) : (c.f || ((x) => esc(x == null ? '' : x)))(v);
      if (c.bar) { const w = Math.max(0, Math.min(100, (+v || 0) / mx * 100)); const sh = sum ? (+v || 0) / sum * 100 : 0; return `<div class="trsh" title="${sh.toFixed(1)}% of the total"><span>${t}</span><div class="trbar"><i style="width:${w.toFixed(1)}%"></i></div></div>`; }
      return t; };
    const body = rs.map((r) => `<tr>${cols.map((c) => `<td class="${c.num ? 'num' : ''}${c.nw ? ' nw' : ''}">${cell(c, r)}</td>`).join('')}</tr>`).join('');
    const tot = o.total ? `<tr class="trtot">${cols.map((c, i) => { if (!i) return '<td>Total</td>'; let v = null; try { v = c.v(o.total); } catch (e) { v = null; } return `<td class="${c.num ? 'num' : ''}">${v == null ? '—' : (c.f ? c.f(v) : esc(v))}</td>`; }).join('')}</tr>` : '';
    return `<div class="tsc"><table class="t trt"><thead><tr>${th}</tr></thead><tbody>${body || `<tr><td colspan="${cols.length}" class="empty">${o.empty || trEmptyMsg()}</td></tr>`}${rs.length ? tot : ''}</tbody></table></div>`;
  }
  const trEmptyMsg = () => (Object.keys(TR.f).length ? 'Nothing matches these filters in this period. Remove a filter or widen the dates.' : 'No traffic recorded for this period yet. Visits show here a minute after they happen.');
  const trAttr = (a) => (a && a.text ? `<p class="hint trattr"><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.text)}</a> · <a href="${esc(a.licenceUrl)}" target="_blank" rel="noopener">${esc(a.licence)}</a></p>` : '');
  const trCsvBtn = (id) => `<button class="pill sm" data-act="trcsv" data-id="${id}">Export CSV</button>`;
  const trCard = (title, lab, body, csvId) => card(title, lab, body, csvId ? `<div class="r">${trCsvBtn(csvId)}</div>` : '');
  const trSeg = (items, cur, act, attr) => `<div class="seg" role="group">${items.map(([k, l]) => `<button class="${String(cur) === String(k) ? 'on' : ''}" data-act="${act}" data-k="${k}" aria-pressed="${String(cur) === String(k)}">${l}</button>`).join('')}</div>`;
  const trLoading = (title) => `<div class="card m0"><div class="cb"><p class="hint" style="margin:0" role="status">Loading ${title}…</p></div></div>`;
  const trError = (msg) => /busy|try again/i.test(msg) ? `<div class="card m0"><div class="cb" role="status"><p style="margin:0 0 8px;font-weight:600">Traffic reports are busy right now.</p><p class="hint" style="margin:0 0 10px">Trying again in a few seconds.</p><button class="pill sm" data-act="trrefresh">Try Now</button></div></div>` : `<div class="card m0"><div class="cb" role="alert"><p style="margin:0 0 8px;color:var(--wa);font-weight:600">${esc(msg)}</p><p class="hint" style="margin:0 0 10px">Web analytics could not be read just now.</p><button class="pill sm" data-act="trrefresh">Try Again</button></div></div>`;
  const trStale = (r) => (r && r.stale ? `<p class="hint" style="margin:0 0 10px;color:var(--wa)">Could not refresh just now (${esc(r.stale)}). Showing the last numbers we had.</p>` : '');
  const trNone = (d) => `<div class="card m0"><div class="cb trnone"><b>${Object.keys(TR.f).length ? 'No Traffic Matches These Filters' : 'No Traffic Recorded Yet'}</b><p class="hint" style="margin:6px 0 12px">${Object.keys(TR.f).length ? 'Nothing in this period matches the filters above.' : 'Visits to the website, checkout and dashboard show here a minute after they happen. Staff, bots and the back office are not counted.'}</p>${Object.keys(TR.f).length ? '<button class="pill sm" data-act="trclear">Clear Filters</button>' : ''}</div></div>`;

  // the filter bar: date range and compare, add filter, removable chips, export
  function trBar(o = {}) {
    const rt = S.view === 'traffic-realtime';
    const pr = trPresets().find((x) => x[2] === TR.from && x[3] === TR.to);
    const dates = rt ? '' : `<div class="seg" role="group" aria-label="Date range">${trPresets().map((p) => `<button class="${pr && pr[0] === p[0] ? 'on' : ''}" data-act="trrange" data-k="${p[0]}">${p[1]}</button>`).join('')}</div>
      <span class="trdt"><input type="date" data-trd="from" value="${TR.from}" max="${TR.to}" aria-label="From date"><span class="hint">to</span><input type="date" data-trd="to" value="${TR.to}" max="${trToday()}" aria-label="To date"></span>
      ${o.cmp ? `<label class="il cmpl"><button class="sw ${TR.cmp ? 'on' : ''}" role="switch" aria-checked="${TR.cmp}" aria-label="Compare to previous period" data-act="trcmp"></button>Compare to Previous Period</label>` : ''}`;
    const chips = Object.entries(TR.f).map(([k, v]) => `<span class="trchip"><b>${esc(TR_DIML[k])}</b>${esc(v)}<button data-act="trfx" data-d="${k}" aria-label="Remove ${esc(TR_DIML[k])} filter">✕</button></span>`).join('');
    return `<div class="fbar trbarw">${dates}<span class="fbr"><span class="hint">${rt ? 'Live · Eastern Time' : trRangeL() + ' · Eastern Time'}</span><button class="pill sm" data-act="trrefresh">Refresh</button>${rt ? '' : '<button class="pill sm" data-act="trexport">Export CSV</button>'}</span></div>
      <div class="trfl"><span class="trfa"><select id="trfd" aria-label="Filter by">${TR_DIMS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select><input id="trfv" placeholder="Value, for example organic" aria-label="Filter value" autocomplete="off"><button class="pill sm" data-act="tradd">Add Filter</button></span>${chips}${chips ? '<button class="lnk" data-act="trclear">Clear All</button>' : '<span class="hint">Click any value in a table to filter this whole section.</span>'}</div>`;
  }
  const trTop = (title, sub, o) => ph(title, sub) + trBar(o);
  const trSegBy = () => { const by = trBy(); return trSeg(TR_TABBY[S.view].map((k) => [k, TR_BYL[k]]), by, 'trby'); };

  // ----- Realtime -----
  function vTrRealtime() {
    const head = trTop('Realtime', 'Who is on the website right now. Refreshes every 15 seconds.');
    const r = trGet('realtime', {}, { norange: true });
    if (!r) return head + trLoading('realtime');
    if (r.err) return head + trError(r.err);
    const d = r.d || {};
    const now = (d.now || {}).visitors || 0;
    const pm = (d.perMinute || []).slice(-30);
    const pad = Array.from({ length: 30 - pm.length }, () => ({ v: 0, l: '' })).concat(pm.map((x) => ({ v: +x.visitors || 0, l: x.m })));
    const mx = Math.max(1, ...pad.map((x) => x.v));
    const lab = (x, i) => { const t = new Date(x.l); return isNaN(t) || typeof x.l === 'number' ? `${30 - i} min ago` : t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }); };
    const bars = `<div class="trmin">${pad.map((x, i) => `<div title="${esc(lab(x, i))}: ${x.v} visitor${x.v === 1 ? '' : 's'}" style="height:${Math.max(3, x.v / mx * 100)}%" class="${x.v ? 'on' : ''}"></div>`).join('')}</div><div class="rowl hint" style="margin-top:6px"><span>30 minutes ago</span><span>Now</span></div>`;
    const list = (arr, dim, nm, lbl) => (arr && arr.length ? `<div class="trlist">${arr.map((x) => { const v = x.visitors || 0, m = Math.max(1, ...arr.map((y) => y.visitors || 0)); return `<div class="trli"><div class="rowl">${trKey(dim, x[nm], lbl ? lbl(x[nm]) : undefined)}<b>${num(v)}</b></div><div class="split"><i style="width:${(v / m * 100).toFixed(1)}%"></i></div></div>`; }).join('')}</div>` : '<p class="hint" style="margin:0">Nothing right now.</p>');
    const feed = (d.feed || []).map((e) => `<div class="trfe"><span class="hint nw">${esc(secAgo(e.at))}</span><span class="trfp"><b>${esc(e.path || '/')}</b><span class="hint">${esc([e.source, e.device].filter(Boolean).join(' · '))}</span></span><span class="nw hint">${esc(trCountry(e.country))}</span></div>`).join('');
    const ago = r.at ? Math.max(0, Math.round((Date.now() - r.at) / 1000)) : 0;
    return head + trStale(r) + `<div class="trtiles2"><div class="tile trbig"><span><i class="trdot${now ? ' on' : ''}"></i>Visitors Right Now</span><b>${num(now)}</b><small>Active in the last few minutes · updated ${ago < 5 ? 'just now' : ago + 's ago'}</small></div>
      ${card('Visitors per Minute', 'Last 30 minutes', `<div class="cb">${bars}</div>`)}</div>
      <div class="three">${card('Top Pages', 'Visitors now', `<div class="cb">${list(d.pages, 'path', 'path')}</div>`)}${card('Top Sources', 'Visitors now', `<div class="cb">${list(d.sources, 'source', 'source', trKeyL)}</div>`)}${card('Top Countries', 'Visitors now', `<div class="cb">${list(d.countries, 'country', 'country', trCountry)}${trAttr(d.attribution)}</div>`)}</div>
      <div style="margin-top:14px">${card('Live Feed', 'Last 20 page views', `<div class="cb trfeed">${feed || '<p class="hint" style="margin:0">No page views in the last few minutes.</p>'}</div>`)}</div>`;
  }

  // ----- Traffic Overview -----
  const TR_M = { visitors: ['Visitors', trNum, false], sessions: ['Sessions', trNum, false], pageviews: ['Pageviews', trNum, false], viewsPerSession: ['Views per Session', trDec, false], bounceRate: ['Bounce Rate', trPct, true], avgDuration: ['Average Duration', trDur, false] };
  const trVps = (t) => (t && t.viewsPerSession != null ? t.viewsPerSession : t && t.sessions ? t.pageviews / t.sessions : null);
  const trMv = (s, m) => (m === 'viewsPerSession' ? (s.sessions ? s.pageviews / s.sessions : null) : s[m]);
  function vTrOverview() {
    const head = trTop('Traffic Overview', 'Visitors, sessions and pageviews across the website, checkout and dashboard. Counted without cookies.', { cmp: true });
    const r = trGet('overview', { compare: TR.cmp ? 'prev' : '', interval: TR.interval });
    if (!r) return head + trLoading('traffic');
    if (r.err) return head + trError(r.err);
    const d = r.d || {}, T = d.totals || {}, P = TR.cmp ? d.prev : null;
    if (!T.visitors && !T.pageviews && !(d.series || []).some((x) => x.visitors || x.pageviews)) return head + trNone(d);
    const val = (t, k) => (k === 'viewsPerSession' ? trVps(t) : t[k]);
    const kp = (k) => { const m = TR_M[k]; const c = val(T, k), p = P ? val(P, k) : null; return `<button class="tile trk lk ${TR.metric === k ? 'sel' : ''}" data-act="trmetric" data-k="${k}" aria-pressed="${TR.metric === k}"><span>${m[0]}</span><b>${m[1](c)}</b><small>${P ? `${delta(c, p, m[2])} <span class="hint">vs ${m[1](p)}</span>` : ''}</small></button>`; };
    const nv = T.newVisitors || 0, rv = T.returningVisitors || 0, tv = nv + rv;
    const nrCard = `<div class="tile trk"><span>New vs Returning</span><b>${tv ? pct(nv / tv * 100, 0) : '—'} <em>new</em></b><small>${num(nv)} new · ${num(rv)} returning${P && P.newVisitors != null ? ` ${delta(nv, P.newVisitors)}` : ''}</small><div class="split trnr"><i style="width:${tv ? nv / tv * 100 : 0}%"></i></div></div>`;
    const m = TR.metric, M2 = TR_M[m];
    const ser = d.series || [], ps = TR.cmp && d.prevSeries ? d.prevSeries : null;
    const labels = ser.map((x) => trLab(x.t, TR.interval));
    const cur = ser.map((x) => trMv(x, m));
    const sers = [{ v: cur }];
    if (ps) sers.push({ v: ser.map((x, i) => (ps[i] ? trMv(ps[i], m) : null)), cls: 'cmp', dash: true });
    TR.csv.series = { name: 'traffic-over-time', rows: [['Period', ...Object.keys(TR_M).map((k) => TR_M[k][0]), ...(ps ? ['Previous Visitors'] : [])], ...ser.map((x, i) => [trLab(x.t, TR.interval), ...Object.keys(TR_M).map((k) => { const v = trMv(x, k); return v == null ? '' : Math.round(v * 100) / 100; }), ...(ps ? [ps[i] ? ps[i].visitors : ''] : [])])] };
    const chart = ser.length ? lineChart('trov', labels, sers, (v) => (M2[1] === trDur ? trDur(v) : M2[1] === trPct ? Math.round(v) + '%' : M2[1] === trDec ? v.toFixed(1) : num(v)), { h: 260 }) : '<p class="empty">No data for this period.</p>';
    const ev = d.events || [];
    const evT = trTable('events', [{ k: 'name', l: 'Event', v: (x) => x.name, h: (x) => `<b>${esc(String(x.name).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))}</b>` }, { k: 'count', l: 'Count', num: 1, bar: 1, v: (x) => x.count, f: trNum }, { k: 'visitors', l: 'Visitors', num: 1, v: (x) => x.visitors, f: trNum }], ev, { name: 'events', empty: 'No events yet. Sign-up starts, checkout starts and purchases show here when they happen.' });
    return head + trStale(r) + `<div class="trtiles">${['visitors', 'sessions', 'pageviews', 'viewsPerSession', 'bounceRate', 'avgDuration'].map(kp).join('')}${nrCard}</div>
      <div class="card m0" style="margin-top:14px"><div class="ch"><h3>${M2[0]}</h3><span class="lab">By ${TR_INTV.find((x) => x[0] === TR.interval)[1]}</span><div class="r trch">${ps ? '<span class="lgl"><span><i class="l1"></i>This Period</span><span><i class="l2"></i>Previous</span></span>' : ''}${trCsvBtn('series')}</div></div><div class="cb"><div class="trtool">${trSeg(Object.keys(TR_M).map((k) => [k, TR_M[k][0]]), m, 'trmetric')}${trSeg(TR_INTV, TR.interval, 'trint')}</div>${chart}</div></div>
      <div style="margin-top:14px">${trCard('Events', 'Sign-ups, checkouts, purchases and clicks', evT, 'events')}</div>`;
  }

  // ----- Acquisition -----
  const TR_CONV = [['signup', 'Sign-Ups'], ['checkout', 'Checkouts'], ['purchase', 'Purchases']];
  function trGsc() {
    if (SEO_S) return SEO_S;
    if (TR.gsc) return TR.gsc;
    if (!TR.gscBusy) { TR.gscBusy = 1; F.api('/seo/search?days=28').then((x) => { TR.gsc = x; }).catch((e) => { TR.gsc = { failed: true, msg: e.message }; }).finally(() => { TR.gscBusy = 0; if (root.isConnected && S.view === 'traffic-acquisition') render(); }); }
    return null;
  }
  function trGscCard() {
    const R = trGsc();
    if (!R) return card('Search Console Queries', 'Google', '<div class="cb"><p class="hint" style="margin:0">Loading…</p></div>');
    if (R.ready === false) return card('Search Console Queries', 'Not connected', `<div class="cb trnone"><p style="margin:0 0 8px"><b>Connect Search Console</b> to see the searches people use on Google before they reach FundedSky. Google hides these from website analytics.</p><p class="hint" style="margin:0">Add it in ${XL('Settings', 'int', 'Settings › Integrations')}, then it shows here and in <button class="lnk" data-act="go" data-v="seo">SEO</button>.</p></div>`);
    if (R.failed) return card('Search Console Queries', '', `<div class="cb"><p style="margin:0;color:var(--wa)">${esc(R.msg || 'Search Console did not answer.')}</p></div>`);
    const qs = R.queries || [];
    const t = trTable('gsc', [{ k: 'key', l: 'Search', v: (x) => x.key, h: (x) => `<b>${esc(x.key)}</b>` }, { k: 'clicks', l: 'Clicks', num: 1, bar: 1, v: (x) => x.clicks, f: trNum }, { k: 'impressions', l: 'Impressions', num: 1, v: (x) => x.impressions, f: trNum }, { k: 'ctr', l: 'Click Rate', num: 1, v: (x) => (x.ctr == null ? null : x.ctr * 100), f: trPct }, { k: 'position', l: 'Position', num: 1, v: (x) => x.position, f: trNz((v) => v.toFixed(1)) }], qs, { name: 'search-console-queries', empty: 'No searches yet. Google needs a few days after a site is added.' });
    return trCard('Search Console Queries', 'Last 28 days · from Google, not filtered by the bar above', t, 'gsc');
  }
  function vTrAcquisition() {
    const by = trBy();
    const head = trTop('Acquisition', 'Where visitors come from, and what they go on to do.');
    const r = trGet('acquisition', { by, limit: 100 });
    const seg = `<div class="trsegw">${trSegBy()}</div>`;
    if (!r) return head + seg + trLoading('acquisition');
    if (r.err) return head + seg + trError(r.err);
    const d = r.d || {}, rows = d.rows || [], dim = ['channel', 'source', 'medium', 'campaign'].includes(by) ? by : '';
    const cols = [{ k: 'key', l: TR_BYL[by], v: (x) => trKeyL(x.key), h: (x) => (dim ? trKey(dim, x.key) : esc(trKeyL(x.key))) },
      { k: 'visitors', l: 'Visitors', num: 1, bar: 1, v: (x) => x.visitors, f: trNum }, { k: 'sessions', l: 'Sessions', num: 1, v: (x) => x.sessions, f: trNum },
      { k: 'bounceRate', l: 'Bounce Rate', num: 1, v: (x) => x.bounceRate, f: trPct }, { k: 'avgDuration', l: 'Avg Duration', num: 1, v: (x) => x.avgDuration, f: trDur }, { k: 'pagesPerSession', l: 'Pages per Session', num: 1, v: (x) => x.pagesPerSession, f: trDec },
      ...TR_CONV.map(([k, l]) => ({ k: 'c_' + k, l, num: 1, v: (x) => (x.conversions ? x.conversions[k] : null), f: trNum }))];
    const tbl = trTable('acq', cols, rows, { name: 'acquisition-' + by, total: rows.length ? d.totals : null });
    const gsc = by === 'term' ? `<div style="margin-top:14px">${trGscCard()}</div>` : '';
    return head + seg + trStale(r) + trCard(TR_BYL[by], `${rows.length} ${rows.length === 1 ? 'row' : 'rows'} · ${trRangeL()}`, tbl, 'acq') + gsc;
  }

  // ----- Pages and the page flow -----
  function vTrFlow() {
    const head = trTop('Pages', 'Where visitors come from and go next, for one page.');
    const r = trGet('paths', { path: TR.path });
    const back = `<div class="trcrumb"><button class="lnk" data-act="trflowx">← All Pages</button><span class="hint">Page Flow</span></div>`;
    if (!r) return head + back + trLoading('page flow');
    if (r.err) return head + back + trError(r.err);
    const d = r.d || {}, bf = d.before || [], af = d.after || [];
    const sb = bf.reduce((a, x) => a + (x.sessions || 0), 0), sa = af.reduce((a, x) => a + (x.sessions || 0), 0);
    TR.csv.flow = { name: 'page-flow' + TR.path.replace(/\W+/g, '-'), rows: [['Direction', 'Page', 'Sessions'], ...bf.map((x) => ['Before', x.path, x.sessions]), ...af.map((x) => ['After', x.path, x.sessions])] };
    const lbl = (p, before) => (p === '(exit)' ? 'Left the Site' : p === '(entry)' || p === '(direct)' || (before && (p === '' || p == null)) ? 'Entered the Site' : p);
    const col = (arr, tot, before) => (arr.length ? `<div class="trlist">${arr.map((x) => { const real = x.path && !/^\(/.test(x.path); const v = x.sessions || 0, mxv = Math.max(1, ...arr.map((y) => y.sessions || 0)); return `<div class="trli"><div class="rowl">${real ? `<button class="trv" data-act="trflow" data-v="${esc(x.path)}" title="Open the flow for this page">${esc(lbl(x.path, before))}</button>` : `<span class="hint">${esc(lbl(x.path, before))}</span>`}<b>${num(v)} <em class="hint">${tot ? (v / tot * 100).toFixed(0) + '%' : ''}</em></b></div><div class="split"><i style="width:${(v / mxv * 100).toFixed(1)}%"></i></div></div>`; }).join('')}</div>` : '<p class="hint" style="margin:0">No sessions in this period.</p>');
    return head + back + trStale(r) + `<div class="trflow">${card('Before', 'Pages people came from', `<div class="cb">${col(bf, sb, true)}</div>`)}<div class="trarr" aria-hidden="true">→</div><div class="card m0 trmid"><div class="ch"><h3>This Page</h3></div><div class="cb"><b class="mono trpath">${esc(d.path || TR.path)}</b><p class="hint" style="margin:8px 0 12px">${num(sb)} sessions arrived · ${num(sa)} sessions left from here</p><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="pill sm" data-act="trf" data-d="path" data-v="${esc(TR.path)}">Filter Section by This Page</button>${trCsvBtn('flow')}</div></div></div><div class="trarr" aria-hidden="true">→</div>${card('After', 'Where they went next', `<div class="cb">${col(af, sa, false)}</div>`)}</div>`;
  }
  function vTrPages() {
    if (TR.path) return vTrFlow();
    const by = trBy();
    const head = trTop('Pages', 'Which pages people see, enter on, leave from and fail to find. Click a page to see where visitors come from and go next.');
    const r = trGet('pages', { by, limit: 100 });
    const seg = `<div class="trsegw">${trSegBy()}</div>`;
    if (!r) return head + seg + trLoading('pages');
    if (r.err) return head + seg + trError(r.err);
    const d = r.d || {}, rows = d.rows || [];
    const pg = (x) => `<button class="trv trpg" data-act="trflow" data-v="${esc(x.path)}" title="Open the page flow"><span class="mono">${esc(x.path)}</span></button>${x.title ? `<div class="hint trti">${esc(x.title)}</div>` : ''}`;
    const fil = { k: 'f', l: 'Filter', v: () => '', h: (x) => `<button class="lnk" data-act="trf" data-d="${by === 'entry' ? 'entry' : 'path'}" data-v="${esc(x.path)}">Filter</button>`, nw: 1, nocsv: 1 };
    const first = { k: 'path', l: by === 'notfound' ? 'Missing Page' : 'Page', v: (x) => x.path, h: pg };
    const cols = by === 'notfound' ? [first, { k: 'count', l: 'Hits', num: 1, bar: 1, v: (x) => x.count, f: trNum }, fil]
      : by === 'exit' ? [first, { k: 'exits', l: 'Exits', num: 1, bar: 1, v: (x) => x.exits, f: trNum }, { k: 'visitors', l: 'Visitors', num: 1, v: (x) => x.visitors, f: trNum }, { k: 'pageviews', l: 'Pageviews', num: 1, v: (x) => x.pageviews, f: trNum }, fil]
      : [first, { k: 'visitors', l: 'Visitors', num: 1, bar: 1, v: (x) => x.visitors, f: trNum }, { k: 'pageviews', l: 'Pageviews', num: 1, v: (x) => x.pageviews, f: trNum }, { k: 'avgTime', l: 'Avg Time on Page', num: 1, v: (x) => x.avgTime, f: trDur }, ...(by === 'entry' ? [{ k: 'bounceRate', l: 'Bounce Rate', num: 1, v: (x) => x.bounceRate, f: trPct }] : []), fil];
    const tbl = trTable('pages', cols, rows, { name: 'pages-' + by, total: null, empty: by === 'notfound' ? 'No missing pages hit in this period. That is good news.' : undefined });
    return head + seg + trStale(r) + trCard(TR_BYL[by], `${rows.length} ${rows.length === 1 ? 'page' : 'pages'} · ${trRangeL()}`, tbl, 'pages');
  }

  // ----- Audience -----
  function trAudTable(id, by, rows, tot, extra) {
    const dim = { country: 'country', city: 'city', lang: 'lang' }[by] || '';
    const nm = (k) => (by === 'country' ? trCountry(k) : by === 'newret' ? ({ new: 'New Visitors', returning: 'Returning Visitors' }[String(k).toLowerCase()] || trKeyL(k)) : trKeyL(k));
    const cols = [{ k: 'key', l: TR_BYL[by], v: (x) => nm(x.key), h: (x) => (dim ? trKey(dim, x.key, nm(x.key)) : esc(nm(x.key))) + (x.country && (by === 'region' || by === 'city') ? ` <span class="hint">${esc(trCountry(x.country))}</span>` : '') },
      { k: 'visitors', l: 'Visitors', num: 1, bar: 1, v: (x) => x.visitors, f: trNum }, { k: 'sessions', l: 'Sessions', num: 1, v: (x) => x.sessions, f: trNum }, { k: 'bounceRate', l: 'Bounce Rate', num: 1, v: (x) => x.bounceRate, f: trPct }, { k: 'avgDuration', l: 'Avg Duration', num: 1, v: (x) => x.avgDuration, f: trDur }];
    return trTable(id, cols, rows, { name: id + '-' + by, total: rows.length ? tot : null });
  }
  function vTrAudience() {
    const by = trBy();
    const head = trTop('Audience', 'Where visitors are and what language they use. Locations come from an offline lookup; no address is kept.');
    const seg = `<div class="trsegw">${trSegBy()}</div>`;
    const r = trGet('audience', { by, limit: 100 });
    const rc = by === 'country' ? r : trGet('audience', { by: 'country', limit: 100 });
    if (!r || !rc) return head + seg + trLoading('audience');
    if (r.err) return head + seg + trError(r.err);
    const d = r.d || {}, rows = d.rows || [];
    const pts = rc.d ? (rc.d.rows || []).map((x) => ({ n: trCountry(x.key), v: x.visitors || 0, lab: num(x.visitors || 0) + ' visitors' })).filter((p) => p.v > 0 && VZ.CC[p.n]) : [];
    const mapC = card('Visitors Around the World', trRangeL(), `<div class="cb">${pts.length ? VZ.map(pts, { label: 'Visitors by country', mw: 1100 }) : `<p class="hint" style="margin:0">${rc.err ? esc(rc.err) : 'No located visitors in this period.'}</p>`}</div>`);
    const at = d.attribution || (rc.d || {}).attribution;
    return head + seg + trStale(r) + mapC + `<div style="margin-top:14px">${trCard(TR_BYL[by], `${rows.length} ${rows.length === 1 ? 'row' : 'rows'} · ${trRangeL()}`, trAudTable('aud', by, rows, d.totals), 'aud')}</div>${['country', 'region', 'city'].includes(by) ? trAttr(at) : ''}`;
  }

  // ----- Technology -----
  function vTrTech() {
    const by = trBy();
    const head = trTop('Technology', 'The devices, browsers and screens visitors use.');
    const seg = `<div class="trsegw">${trSegBy()}</div>`;
    const r = trGet('tech', { by, limit: 100 });
    if (!r) return head + seg + trLoading('technology');
    if (r.err) return head + seg + trError(r.err);
    const d = r.d || {}, rows = d.rows || [];
    const dim = { device: 'device', browser: 'browser', os: 'os' }[by] || '';
    const cols = [{ k: 'key', l: TR_BYL[by], v: (x) => trKeyL(x.key), h: (x) => (dim ? trKey(dim, x.key, String(trKeyL(x.key)).replace(/^./, (c) => c.toUpperCase())) : esc(by === 'screen' ? (/^\d+\+?$/.test(x.key) ? x.key + ' px' : trKeyL(x.key)) : trKeyL(x.key))) },
      { k: 'visitors', l: 'Visitors', num: 1, bar: 1, v: (x) => x.visitors, f: trNum }, { k: 'sessions', l: 'Sessions', num: 1, v: (x) => x.sessions, f: trNum }, { k: 'bounceRate', l: 'Bounce Rate', num: 1, v: (x) => x.bounceRate, f: trPct }, { k: 'avgDuration', l: 'Avg Duration', num: 1, v: (x) => x.avgDuration, f: trDur }];
    return head + seg + trStale(r) + trCard(TR_BYL[by], `${rows.length} ${rows.length === 1 ? 'row' : 'rows'} · ${trRangeL()}`, trTable('tech', cols, rows, { name: 'technology-' + by, total: rows.length ? d.totals : null }), 'tech');
  }

  // ----- wiring -----
  Object.assign(X.views, { 'traffic-realtime': () => { TR.csv = {}; return vTrRealtime(); }, 'traffic-overview': () => { TR.csv = {}; return vTrOverview(); }, 'traffic-acquisition': () => { TR.csv = {}; return vTrAcquisition(); }, 'traffic-pages': () => { TR.csv = {}; return vTrPages(); }, 'traffic-audience': () => { TR.csv = {}; return vTrAudience(); }, 'traffic-tech': () => { TR.csv = {}; return vTrTech(); } });
  const trDl = (id) => { const c = TR.csv[id]; if (!c) { toast('Nothing to export yet.'); return; } csvDl(c.name + ' ' + TR.from + ' to ' + TR.to, c.rows); };
  function trAddFilter() {
    const dm = root.querySelector('#trfd'), vl = root.querySelector('#trfv');
    if (!dm || !vl) return;
    const v = vl.value.trim();
    if (!v) { vl.focus(); return; }
    TR.f[dm.value] = v;
    trMark(true);
  }
  root.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el || !root.contains(el)) return;
    const a = el.dataset.act, k = el.dataset.k;
    if ((a === 'go' || a === 'area') && isTr(S.view)) { F.mark(trHash(), a === 'area'); return; }
    if (!/^tr/.test(a)) return;
    switch (a) {
      case 'trf': { const dm = el.dataset.d, v = el.dataset.v; if (TR.f[dm] === v) delete TR.f[dm]; else TR.f[dm] = v; if (S.view === 'traffic-pages' && TR.path && dm === 'path') TR.path = ''; trMark(true); break; }
      case 'trfx': delete TR.f[el.dataset.d]; trMark(true); break;
      case 'trclear': TR.f = {}; trMark(true); break;
      case 'tradd': trAddFilter(); break;
      case 'trrange': { const p = trPresets().find((x) => x[0] === k); if (p) { TR.from = p[2]; TR.to = p[3]; if (p[0] === 'today' || p[0] === 'yday') TR.interval = 'hour'; else if (TR.interval === 'hour') TR.interval = 'day'; } trMark(false); break; }
      case 'trcmp': TR.cmp = !TR.cmp; trMark(false); break;
      case 'trint': TR.interval = k; trMark(false); break;
      case 'trmetric': TR.metric = k; render(); break;
      case 'trby': TR.by[S.view] = k; trMark(true); break;
      case 'trsort': { const id = el.dataset.id, o = TR.sort[id]; TR.sort[id] = o && o.k === k ? { k, dir: o.dir === 'asc' ? 'desc' : 'asc' } : { k, dir: k === 'key' || k === 'path' ? 'asc' : 'desc' }; render(); break; }
      case 'trflow': TR.path = el.dataset.v; trMark(true); break;
      case 'trflowx': TR.path = ''; trMark(true); break;
      case 'trrefresh': TR.cache = {}; render(); break;
      case 'trcsv': trDl(el.dataset.id); break;
      case 'trexport': { const first = Object.keys(TR.csv)[0]; trDl(first); break; }
      default: break;
    }
  });
  root.addEventListener('change', (ev) => {
    const el = ev.target;
    if (!el.dataset || !el.dataset.trd) return;
    const v = el.value;
    if (!/^\d{4}-\d\d-\d\d$/.test(v)) return;
    TR[el.dataset.trd] = v;
    if (TR.from > TR.to) { if (el.dataset.trd === 'from') TR.to = v; else TR.from = v; }
    trMark(false);
  });
  root.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target && ev.target.id === 'trfv') { ev.preventDefault(); trAddFilter(); } });
  setInterval(() => {
    if (!root.isConnected || S.view !== 'traffic-realtime' || document.hidden) return;
    const q = trQS({}, { norange: true });
    trFetch('realtime?' + q, 'realtime', q);
  }, 15000);

  function ROUTE(hv, P) { if (hv) { S.view = hv; if (isTr(hv)) trFromHash(); } }
  // deep links: Board.dc.html#view?key=value
  const DEEP = () => { try { const raw = decodeURIComponent((location.hash || '').slice(1)); if (!raw) return; const [hv, hq] = raw.split('?'); const P = {}; (hq || '').split('&').forEach((kv) => { const [k, v] = kv.split('='); if (k) P[k] = v || ''; }); ROUTE(hv, P); } catch (e) { /* no deep link */ } };
  DEEP();
  if (isTr(S.view)) F.mark(trHash(), false);
  window.addEventListener('hashchange', () => { if (!root.isConnected) return; if ('drawer' in S) S.drawer = null; DEEP(); render(); const mm = root.querySelector('.main'); if (mm) mm.scrollTop = 0; });
  render();

}
