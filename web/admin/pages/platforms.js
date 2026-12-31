
function startBoard(root) {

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
  // ===== shared admin kit (part A: helpers) =====
  const ME = '[Your Name]';
  const RV2 = '[Second Reviewer]';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (v, d) => (v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  const kmoney = (v) => { const a = Math.abs(v); const s = v < 0 ? '−' : ''; return a >= 1e6 ? `${s}$${(a / 1e6).toFixed(2)}M` : a >= 1e4 ? `${s}$${(a / 1e3).toFixed(1)}K` : money(v); };
  const num = (v) => Math.round(v).toLocaleString('en-US');
  const pct = (v, d = 1) => (isFinite(v) ? v.toFixed(d) : '0') + '%';
  const rng = (seed) => { let h = 2166136261; for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 10000) / 10000; }; };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = (ago) => { const d = new Date(2026, 10, 22 - ago); return `${MON[d.getMonth()]} ${d.getDate()}${d.getFullYear() !== 2026 ? ', ' + d.getFullYear() : ''}`; };
  const S = { view: null, drawer: null, toast: '', focus: null, set: {}, sel: {} };
  const LOG = [];
  const audit = (what, det) => LOG.unshift(['Just now', ME, what, det || '']);
  const b = (t, c) => `<span class="b ${c || 'plain'}">${t}</span>`;
  const ph = (t, p, act = '') => `<div class="ph"><div><h1>${t}</h1><p>${p}</p></div>${act ? `<div class="act">${act}</div>` : ''}</div>`;
  const card = (title, lab, body, extra = '', cls = '') => `<div class="card m0 ${cls}"><div class="ch"><h3>${title}</h3>${lab !== '' && lab != null ? `<span class="lab">${lab}</span>` : ''}${extra}</div>${body}</div>`;
  const r = (h) => `<div class="r">${h}</div>`;
  const cb = (h, cls = '') => `<div class="cb ${cls}">${h}</div>`;
  const tiles = (arr, cls = 't4') => `<div class="tiles ${cls}">${arr.map(([l, v, s, c, go]) => `<${go ? `button class="tile lk" data-act="go" data-v="${go}"` : 'div class="tile"'}><span>${l}</span><b class="${c || ''}">${v}</b><small>${s || ''}</small></${go ? 'button' : 'div'}>`).join('')}</div>`;
  const kv = (pairs) => `<div class="kv">${pairs.map(([k, v, c]) => `<div><span>${k}</span><b class="${c || ''}">${v}</b></div>`).join('')}</div>`;
  const sw = (k, l, sub) => `<div class="srow"><span>${l}${sub ? `<small class="hint" style="display:block;margin-top:2px">${sub}</small>` : ''}</span><button class="sw ${S.set[k] ? 'on' : ''}" role="switch" aria-checked="${!!S.set[k]}" aria-label="${esc(l)}" data-act="setT" data-k="${k}"></button></div>`;
  const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => `<button class="${String(S[key]) === String(v) ? 'on' : ''}" data-act="segv" data-k="${key}" data-v="${esc(v)}">${l}</button>`).join('')}</div>`;
  const sel = (bind, opts, cur, label, w) => `<select data-bind="${bind}" aria-label="${esc(label)}"${w ? ` style="width:${w}px"` : ''}>${opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`; }).join('')}</select>`;
  const fld = (id, label, val, attrs = '') => `<div class="fl"><label for="${id}">${label}</label><input id="${id}" value="${esc(val)}" ${attrs}></div>`;
  // table: head = ['Name', ['Amount','num'], ...]; rows = arrays of cell html; opts.row(i) -> attrs
  const table = (head, rows, opts = {}) => `<div class="tsc"><table class="t ${opts.cls || ''}"><thead><tr>${head.map((h) => { const [l, c] = Array.isArray(h) ? h : [h, '']; return `<th class="${c}">${l}</th>`; }).join('')}</tr></thead><tbody>${rows.length ? rows.map((row, i) => `<tr ${opts.row ? opts.row(i) : ''}>${row.map((c, j) => { const h = head[j]; const cls = Array.isArray(h) ? h[1] : ''; return `<td class="${cls}${cls.includes('num') ? ' nw' : ''}">${c}</td>`; }).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}"><div class="empty">${opts.empty || 'Nothing here.'}</div></td></tr>`}</tbody></table></div>`;
  const hbars = (items, fmt, color) => { const mx = Math.max(1, ...items.map((x) => x[1])); return items.map((x) => `<div><div class="rowl"><span>${x[0]}</span><b>${fmt(x[1])}${x[2] ? `<em class="hint"> · ${x[2]}</em>` : ''}</b></div><div class="split"><i style="width:${x[1] / mx * 100}%${color ? ';background:' + color : ''}"></i></div></div>`).join(''); };
  const meter = (p, c) => `<div class="mtw"><div class="mt"><i style="width:${Math.min(100, p)}%;background:${c || 'var(--sky)'}"></i></div><span>${Math.round(p)}%</span></div>`;
  const tl = (items) => `<div class="tl2">${items.map((e) => `<div><i></i><div><b>${e[0]}</b><p>${e[1]}</p></div></div>`).join('')}</div>`;
  const XL = (board, hash, label, cls) => `<a class="${cls || 'lnk'}" href="/admin/${board.toLowerCase()}${hash ? '#' + hash : ''}">${label}</a>`;
  const UL = (name, uid) => XL('Users', uid != null && uid !== '' ? 'user?id=' + encodeURIComponent(uid) : 'user?name=' + encodeURIComponent(name), esc(name)); // by user ID, so two people with the same name never share a link
  const CHARTS = {};
  const nice = (v) => { if (v <= 0) return 1; const e = Math.pow(10, Math.floor(Math.log10(v))); const f = v / e; return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => f <= s) * e; };
  function lineChart(id, labels, sers, fmt, opt = {}) {
    const H = opt.h || 220; const vals = sers.flatMap((s) => s.v.filter((x) => x != null)); const max = nice(Math.max(...vals, 0) * 1.08); const n = labels.length;
    const X = (i) => (n === 1 ? 50 : i / (n - 1) * 100); const Y = (v) => 100 - v / max * 100; CHARTS[id] = { labels, sers, fmt };
    const path = (v) => v.map((y, i) => (y == null ? null : `${X(i).toFixed(2)},${Y(y).toFixed(2)}`)).filter(Boolean).join(' ');
    const xt = Array.from({ length: Math.min(n, 6) }, (_, k) => Math.round(k * (n - 1) / Math.max(1, Math.min(n, 6) - 1)));
    return `<div class="chw" data-chart="${id}" style="height:${H + 26}px"><div class="cha" style="height:${H}px">${[0, 1, 2, 3, 4].map((g) => `<div class="gl" style="top:${g * 25}%"><span>${fmt(max * (1 - g / 4))}</span></div>`).join('')}<svg viewBox="0 0 100 100" preserveAspectRatio="none" class="lc">${sers.map((s, k) => `${k === 0 && !s.dash ? `<polygon class="ar" points="0,100 ${path(s.v)} 100,100"/>` : ''}<polyline class="ln ${s.cls || ''}" points="${path(s.v)}" vector-effect="non-scaling-stroke"/>`).join('')}</svg><div class="chx" style="display:none"></div><div class="tip" style="display:none"></div></div><div class="xl">${xt.map((i) => `<span style="left:${X(i)}%">${esc(labels[i])}</span>`).join('')}</div></div>`;
  }
  function vbars(items, fmt, opt = {}) { const mx = Math.max(1, ...items.map((x) => Math.max(x[1], x[2] || 0)));
    return `<div class="vb" style="height:${opt.h || 200}px">${items.map((x) => `<div title="${esc(x[0])}: ${fmt(x[1])}${x[2] != null ? ' · ' + fmt(x[2]) : ''}"><div class="vbb"><i style="height:${x[1] / mx * 100}%"></i>${x[2] != null ? `<i class="b2" style="height:${x[2] / mx * 100}%"></i>` : ''}</div><span>${esc(x[0])}</span></div>`).join('')}</div>`; }
  const series30 = (seed, base, vol, grow) => { const g = rng(seed); return Array.from({ length: 30 }, (_, k) => Math.round(base * (1 + (grow || 0) * k / 30) * (0.85 + g() * 0.3))); };
  const days30 = Array.from({ length: 30 }, (_, k) => day(29 - k));
  // ===== Trading Platforms ===== /*LIVE*/
  const F = window.FSG; const BO = F.BO;
  // SkyX control board (server/trade/adminapi.js, /api/admin/trade): markets with their leverage class, open-interest cap
  // and status (Open, Close Only, Halted), Halt All, feed health, and the trade account lookup with staff actions. Every change asks
  // for a reason in a drawer first; the server checks the role (admin, risk), saves it in kv and writes the audit row.
  // The old futures platform settings are no longer set here; what was saved stays readable under Futures Platforms (Read Only).
  const numQ = (v) => (v == null ? '—' : num(v));
  let C = null; let CERR = ''; let CAT = 0; let CBUSY = false;
  const LEV = { btc_eth: 'BTC and ETH', top10: 'Top 10 Coins', crypto: 'Other Crypto', equity: 'Stocks and Indices', metals_energy: 'Metals and Energy', fx: 'Forex' };
  const CATN = { crypto: 'Crypto', stocks: 'Stocks', commodities: 'Commodities', indices: 'Indices' };
  const STN = { open: 'Open', close_only: 'Close Only', halted: 'Halted' };
  const STB = (s) => b(STN[s] || 'Open', s === 'halted' ? 'err' : s === 'close_only' ? 'draft' : 'live');
  const WRITE = () => !!(C && C.can && C.can.write);
  const NOWRITE = 'Only admins and the risk team can change SkyX controls. You can see everything here.';
  const pxF = (v) => (v == null || !isFinite(v) ? '—' : (+v).toLocaleString('en-US', { maximumSignificantDigits: 6 }));
  const ageF = (ms) => (ms == null ? '—' : ms < 1000 ? 'Now' : ms < 60000 ? Math.round(ms / 1000) + 's' : ms < 3600000 ? Math.round(ms / 60000) + ' min' : Math.round(ms / 3600000) + ' h');
  const pctF = (f) => (f == null ? null : (Math.round(f * 1e6) / 1e4).toLocaleString('en-US', { maximumFractionDigits: 4 }) + '%');
  const usd = (v) => (v == null || !isFinite(v) ? '—' : money(v, 2));
  const mk = (id) => (C ? C.markets.find((m) => m.id === id) : null);
  const counts = () => { const L = C ? C.markets.filter((m) => !m.gone && m.offered !== false) : []; return { all: L.length, open: L.filter((m) => m.status === 'open').length, co: L.filter((m) => m.status === 'close_only').length, h: L.filter((m) => m.status === 'halted').length, stale: L.filter((m) => m.stale).length }; };
  function loadC() { if (CBUSY) return; CBUSY = true; F.api('/trade/control').then((d) => { C = d; CERR = ''; CAT = Date.now(); }).catch((e) => { CERR = e.message; }).finally(() => { CBUSY = false; render(); }); }
  // a reason for the audit log, asked in the confirm drawer; resolves with the reason or null when cancelled
  const ask = (o) => F.form({ title: o.title, change: o.change, intro: o.intro, warn: o.warn, ok: o.ok, dng: !!o.dng, fields: (o.fields || []).concat([{ k: 'reason', label: 'Reason', type: 'textarea', rows: 3, max: 300, req: 'Add a reason.', check: (v) => (v.length < 3 ? 'Add a reason (at least 3 characters).' : ''), hint: 'Saved in the audit log with your name.' }]) });
  const errNote = () => (CERR ? `<p class="note tc-err" role="alert">${esc(CERR)}</p>` : '');
  const loading = () => `<div class="card m0"><div class="empty">${CERR ? esc(CERR) : 'Loading SkyX…'}</div></div>`;
  S.mq = ''; S.mf = 'all'; S.aq = ''; S.acct = null; S.ares = null; S.aqDone = null; S.af = 'all'; S.lq = '';
  const ACTION_NAME = { 'trade.market.status': 'Market Status', 'trade.market.oi': 'Open-Interest Cap', 'trade.halt.all': 'Halt All', 'trade.halt.resume': 'Resume Trading', 'trade.staff.pause': 'Account Paused', 'trade.staff.unpause': 'Account Unpaused', 'trade.staff.close': 'Account Closed', 'trade.staff.copy_end': 'Copy Group Ended', 'trade.staff.copy_off': 'Copy Follower Switched Off' };
  const actDetail = (r) => { const m = r.meta || {}; if (r.action === 'trade.market.status') return `${esc(r.target)}: ${esc(STN[m.from] || m.from)} → ${esc(STN[m.to] || m.to)}`; if (r.action === 'trade.market.oi') return `${esc(r.target)}: ${esc(pctF(m.from) || 'Plan Default')} → ${esc(pctF(m.to) || 'Plan Default')}`; if (r.action.startsWith('trade.staff.')) return `${esc(r.target)}${m.fs ? ' · ' + esc(m.fs) : ''}${m.ok === false ? ' · ' + b('Failed', 'err') : ''}`; return 'All markets'; };
  const toPA = (a) => ({ id: a.id, t: a.name, uid: a.user, plat: a.platform, sz: a.size / 1000, f: a.kind === 'funded', login: 'Simulated', st: ['active', 'review'].includes(a.phase) ? (a.sim && a.sim.paused ? 'Paused' : 'Active') : a.phase === 'passed' ? 'Passed' : a.phase === 'breached' ? 'Breached' : 'Closed', data: '', sync: 'ok', made: F.dayLabel(a.created) });
  const HSTEPS = ['Passed', 'KYC Verified', 'Agreement Signed', 'Activation Fee Paid', 'Funded Account Created', 'Login Sent'];
  // fee: the activation fee the account was sold with (server acctRow.actFee); a plan with one gets its own step. Fund (the drawer) asks
  // the server what is really missing (GET /accounts/:id/fund) before it says what will happen.
  const HAND = BO.accounts.filter((a) => a.phase === 'passed' && !(a.twoStep && a.stage === 'Phase 1')).map((a) => { const u = F.user(a.user) || {}; const kyc = u.kyc_status === 'verified'; const sig = !!(a.steps && a.steps.agreement); const fee = Number(a.actFee) || 0;
    const done = !kyc ? 1 : !sig ? 2 : 3; return { id: a.id, t: a.name, uid: a.user, from: a.id, done, kyc, fee, steps: HSTEPS.filter((s) => fee || s !== 'Activation Fee Paid'), wait: !kyc ? (u.kyc_status === 'submitted' ? 'KYC in review' : 'KYC not started') : !sig ? 'Funded Trader Agreement' : fee ? `Activation Fee (${money(fee)})` : 'Ready to create the funded account', days: Math.floor(F.hoursSince(a.passed) / 24) }; });
  const fmtR = (v) => (v == null ? '—' : money(v));
  const fundedU = BO.users.filter((u) => u.agreements && u.agreements.funded);
  // New Trading Platform: the Trade 2 switch (server/trade/version.js, GET/POST /api/admin/trade/v2, admins only). The mode and the beta list
  // are edited as a draft and saved together with a reason, after a confirm drawer that says what changes. Other roles are not asked for it.
  const V2N = { off: 'Off', staff: 'Staff', all: 'Everyone' };
  const V2ADMIN = F.BO.me.role === 'admin';
  const V2 = { d: null, err: '', busy: false };
  S.v2 = { mode: null, beta: null, add: '', addErr: '', reason: '', err: '' };
  function loadV2() { if (!V2ADMIN) return; F.api('/trade/v2').then((d) => { V2.d = d; V2.err = ''; }).catch((e) => { V2.err = e.message; }).finally(() => render()); }
  const v2Name = (u) => `${u.first || ''} ${u.last || ''}`.trim() || '—';
  const v2Beta = () => S.v2.beta || (V2.d ? V2.d.users : []);
  const v2Diff = () => { const d = V2.d; if (!d) return { mode: false, add: [], del: [] }; const now = v2Beta(); return { mode: !!S.v2.mode && S.v2.mode !== d.mode, add: now.filter((u) => !d.beta.includes(u.id)), del: d.users.filter((u) => !now.some((x) => x.id === u.id)) }; };
  function v2Card() {
    const d = V2.d; const f = S.v2; const x = v2Diff(); const dirty = x.mode || x.add.length || x.del.length; const sel = f.mode || (d && d.mode); const off = !V2ADMIN || !d || V2.busy;
    const help = '<p class="hint">Staff means admin, support, risk and finance accounts; the beta list adds named users to them. Traders can always go back with the "Use the Old Platform" link <span class="nw">(?v=1)</span>.</p>';
    const seg = `<div class="seg tc-v2seg" role="group" aria-label="Who Sees the New Platform">${Object.keys(V2N).map((m) => `<button type="button" class="${sel === m ? 'on' : ''}" aria-pressed="${sel === m}" data-act="v2mode" data-k="${m}" ${off ? 'disabled' : ''}>${V2N[m]}</button>`).join('')}</div>`;
    const wrap = (body) => card('New Trading Platform', d ? `Now: ${V2N[d.mode]}` : V2ADMIN ? '' : 'Read Only', `<div class="cb fg">${body}</div>`, '', 'tc-v2');
    if (!V2ADMIN) return wrap(`${seg}<p class="hint">Only admins can see and change who gets the new platform.</p>${help}`);
    if (!d) return wrap(V2.err ? `<p class="note tc-err" role="alert">${esc(V2.err)}</p><button class="pill sm" data-act="reload">Try Again</button>` : '<div class="empty">Loading…</div>');
    const by = d.by ? F.user(d.by) : null;
    const who = d.at ? `Last changed by ${esc(by ? F.full(by) : d.by ? 'user #' + d.by : 'an admin')} · ${esc(F.when(d.at))}` : 'Not changed yet.';
    const beta = v2Beta();
    return wrap(`${seg}<p class="hint">${who}</p>${help}
      <h4 class="tc-h">Beta List</h4>
      ${table(['Trader', ''], beta.map((u) => [`<b>${esc(v2Name(u))}</b><div class="tc-mail">${esc(u.email)}</div><div class="hint"><span class="mono">${esc(u.tid || '')}</span> · User ID ${u.id}${d.beta.includes(u.id) ? '' : ' · Not saved yet'}</div>`, `<button class="pill sm" data-act="v2del" data-id="${u.id}" aria-label="Remove ${esc(u.email)}" ${off ? 'disabled' : ''}>Remove</button>`]), { cls: 'wrapc', empty: 'Nobody on the beta list.' })}
      <div class="fl"><label for="v2add">Add a Trader by User ID or Email</label><div class="tc-v2add"><input id="v2add" data-live="v2.add" data-key="v2add" value="${esc(f.add)}" maxlength="80" autocomplete="off" placeholder="User ID or email"><button type="button" class="pill" data-act="v2add" ${off ? 'disabled' : ''}>Add</button></div>${f.addErr ? `<span class="hint tc-err" role="alert">${esc(f.addErr)}</span>` : ''}</div>
      <div class="fl"><label for="v2why">Reason (Required)</label><input id="v2why" data-live="v2.reason" data-key="v2why" value="${esc(f.reason)}" maxlength="300" autocomplete="off"><span class="hint">Saved in the audit log with your name.</span></div>
      ${f.err ? `<p class="hint tc-err" role="alert">${esc(f.err)}</p>` : ''}
      <div class="il tc-v2foot"><button type="button" class="pill pri" data-act="v2save" ${dirty && !off ? '' : 'disabled'}>Save Changes</button>${dirty ? '<button type="button" class="pill" data-act="v2undo">Discard</button><span class="hint">Not saved yet</span>' : ''}</div>`);
  }
  function v2Add() {
    const q = S.v2.add.trim(); const d = V2.d; if (!d) return; const fail = (m) => { S.v2.addErr = m; render(); };
    if (!q) return fail('Enter a user ID or email.');
    const lc = q.toLowerCase().replace(/^#/, '');
    F.api('/users/search?limit=5&q=' + encodeURIComponent(q)).then((r) => { const u = (r.rows || []).find((y) => String(y.id) === lc || String(y.email).toLowerCase() === lc || String(y.tid || '').toLowerCase() === lc);
      if (!u) return fail('No trader with that ID or email. Staff accounts already see it in Staff mode.');
      if (v2Beta().some((y) => y.id === u.id)) return fail(u.email + ' is already on the list.');
      S.v2.beta = v2Beta().concat([{ id: u.id, tid: u.tid, email: u.email, first: u.first, last: u.last }]); S.v2.add = ''; S.v2.addErr = ''; render(); }).catch((e) => fail(e.message));
  }
  function v2Save() {
    const d = V2.d; if (!d) return; const x = v2Diff(); const reason = S.v2.reason.trim(); const mode = S.v2.mode || d.mode; const beta = v2Beta().map((u) => u.id);
    if (reason.length < 3) { S.v2.err = 'Add a reason (at least 3 characters).'; S.focus = { k: 'v2why', s: S.v2.reason.length }; render(); return; }
    S.v2.err = '';
    const says = { off: 'Everyone gets the current platform at trade.fundedsky.com. Staff can still open the new one with ?v=2.', staff: 'Admin, support, risk and finance accounts, and the beta list, see the new platform at trade.fundedsky.com. Everyone else keeps the current one.', all: 'All traders will see the new platform at trade.fundedsky.com. They can go back with the "Use the Old Platform" link.' }[mode];
    const names = (L) => L.slice(0, 5).map((u) => u.email).join(', ') + (L.length > 5 ? ` and ${L.length - 5} more` : '');
    const lists = (x.add.length ? ` Added to the beta list: ${names(x.add)}.` : '') + (x.del.length ? ` Removed from the beta list: ${names(x.del)}.` : '');
    F.form({ title: x.mode ? (mode === 'all' ? 'Show the New Platform to Everyone' : mode === 'staff' ? 'Show the New Platform to Staff' : 'Turn Off the New Platform') : 'Save the Beta List',
      change: x.mode ? ['New Trading Platform', V2N[d.mode], V2N[mode]] : null, intro: (x.mode && mode === 'all' ? '' : says) + lists, warn: x.mode && mode === 'all' ? ['All traders will see the new platform at trade.fundedsky.com.', 'This includes signed-out visitors. They can go back with the "Use the Old Platform" link.'] : null,
      ok: x.mode ? (mode === 'all' ? 'Show to Everyone' : mode === 'staff' ? 'Show to Staff' : 'Turn Off') : 'Save Beta List' }).then((ok) => { if (!ok) return;
      V2.busy = true; render();
      const body = { mode, reason, confirm: true }; if (x.add.length || x.del.length) body.beta = beta;
      return F.api('/trade/v2', body).then((r) => { V2.d = r; V2.busy = false; S.v2 = { mode: null, beta: null, add: '', addErr: '', reason: '', err: '' }; toast(r.changed ? 'New platform setting saved' : 'Nothing changed'); }).catch((e) => { V2.busy = false; S.v2.err = e.message; render(); }); });
  }
  // Trading Fees (server/trade/adminapi.js GET/POST /api/admin/trade/fees): two pairs in kv trade.cfg, crypto (takerBps / makerBps) and
  // stocks, indices and commodities (tradfiTakerBps / tradfiMakerBps; engine.feesFor). Readers of this board see them; only admins change
  // them, with a reason in a confirm drawer. The external engine's values are shown read only.
  const FEE = { d: null, err: '' };
  const FEE_PAIRS = [{ id: 'c', name: 'Crypto', low: 'crypto', t: 'takerBps', m: 'makerBps', eg: 'BTC, ETH and every other coin' }, { id: 'x', name: 'Stocks, Indices and Commodities', low: 'stocks, indices and commodities', t: 'tradfiTakerBps', m: 'tradfiMakerBps', eg: 'NVDA, the S&P 500, gold, oil and the rest' }];
  const FEE_KEYS = ['takerBps', 'makerBps', 'tradfiTakerBps', 'tradfiMakerBps'];
  S.fee = {};
  const FEEADMIN = F.BO.me.role === 'admin';
  function loadFees() { F.api('/trade/fees').then((d) => { FEE.d = d; FEE.err = ''; }).catch((e) => { FEE.err = e.message; }).finally(() => render()); }
  const bpsF = (v) => (v == null || !isFinite(v) ? '—' : (+v).toLocaleString('en-US', { maximumFractionDigits: 4 }));
  const fpct = (bps) => (bps == null || !isFinite(bps) ? '—' : (Math.round(bps * 1e4) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 }) + '%');
  const feeOf = (bps, notional) => money(Math.round(notional * bps) / 1e4, 2);
  const feeIn = (k) => { const raw = S.fee[k]; return raw != null ? raw : FEE.d ? String(FEE.d[k]) : ''; };
  const feeDirty = () => !!FEE.d && FEE_KEYS.some((k) => String(feeIn(k)).trim() !== String(FEE.d[k]));
  // what is typed, checked the way the server checks it: { v: { key: number|null }, err: { pairId: message } }
  function feeDraft() { const max = FEE.d ? FEE.d.maxBps : 10; const v = {}; const err = {};
    const one = (k, name) => { const s = String(feeIn(k)).trim(); if (!/^\d+(\.\d+)?$/.test(s)) return [null, `Enter the ${name} fee in basis points, from 0 to ${max}.`]; const n = parseFloat(s); if (n > max) return [null, `The ${name} fee can be at most ${max} basis points.`]; if (/\.\d{3,}$/.test(s)) return [null, `Use at most 2 decimals for the ${name} fee.`]; return [n, '']; };
    FEE_PAIRS.forEach((p) => { const [t, e1] = one(p.t, p.low + ' taker'); const [m, e2] = one(p.m, p.low + ' maker'); v[p.t] = t; v[p.m] = m; const e = e1 || e2 || (t != null && m != null && m > t ? `The ${p.low} maker fee cannot be higher than its taker fee.` : ''); if (e) err[p.id] = e; });
    return { v, err, bad: Object.keys(err).length > 0 }; }
  const feeExample = (t, m) => (t == null ? '' : `A $10,000 position costs <b>${feeOf(t, 10000)}</b> to open and <b>${feeOf(t, 10000)}</b> to close as a market order (${feeOf(t * 2, 10000)} in total).${m != null ? ` As a resting limit order it costs ${feeOf(m, 10000)} each way.` : ''}`);
  const pairTxt = (d, p) => `${bpsF(d[p.t])} / ${bpsF(d[p.m])} bps`;
  function feeSummary() { const d = FEE.d;
    const body = d ? `${kv(FEE_PAIRS.map((p) => [p.name, `Taker ${bpsF(d[p.t])} bps (${fpct(d[p.t])}) · Maker ${bpsF(d[p.m])} bps (${fpct(d[p.m])})`]))}<p class="hint">Crypto: ${feeExample(d.takerBps, null)}</p>` : `<div class="empty">${FEE.err ? esc(FEE.err) : 'Loading…'}</div>`;
    return card('Trading Fees', '', `<div class="cb">${body}</div>`, `<button class="pill sm" data-act="go" data-v="fees" style="margin-left:auto">${FEEADMIN ? 'Change Fees' : 'View Fees'}</button>`, 'tc-fee tc-v2'); }
  function vFees() { const d = FEE.d;
    const head = ph('Trading Fees', 'What SkyX charges on each fill, as a share of the position value, with one pair for crypto and one for stocks, indices and commodities. The taker fee is for orders that fill at once (market orders, and limit orders that cross the book); the maker fee is for limit orders that rest on the book first. A change applies to the next fill; fills already made never change.', '<button class="pill sm" data-act="reload">Refresh</button>');
    if (!d) return `${head}${FEE.err ? `<p class="note tc-err" role="alert">${esc(FEE.err)}</p><button class="pill sm" data-act="reload">Try Again</button>` : '<div class="card m0"><div class="empty">Loading…</div></div>'}`;
    const x = feeDraft(); const dirty = feeDirty(); const off = !FEEADMIN;
    const last = d.history[0]; const who = last ? `Last changed by ${esc(last.by || 'an admin')} · ${esc(F.when(last.at))}` : `Not changed yet: these are the defaults (crypto ${bpsF(d.defaults.takerBps)} / ${bpsF(d.defaults.makerBps)} bps, stocks, indices and commodities ${bpsF(d.defaults.tradfiTakerBps)} / ${bpsF(d.defaults.tradfiMakerBps)} bps).`;
    const inp = (k, id, label) => { const v = feeIn(k); const n = /^\s*\d+(\.\d+)?\s*$/.test(v) ? parseFloat(v) : null; const cur = d[k];
      return `<div class="fl"><label for="${id}">${label}</label><div class="tc-feein"><input id="${id}" data-live="fee.${k}" data-key="${id}" value="${esc(v)}" inputmode="decimal" maxlength="6" autocomplete="off" ${off ? 'disabled' : ''} aria-describedby="${id}h"><span>bps</span></div><span class="hint" id="${id}h">${n != null ? `${fpct(n)} per side` : 'Basis points: 1 bps is 0.01%'}${n != null && n !== cur ? ` · now ${bpsF(cur)} bps` : ''}</span></div>`; };
    const pair = (p) => `<div class="tc-feepair"><h4 class="tc-h">${p.name}</h4><p class="hint">${esc(p.eg)}.</p><div class="two">${inp(p.t, 'fee' + p.id + 't', 'Taker Fee')}${inp(p.m, 'fee' + p.id + 'm', 'Maker Fee')}</div>
      <p class="tc-feeex" aria-live="polite">${x.err[p.id] ? `<span class="tc-err">${esc(x.err[p.id])}</span>` : feeExample(x.v[p.t], x.v[p.m])}</p></div>`;
    const form = `${off ? '<p class="hint tc-only">Only admins can change trading fees. You can see the current values here.</p>' : ''}${FEE_PAIRS.map(pair).join('')}
      <p class="hint">From 0 to ${bpsF(d.maxBps)} bps per side; in each pair the maker fee cannot be above the taker fee. ${who}</p>
      ${off ? '' : `<div class="il tc-v2foot"><button type="button" class="pill pri" data-act="feeSave" ${dirty && !x.bad ? '' : 'disabled'}>Save Fees</button>${dirty ? '<button type="button" class="pill" data-act="feeUndo">Discard</button><span class="hint">Not saved yet</span>' : ''}</div>`}`;
    const E2 = d.engine || {}; const nx = E2.next; const MODE = { off: 'Off', staff: 'Staff Only', all: 'Everyone' };
    const engRows = (E2.accounts || []).map((a) => [...FEE_PAIRS.map((p) => `<span class="nw">${pairTxt(a, p)}</span>`), num(a.n)]);
    const eng = card('External Trading Engine', 'Read Only', `<div class="cb">${kv([...FEE_PAIRS.map((p) => [p.id === 'c' ? 'New Accounts: Crypto' : 'New Accounts: Other Markets', nx ? `Taker ${bpsF(nx[p.t])} bps (${fpct(nx[p.t])}) · Maker ${bpsF(nx[p.m])} bps (${fpct(nx[p.m])})` : '—']), ['Rates Sent to the Engine', nx ? FEE_PAIRS.map((p) => `<span class="mono nw">${esc(nx[p.t.replace('Bps', 'FeeRate')])} / ${esc(nx[p.m.replace('Bps', 'FeeRate')])}</span>`).join(' · ') : '—'], ['New Accounts on the Engine', esc(MODE[E2.mode] || 'Off')]])}
      <p class="hint">The engine is told an account's fees once, when the account opens there, and they cannot change after that. It takes both pairs above: crypto markets pay the crypto pair; the other markets (stocks, indices and commodities) pay the second pair. A change here applies to <b>new engine accounts only</b>; open engine accounts keep the fees they opened with.</p>
      <h4 class="tc-h">Open Engine Accounts by Fee</h4><p class="hint">Taker / maker.</p>${table(['Crypto', 'Other Markets', ['Accounts', 'num']], engRows, { empty: 'No open accounts on the engine.' })}</div>`, '', 'tc-mt tc-v2');
    const chg = (r, p) => { const f = r.from || {}; const t = r.to || {}; return f[p.t] === t[p.t] && f[p.m] === t[p.m] ? `<span class="hint nw">${pairTxt(t, p)}</span>` : `<span class="nw">${pairTxt(f, p)} → <b>${pairTxt(t, p)}</b></span>`; };
    const hist = card('Fee Changes', '', table(['When', 'Who', 'Crypto (Taker / Maker)', 'Stocks, Indices, Commodities', 'Reason'], d.history.map((r) => [`<span class="hint nw">${esc(F.when(r.at))}</span>`, esc(r.by || '—'), chg(r, FEE_PAIRS[0]), chg(r, FEE_PAIRS[1]), `<span class="hint">${esc(r.reason)}</span>`]), { cls: 'wrapc', empty: 'No fee changes yet.' }), '', 'tc-mt');
    return `${head}${card('SkyX Fees', off ? 'Read Only' : '', `<div class="cb fg">${form}</div>`, '', 'tc-fee tc-v2')}${eng}${hist}`; }
  function feeSave() {
    const d = FEE.d; if (!d || !FEEADMIN) return; const x = feeDraft(); if (x.bad) { render(); return; } const v = x.v;
    const moved = FEE_PAIRS.filter((p) => v[p.t] !== d[p.t] || v[p.m] !== d[p.m]);
    const one = moved.length === 1 ? moved[0] : null;
    const says = moved.map((p) => `${p.name}: a $10,000 market order pays ${feeOf(v[p.t], 10000)} each way (now ${feeOf(d[p.t], 10000)}), a resting limit order ${feeOf(v[p.m], 10000)} (now ${feeOf(d[p.m], 10000)}).`).join(' ');
    ask({ title: 'Change Trading Fees', change: one ? [one.name + ' (Taker / Maker)', pairTxt(d, one), pairTxt(v, one)] : ['Crypto · Stocks, Indices, Commodities', `${pairTxt(d, FEE_PAIRS[0])} · ${pairTxt(d, FEE_PAIRS[1])}`, `${pairTxt(v, FEE_PAIRS[0])} · ${pairTxt(v, FEE_PAIRS[1])}`],
      intro: `From the next fill: ${says} Fills already made keep their fees. New external-engine accounts get the new fees; open engine accounts keep theirs.`,
      warn: ['Traders pay the new fees from their next fill.', 'This covers every evaluation, funded, competition and practice account on SkyX. The order ticket shows the new rates within a few seconds.'], ok: 'Save Fees' }).then((r0) => { if (!r0) return;
      return F.api('/trade/fees', Object.assign({}, v, { reason: r0.reason, confirm: true })).then((r) => { FEE.d = r; S.fee = {}; toast(r.changed ? 'Trading fees saved' : 'Nothing changed'); }); }).catch((e) => toast(e.message));
  }
  function haltCard() { const H = (C && C.halt) || {}; const on = H.all === true; const w = WRITE();
    const who = H.byName ? ` by ${esc(H.byName)}` : ''; const when = H.at ? ` · ${esc(F.when(H.at))}` : '';
    return `<div class="kill tc-kill ${on ? 'on' : ''}"><div><b>${on ? 'All Markets Are Halted' : 'Trading Is On'}</b><p class="hint" style="margin:4px 0 0">${on ? `No orders and no fills on any market. Rule checks and the day roll wait; nothing is closed at a stale price.${H.reason ? ` Reason: ${esc(H.reason)}.` : ''}${who}${when}` : `Each market follows its own status below.${H.at && H.all === false ? ` Last resumed${who}${when}.` : ''}`}</p></div>
      ${on ? `<button class="pill pri" data-act="resumeAll" ${w ? '' : 'disabled'}>Resume Trading</button>` : `<button class="pill dng" data-act="haltAll" ${w ? '' : 'disabled'}>Halt All Markets</button>`}</div>${w ? '' : `<p class="hint tc-only">${NOWRITE}</p>`}`; }
  // the Paper Trading Engine's own page (rollout, webhook, engine accounts): AdminEngine.dc.html is /admin/engine on the live site
  const engineLink = '<a class="pill sm" href="AdminEngine.dc.html">Trading Engine</a>';
  function vOverview() { if (!C) return `${ph('SkyX', 'Markets, halts and prices for the platform every account trades on.', engineLink)}${loading()}${v2Card()}${feeSummary()}`; const n = counts(); const fd = C.feed || {};
    return `${ph('SkyX', 'Markets, halts and prices for the platform every evaluation, funded and competition account trades on.', `${engineLink}<button class="pill sm" data-act="reload">Refresh</button>`)}${errNote()}
      ${haltCard()}
      ${v2Card()}
      ${feeSummary()}
      ${tiles([['Markets', numQ(n.all), fd.on ? 'Listed on the price feed' : 'Price feed is off', '', 'markets'], ['Close Only', numQ(n.co), 'Closing orders only', n.co ? 'warn' : '', 'markets'], ['Halted', numQ(n.h), C.halt && C.halt.all ? 'Halt All is on' : 'No orders, checks wait', n.h || (C.halt && C.halt.all) ? 'bad' : '', 'markets'], ['Stale Prices', fd.on ? numQ(n.stale) : '—', fd.on ? `No good price for ${Math.round((fd.staleMs || 20000) / 1000)}s` : 'Price feed is off', n.stale ? 'warn' : '', 'feed']])}
      ${card('Recent Control Changes', '', table(['When', 'Who', 'Change', 'Detail', 'Reason'], (C.recent || []).map((r) => [`<span class="hint nw">${esc(F.when(r.at))}</span>`, esc(r.by || '—'), `<b>${esc(ACTION_NAME[r.action] || r.action)}</b>`, actDetail(r), `<span class="hint">${esc((r.meta && r.meta.reason) || '')}</span>`]), { cls: 'wrapc', empty: 'No changes yet. Halts, close-only markets, open-interest caps and staff account actions show here.' }))}`; }
  function vMarkets() { if (!C) return `${ph('Markets', 'Every market on SkyX.')}${loading()}`; const q = S.mq.trim().toLowerCase(); const w = WRITE(); const all = C.halt && C.halt.all;
    const L = C.markets.filter((m) => (S.mf === 'all' || (S.mf === 'limited' ? m.status !== 'open' || m.oiPct != null : m.cat === S.mf)) && (!q || (m.label + ' ' + m.name + ' ' + m.id).toLowerCase().includes(q)));
    const acts = (m) => (w ? `<div class="il tc-acts">${['open', 'close_only', 'halted'].filter((s) => s !== m.status).map((s) => `<button class="pill sm${s === 'halted' ? ' dng' : ''}" data-act="mst" data-id="${esc(m.id)}" data-k="${s}">${s === 'open' ? 'Reopen' : STN[s]}</button>`).join('')}<button class="pill sm" data-act="moi" data-id="${esc(m.id)}">OI Cap</button></div>` : '');
    return `${ph('Markets', `Leverage by class, the open-interest cap and the status of each market. Close Only allows closing orders only. Halted stops all orders and fills; rule checks wait and nothing is closed at a stale price.${all ? ' <b>Halt All is on</b>, so every market is halted until trading resumes.' : ''}`)}${errNote()}${w ? '' : `<p class="hint tc-only">${NOWRITE}</p>`}
      <div class="card m0"><div class="ch lgf"><input type="search" placeholder="Search Markets" value="${esc(S.mq)}" data-live="mq" data-key="mq" aria-label="Search markets">${seg('mf', [['all', 'All'], ['crypto', 'Crypto'], ['stocks', 'Stocks'], ['commodities', 'Commodities'], ['indices', 'Indices'], ['limited', 'Restricted']])}</div>
      ${table(['Market', 'Status', 'Leverage', 'Open-Interest Cap', ['Last Price', 'num'], ['Price Age', 'num'], ''], L.map((m) => [`<b>${esc(m.label)}</b><div class="hint nw">${esc(m.name || m.id)}${m.cat ? ' · ' + esc(CATN[m.cat] || m.cat) : ''}${m.gone ? ' · Not Listed' : ''}${m.offered === false && !m.gone ? ' · Not Offered' : ''}${m.engineOnly ? ' · Engine Only' : ''}</div>`, `${all && m.status !== 'halted' ? b('Halted (All)', 'err') + `<div class="hint nw">Then ${esc(STN[m.status])}</div>` : STB(m.status)}${m.reason ? `<div class="hint tc-why" title="${esc(m.reason)}">${esc(m.reason)}</div>` : ''}`, `<span class="nw">${m.levCap ? m.levCap + 'x' : b('Off', 'ended')}</span><div class="hint nw">${esc(LEV[m.levClass] || m.levClass)}</div>`,
        m.engineOnly ? `<b>${esc(money(m.oiUsd != null ? m.oiUsd : m.oiUsdDefault, 0))}</b><div class="hint nw">${m.oiUsd != null ? 'Fixed, Override' : 'Fixed Default'}</div>` : m.oiPct != null ? `<b>${esc(pctF(m.oiPct))}</b><div class="hint">Override</div>` : '<span class="hint nw">Plan Default</span>',
        `<span class="mono">${pxF(m.mark)}</span>`, m.stale ? b(m.feedHalt === 'no price' ? 'No Price' : 'Stale', 'err') + `<div class="hint">${ageF(m.ageMs)}</div>` : `<span class="hint">${ageF(m.ageMs)}</span>`, acts(m)]), { cls: 'wrapc', empty: q || S.mf !== 'all' ? 'No markets match.' : 'No markets yet. The list fills in once the price feed loads.' })}</div>`; }
  // market data (list, funding, oracle, open interest) too old, or Hyperliquid refusing our requests (HTTP 429, we back off)
  const ctxNote = (fd) => { if (!fd.on) return ''; const LBL = { metaAndAssetCtxs: 'market data', allMids: 'prices', l2Book: 'order books', candleSnapshot: 'charts', recentTrades: 'recent trades' }; const lim = (fd.limited || []).map((x) => LBL[x.type] || x.type); const old = fd.ctxStale;
    if (!old && !lim.length) return '';
    return `<p class="note tc-err" role="status">${old ? `<b>Market data is ${ageF(fd.ctxAgeMs)} old.</b> ` : ''}${lim.length ? `Hyperliquid is limiting our requests for ${esc(lim.join(', '))}, so we are backing off and showing the last good data. ` : ''}${fd.socket ? 'Markets with open orders or positions still get mark, oracle, funding and open interest over the live connection.' : ''}</p>`; };
  // order books of the markets someone watches: books a second this minute, from the socket or REST (feed.js bookStats)
  function bookCard(fd) { const bk = fd.books; if (!fd.on || !bk || !bk.now || !bk.now.length) return ''; const r2 = (x) => (x == null ? '—' : (+x).toFixed(1));
    return card('Order Books', 'This Minute', `<div class="cb hint">Books a second for each watched market. The live connection should carry them; REST takes over only while it sends none.</div>${table(['Market', ['Books / s', 'num'], ['Socket', 'num'], ['REST', 'num'], ['Viewing', 'num'], ['Book Age', 'num'], 'Source'], bk.now.slice(0, 30).map((x) => [`<b>${esc(x.id)}</b>`, `<span class="mono">${r2((x.ws || 0) + (x.rest || 0))}</span>`, `<span class="mono">${r2(x.ws)}</span>`, `<span class="mono">${r2(x.rest)}</span>`, `<span class="mono">${numQ(x.viewers || 0)}</span>`, `<span class="mono">${ageF(x.bookAgeMs)}</span>`, x.src === 'ws' ? b('Socket', 'live') : x.src === 'rest' ? b('REST', 'draft') : b('None', 'err')]), { empty: 'No market is being watched.' })}`); }
  function vFeed() { if (!C) return `${ph('Feed Health', 'Prices from Hyperliquid.')}${loading()}`; const fd = C.feed || {}; const n = counts();
    const L = C.markets.filter((m) => !m.gone).slice().sort((x, y) => (y.stale - x.stale) || ((y.ageMs || 0) - (x.ageMs || 0)));
    return `${ph('Feed Health', `Every fill, rule check and liquidation uses these prices. A market with no good price for ${Math.round((fd.staleMs || 20000) / 1000)} seconds is stale: it stops filling and its checks wait until prices are fresh.`, `<button class="pill sm" data-act="reload">Refresh</button>`)}${errNote()}${ctxNote(fd)}
      ${tiles([['Price Feed', fd.on ? esc(fd.name === 'replay' ? 'Replay (Local)' : fd.name === 'hyperliquid' ? 'Hyperliquid' : fd.name || 'On') : 'Off', fd.on ? `${numQ(fd.markets)} markets listed` : 'SkyX is switched off', fd.on ? '' : 'warn'], ['Connection', fd.on ? (fd.socket ? 'Connected' : 'Reconnecting') : '—', fd.on ? `${numQ((fd.stats || {}).reconnects || 0)} reconnects` : '', fd.on && !fd.socket ? 'bad' : ''], ['Last Message', fd.on && fd.lastMsg ? ageF(C.now - fd.lastMsg) : '—', fd.on && fd.marketsAt ? `Market data ${ageF(C.now - fd.marketsAt)} ago` : ''], ['Stale Markets', fd.on ? numQ(n.stale) : '—', fd.on ? `${numQ((fd.stats || {}).rejected || 0)} bad prices ignored` : '', n.stale ? 'warn' : '']])}
      ${bookCard(fd)}
      <div class="card m0">${table(['Market', ['Last Price', 'num'], 'Last Good Price', ['Age', 'num'], 'State'], fd.on ? L.map((m) => [`<b>${esc(m.label)}</b><div class="hint">${esc(m.name)}</div>`, `<span class="mono">${pxF(m.mark)}</span>`, `<span class="hint nw">${m.midAt ? esc(F.time(m.midAt)) : '—'}</span>`, `<span class="mono">${ageF(m.ageMs)}</span>`, m.stale ? b(m.feedHalt === 'delisted' ? 'Delisted' : m.feedHalt === 'no price' ? 'No Price' : 'Stale', 'err') : b('Fresh', 'live')]) : [], { empty: 'The price feed is off, so there are no prices to check. It starts when SkyX is switched on.' })}</div>`; }
  // trade accounts: found on the server by FundedSky account id, trade id or email
  function findAccts() { const q = S.aq.trim(); if (q === S.aqDone) return; S.aqDone = q; if (q.length < 2) { S.ares = null; return; } S.ares = 'busy';
    F.api('/trade/accounts?q=' + encodeURIComponent(q)).then((d) => { if (S.aq.trim() === q) { S.ares = d.rows; render(); } }).catch((e) => { S.ares = { err: e.message }; render(); }); }
  function vAccounts() { clearTimeout(vAccounts.t); vAccounts.t = setTimeout(findAccts, 350); const R = S.ares;
    const rows = Array.isArray(R) ? R : [];
    return `${ph('Account Lookup', `Find a trade account by FundedSky account id, trade id (T123) or email. Rules and trades for the FundedSky account are in ${XL('Risk', 'accounts', 'Risk')}.`)}
      <div class="card m0"><div class="ch lgf"><input type="search" placeholder="Account Id, T123 or Email" value="${esc(S.aq)}" data-live="aq" data-key="aq" aria-label="Find a trade account"></div>
      ${R && R.err ? `<div class="empty">${esc(R.err)}</div>` : table(['Account', 'FundedSky Account', 'Trader', 'Kind', 'Status', ['Balance', 'num']], rows.map((a) => [`<span class="mono">T${a.id}</span>`, a.fs ? `<span class="mono">${esc(a.fs)}</span>` : '<span class="hint">—</span>', `${esc(a.name || '—')}<div class="hint">${esc(a.email)}</div>`, esc({ eval: 'Evaluation', funded: 'Funded', comp: 'Competition', practice: 'Practice' }[a.kind] || a.kind), (acctB(a.status) + (a.payLock && a.status === 'active' ? ' ' + b('Payout Review', 'draft') : '')), `<span class="mono">${usd(a.balance)}</span>`]), { cls: 'wrapc', row: (i) => `class="lk" data-act="acctOpen" data-id="${rows[i].id}" tabindex="0"`, empty: R === 'busy' ? 'Searching…' : S.aq.trim().length < 2 ? 'Type at least 2 characters to search.' : 'No trade accounts match.' })}</div>`; }
  const acctB = (s) => b(String(s || '').replace(/^./, (c) => c.toUpperCase()), s === 'active' ? 'live' : s === 'paused' || s === 'passed' ? 'draft' : s === 'breached' || s === 'liquidated' ? 'err' : 'ended');
  function acctDrawer() { const A = S.acct; if (!A) return null; const d = A.d;
    if (!d) return { title: 'Trade Account T' + A.id, wide: true, body: `<div class="empty">${A.err ? esc(A.err) : 'Loading…'}</div>`, foot: '<button class="pill" data-act="closeDrw">Close</button>' };
    const a = d.acct; const w = d.can && d.can.write;
    const btn = (k, label, dng) => { const x = d.actions[k] || {}; if (!x.built) return `<button class="pill" disabled title="Coming Soon">${label} <span class="tc-soon">Coming Soon</span></button>`; return `<button class="pill${dng ? ' dng' : ''}" data-act="acctAct" data-k="${k}" ${w && x.allowed ? '' : 'disabled'}>${label}</button>`; };
    const body = `${kv([['Status', (acctB(a.status) + (a.payLock && a.status === 'active' ? ' ' + b('Payout Review', 'draft') : ''))], ['Kind', esc({ eval: 'Evaluation', funded: 'Funded', comp: 'Competition', practice: 'Practice' }[a.kind] || a.kind)], ['FundedSky Account', a.fs ? XL('Risk', 'accounts?acct=' + encodeURIComponent(a.fs), esc(a.fs), 'lnk mono') : '—'], ['Trader', `${UL(a.name || a.email, a.user)}<div class="hint">${esc(a.email)}</div>`],
        ['Starting Balance', usd(a.start)], ['Balance', usd(a.balance)], ['Equity', a.equity == null ? '<span class="hint">No live prices</span>' : usd(a.equity) + (a.priced ? '' : ' <span class="hint">(a price is stale)</span>')], ['Day Start Equity', a.dayStartEquity == null ? '—' : usd(a.dayStartEquity) + (a.dayStartAt ? `<div class="hint">${esc(F.when(a.dayStartAt))}</div>` : '')],
        ['High Water', usd(a.highWater)], ['Opened', esc(F.when(a.created))]].concat(a.reason ? [['Reason', esc(a.reason)]] : []))}
      <h4 class="tc-h">Positions</h4>${table(['Market', ['Size', 'num'], ['Entry', 'num'], ['Mark', 'num'], ['Unrealized', 'num'], 'Market Status'], d.positions.map((p) => [esc(p.market), `<span class="mono">${p.sz}</span>`, `<span class="mono">${pxF(p.entry)}</span>`, `<span class="mono">${pxF(p.mark)}</span>`, `<span class="mono ${p.upl > 0 ? 'up' : p.upl < 0 ? 'dn' : ''}">${usd(p.upl)}</span>`, STB(p.status)]), { empty: 'No open positions.' })}
      <h4 class="tc-h">Open Orders</h4>${table(['Market', 'Side', 'Type', ['Size', 'num'], ['Price', 'num']], d.orders.map((o) => [esc(o.market), esc(o.side === 'buy' ? 'Buy' : 'Sell'), esc(o.type.toUpperCase() === 'TP' || o.type.toUpperCase() === 'SL' ? o.type.toUpperCase() : o.type.replace(/^./, (c) => c.toUpperCase())) + (o.reduceOnly ? ' <span class="hint">Reduce Only</span>' : ''), `<span class="mono">${o.sz == null ? 'All' : o.sz}</span>`, `<span class="mono">${pxF(o.px || o.trig)}</span>`]), { empty: 'No open orders.' })}
      ${d.events.length ? `<h4 class="tc-h">Recent Events</h4>${table(['When', 'Event'], d.events.map((e) => [`<span class="hint nw">${esc(F.when(e.at))}</span>`, esc(e.kind.replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()))]))}` : ''}
      ${a.kind === 'practice' ? '<p class="hint">Practice accounts have no staff actions.</p>' : w ? '' : `<p class="hint">${NOWRITE}</p>`}`;
    return { title: 'Trade Account T' + a.id, wide: true, body, foot: a.kind === 'practice' ? '<button class="pill" data-act="closeDrw">Close</button>' : `<button class="pill" data-act="closeDrw">Close</button><span style="flex:1"></span>${btn('pause', 'Pause')}${btn('unpause', 'Unpause')}${btn('close', 'Close Account', true)}` }; }
  // Deep link from Users and Support: #trade?acct=T123 (or 123) opens that trade account; #trade?fs=<FundedSky account id> finds the
  // trade account linked to it and opens it (no exact match: the lookup stays on that search). Both land on Account Lookup.
  function tradeLink(P) {
    S.view = 'accounts';
    const m = /^[Tt]?0*([1-9]\d{0,14})$/.exec(String(P.acct || '').trim());
    if (m) { S.aq = 'T' + m[1]; openAcct(+m[1]); return; }
    const fs = String(P.fs || '').trim().slice(0, 64); if (!fs) return;
    S.aq = fs;
    F.api('/trade/accounts?q=' + encodeURIComponent(fs)).then((d) => { const hit = (d.rows || []).filter((r) => r.fs === fs); if (hit.length === 1 && S.aq === fs) openAcct(hit[0].id); else render(); }).catch((e) => toast(e.message));
  }
  function openAcct(id) { S.acct = { id, d: null, err: '' }; S.drawer = { t: 'acct' }; F.api('/trade/accounts/' + id).then((d) => { if (S.acct && S.acct.id === id) S.acct.d = d; render(); }).catch((e) => { if (S.acct) S.acct.err = e.message; render(); }); }
  // Futures platforms, read only: accounts sold before SkyX keep their platform name; the old settings are shown, not changed
  const OLDSET = { autoCreate: 'Open Accounts Automatically After Payment', retrySetup: 'Retry Failed Setup Steps 3 Times', autoReset: 'Apply Resets Automatically After Payment', closeInactive: 'Close Accounts With No Trades for 30 Days', proBlock: 'Block Trading Until the Market Data Declaration Is Signed', defPlat: 'Default Platform' };
  function vLegacy() { const pst = F.paged('plat.accts', '/accounts/page', { q: S.lq.trim(), per: 50, era: 'futures' }, render); const L = (pst.rows || []).map(toPA); const st = F.st('platforms.settings', {}) || {};
    const keys = Object.keys(st).filter((k) => st[k] !== undefined && st[k] !== null && st[k] !== '');
    const val = (v) => (v === true ? 'On' : v === false ? 'Off' : esc(String(v)));
    return `${ph('Futures Platforms (Read Only)', 'Accounts sold before SkyX, with the platform they were sold on, and the platform settings as they were last saved. Nothing here can be changed; new accounts all trade on SkyX.')}
      <div class="card m0"><div class="ch lgf"><input type="search" placeholder="Search Account or Trader" value="${esc(S.lq)}" data-live="lq" data-key="lq" aria-label="Search accounts"></div>
      ${table(['Account', 'Trader', 'Platform', 'Status', 'Opened'], L.map((a) => [`<span class="il">${XL('Risk', 'accounts?acct=' + a.id, a.id, 'lnk mono')}${a.f ? b('Funded', 'sched plain') : ''}</span>`, UL(a.t, a.uid), esc(a.plat || '—'), b(a.st, a.st === 'Active' ? 'live' : a.st === 'Paused' || a.st === 'Passed' ? 'draft' : 'ended'), `<span class="hint">${a.made}</span>`]), { empty: F.pagedEmpty(pst, 'accounts') ? 'Loading accounts…' : S.lq.trim() ? 'No futures accounts match.' : 'No accounts were sold on a futures platform.' })}${F.pager('plat.accts')}</div>
      ${card('Saved Platform Settings', 'Read Only', keys.length ? kv(keys.map((k) => [esc(OLDSET[k] || (k.startsWith('live') ? k.slice(4) + ' Connection Is Live' : k)), val(st[k])])) : '<div class="empty">No platform settings were saved.</div>', '', 'tc-mt')}`; }
  function vHandoff() { return `${ph('Ready to Fund', 'Traders who passed, moving to a funded account. The funded account opens only once the trader has signed the agreement. Fund never skips a step: it asks the trader for what is missing.')}
      <div class="card m0">${table(['Trader', 'Passed Account', 'Steps', 'Waiting For', ['Days', 'num'], ''], HAND.map((h, k) => [UL(h.t, h.uid), XL('Risk', 'accounts?acct=' + h.from, h.from, 'lnk mono'), `<div class="stepper">${h.steps.map((s, j) => `<span class="${j < h.done ? 'done' : j === h.done ? 'cur' : ''}">${s}</span>`).join('')}</div>`, h.wait.startsWith('KYC') ? XL('Users', 'user?id=' + h.uid + '&tab=identity', h.wait) : h.wait.includes('Agreement') ? XL('Compliance', 'docs', h.wait) : h.wait, h.days, `<div class="il">${h.kyc ? '' : `<button class="pill sm" data-act="nudgeH" data-k="${k}">Remind Trader</button>`}<button class="pill ${h.wait.startsWith('Ready') ? 'pri ' : ''}sm" data-act="fund" data-k="${k}">Fund Account</button></div>`]), { cls: 'wrapc', empty: 'Nobody waiting.' })}</div>`; }
  function vContracts() { return `${ph('Funded Trader Agreements', `Signed agreements for funded accounts. Version 1.0 is current. Versions are managed in ${XL('Compliance', 'docs', 'Compliance')}.`)}
      <div class="card m0">${table(['Trader', 'Version', 'Signed', 'IP Address', ''], fundedU.map((u) => [UL(F.short(u), u.id), '1.0', F.md(u.agreements.funded), '<span class="hint">Recorded at login</span>', `<a class="lnk" href="/terms" target="_blank">View</a>`]), { empty: 'No agreements signed yet.' })}</div>`; }
  // ---------- Copy Trading (server/trade/copyadmin.js): every trader's copy groups, how well copying runs, and one group in full.
  // Admins and risk can end a group or switch a follower off, with a reason in a drawer; finance reads.
  S.cq = ''; S.cst = 'all'; S.ceng = 'all'; S.crev = 0; S.cg = null;
  const CGST = { active: ['Active', 'live'], paused: ['Paused', 'draft'], ended: ['Ended', 'ended'] };
  const CGENG = { fs: 'SkyX', pte: 'Trading Engine' };
  // result colours; the labels come from the server (copyadmin.js labelOf)
  const CGRES = { done: 'live', partial: 'draft', resting: 'sched', skipped: 'draft', noop: 'plain', failed: 'err' };
  const CGACT = { order: 'Order', modify: 'Order Change', cancel: 'Cancel', cancel_all: 'Cancel All', close: 'Close', tpsl: 'TP/SL', leverage: 'Leverage' };
  const CGEV = { 'trade.copy.create': 'Group Created', 'trade.copy.join': 'Follower Added', 'trade.copy.on': 'Follower Switched On', 'trade.copy.off': 'Follower Switched Off', 'trade.copy.remove': 'Follower Removed', 'trade.copy.pause': 'Group Paused', 'trade.copy.resume': 'Group Resumed', 'trade.copy.end': 'Group Ended', 'trade.staff.copy_end': 'Staff Ended Group', 'trade.staff.copy_off': 'Staff Switched Follower Off', 'trade.copy.staff_clear': 'Staff Lock Cleared', 'trade.staff.copy_clear': 'Staff Cleared Lock', 'trade.staff.copy_on': 'Staff Switched Follower On' };
  const CGKIND = { eval: 'Evaluation', funded: 'Funded', comp: 'Competition', practice: 'Practice' };
  const cgSt = (s) => b((CGST[s] || [s])[0], (CGST[s] || [])[1]);
  const cgPct = (v) => (v == null ? '—' : (Math.round(v * 1000) / 10).toLocaleString('en-US') + '%');
  const cgMs = (v) => (v == null ? '—' : num(v) + ' ms');
  const CGNOTE = 'Only admins and the risk team can change Copy Trading groups. You can see everything here.';
  CGACT.stop = 'Stop Copying';
  // Copy Trading launch switch (server/trade/copyswitch.js, GET/POST /api/admin/trade/copy-switch): who may use Copy Trading in SkyX.
  // Every reader of this board sees the mode; only admins change it, in a confirm drawer with a reason (audit trade.copy.mode).
  const CSN = { off: 'Off', staff: 'Staff Only', all: 'Everyone' };
  const CSB = { off: 'plain', staff: 'draft', all: 'live' };
  const CSSAYS = { off: 'Copy Trading is hidden in SkyX and nobody can start copying.', staff: 'Only staff logins (admin, support, risk and finance) see Copy Trading in SkyX and can start copying, so you can try it with your own accounts. Traders don\'t see it.', all: 'Every trader sees Copy Trading in SkyX and can start copying.' };
  const CSKEEP = 'Groups that already exist are never stranded: they keep their state, the leader\'s closes, cancels and TP / SL changes are still copied, and their owners can still pause, remove followers or stop copying. New positions are not copied for a trader the switch leaves out (Copying Unavailable).';
  const CS = { d: null, err: '', busy: false, asked: false };
  function csLoad() { CS.asked = true; F.api('/trade/copy-switch').then((d) => { CS.d = d; CS.err = ''; }).catch((e) => { CS.err = e.message; }).finally(() => render()); }
  function csCard() {
    if (!CS.asked) csLoad();
    const d = CS.d; const admin = F.BO.me.role === 'admin'; const off = !admin || !d || CS.busy;
    const segH = `<div class="seg tc-v2seg" role="group" aria-label="Who Can Use Copy Trading">${Object.keys(CSN).map((m) => `<button type="button" class="${d && d.mode === m ? 'on' : ''}" aria-pressed="${!!d && d.mode === m}" data-act="csMode" data-k="${m}" ${off ? 'disabled' : ''}>${CSN[m]}</button>`).join('')}</div>`;
    const now = d ? `<span class="b ${CSB[d.mode]} tc-csnow">Now: ${CSN[d.mode]}</span>` : '';
    if (!d) return card('Copy Trading Switch', '', `<div class="cb fg">${CS.err ? `<p class="note tc-err" role="alert">${esc(CS.err)}</p><button class="pill sm" data-act="csReload">Try Again</button>` : '<div class="empty">Loading…</div>'}</div>`, '', 'tc-v2 tc-cs');
    const by = d.by ? F.user(d.by) : null;
    const who = d.at ? `Last changed by ${esc(by ? F.full(by) : 'user #' + d.by)} · ${esc(F.when(d.at))}` : 'Not changed yet: Copy Trading starts switched off.';
    const groups = `${num(d.live)} live ${d.live === 1 ? 'group' : 'groups'} now${d.live ? ` (${num(d.active)} copying)` : ''}.`;
    return card('Copy Trading Switch', '', `<div class="cb fg">${segH}<p class="tc-cssays"><b>${esc(CSN[d.mode])}:</b> ${esc(CSSAYS[d.mode])}</p><p class="hint">${who}</p><p class="hint">${esc(CSKEEP)} ${groups}</p>${admin ? '' : '<p class="hint">Only admins can switch Copy Trading on or off.</p>'}</div>`, now, 'tc-v2 tc-cs');
  }
  function csSave(mode) {
    const d = CS.d; if (!d || mode === d.mode || !CSN[mode]) return;
    const live = d.live ? ` ${num(d.live)} live ${d.live === 1 ? 'group keeps' : 'groups keep'} their state.` : '';
    const intro = CSSAYS[mode] + (mode === 'all' ? '' : ' ' + CSKEEP + live);
    ask({ title: mode === 'all' ? 'Turn On Copy Trading for Everyone' : mode === 'staff' ? 'Show Copy Trading to Staff Only' : 'Turn Off Copy Trading', change: ['Copy Trading', CSN[d.mode], CSN[mode]], intro,
      warn: mode === 'all' ? ['Every trader can start copying.', 'Turn this on only once the Copy Trading Terms are approved.'] : null, ok: mode === 'all' ? 'Turn On for Everyone' : mode === 'staff' ? 'Show to Staff Only' : 'Turn Off', dng: mode === 'off' }).then((v) => { if (!v) return;
      CS.busy = true; render();
      return F.api('/trade/copy-switch', { mode, reason: v.reason, confirm: true }).then((r) => { CS.d = r; CS.busy = false; toast(r.changed ? `Copy Trading: ${CSN[r.mode]}` : 'Nothing changed'); }).catch((e) => { CS.busy = false; render(); throw e; }); }).catch((e) => toast(e.message));
  }
  const cgSlow = (x) => !!x && ((x.fs && x.fs.p95 > 800) || (x.pte && x.pte.p95 > 2000));
  function cgLoad(id) { const c = S.cg && S.cg.id === id ? S.cg : (S.cg = { id, d: null, err: '' }); c.err = '';
    F.api('/trade/copy/' + encodeURIComponent(id)).then((d) => { if (S.cg !== c) return; c.d = d; render(); }).catch((e) => { if (S.cg !== c) return; c.err = e.message; render(); }); }
  function cgMore() { const c = S.cg; if (!c || !c.d || !c.d.next || c.busy) return; c.busy = true;
    F.api('/trade/copy/' + encodeURIComponent(c.id) + '?before=' + c.d.next).then((d) => { c.busy = false; if (S.cg !== c) return; c.d.actions = c.d.actions.concat(d.actions); c.d.next = d.next; render(); }).catch((e) => { c.busy = false; toast(e.message); }); }
  const cgName = (m) => (m.fs ? XL('Users', 'acct?id=' + encodeURIComponent(m.fs), esc(m.fs), 'lnk mono nw') : `<span class="mono nw">${esc(m.name)}</span>`);
  function vCopy() {
    const st = F.paged('copy.list', '/trade/copy', { q: S.cq.trim(), status: S.cst === 'all' ? '' : S.cst, engine: S.ceng === 'all' ? '' : S.ceng, per: 50, rev: S.crev }, render);
    const M = st.meta || {}; const T = M.stats; const rows = st.rows || []; const E = (T && T.byEngine) || {}; const days = M.days || 30; const filtered = !!S.cq.trim() || S.cst !== 'all' || S.ceng !== 'all';
    return `${ph('Copy Trading', `Traders copying trades between their own accounts. Skip rate, latency and failures cover the last ${days} days.`, '<button class="pill sm" data-act="cgReload">Refresh</button>')}
      ${csCard()}${tiles([['Groups', T ? num(T.groups) : '—', T ? `${num(T.active)} active · ${num(T.paused)} paused` : ''], ['Skip Rate', T ? cgPct(T.skipRate) : '—', T ? `${num(T.skipped)} of ${num(T.tried)} copies skipped` : ''],
        ['p95 Latency', T ? cgMs(T.p95) : '—', T ? `SkyX ${cgMs(E.fs && E.fs.p95)} · Trading Engine ${cgMs(E.pte && E.pte.p95)}` : '', cgSlow(E) ? 'warn' : ''], ['Failures', T ? num(T.failed) : '—', 'Copies that hit an error', T && T.failed ? 'bad' : '']])}
      <div class="card m0"><div class="ch lgf tc-cgf"><input type="search" placeholder="Trader, Account or CG Code" value="${esc(S.cq)}" data-live="cq" data-key="cq" aria-label="Search copy groups">
        ${seg('cst', [['all', 'All'], ['active', 'Active'], ['paused', 'Paused'], ['ended', 'Ended']])}${seg('ceng', [['all', 'All Engines'], ['fs', 'SkyX'], ['pte', 'Trading Engine']])}</div>
      ${st.err ? `<p class="note tc-err tc-cgerr" role="alert">${esc(st.err)}</p>` : ''}
      ${table(['Group', 'Trader', 'Status', 'Engine', ['Followers', 'num'], ['Skip Rate', 'num'], ['p95 Latency', 'num'], ['Failures', 'num'], 'Created'], rows.map((g) => [`<button class="lnk mono" data-act="cgOpen" data-id="${g.id}">${g.code}</button>`, `${UL(g.name || g.email, g.userId)}<div class="hint tc-mail">${esc(g.email)}</div>`, cgSt(g.status), esc(CGENG[g.engine]), `<span class="mono">${g.followersOn === g.followers ? g.followers : `${g.followersOn} of ${g.followers} on`}</span>`, `<span class="mono">${cgPct(g.stats.skipRate)}</span>`, `<span class="mono">${cgMs(g.stats.p95)}</span>`, `<span class="mono ${g.stats.failed ? 'dn' : ''}">${g.stats.failed}</span>`, `<span class="hint nw">${esc(F.when(g.createdAt))}</span>`]), { empty: !st.rows ? (st.err ? 'Could not load the groups.' : 'Loading groups…') : filtered ? 'No copy groups match.' : 'No trader has set up Copy Trading yet.' })}${F.pager('copy.list')}</div>`; }
  function cgDetail(x) { const d = x.detail || {}; return [d.side === 'buy' ? 'Buy' : d.side === 'sell' ? 'Sell' : '', d.type ? String(d.type).replace(/^./, (c) => c.toUpperCase()) : '', d.sz != null ? 'Size ' + d.sz : '', d.filled != null ? 'Filled ' + d.filled : '', d.px != null ? 'at ' + d.px : '', d.trigger != null ? 'Trigger ' + d.trigger : '', d.lev != null ? d.lev + 'x' : '', d.tp != null ? 'TP ' + d.tp : '', d.sl != null ? 'SL ' + d.sl : ''].filter(Boolean).join(' · '); }
  function cgEvent(l) { const m = l.meta || {}; const out = [];
    if (m.name) out.push(m.name); else if (m.acct) out.push('T' + m.acct);
    if (m.leader) out.push('Leader ' + m.leader.name); if (m.followers) out.push('Followers ' + m.followers.map((f) => `${f.name} (${f.scale}x)`).join(', '));
    if (m.scale) out.push(m.scale + 'x');
    if (m.positions) out.push(m.positions === 'close' ? 'Close Copied Positions At Market' : 'Keep Copied Positions Open');
    if (m.reason) out.push('Reason: ' + m.reason); if (m.told) out.push('Trader told: ' + m.told);
    return out.join(' · '); }
  function vCopyGroup() {
    const c = S.cg; const back = '<button class="lnk bk2" data-act="cgBack">← Copy Trading</button>';
    if (!c || !c.d) return `${back}<div class="card m0"><div class="empty">${c && c.err ? `<p role="alert">${esc(c.err)}</p><button class="pill sm" data-act="cgReload">Try Again</button>` : 'Loading group…'}</div></div>`;
    const d = c.d; const g = d.group; const w = d.can.write; const live = g.status !== 'ended'; const T = d.stats;
    // followers now; for an ended group, the ones in it when it ended
    const followers = d.members.filter((m) => m.role === 'follower' && (!m.leftAt || (g.endedAt && m.leftAt >= g.endedAt)));
    const acts = []; d.actions.forEach((a) => { const head = [`<span class="hint nw">${esc(F.when(a.at))}</span>`, `<b class="nw">${esc(a.kind === 'stop' && a.stop && a.stop.off ? 'Switch Off' : CGACT[a.kind] || a.kind)}</b>${a.market ? ` <span class="nw">${esc(a.market)}</span>` : ''}<div class="hint">${esc(cgDetail(a))}</div>`];
      if (!a.results.length) acts.push(head.concat(['<span class="hint">—</span>', b(a.state === 'done' ? 'No Followers' : 'In Progress', 'plain'), '', '—']));
      else a.results.forEach((r, i) => acts.push((i ? ['', ''] : head).concat([`<span class="mono nw">${esc(r.name)}</span>`, b(esc(r.label), CGRES[r.status]), esc(r.reason || ''), `<span class="mono">${cgMs(r.latencyMs)}</span>`]))); });
    return `${back}
      ${ph(`Copy Group ${g.code}`, `${esc(d.owner.name || d.owner.email)}'s own accounts on ${esc(CGENG[g.engine])}.`, `<button class="pill sm" data-act="cgReload">Refresh</button>${live && w ? '<button class="pill dng sm" data-act="cgEnd">End Group</button>' : ''}`)}
      ${c.err ? `<p class="note tc-err" role="alert">Could not refresh: ${esc(c.err)}</p>` : ''}
      ${live && !w ? `<p class="hint tc-only">${CGNOTE}</p>` : ''}
      <div class="card m0"><div class="ch"><h3>Group</h3>${cgSt(g.status)}</div><div class="cb">${kv([['Trader', `${UL(d.owner.name || d.owner.email, d.owner.id)}<div class="hint tc-mail">${esc(d.owner.email)}</div>`], ['Engine', esc(CGENG[g.engine])], ['Followers', `${followers.length} of ${g.maxFollowers} allowed`], ['Created', esc(F.when(g.createdAt))]]
        .concat(g.status === 'paused' ? [['Paused Because', esc(g.pausedReason)]] : []).concat(g.status === 'ended' ? [['Ended', esc(F.when(g.endedAt))], ['Ended Because', esc(g.endedReason || '—')]] : []))}</div></div>
      <div class="tc-mt">${tiles([['Skip Rate', cgPct(T.skipRate), `${num(T.skipped)} of ${num(T.tried)} copies, last ${d.days} days`], ['p95 Latency', cgMs(T.p95), `Target ${g.engine === 'pte' ? '2,000' : '800'} ms or less`, T.p95 > (g.engine === 'pte' ? 2000 : 800) ? 'warn' : ''], ['Failures', num(T.failed), `Last ${d.days} days`, T.failed ? 'bad' : ''], ['Followers Copying', live ? `${followers.filter((m) => m.on).length} of ${followers.length}` : '—', live ? (g.status === 'paused' ? 'Nothing copies while paused' : 'Switched on') : 'The group has ended']])}</div>
      <div class="card m0">${`<div class="ch"><h3>Members</h3></div>`}${table(['Account', 'Role', 'Account Status', ['Scale', 'num'], 'Copying', 'Joined', 'Left', ''], d.members.map((m) => [`${cgName(m)}<div class="hint"><button class="lnk mono" data-act="acctOpen" data-id="${m.acct}" aria-label="Open trade account T${m.acct}">T${m.acct}</button> · ${esc(CGKIND[m.kind] || m.kind)}</div>`, m.role === 'leader' ? 'Leader' : 'Follower', acctB(m.accountStatus), `<span class="mono">${m.scale}x</span>`,
          m.leftAt ? '<span class="hint">—</span>' : m.role === 'leader' ? '<span class="hint">Leads</span>' : m.on ? b('On', 'live') : `${b('Off', 'draft')}<div class="hint">${esc(m.offReason || '')}</div>`, `<span class="hint nw">${esc(F.when(m.joinedAt))}</span>`,
          m.leftAt ? `<span class="hint nw">${esc(F.when(m.leftAt))}</span>${m.positions === 'close' ? `<div class="hint">${m.closeDone ? 'Copied positions closed' : 'Close of copied positions waiting'}</div>` : m.positions === 'keep' ? '<div class="hint">Positions kept open</div>' : ''}` : '<span class="hint">—</span>',
          (live && w && m.role === 'follower' && !m.leftAt && m.on ? `<button class="pill dng sm nw" data-act="cgOff" data-id="${m.acct}">Switch Off</button>` : '') + (live && w && m.role === 'follower' && !m.leftAt && !m.on && m.offBy === 'staff' && m.staffLock ? `<button class="pill sm nw" data-act="cgOn" data-id="${m.acct}">Switch Back On</button>` : '') + (m.staffLock ? `<div class="hint nw">Staff lock</div>${w ? `<button class="pill sm nw" data-act="cgClear" data-id="${m.id}">Clear Staff Lock</button>` : ''}` : '')]), { cls: 'wrapc' })}</div>
      <div class="card m0 tc-mt"><div class="ch"><h3>Actions</h3><span class="lab">Newest First</span></div>${table(['When', 'Leader Action', 'Follower', 'Result', 'Reason', ['Latency', 'num']], acts, { cls: 'wrapc tc-cga', empty: 'Nothing has been copied in this group yet.' })}${d.next ? '<div class="cb"><button class="pill sm" data-act="cgMore">Load Older</button></div>' : ''}</div>
      <div class="card m0 tc-mt"><div class="ch"><h3>Consent Record</h3><span class="lab">The tick before copying starts</span></div>${table(['When', 'Trader', 'Event', 'Accounts', 'Terms Version'], (d.consents || []).map((x) => [`<span class="hint nw">${esc(F.when(x.at))}</span>`, x.userId ? UL(x.user, x.userId) : '—', `<span class="nw">${x.event === 'start' ? 'Started Copying' : 'Added a Follower'}</span>`, `<span class="mono">${esc(x.accounts.join(', '))}</span>`, x.terms ? esc(x.terms) : '<span class="hint nw">Not Recorded</span>']), { cls: 'wrapc tc-cga', empty: 'No record.' })}</div>
      <div class="card m0 tc-mt"><div class="ch"><h3>Audit Log</h3></div>${table(['When', 'Event', 'By', 'Details'], d.audit.map((l) => [`<span class="hint nw">${esc(F.when(l.at))}</span>`, `<span class="nw">${esc(CGEV[l.action] || l.action)}</span>`, `<span class="nw">${esc(l.by ? l.by + (l.role && l.role !== 'trader' ? ' (' + l.role + ')' : '') : 'System')}</span>`, esc(cgEvent(l))]), { cls: 'wrapc tc-cga', empty: 'No entries.' })}</div>`; }
  function cgStaff(id, path, body, done) { return F.api('/trade/copy/' + encodeURIComponent(id) + path, Object.assign({ confirm: true }, body)).then((r) => { toast(r.changed ? done : 'Nothing changed'); S.crev++; cgLoad(id); }); }
  function cgEnd() { const c = S.cg; if (!c || !c.d) return; const g = c.d.group;
    ask({ title: `End Group ${g.code}`, change: ['Status', CGST[g.status][0], 'Ended'], intro: 'Copying stops for good and copied resting orders on the followers are cancelled. The trader can\'t use these accounts in a group again until you clear each one\'s staff lock (Members). They are told "Stopped by FundedSky Support. Contact Support for details."; your reason stays in the audit log.', ok: 'End Group', dng: true,
      fields: [{ k: 'pos', label: 'Copied Positions', type: 'select', value: 'keep', options: [['keep', 'Keep Copied Positions Open'], ['close', 'Close Copied Positions At Market']], hint: 'Closing applies to positions opened by copying, on every follower.' }] })
      .then((v) => { if (!v) return; return cgStaff(g.id, '/end', { positions: v.pos, reason: v.reason }, `${g.code} ended`); }).catch((e) => { toast(e.message); cgLoad(g.id); }); }
  function cgOff(acct) { const c = S.cg; if (!c || !c.d) return; const g = c.d.group; const m = c.d.members.find((x) => x.acct === acct && !x.leftAt); if (!m) return;
    ask({ title: `Switch Follower Off: ${m.name}`, change: ['Copying', 'On', 'Off'], intro: 'This account stops copying. Its positions and TP/SL stay. Copied pending orders are cancelled. The trader is shown "Switched off by FundedSky Support. Contact Support for details." and can\'t switch it back on or use it in another group: only FundedSky can switch it back on (Switch Back On) or clear the staff lock. Your reason stays in the audit log.', ok: 'Switch Follower Off', dng: true })
      .then((v) => { if (!v) return; return cgStaff(g.id, '/off', { acct, reason: v.reason }, `${m.name} switched off`); }).catch((e) => { toast(e.message); cgLoad(g.id); }); }
  function cgOn(acct) { const c = S.cg; if (!c || !c.d) return; const g = c.d.group; const m = c.d.members.find((x) => x.acct === acct && !x.leftAt); if (!m) return;
    ask({ title: `Switch Follower Back On: ${m.name}`, change: ['Copying', 'Off', 'On'], intro: 'This account copies the leader\'s orders again, from the next one, and its staff lock is cleared. The trader gets a bell. Your reason stays in the audit log.', ok: 'Switch Back On' })
      .then((v) => { if (!v) return; return cgStaff(g.id, '/on', { acct, reason: v.reason }, `${m.name} switched back on`); }).catch((e) => { toast(e.message); cgLoad(g.id); }); }
  function cgClear(mid) { const c = S.cg; if (!c || !c.d) return; const g = c.d.group; const m = c.d.members.find((x) => x.id === mid && x.staffLock); if (!m) return;
    ask({ title: `Clear Staff Lock: ${m.name}`, change: ['Staff Lock', 'On', 'Cleared'], intro: m.leftAt ? 'The trader can use this account in a Copy Trading group again. Nothing else changes. The trader gets a bell; your reason stays in the audit log.' : 'The trader can switch this follower back on. It stays off until they do. The trader gets a bell; your reason stays in the audit log.', ok: 'Clear Staff Lock' })
      .then((v) => { if (!v) return; return cgStaff(g.id, '/clear', { acct: m.acct, reason: v.reason }, `Staff lock cleared on ${m.name}`); }).catch((e) => { toast(e.message); cgLoad(g.id); }); }
  const APP = { title: 'Trading Platforms', searchPh: 'Find a Market',
    search: (q) => (C ? C.markets.filter((m) => (m.label + ' ' + m.name).toLowerCase().includes(q.toLowerCase())).slice(0, 7).map((m) => [m.label + ' · ' + (m.name || m.id), STN[m.status], 'findM', m.label]) : []),
    stats: () => { const n = counts(); const all = C && C.halt && C.halt.all; return [['Trading', !C ? '—' : all ? 'Halted' : 'On', all ? 'warnt' : ''], ['Halted Markets', C ? n.h : '—', n.h ? 'warnt' : ''], ['Stale Prices', C && C.feed.on ? n.stale : '—', n.stale ? 'warnt' : ''], ['Waiting to Be Funded', HAND.length]]; },
    areas: [{ h: 'SkyX' }, { id: 'ov', n: 'Overview', b: () => (C && C.halt && C.halt.all ? '!' : null), bad: true, tabs: [['overview', 'Overview']] }, { id: 'mk', n: 'Markets', b: () => (C ? counts().h + counts().co || null : null), tabs: [['markets', 'Markets'], ['feed', 'Feed Health', () => (C ? counts().stale || null : null), 1]] },
      { id: 'fee', n: 'Trading Fees', tabs: [['fees', 'Trading Fees']] }, { id: 'copy', n: 'Copy Trading', tabs: [['copy', 'Copy Trading']], also: ['copygroup'] }, { id: 'acc', n: 'Accounts', tabs: [['accounts', 'Account Lookup']] }, { id: 'fund', n: 'Funded Handoff', b: () => HAND.length || null, tabs: [['handoff', 'Ready to Fund', () => HAND.length || null], ['contracts', 'Agreements']] },
      { h: 'Earlier' }, { id: 'old', n: 'Futures Platforms', tabs: [['legacy', 'Read Only']] }],
    views: { overview: vOverview, markets: vMarkets, feed: vFeed, fees: vFees, copy: vCopy, copygroup: vCopyGroup, accounts: vAccounts, handoff: vHandoff, contracts: vContracts, legacy: vLegacy },
    route: (hv, P) => { if (hv === 'accounts' && P.q) S.aq = P.q; if (hv === 'markets' && P.m) S.mq = P.m; if (hv === 'trade') tradeLink(P); if (hv === 'copygroup') { if (/^\d+$/.test(P.id || '')) cgLoad(+P.id); else S.view = 'copy'; } },
    tick: () => { if (!['overview', 'markets', 'feed'].includes(S.view) || S.drawer || document.querySelector('.fsask') || Date.now() - CAT < 5500) return; const ae = document.activeElement; if (ae && root.contains(ae) && /INPUT|SELECT|TEXTAREA/.test(ae.tagName)) return; loadC(); },
    click: (a, el, id, k) => { switch (a) {
      case 'findM': F.markFrom(S.view); S.view = 'markets'; F.mark('markets', true); S.mq = id; S.mf = 'all'; S.gq = ''; return 1;
      case 'reload': CAT = 0; V2.err = ''; loadC(); loadV2(); loadFees(); return 0;
      case 'feeSave': feeSave(); return 0;
      case 'feeUndo': S.fee = {}; return 1;
      case 'v2mode': S.v2.mode = k; S.v2.err = ''; return 1;
      case 'v2add': v2Add(); return 0;
      case 'v2del': S.v2.beta = v2Beta().filter((u) => u.id !== +id); return 1;
      case 'v2undo': S.v2 = { mode: null, beta: null, add: '', addErr: '', reason: '', err: '' }; return 1;
      case 'v2save': v2Save(); return 0;
      // one market's status: Open, Close Only or Halted, confirmed with a reason
      case 'mst': { const m = mk(id); if (!m) return 0; const to = k; const intro = { halted: 'No orders and no fills on this market (cancelling stays allowed). Rule checks and the day roll on accounts holding it wait, and nothing is closed at a stale price.', close_only: 'Traders can only close or reduce positions and cancel orders on this market. Nothing new can be opened.', open: 'Normal trading on this market again.' }[to];
        ask({ title: (to === 'open' ? 'Reopen ' : to === 'halted' ? 'Halt ' : 'Set Close Only: ') + m.label, change: ['Status', STN[m.status], STN[to]], intro, ok: to === 'open' ? 'Reopen Market' : to === 'halted' ? 'Halt Market' : 'Set Close Only', dng: to === 'halted' }).then((v) => { if (!v) return;
          return F.api('/trade/markets/' + encodeURIComponent(m.id) + '/status', { status: to, reason: v.reason, confirm: true }).then((r) => { toast(r.changed ? `${m.label} is now ${STN[to]}` : `${m.label} was already ${STN[to]}`); CAT = 0; loadC(); }); }).catch((e) => toast(e.message)); return 0; }
      // open-interest cap override: a percent here, stored as a fraction by the server
      case 'moi': { const m = mk(id); if (!m) return 0;
        // an engine pair we do not price has no open-interest figure: its cap is a fixed number of dollars per account
        if (m.engineOnly) { ask({ title: 'Position Cap: ' + m.label, intro: 'We have no open interest for this market, so each account\'s position in it is capped at a fixed value in dollars. Leave it empty to use the default of ' + money(m.oiUsdDefault, 0) + '.', fields: [{ k: 'usd', label: 'Cap (USD)', type: 'number', value: m.oiUsd != null ? m.oiUsd : '', hint: 'Whole dollars, $100 to $10,000,000. Empty means the default.', check: (v) => (v === '' ? '' : !(+v >= 100 && +v <= 1e7) ? 'Enter $100 to $10,000,000, or leave it empty.' : '') }], ok: 'Save Cap' }).then((v) => { if (!v) return;
          return F.api('/trade/markets/' + encodeURIComponent(m.id) + '/oi-usd', { usd: v.usd === '' ? '' : +v.usd, reason: v.reason, confirm: true }).then((r) => { toast(r.changed ? `${m.label} cap: ${r.oiUsd != null ? money(r.oiUsd, 0) : 'Default'}` : 'Nothing changed'); CAT = 0; loadC(); }); }).catch((e) => toast(e.message)); return 0; }
        ask({ title: 'Open-Interest Cap: ' + m.label, intro: 'The most FundedSky accounts may hold in this market together, as a percent of its open interest on Hyperliquid. Leave it empty to use each plan\'s own cap.', fields: [{ k: 'pct', label: 'Cap (Percent of Open Interest)', type: 'number', value: m.oiPct != null ? Math.round(m.oiPct * 1e6) / 1e4 : '', hint: '1 means 1%. Empty means the plan default.', check: (v) => (v === '' ? '' : !(+v > 0 && +v <= 100) ? 'Enter a percent above 0 and at most 100, or leave it empty.' : '') }], ok: 'Save Cap' }).then((v) => { if (!v) return;
          return F.api('/trade/markets/' + encodeURIComponent(m.id) + '/oi', { pct: v.pct === '' ? '' : +v.pct, reason: v.reason, confirm: true }).then((r) => { toast(r.changed ? `${m.label} cap: ${pctF(r.oiPct) || 'Plan Default'}` : 'Nothing changed'); CAT = 0; loadC(); }); }).catch((e) => toast(e.message)); return 0; }
      case 'haltAll': ask({ title: 'Halt All Markets', change: ['Trading', 'On', 'Halted'], warn: ['Every market stops.', 'No orders and no fills anywhere until someone resumes trading. Rule checks and the day roll wait; nothing is closed at a stale price.'], ok: 'Halt All Markets', dng: true }).then((v) => { if (!v) return;
        return F.api('/trade/halt-all', { reason: v.reason, confirm: true }).then((r) => { toast(r.changed ? 'All markets halted' : 'All markets were already halted'); CAT = 0; loadC(); }); }).catch((e) => toast(e.message)); return 0;
      case 'resumeAll': ask({ title: 'Resume Trading', change: ['Trading', 'Halted', 'On'], intro: 'Markets go back to their own status: open, close only or halted as set on Markets.', ok: 'Resume Trading' }).then((v) => { if (!v) return;
        return F.api('/trade/resume-all', { reason: v.reason, confirm: true }).then((r) => { toast(r.changed ? 'Trading resumed' : 'Trading was already on'); CAT = 0; loadC(); }); }).catch((e) => toast(e.message)); return 0;
      case 'acctOpen': openAcct(+id); return 1;
      case 'cgOpen': F.markFrom(S.view); S.view = 'copygroup'; F.mark('copygroup?id=' + id, true); cgLoad(+id); { const mn = root.querySelector('.main'); if (mn) mn.scrollTop = 0; } return 1;
      case 'cgBack': S.view = 'copy'; F.mark('copy', true); return 1;
      case 'csMode': csSave(k); return 0;
      case 'csReload': csLoad(); return 0;
      case 'cgReload': S.crev++; if (S.view === 'copy') csLoad(); if (S.view === 'copygroup' && S.cg) cgLoad(S.cg.id); return 1;
      case 'cgMore': cgMore(); return 0;
      case 'cgEnd': cgEnd(); return 0;
      case 'cgOff': cgOff(+id); return 0;
      case 'cgOn': cgOn(+id); return 0;
      case 'cgClear': cgClear(+id); return 0;
      // Pause, Unpause, Close: through the engine on the server; confirmed with a reason
      case 'acctAct': { const d = S.acct && S.acct.d; if (!d) return 0; const a = d.acct; const nm = { pause: 'Pause', unpause: 'Unpause', close: 'Close' }[k];
        ask({ title: `${nm} T${a.id}`, change: ['Status', a.status.replace(/^./, (c) => c.toUpperCase()), k === 'pause' ? 'Paused' : k === 'unpause' ? 'Active' : 'Closed'], intro: { pause: 'The trader can only close positions and cancel orders until the account is unpaused.', unpause: 'The trader can trade normally again.', close: 'Every order is cancelled and every position closed at the mark price. The account cannot trade again.' }[k], ok: nm + (k === 'close' ? ' Account' : ''), dng: k === 'close' }).then((v) => { if (!v) return;
          return F.api('/trade/accounts/' + a.id + '/act', { act: k, reason: v.reason, confirm: true }).then(() => { toast(`T${a.id}: ${nm} done`); openAcct(a.id); S.aqDone = null; }); }).catch((e) => toast(e.message)); return 0; }
      case 'nudgeH': { const h = HAND[+k]; F.confirm('Remind ' + h.t, 'Sends a notification asking them to verify their identity. Identity is checked before their first payout.', 'Send Reminder').then((y) => { if (!y) return; F.api('/users/' + h.uid + '/notify', { link: 'settings?tab=identity', title: 'Verify your identity', body: `You passed ${h.from}. Verify your identity so your payouts are not held up.` }).then(() => toast(`Reminder sent to ${h.t}`)).catch((e) => toast(e.message)); }); return 0; }
      // Fund: the server says what is signed and paid; staff see exactly what will happen, give a reason, and confirm
      case 'fund': { const h = HAND[+k]; F.api('/accounts/' + encodeURIComponent(h.from) + '/fund').then((st) => { if (st.refused) return F.confirm('Cannot Fund ' + h.from, st.refused, 'OK'); const fee = money(st.fee || 0); const na = st.need.includes('agreement'), nf = st.need.includes('fee');
        const intro = st.opens ? `The agreement is signed${st.fee ? ` and the ${fee} activation fee is paid (order ${st.paid})` : ' and this plan has no activation fee'}, so the funded account opens now. ${h.t} gets the You're Funded email and a notification.`
          : na ? `The trader will be asked to sign the agreement${nf ? ` and pay the ${fee} activation fee` : ''} before the funded account opens. ${h.t} gets a notification and the Funded Agreement email now. Nothing opens yet: the funded account opens on its own once they ${nf ? 'sign and pay' : 'sign'}.`
          : `The trader has signed the agreement and will be asked to pay the ${fee} activation fee before the funded account opens. ${h.t} gets a notification and the Activation Fee Due email now. Nothing opens yet: the funded account opens on its own once they pay.`;
        return F.form({ title: 'Fund ' + h.from, intro, fields: [{ k: 'reason', label: 'Reason', type: 'textarea', rows: 3, max: 200, req: 'Add a reason.', hint: 'Saved in the audit log with your name. The trader does not see it.' }], ok: st.opens ? 'Open Funded Account' : na ? 'Ask Trader to Sign' : 'Ask Trader to Pay' }).then((v) => { if (!v) return;
          return F.api('/accounts/' + encodeURIComponent(h.from) + '/fund', { reason: v.reason }).then((r) => { if (r.funded) { toast(`Funded account ${r.funded} opened for ${h.t}`); setTimeout(() => location.reload(), 700); } else toast(`${h.t} was asked to ${r.waiting.includes('agreement') ? 'sign the agreement' : 'pay the activation fee'}`); }); }); }).catch((e) => toast(e.message)); return 0; }
      default: return 0; } },
    drawer: (d) => (d && d.t === 'acct' ? acctDrawer() : null) };
  // ===== shared admin kit (part B: shell, render, events) =====
  const AREAS = APP.areas;
  const areaOf = (v) => AREAS.find((x) => x.tabs && (x.tabs.some((t) => t[0] === v) || (x.also || []).includes(v))) || AREAS.find((x) => x.tabs);
  const lastTab = {};
  if (!S.view) S.view = AREAS.find((x) => x.tabs).tabs[0][0];
  const badgeOf = (f) => { const c = f && f(); return c == null || c === 0 ? null : c; };
  const navHtml = () => { const c = areaOf(S.view); return AREAS.map((x) => { if (x.h) return `<h6>${x.h}</h6>`; const n = badgeOf(x.b); return `<button class="ni ${c === x ? 'on' : ''}" data-act="area" data-k="${x.id}">${x.n}${n != null ? `<i class="${x.bad ? 'bad' : ''}">${n}</i>` : ''}</button>`; }).join(''); };
  const mnavHtml = () => { const c = areaOf(S.view); let o = ''; let open = false; AREAS.forEach((x) => { if (x.h) { if (open) o += '</optgroup>'; o += `<optgroup label="${x.h}">`; open = true; } else { const n = badgeOf(x.b); o += `<option value="a:${x.id}" ${c === x ? 'selected' : ''}>${x.n}${n != null ? ' (' + n + ')' : ''}</option>`; } }); return o + (open ? '</optgroup>' : ''); };
  const subtabs = () => { const x = areaOf(S.view); if (x.tabs.some((t) => t[0] === S.view)) lastTab[x.id] = S.view; if (x.tabs.length < 2) return ''; return `<div class="subt" role="tablist" aria-label="${x.n}">${x.tabs.map((t) => { const n = badgeOf(t[2]); return `<button role="tab" aria-selected="${S.view === t[0]}" class="${S.view === t[0] ? 'on' : ''}" data-act="go" data-v="${t[0]}">${t[1]}${n != null ? `<i class="${t[3] ? 'bad' : ''}">${n}</i>` : ''}</button>`; }).join('')}</div>`; };
  function drawer() { if (!S.drawer) return ''; const d = APP.drawer(S.drawer); if (!d) return '';
    return `<div class="drw-bg" data-act="closeDrw"></div><div class="drw ${d.wide ? 'wide' : ''}" role="dialog" aria-label="${esc(d.title)}"><div class="drw-h"><h3>${esc(d.title)}</h3><button class="ic" data-act="closeDrw" style="margin-left:auto" aria-label="Close">✕</button></div><div class="drw-b fg">${d.body}</div>${d.foot ? `<div class="drw-f">${d.foot}</div>` : ''}</div>`; }
  function toast(x) { S.toast = x; render(); clearTimeout(toast.t); toast.t = setTimeout(() => { S.toast = ''; render(); }, 2700); }
  function render() {
    const keep = {}; ['.main', '.drw-b'].forEach((s) => { const el = root.querySelector(s); if (el) keep[s] = el.scrollTop; });
    const st = APP.stats ? APP.stats() : [];
    const q = S.gq || ''; const res = q.length > 1 && APP.search ? APP.search(q) : null;
    root.innerHTML = `<div class="tb">${APP.home ? '' : `<a class="pill bk" href="AdminHome.dc.html" aria-label="Back to Admin">←<span class="lg"> Back to Admin</span></a>`}<span class="tb-t">${APP.title}</span>
      ${st.length ? `<div class="tb-mid hm"><div class="tb-stats">${st.map(([l, v, c]) => `<div><span>${l}</span><b class="${c || ''}">${v}</b></div>`).join('')}</div></div>` : '<div class="tb-mid"></div>'}
      ${APP.right ? APP.right() : ''}</div>
    ${APP.banner ? APP.banner() : ''}
    <div class="body"><div class="mnav"><select id="mnavsel" aria-label="Go to section">${mnavHtml()}</select></div><nav class="nav" aria-label="${esc(APP.title)}">${navHtml()}</nav><main class="main">${subtabs()}${APP.views[S.view]()}</main></div>
    ${drawer()}${S.toast ? `<div class="toast" role="status">${esc(S.toast)}</div>` : ''}`;
    Object.entries(keep).forEach(([s, v]) => { const el = root.querySelector(s); if (el) el.scrollTop = v; });
    if (S.focus) { const el = root.querySelector(`[data-key="${S.focus.k}"]`); if (el) { el.focus(); try { el.setSelectionRange(S.focus.s, S.focus.s); } catch (x) { /* not text */ } } S.focus = null; }
  }
  const setPath = (path, v) => { const ks = path.split('.'); let o = S; ks.slice(0, -1).forEach((k) => { o = o[k] = o[k] || {}; }); o[ks[ks.length - 1]] = v; };
  root.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-stop]')) return;
    const el = ev.target.closest('[data-act]'); if (!el || !root.contains(el)) return;
    if (el.tagName === 'INPUT' && el.type !== 'checkbox') return;
    const a = el.dataset.act, k = el.dataset.k, id = el.dataset.id;
    switch (a) {
      case 'go': F.markFrom(S.view); S.view = el.dataset.v; F.mark(S.view, true); S.drawer = null; S.gq = ''; break;
      case 'area': { const x = AREAS.find((y) => y.id === k); F.markFrom(S.view); S.view = lastTab[x.id] || x.tabs[0][0]; F.mark(S.view, true); S.drawer = null; const m = root.querySelector('.main'); if (m) m.scrollTop = 0; break; }
      case 'closeDrw': S.drawer = null; break;
      case 'setT': S.set[k] = !S.set[k]; audit('Setting Changed', k); break;
      case 'segv': S[k] = el.dataset.v; break;
      case 'msg': toast(el.dataset.msg); return;
      case 'selT': { const g = el.dataset.g; S.sel[g] = S.sel[g] || new Set(); if (S.sel[g].has(id)) S.sel[g].delete(id); else S.sel[g].add(id); break; }
      default: { const res = APP.click(a, el, id, k); if (!res) return; }
    }
    render();
  });
  root.addEventListener('input', (ev) => { const el = ev.target; const lv = el.dataset.live; if (!lv) return; setPath(lv, el.value); S.focus = { k: el.dataset.key, s: el.selectionStart }; render(); });
  root.addEventListener('change', (ev) => { const el = ev.target;
    if (el.id === 'mnavsel') { const x = AREAS.find((y) => 'a:' + y.id === el.value); if (!x) return; S.view = lastTab[x.id] || x.tabs[0][0]; S.drawer = null; render(); const m = root.querySelector('.main'); if (m) m.scrollTop = 0; return; }
    if (APP.change && APP.change(el)) { render(); return; }
    const bd = el.dataset.bind; if (!bd) return;
    if (el.dataset.quiet) { setPath(bd, el.type === 'number' ? +el.value : el.value); return; }
    setPath(bd, el.type === 'number' ? +el.value : el.type === 'checkbox' ? el.checked : el.value); if (bd.startsWith('set.')) audit('Setting Changed', bd.slice(4)); render(); });
  root.addEventListener('mousemove', (ev) => { const w = ev.target.closest('.chw'); if (!w) return; const c = CHARTS[w.dataset.chart]; if (!c) return; const area = w.querySelector('.cha'); const rc = area.getBoundingClientRect();
    const n = c.labels.length; const f = Math.max(0, Math.min(1, (ev.clientX - rc.left) / rc.width)); const i = Math.round(f * (n - 1)); const x = n === 1 ? 50 : i / (n - 1) * 100;
    const ln = area.querySelector('.chx'), tp = area.querySelector('.tip'); ln.style.display = 'block'; ln.style.left = x + '%';
    tp.innerHTML = `<span>${esc(c.labels[i])}</span>${c.sers.map((s, k) => (s.v[i] == null ? '' : `<div><i class="${k ? 'l2' : 'l1'}"></i>${esc(s.name || '')}<b>${c.fmt(s.v[i])}</b></div>`)).join('')}`; tp.style.display = 'block'; tp.style.left = x + '%'; tp.classList.toggle('lft', x > 65); });
  root.addEventListener('mouseout', (ev) => { const w = ev.target.closest && ev.target.closest('.chw'); if (!w || w.contains(ev.relatedTarget)) return; w.querySelectorAll('.chx,.tip').forEach((e) => { e.style.display = 'none'; }); });
  document.addEventListener('keydown', (ev) => { if (!root.isConnected) return; if (ev.key === 'Escape' && (S.drawer || S.gq)) { S.drawer = null; S.gq = ''; render(); } });
  root.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.id === 'v2add') { ev.preventDefault(); v2Add(); } });
  function ROUTE(hv, P) { if (APP.views[hv]) S.view = hv; if (APP.route) APP.route(hv, P); }
  // deep links: Board.dc.html#view?key=value
  const DEEP = () => { try { const raw = decodeURIComponent((location.hash || '').slice(1)); if (!raw) return; const [hv, hq] = raw.split('?'); const P = {}; (hq || '').split('&').forEach((kv) => { const [k, v] = kv.split('='); if (k) P[k] = v || ''; }); ROUTE(hv, P); } catch (e) { /* no deep link */ } };
  DEEP();
  window.addEventListener('hashchange', () => { if (!root.isConnected) return; if ('drawer' in S) S.drawer = null; DEEP(); render(); const mm = root.querySelector('.main'); if (mm) mm.scrollTop = 0; });
  if (APP.tick) { const tk = setInterval(() => { if (!root.isConnected) { clearInterval(tk); return; } APP.tick(); }, 3000); }
  // SkyX controls: admins, risk and finance (the server refuses other roles)
  loadC();
  loadV2();
  loadFees();
  render();

}
