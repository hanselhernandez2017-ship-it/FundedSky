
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
  const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => `<button class="${String(S[key]) === String(v) ? 'on' : ''}" data-act="segv" data-k="${key}" data-v="${v}">${l}</button>`).join('')}</div>`;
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
  // ===== Community ===== /*LIVE*/
  const F = window.FSG; const BO = F.BO;
  const ADMIN = BO.me.role === 'admin';
  const STAFF = ADMIN || BO.me.role === 'support';
  // An example time a week from now, in Eastern Time, for the giveaway form
  const EXAMPLE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 7 * 864e5)) + ' 20:00';
  const DCI = (BO.integrations || []).find((x) => x.id === 'discord');
  const SETUP = !!(DCI && DCI.enabled);
  const API = '/discord/x/';
  const D = {};
  const nth = (p) => ['1st', '2nd', '3rd'][p - 1] || p + 'th';
  const ts = (d) => {
    if (!d) return '—';
    const x = F.et(d); if (isNaN(x)) return '—';
    const h = x.getHours(); const yr = x.getFullYear() !== F.et(new Date()).getFullYear() ? ', ' + x.getFullYear() : '';
    return `${MON[x.getMonth()]} ${x.getDate()}${yr}, ${h % 12 || 12}:${String(x.getMinutes()).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'} ET`;
  };
  const wall = (d) => {
    if (!d) return '';
    const x = F.et(d); if (isNaN(x)) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`;
  };
  const WALL = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/;
  const money0 = (n) => '$' + (n >= 1000 ? n / 1000 + 'K' : n);
  const short = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s; };
  const GWB = { scheduled: ['Scheduled', 'sched'], live: ['Live', 'live'], drawn: ['Drawn', 'plain'], cancelled: ['Cancelled', 'ended'] };
  const LVB = { scheduled: ['Scheduled', 'sched'], live: ['Live', 'live'], done: ['Done', 'plain'], cancelled: ['Cancelled', 'ended'] };
  const FLB = { open: ['Open', 'draft'], dismissed: ['Dismissed', 'ended'], actioned: ['Actioned', 'live'] };
  const badge = (m, k) => { const x = m[k] || [k || '—', 'plain']; return b(esc(x[0]), x[1]); };
  S.fl = 'open'; S.tr = 'all';
  // Loads one list once; force reloads it. Every state (loading, error, ok) is drawn by view().
  function load(key, path, force) {
    const x = D[key] = D[key] || {};
    if (x.st === 'load' || x.busy) { if (force) x.again = true; return x; }
    if (x.st && !force) return x;
    // A reload keeps the current table on screen until the new data arrives, so it doesn't flicker
    if (force && x.d) x.busy = true; else x.st = 'load';
    F.api(API + path).then((j) => { x.d = j; x.st = 'ok'; x.err = ''; }).catch((e) => { x.st = 'err'; x.err = (e && e.message) || 'Something went wrong. Try again.'; }).then(() => { x.busy = false; if (x.again) { x.again = false; load(key, path, true); } render(); });
    return x;
  }
  const retry = (key) => `<button class="pill sm" data-act="reload" data-id="${key}">Try Again</button>`;
  // The body of every tab: setup, loading, error, then the content
  function view(title, sub, key, path, body, act) {
    const head = ph(title, sub, '');
    if (!STAFF) return `${head}<div class="card m0"><div class="empty cm-empty"><b>Admins and Support Only</b><p class="hint">Only admins and support can use this page.</p></div></div>`;
    if (!SETUP) return `${head}<div class="card m0"><div class="empty cm-empty"><b>Discord Is Not Connected</b><p class="hint">${ADMIN ? 'Save the Bot Token and Server ID first, then this page fills in.' : 'An admin needs to connect Discord first, then this page fills in.'}</p>${ADMIN ? '<a class="pill pri" href="/admin/settings#int">Open Settings › Integrations</a>' : ''}</div></div>`;
    const x = load(key, path);
    if (x.st === 'load') return `${head}<div class="card m0"><div class="empty cm-load" role="status" aria-live="polite"><i class="cm-spin" aria-hidden="true"></i>Loading…</div></div>`;
    if (x.st === 'err') return `${head}<div class="card m0"><div class="empty cm-err" role="alert"><b>Could Not Load This</b><p class="hint">${esc(x.err)}</p>${retry(key)}</div></div>`;
    return `${ph(title, sub, act || '')}${body(x.d || {})}`;
  }
  // Same as table(), but each cell knows its column name so the phone layout can stack rows as cards
  const ctable = (head, rows, empty) => `<div class="tsc"><table class="t cm-t"><thead><tr>${head.map((h) => { const [l, c] = Array.isArray(h) ? h : [h, '']; return `<th class="${c}">${l}</th>`; }).join('')}</tr></thead><tbody>${rows.length ? rows.map((row) => `<tr>${row.map((c, j) => { const h = head[j]; const cls = Array.isArray(h) ? h[1] : ''; const l = Array.isArray(h) ? h[0] : h; return `<td class="${cls}${cls.includes('num') ? ' nw' : ''}" data-l="${j && l !== 'Status' ? l : ''}">${c}</td>`; }).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}"><div class="empty">${empty || 'Nothing here.'}</div></td></tr>`}</tbody></table></div>`;
  const note = (t) => `<p class="hint cm-note">${t}</p>`;
  const adminNote = () => (ADMIN ? '' : note('Only admins can create, cancel, draw or redraw giveaways. You can read everything here.'));
  const CHAN = (t) => `<div class="card m0 cm-warn" role="status"><div class="cb"><b>${t}</b> <a class="lnk" href="/admin/settings#int">Open Settings › Integrations</a></div></div>`;

  // ---------- Giveaways ----------
  const GW = 'giveaway/list';
  function gwWinners(g) {
    if (!g.places || !g.places.length) return g.status === 'drawn' ? '<span class="hint">No winners: fewer entries than winners.</span>' : '<span class="hint">—</span>';
    return `<div class="cm-wins">${g.places.map((p) => {
      const dm = p.dm === 'sent' ? b('DM Sent', 'live') : p.dm === 'failed' ? b('DM Failed', 'err') : b('DM Pending', 'draft');
      const code = p.code ? ` <span class="mono cm-code">${esc(p.code)}</span>` : '';
      const used = p.used ? ' ' + b('Code Used', 'plain') : '';
      const re = ADMIN && !p.used ? ` <button class="lnk" data-act="gwRedraw" data-id="${g.id}" data-k="${p.place}">Redraw</button>` : '';
      return `<div class="cm-win"><b>${nth(p.place)}</b> <span class="mono">${esc(p.tid || '')}</span> ${esc(p.name || '')}${code} ${dm}${used}${re}${p.dmWhy ? `<div class="hint">${esc(p.dmWhy)}</div>` : ''}</div>`;
    }).join('')}${(g.replaced || []).map((r) => `<div class="hint">${nth(r.place)} redrawn ${esc(ts(r.at))}: ${esc(r.tid || 'unknown')} replaced${r.reason ? '. ' + esc(r.reason) : ''}</div>`).join('')}</div>`;
  }
  function gwRow(g) {
    const live = g.status === 'scheduled' || g.status === 'live';
    const acts = ADMIN && live ? `<div class="il"><button class="pill sm" data-act="gwDraw" data-id="${g.id}">Draw Now</button><button class="pill sm dng" data-act="gwCancel" data-id="${g.id}">Cancel</button></div>` : '';
    const extra = [g.cancelReason ? 'Cancelled: ' + g.cancelReason : '', g.postError ? 'Post problem: ' + g.postError : '', g.entriesSha256 ? 'Entry list SHA-256 ' + g.entriesSha256.slice(0, 12) + '…' : ''].filter(Boolean).map((t) => `<div class="hint">${esc(t)}</div>`).join('');
    return [`<b>${esc(g.title)}</b><div class="hint">${esc(g.prize || '')} · ${g.winners} ${g.winners === 1 ? 'Winner' : 'Winners'}${g.createdBy ? ' · By ' + esc(g.createdBy) : ''}</div>${g.link ? `<a class="lnk" href="${esc(g.link)}" target="_blank" rel="noopener">Open Post</a>` : ''}${extra}`,
      badge(GWB, g.status), `<span class="mono">${num(g.entries || 0)}</span>${g.eligible != null ? `<div class="hint">${num(g.eligible)} Eligible</div>` : ''}`, gwWinners(g),
      `<span class="hint nw">${esc(ts(g.startsAt))}</span><br><span class="hint nw">${esc(ts(g.endsAt))}</span>`, acts];
  }
  function vGw() {
    return view('Giveaways', 'Free-evaluation giveaways in the Discord Giveaways channel. Only linked, real traders who have bought something can enter. Times are Eastern Time.', GW, GW, (d) => {
      const L = d.limits || {};
      const t = tiles([['Scheduled or Live', `${L.live || 0} of ${L.maxLive || 2}`, 'Giveaways at once', (L.live || 0) >= (L.maxLive || 2) ? 'warnt' : ''], ['Codes This Month', `${L.codes || 0} of ${L.maxCodes || 6}`, `${L.reserved || 0} held for running giveaways`, (L.codes || 0) >= (L.maxCodes || 6) ? 'warnt' : ''], ['Winners Each', `Up to ${L.maxWinners || 3}`, `Prize up to ${money0(L.maxSize || 50000)}`], ['Code Lasts', `${L.codeDays || 30} Days`, 'Bound to the winner']], 't4');
      const list = d.giveaways || [];
      return `${d.channel === false ? CHAN('The Giveaways channel is not set.') : ''}${adminNote()}${t}<div class="card m0">${ctable(['Giveaway', 'Status', ['Entries', 'num'], 'Winners', 'Starts and Ends', ''], list.map(gwRow), 'No giveaways yet.')}</div>`;
    }, ADMIN ? '<button class="pill pri" data-act="gwNew">Create Giveaway</button>' : '');
  }
  function gwNew() {
    const d = (D[GW] || {}).d || {};
    const opts = []; (d.prizes || []).forEach((p) => (p.sizes || []).forEach((z) => opts.push([p.plan + '|' + z, `${p.name} ${money0(z)}`])));
    if (!opts.length) { toast('No evaluation plan is on sale, so there is no prize to offer.'); return; }
    const L = d.limits || {};
    F.form({ title: 'Create Giveaway', intro: `Posts to the Giveaways channel with an Enter button. Eastern Time, as ${EXAMPLE}. ${L.live || 0} of ${L.maxLive || 2} giveaways are running and ${L.codes || 0} of ${L.maxCodes || 6} codes are used this month.`, ok: 'Review',
      fields: [{ k: 'title', label: 'Title', req: 'Give the giveaway a title.', max: 100 }, { k: 'body', label: 'Description', type: 'textarea', rows: 4, max: 1500 },
        { k: 'prize', label: 'Prize (Free Evaluation)', type: 'select', options: opts }, { k: 'winners', label: 'Winners', type: 'select', options: [['1', '1 Winner'], ['2', '2 Winners'], ['3', '3 Winners']] },
        { k: 'startsAt', label: 'Starts (ET)', ph: 'Blank Starts Now', hint: 'Leave blank to post right away.', check: (v) => (v && !WALL.test(v) ? 'Start as YYYY-MM-DD HH:MM, Eastern Time.' : '') },
        { k: 'endsAt', label: 'Ends (ET)', ph: EXAMPLE, req: 'Say when it ends.', check: (v) => (WALL.test(v) ? '' : 'End as YYYY-MM-DD HH:MM, Eastern Time.') }] }).then((v) => {
      if (!v) return;
      const [plan, size] = v.prize.split('|'); const n = Number(v.winners);
      const body = { title: v.title, body: v.body, plan, size: Number(size), winners: n, endsAt: v.endsAt };
      if (v.startsAt) body.startsAt = v.startsAt;
      const label = opts.find((o) => o[0] === v.prize)[1];
      F.confirm('Post This Giveaway', `"${v.title}": ${n} ${n === 1 ? 'winner gets' : 'winners each get'} a free ${label} evaluation. Starts ${v.startsAt ? v.startsAt + ' ET' : 'now'}, ends ${v.endsAt} ET. It is posted in Discord${v.startsAt ? ' at the start time' : ' right away'}.`, 'Post Giveaway', false).then((y) => {
        if (!y) return;
        F.api(API + 'giveaway/create', body).then(() => { toast('Giveaway created'); load(GW, GW, true); }).catch((e) => toast(e.message));
      });
    });
  }
  function gwFind(id) { return (((D[GW] || {}).d || {}).giveaways || []).find((g) => String(g.id) === String(id)); }
  function gwCancel(id) {
    const g = gwFind(id); if (!g) return;
    F.form({ title: 'Cancel Giveaway', intro: `"${g.title}" stops now. No codes are given out and the Discord post is edited to say Cancelled. This cannot be undone.`, ok: 'Cancel Giveaway', dng: true,
      fields: [{ k: 'reason', label: 'Reason', type: 'textarea', rows: 3, max: 300, req: 'Say why it is cancelled.' }] }).then((v) => {
      if (v) F.api(API + 'giveaway/cancel', { id: g.id, reason: v.reason }).then(() => { toast('Giveaway cancelled'); load(GW, GW, true); }).catch((e) => toast(e.message));
    });
  }
  function gwDraw(id) {
    const g = gwFind(id); if (!g) return;
    F.confirm('Draw Now', `Ends "${g.title}" early and picks ${g.winners} ${g.winners === 1 ? 'winner' : 'winners'} from the ${num(g.entries || 0)} entries who can still win. Codes are made and sent by DM, and the result is posted. This cannot be undone.`, 'Draw Now', true).then((y) => {
      if (y) F.api(API + 'giveaway/draw', { id: g.id }).then((r) => { toast(r && r.already ? 'Already drawn' : 'Winners drawn'); load(GW, GW, true); }).catch((e) => toast(e.message));
    });
  }
  function gwRedraw(id, place) {
    const g = gwFind(id); const p = g && (g.places || []).find((x) => String(x.place) === String(place)); if (!p) return;
    F.form({ title: 'Redraw ' + nth(p.place) + ' Place', intro: `Replaces ${p.tid} (${p.name || 'winner'}) in "${g.title}". Their code stops working at once and a new winner is drawn and sent a code. It counts toward the monthly limit and cannot be undone.`, ok: 'Redraw', dng: true,
      fields: [{ k: 'reason', label: 'Reason', type: 'textarea', rows: 3, max: 300, req: 'Say why this place is drawn again.' }] }).then((v) => {
      if (v) F.api(API + 'giveaway/redraw', { id: g.id, place: p.place, winner: p.tid, reason: v.reason }).then(() => { toast('New winner drawn'); load(GW, GW, true); }).catch((e) => toast(e.message));
    });
  }

  // ---------- Live Sessions ----------
  const LV = 'live/list';
  function lvRow(s) {
    const open = s.status === 'scheduled' || s.status === 'live';
    const acts = open ? `<div class="il"><button class="pill sm" data-act="lvEdit" data-id="${s.id}">Edit</button><button class="pill sm dng" data-act="lvCancel" data-id="${s.id}">Cancel</button></div>` : '';
    return [`<b>${esc(s.title)}</b>${s.host ? `<div class="hint">Host: ${esc(s.host)}</div>` : ''}${s.description ? `<div class="hint">${esc(short(s.description, 140))}</div>` : ''}${s.url ? `<a class="lnk" href="${esc(s.url)}" target="_blank" rel="noopener">Open Event</a>` : ''}`,
      badge(LVB, s.status), `<span class="hint">${s.type === 'voice' ? 'Voice' : 'Stage'}</span>`, `<span class="hint nw">${esc(ts(s.startsAt))}</span>`, `<span class="hint nw">${esc(ts(s.endsAt))}</span>`, acts];
  }
  function vLive() {
    return view('Live Sessions', 'Live trading sessions held in the Live Trading Room as Discord events. Members get reminders 24 hours and 15 minutes before. Times are Eastern Time.', LV, LV, (d) => `<div class="card m0">${ctable(['Session', 'Status', 'Room', 'Starts', 'Ends', ''], (d.sessions || []).map(lvRow), 'No live sessions yet.')}</div>`, '<button class="pill pri" data-act="lvNew">Create Session</button>');
  }
  const lvFields = (s) => [{ k: 'title', label: 'Title', value: s ? s.title : '', req: 'Give the session a title.', max: 100, check: (v) => (v.length < 3 ? 'Use at least 3 characters.' : '') },
    { k: 'description', label: 'Description', type: 'textarea', rows: 4, max: 1000, value: s ? s.description : '' }, { k: 'host', label: 'Host', value: s ? s.host : '', max: 80 },
    { k: 'startsAt', label: 'Starts (ET)', ph: EXAMPLE, value: s ? wall(s.startsAt) : '', req: 'Say when it starts.', check: (v) => (WALL.test(v) ? '' : 'Start as YYYY-MM-DD HH:MM, Eastern Time.') },
    { k: 'endsAt', label: 'Ends (ET)', ph: 'Optional', value: s ? wall(s.endsAt) : '', hint: 'Optional. At most 24 hours long.', check: (v) => (!v || WALL.test(v) ? '' : 'End as YYYY-MM-DD HH:MM, Eastern Time.') }];
  function lvNew() {
    F.form({ title: 'Create Live Session', intro: 'Creates the Discord event and posts the announcement with a Notify Me button.', ok: 'Create Session', fields: lvFields(null) }).then((v) => {
      if (v) F.api(API + 'live/create', { title: v.title, description: v.description, host: v.host, startsAt: v.startsAt, endsAt: v.endsAt }).then(() => { toast('Session created'); load(LV, LV, true); }).catch((e) => toast(e.message));
    });
  }
  function lvFind(id) { return (((D[LV] || {}).d || {}).sessions || []).find((s) => String(s.id) === String(id)); }
  function lvEdit(id) {
    const s = lvFind(id); if (!s) return;
    const f = lvFields(s);
    F.form({ title: 'Edit Live Session', intro: 'Updates the Discord event and the announcement. A live session cannot be moved.', ok: 'Save Changes', fields: f }).then((v) => {
      if (!v) return;
      const body = { id: s.id }; f.forEach((x) => { if (v[x.k] !== String(x.value || '')) body[x.k] = v[x.k]; });
      if (Object.keys(body).length < 2) { toast('Nothing changed'); return; }
      F.api(API + 'live/edit', body).then((r) => { toast(r && r.postUpdated === false ? 'Saved. The Discord post could not be updated.' : 'Session updated'); load(LV, LV, true); }).catch((e) => toast(e.message));
    });
  }
  function lvCancel(id) {
    const s = lvFind(id); if (!s) return;
    F.confirm('Cancel Live Session', `"${s.title}" (${ts(s.startsAt)}) is cancelled: the Discord event is deleted and the announcement says Cancelled.`, 'Cancel Session', true).then((y) => {
      if (y) F.api(API + 'live/cancel', { id: s.id }).then(() => { toast('Session cancelled'); load(LV, LV, true); }).catch((e) => toast(e.message));
    });
  }

  // ---------- Ticket Transcripts ----------
  const trPath = () => 'ops/transcripts' + (S.tr === 'all' ? '' : '?status=' + S.tr);
  function trRow(t) {
    return [`<b>${esc(t.name || 'Ticket')}</b>${t.userId ? `<div class="hint">${UL('View Trader', t.userId)}</div>` : ''}${t.note ? `<div class="hint cm-warnt">${esc(t.note)}</div>` : ''}`,
      b(t.status === 'open' ? 'Open' : 'Closed', t.status === 'open' ? 'draft' : 'plain'), `<span class="hint nw">${esc(ts(t.openedAt))}</span>`, `<span class="hint nw">${esc(ts(t.closedAt))}</span>`,
      `<span class="mono">${num(t.messages || 0)}</span>${t.truncated ? '<div class="hint">First 2,000 only</div>' : ''}`, `<button class="pill sm" data-act="trOpen" data-id="${esc(t.id)}">View</button>`];
  }
  function trTile(x) {
    if (!x) return '';
    return tiles([['Ticket Satisfaction', x.rate == null ? 'No Answers Yet' : x.rate + '%', x.rate == null ? `${num(x.sent || 0)} follow-up${x.sent === 1 ? '' : 's'} sent` : `${num(x.up)} of ${num(x.answered)} said it solved it`]], 't4');
  }
  function vTr() {
    return view('Ticket Transcripts', 'Saved copies of closed Discord support tickets. Kept for one year and deleted with the trader\'s personal data. Files are listed by name only.', 'tr:' + S.tr, trPath(), (d) =>
      `${trTile(d.satisfaction)}<div class="card m0"><div class="ch lgf">${seg('tr', [['all', 'All'], ['open', 'Open'], ['closed', 'Closed']])}</div>${ctable(['Ticket', 'Status', 'Opened', 'Closed', ['Messages', 'num'], ''], (d.tickets || []).map(trRow), 'No tickets saved yet.')}</div>`);
  }
  function trDrawer(id) {
    const x = load('tr#' + id, 'ops/transcript?id=' + encodeURIComponent(id));
    let body;
    if (x.st === 'load') body = '<div class="empty cm-load" role="status"><i class="cm-spin" aria-hidden="true"></i>Loading…</div>';
    else if (x.st === 'err') body = `<div class="empty cm-err" role="alert"><b>Could Not Load This</b><p class="hint">${esc(x.err)}</p>${retry('tr#' + id)}</div>`;
    else {
      const t = x.d || {}; const M = t.messages || [];
      body = `<p class="hint" style="margin:0">${esc(t.status === 'open' ? 'Open' : 'Closed')} · Opened ${esc(ts(t.openedAt))}${t.closedAt ? ' · Closed ' + esc(ts(t.closedAt)) : ''} · ${num(M.length)} ${M.length === 1 ? 'message' : 'messages'}${t.truncated ? ' (first 2,000 only)' : ''}</p>${t.note ? `<p class="cm-warnt" role="status">${esc(t.note)}</p>` : ''}`
        + (M.length ? `<div class="cm-msgs">${M.map((m) => `<div class="cm-msg"><div class="cm-mh"><b>${esc(m.username || m.author_id || 'Unknown')}</b>${m.bot ? ' ' + b('Bot', 'plain') : ''}<span class="hint">${esc(ts(m.at))}</span></div>${m.content ? `<div class="cm-mt">${esc(m.content)}</div>` : '<div class="hint">No text</div>'}${(m.files || []).length ? `<div class="hint">Files: ${m.files.map((f) => esc(f)).join(', ')}</div>` : ''}</div>`).join('')}</div>` : '<div class="empty">No messages were saved.</div>');
    }
    return { title: 'Ticket Transcript', wide: true, body };
  }

  // ---------- Scam Flags ----------
  const flPath = () => 'safety/list' + (S.fl === 'all' ? '' : '?status=' + S.fl);
  const KIND = { impersonation: 'Possible Impersonation', banned_link: 'Banned Trader Joined' };
  function flRow(f) {
    const d = f.detail || {};
    const det = [d.reason, d.name ? 'Name: ' + d.name : '', d.staff ? 'Looks like ' + d.staff : ''].filter(Boolean).map((t) => `<div class="hint">${esc(t)}</div>`).join('');
    const acts = f.status === 'open' ? `<div class="il"><button class="pill sm" data-act="flDismiss" data-id="${f.id}">Dismiss</button><button class="pill sm" data-act="flAction" data-id="${f.id}">Mark Actioned</button></div>` : '';
    return [`<b>${esc(KIND[f.kind] || f.kind)}</b>${det}`, `${f.username ? esc(f.username) : '<span class="hint">Name removed</span>'}${f.discord_id ? `<div class="hint mono">${esc(f.discord_id)}</div>` : ''}${f.user_id ? `<div class="hint">${UL('View Trader', f.user_id)}</div>` : ''}`,
      badge(FLB, f.status), `<span class="hint nw">${esc(ts(f.created_at))}</span>${f.resolved_at ? `<div class="hint nw">Resolved ${esc(ts(f.resolved_at))}</div>` : ''}`, f.note ? `<span class="hint">${esc(f.note)}</span>` : '', acts];
  }
  function vFl() {
    return view('Scam Flags', 'Discord accounts the bot flagged: names that look like staff, and linked accounts of banned traders. Flag only: nobody is kicked, banned or messaged for you.', 'fl:' + S.fl, flPath(), (d) =>
      `${tiles([['Open Flags', num(d.open || 0), 'Waiting for a review', d.open ? 'warnt' : '']], 't4')}<div class="card m0"><div class="ch lgf">${seg('fl', [['open', 'Open'], ['dismissed', 'Dismissed'], ['actioned', 'Actioned'], ['all', 'All']])}</div>${ctable(['Flag', 'Discord Account', 'Status', 'Flagged', 'Note', ''], (d.flags || []).map(flRow), S.fl === 'open' ? 'No open flags.' : 'No flags here.')}</div>`);
  }
  function flResolve(id, act) {
    const dis = act === 'dismiss';
    F.form({ title: dis ? 'Dismiss Flag' : 'Mark Flag Actioned', intro: dis ? 'You checked it and it is fine. It stays dismissed unless the name changes.' : 'You dealt with this account in Discord. Nothing is done there from here.', ok: dis ? 'Dismiss' : 'Mark Actioned',
      fields: [{ k: 'note', label: 'Note', type: 'textarea', rows: 3, max: 500, req: 'Add a short note.' }] }).then((v) => {
      if (v) F.api(API + 'safety/' + act, { id: Number(id), note: v.note }).then(() => { toast(dis ? 'Flag dismissed' : 'Flag marked actioned'); Object.keys(D).forEach((k) => { if (k.indexOf('fl:') === 0 && k !== 'fl:' + S.fl) delete D[k]; }); load('fl:' + S.fl, flPath(), true); }).catch((e) => toast(e.message));
    });
  }

  const APP = { title: 'Community',
    areas: [{ h: 'Discord' }, { id: 'gw', n: 'Giveaways', tabs: [['gw', 'Giveaways']] }, { id: 'live', n: 'Live Sessions', tabs: [['live', 'Live Sessions']] }, { id: 'tr', n: 'Ticket Transcripts', tabs: [['tr', 'Ticket Transcripts']] }, { id: 'fl', n: 'Scam Flags', tabs: [['fl', 'Scam Flags']] }],
    views: { gw: vGw, live: vLive, tr: vTr, fl: vFl },
    click: (a, el, id, k) => { switch (a) {
      case 'reload': { const x = D[id]; if (x) { x.st = ''; } return 1; }
      case 'gwNew': gwNew(); return 0;
      case 'gwCancel': gwCancel(id); return 0;
      case 'gwDraw': gwDraw(id); return 0;
      case 'gwRedraw': gwRedraw(id, k); return 0;
      case 'lvNew': lvNew(); return 0;
      case 'lvEdit': lvEdit(id); return 0;
      case 'lvCancel': lvCancel(id); return 0;
      case 'trOpen': S.drawer = { k: 'tr', id }; return 1;
      case 'flDismiss': flResolve(id, 'dismiss'); return 0;
      case 'flAction': flResolve(id, 'action'); return 0;
      default: return 0; } },
    drawer: (d) => (d.k === 'tr' ? trDrawer(d.id) : null) };
  // ===== shared admin kit (part B: shell, render, events) =====
  const AREAS = APP.areas;
  const areaOf = (v) => AREAS.find((x) => x.tabs && x.tabs.some((t) => t[0] === v)) || AREAS.find((x) => x.tabs);
  const lastTab = {};
  if (!S.view) S.view = AREAS.find((x) => x.tabs).tabs[0][0];
  const badgeOf = (f) => { const c = f && f(); return c == null || c === 0 ? null : c; };
  const navHtml = () => { const c = areaOf(S.view); return AREAS.map((x) => { if (x.h) return `<h6>${x.h}</h6>`; const n = badgeOf(x.b); return `<button class="ni ${c === x ? 'on' : ''}" data-act="area" data-k="${x.id}">${x.n}${n != null ? `<i class="${x.bad ? 'bad' : ''}">${n}</i>` : ''}</button>`; }).join(''); };
  const mnavHtml = () => { const c = areaOf(S.view); let o = ''; let open = false; AREAS.forEach((x) => { if (x.h) { if (open) o += '</optgroup>'; o += `<optgroup label="${x.h}">`; open = true; } else { const n = badgeOf(x.b); o += `<option value="a:${x.id}" ${c === x ? 'selected' : ''}>${x.n}${n != null ? ' (' + n + ')' : ''}</option>`; } }); return o + (open ? '</optgroup>' : ''); };
  const subtabs = () => { const x = areaOf(S.view); lastTab[x.id] = S.view; if (x.tabs.length < 2) return ''; return `<div class="subt" role="tablist" aria-label="${x.n}">${x.tabs.map((t) => { const n = badgeOf(t[2]); return `<button role="tab" aria-selected="${S.view === t[0]}" class="${S.view === t[0] ? 'on' : ''}" data-act="go" data-v="${t[0]}">${t[1]}${n != null ? `<i class="${t[3] ? 'bad' : ''}">${n}</i>` : ''}</button>`; }).join('')}</div>`; };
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
    if (el.id === 'mnavsel') { const x = AREAS.find((y) => 'a:' + y.id === el.value); if (!x) return; F.markFrom(S.view); S.view = lastTab[x.id] || x.tabs[0][0]; F.mark(S.view, true); S.drawer = null; render(); const m = root.querySelector('.main'); if (m) m.scrollTop = 0; return; }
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
  function ROUTE(hv, P) { if (APP.views[hv]) S.view = hv; if (APP.route) APP.route(hv, P); }
  // deep links: Board.dc.html#view?key=value
  const DEEP = () => { try { const raw = decodeURIComponent((location.hash || '').slice(1)); if (!raw) return; const [hv, hq] = raw.split('?'); const P = {}; (hq || '').split('&').forEach((kv) => { const [k, v] = kv.split('='); if (k) P[k] = v || ''; }); ROUTE(hv, P); } catch (e) { /* no deep link */ } };
  DEEP();
  window.addEventListener('hashchange', () => { if (!root.isConnected) return; if ('drawer' in S) S.drawer = null; DEEP(); render(); const mm = root.querySelector('.main'); if (mm) mm.scrollTop = 0; });
  if (APP.tick) { const tk = setInterval(() => { if (!root.isConnected) { clearInterval(tk); return; } APP.tick(); }, 3000); }
  render();

}
