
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
  // ===== Trading Engine (Paper Trading Engine, /api/admin/pte/*) ===== /*LIVE*/
  const F = window.FSG; const BO = F.BO;
  // One request. A route the server does not have yet answers 404 "Not found": shown as Not Available Yet, never as a fault.
  async function call(path, body) {
    let res; try { res = await fetch('/api/admin/pte' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' }); } catch (e) { return { ok: false, error: 'Could not reach the server. Check your connection and try again.' }; }
    let j = null; try { j = await res.json(); } catch (e) { /* empty */ }
    if (res.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return { ok: false, error: 'Log in again.' }; }
    if (res.ok) return { ok: true, data: j || {} };
    const err = ((j && j.error) || 'Something went wrong. Try again.') + (j && j.uncertain ? ' It may still have happened, so check before trying again.' : '');
    if (res.status === 404 && err === 'Not found') return { ok: false, missing: true, error: 'This part of the trading engine controls is not available on the server yet.' };
    return { ok: false, error: err, uncertain: !!(j && j.uncertain) };
  }
  const D = { status: null, deliveries: null, flags: null, usage: null, rate: null, recon: null, opening: null, cap: null };
  const PATHS = { status: '/status', deliveries: '/deliveries', flags: '/flags', usage: '/usage', rate: '/rate', recon: '/reconcile', opening: '/provision', cap: '/capacity' };
  // Read from our own database: shown whether or not the engine is connected
  const LOCALK = ['recon', 'opening', 'cap'];
  const typing = () => { const a = document.activeElement; return !!a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
  async function load(k, quiet) { const x = await call(PATHS[k]); if (!x.ok && quiet && D[k] && D[k].ok) return; D[k] = x; if (!(quiet && (S.drawer || typing()))) render(); }
  // The status comes first: with no engine connected the other lists are not asked for
  const off = () => !!(D.status && D.status.ok && D.status.data.connected === false);
  const admin = F.can(); const risk = F.can('risk');
  const loadAll = async () => { await load('status'); LOCALK.forEach((k) => load(k)); if (!off()) Object.keys(PATHS).filter((k) => k !== 'status' && !LOCALK.includes(k) && (k !== 'flags' || risk)).forEach((k) => load(k)); };
  setTimeout(loadAll, 0);
  setInterval(() => { if (root.isConnected) load('status', true); }, 30000);
  // request rate: memory only on the server, so every 10 s is cheap
  setInterval(() => { if (root.isConnected && !off()) load('rate', true); }, 10000);
  // stream capacity: memory and kv only on the server, so every 10 s is cheap too
  setInterval(() => { if (root.isConnected) load('cap', true); }, 10000);
  const list = (x, k) => (Array.isArray(x) ? x : (x && (x[k] || x.rows || x.items)) || []);
  const st = () => (D.status && D.status.ok ? D.status.data : {});
  const eng = (k) => (st().engine || {})[k] || null;
  const hook = () => ((eng('webhook') || {}).ok ? eng('webhook').data : null);
  const local = () => st().local || {};
  const mode = () => (st().mode || {}).mode || null;
  const MODES = { off: 'Off', staff: 'Staff Only', all: 'Everyone' };
  const partB = (p, good, bad) => (!p ? '—' : p.ok && p.data && p.data.offered === false ? `${b('Not Offered')} <span class="hint">The engine does not offer this check.</span>` : p.ok ? b(good, 'live') : b(bad, 'err'));
  // The secret itself is never shown: only whether one is saved
  const secretWord = () => (st().secretSaved == null ? '—' : st().secretSaved ? 'Saved' : 'Not set');
  const num2 = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('en-US'));
  const at = (t) => (t ? F.when(t) : '—');
  const word = (s) => String(s || '').replace(/_/g, ' ').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const onlyAdmins = (what) => `<p class="hint">Only admins can ${what}.</p>`;
  // Loading, not available and error states of one part of the page; '' when there is data to show
  const gate = (k, what) => { const x = D[k]; if (k !== 'status' && !LOCALK.includes(k) && off()) return cb('<div class="empty">Connect the trading engine to see this.</div>'); if (!x) return cb(`<div class="empty">Loading ${what}…</div>`); if (x.ok) return ''; return cb(`<div class="empty"><b>${x.missing ? 'Not Available Yet' : 'Could Not Load'}</b><p class="hint">${esc(x.error)}</p><p><button class="pill sm" data-act="reload" data-k="${k}">Try Again</button></p></div>`); };
  const gcard = (title, lab, k, what, body, extra = '') => card(title, lab, gate(k, what) || body(), extra);
  // ---------- views ----------
  function vStatus() {
    const head = ph('Trading Engine', 'The paper trading engine that runs orders, fills, margin and rule checks for new prop accounts.', `<button class="pill" data-act="refresh">Refresh</button>${admin ? XL('Settings', 'int', 'Engine Keys', 'pill') : ''}`);
    const g = gate('status', 'the engine status'); if (g) return head + `<div class="card m0">${g}</div>`;
    const s = st(); const h = hook() || {}; const L = local(); const inbox = L.inbox || {}; const rs = eng('restrictions'); const ctl = rs && rs.ok ? list(rs.data, 'restrictions') : [];
    const failed = ['health', 'ready', 'webhook', 'restrictions'].map((k) => eng(k)).find((p) => p && !p.ok);
    const note = s.connected === false ? '<div class="stbar warn"><i></i><b>Engine Not Connected</b><span class="hint">Add the Base URL, API Key and API Secret under Settings, Integrations, Trading Engine, and turn it on.</span></div>' : failed ? `<div class="stbar bad"><i></i><b>Engine Check Failed</b><span class="hint">${esc(failed.error || '')}</span></div>` : '';
    const counts = (o, empty) => (Object.keys(o || {}).length ? kv(Object.entries(o).map(([k, n]) => [esc(word(k)), num2(n)])) : `<div class="empty">${empty}</div>`);
    return `${head}${note}
      ${tiles([['New Accounts', MODES[mode()] || '—', 'Who gets the new engine', '', 'mode'], ['Waiting Webhooks', num2(h.pending), h.lastDeliveredAtMs ? 'Last delivered ' + esc(at(h.lastDeliveredAtMs)) : 'Nothing delivered yet', '', 'webhook'], ['Dead Webhooks', num2(h.dead), 'Gave up after retries', h.dead ? 'bad' : '', 'webhook'], ['Events to Apply', num2(inbox.open), inbox.retrying ? num2(inbox.retrying) + ' being retried' : 'Received, waiting to be applied']])}
      <div class="two">${card('Connection', '', cb(kv([['Environment', esc(word(s.environment) || '—')], ['Engine Health', partB(eng('health'), 'Healthy', 'Failing')], ['Engine Ready', partB(eng('ready'), 'Ready', 'Not Ready')], ['Tenant ID', s.tenantSet ? 'Saved' : 'Not set'], ['Webhook Secret', secretWord()]])))}
      ${card('Accounts on the Engine', '', cb(counts(L.accounts, 'No accounts on the engine yet.')))}</div>
      ${card('Account Opening Queue', L.provisionOldest ? 'Oldest waiting: ' + esc(F.ago(L.provisionOldest)) : '', cb(counts(L.provision, 'Nothing in the queue.')), openRows().length ? `<button class="pill sm" style="margin-left:auto" data-act="go" data-v="opening">${num2(openRows().length)} Need a Person</button>` : '')}
      ${vRate()}
      ${vCap()}
      ${vDiag()}
      ${card('Trading Restrictions', 'Set by us or by the engine operator', ctl.length ? table(['Mode', 'Market', 'Set By', 'Reason', 'Since'], ctl.map((c) => [b(word(c.mode), c.mode === 'CLOSE_ONLY' ? 'draft' : 'err'), esc(c.instrumentId || 'All Markets'), esc(c.setBy === 'OPERATOR' ? 'Engine Operator' : 'FundedSky') + (c.allPlatforms ? ' · all platforms' : ''), esc(c.reason || ''), c.tsUs ? at(c.tsUs / 1000) : '—']), { cls: 'wrapm' }) : cb(`<div class="empty">${rs && rs.ok ? 'No restrictions. All markets are open.' : 'Not reported.'}</div>`))}`;
  }
  // ---------- request rate: engine calls in the last 60 s (limit about 20 a second), 429s on both sides, the ticker stream ----------
  function vRate() {
    const x = D.rate; if (!x || !x.ok || !x.data.engine) return '';
    const e = x.data.engine; const o = x.data.ours || {}; const sm = x.data.stream || {};
    const P = e.byPrio60 || [0, 0, 0, 0]; const q = (e.queued || []).reduce((a, n) => a + n, 0);
    const ourBy = Object.entries(o.byName || {}).map(([k, n]) => esc(k) + ' ' + num2(n)).join(' · ');
    const streamB = sm.live ? b('Live', 'live') : b(sm.markets ? 'Not Live' : 'No Markets', sm.markets ? 'err' : 'draft');
    return card('Request Rate', 'Last 60 seconds', cb(kv([
      ['Platform Requests', num2(e.sent60) + ' <span class="hint">' + esc(String(e.perSec)) + ' a second on average, peak ' + num2(e.peakPerSec) + ', cap ' + num2(e.rate) + '</span>', e.peakPerSec > e.rate ? 'bad' : ''],
      ['By Priority', '<span class="hint">Trading ' + num2(P[0]) + ' · Accounts ' + num2(P[1]) + ' · Market Data ' + num2(P[2]) + ' · Background ' + num2(P[3]) + (q ? ' · waiting ' + num2(q) : '') + '</span>'],
      ['Traders\' Own Requests', num2((e.traders || {}).sent60 || 0) + ' <span class="hint">' + num2((e.traders || {}).buckets || 0) + ((e.traders || {}).buckets === 1 ? ' trader' : ' traders') + ', busiest ' + num2((e.traders || {}).peakPerSec || 0) + ' a second (each trader has their own limit)</span>'],
      ['Engine 429s', num2(e.engine429_60 + ((e.traders || {}).engine429_60 || 0) + ((e.other || {}).engine429_60 || 0)), e.engine429_60 || (e.traders || {}).engine429_60 ? 'bad' : ''],
      ['Dropped While Waiting', num2(e.shed60 + ((e.traders || {}).shed60 || 0)), e.shed60 || (e.traders || {}).shed60 ? 'bad' : ''],
      ['Our 429s to Traders', num2(o.total || 0) + (ourBy ? ' <span class="hint">' + ourBy + '</span>' : ''), o.total ? 'bad' : ''],
      ['Ticker Stream', streamB + ' <span class="hint">' + num2(sm.tickerFrames60 || 0) + ' frames · ' + num2(sm.fresh || 0) + ' of ' + num2(sm.markets || 0) + ' markets fresh' + (sm.lastTickerFrameAt ? ' · last ' + esc(F.ago(sm.lastTickerFrameAt)) : '') + '</span>']
    ])));
  }
  // ---------- stream capacity: how many engine accounts get live updates over the engine's WebSocket (server/pte/capacity.js) ----------
  const CAPLVL = { ok: ['Room Left', 'live'], warn: ['Filling Up', 'draft'], critical: ['Almost Full', 'err'], full: ['Full', 'err'] };
  const CAPSRC = { saved: 'Set Here', env: 'Server Setting', default: 'Engine Default' };
  const CAPF = [['connections', 'Connections', 'How many connections the engine allows our platform login. Market data uses some of them too.'], ['accounts', 'Accounts per Connection', 'How many accounts the engine allows on one connection.'], ['reserve', 'Kept for Market Data', 'Connections accounts never use, so prices, books and charts keep working.'], ['warnPct', 'Alert At (%)', 'Risk gets an alert when this share of the room is used.']];
  function vCap() {
    const x = D.cap; if (!x) return ''; if (!x.ok) return gcard('Stream Capacity', '', 'cap', 'stream capacity', () => '');
    const c = x.data; const L = c.limits || {}; const now = c.live || c.last || null; const lv = CAPLVL[(now && now.level) || 'ok'] || CAPLVL.ok;
    const src = [...new Set(Object.values(c.source || {}))].map((k) => CAPSRC[k] || k).join(', ');
    const use = now ? `${num2(now.used)} of ${num2(now.cap)} <span class="hint">${esc(String(now.pct))}% used${c.live ? '' : now.at ? ', as of ' + esc(F.ago(now.at)) : ''}</span>` : `<span class="hint">No engine accounts followed on this server yet. Room for ${num2(c.cap)}.</span>`;
    const body = cb(`${kv([
      ['Accounts Followed Live', use + (now ? ' ' + b(lv[0], lv[1]) : ''), now && (now.level === 'critical' || now.level === 'full') ? 'bad' : ''],
      ['Waiting for Room', num2(now ? now.waiting : 0) + (now && now.waiting ? ' <span class="hint">Their trades reach us late, only through catch-up reads</span>' : ''), now && now.waiting ? 'bad' : ''],
      ['Connections', `${now ? num2(now.poolConns) + ' of ' : ''}${num2(L.connections)} <span class="hint">${num2(L.connections - L.reserve)} for accounts, ${num2(L.reserve)} kept for market data</span>`],
      ['Accounts per Connection', num2(L.accounts)],
      ['Alert At', `${num2(L.warnPct)}% <span class="hint">and again at ${num2(c.critPct)}% and when full</span>`],
      ['Set By', esc(src || '—') + (c.changed ? ` <span class="hint">Changed ${esc(at(c.changed.at))}${c.changed.byName ? ' by ' + esc(c.changed.byName) : ''}${c.changed.reason ? ': ' + esc(c.changed.reason) : ''}</span>` : '')]
    ])}<p class="hint" style="margin-top:12px">The engine's default is 20 connections of 200 accounts for our platform login, shared with market data. Raise these only to what the engine team has agreed: the engine refuses anything above it.</p>${admin ? `<div class="edact" style="margin-top:14px"><button class="pill pri" data-act="askCap">Change Limits</button>${c.changed ? '<button class="pill" data-act="askCapReset">Use Defaults</button>' : ''}</div>` : onlyAdmins('change the stream limits')}`);
    return card('Stream Capacity', 'Live account updates from the engine', body);
  }
  const capFields = (d) => `<div class="fg">${CAPF.map(([k, l, h]) => { const r = ((D.cap && D.cap.ok && D.cap.data.ranges) || {})[k] || [0, 1000]; return `<div class="srow"><span><label for="cap-${k}">${l}</label><small class="hint" style="display:block;margin-top:2px">${h}</small></span><input id="cap-${k}" type="number" inputmode="numeric" min="${r[0]}" max="${r[1]}" step="1" value="${esc(String(d.vals[k]))}" data-fld="${k}" style="width:100px;flex:none"></div>`; }).join('')}</div>`;

  // ---------- diagnostics (admins): what the engine lists, what Trade shows, and one raw read per market endpoint ----------
  const DG = { x: null, busy: false };
  async function runDiag() { if (DG.busy) return; DG.busy = true; render(); DG.x = await call('/diagnostics'); DG.busy = false; render(); }
  const countLine = (o) => { const e = Object.entries(o || {}); return e.length ? e.map(([k, n]) => `${esc(k)} <span class="hint">${num2(n)}</span>`).join(' · ') : '—'; };
  const probeCell = (p, candles) => (!p ? '—' : p.ok ? `${b('OK', 'live')} <span class="hint">${num2(p.rows)} ${p.rows === 1 ? 'row' : 'rows'}${candles ? ', ' + num2(p.usable) + ' usable' : ''}${p.feedState ? ', feed ' + esc(p.feedState) : ''} · ${num2(p.ms)} ms</span>` : `${b(esc((p.status || 'No Answer') + ' ' + (p.code || '')), 'err')}<div class="hint" style="word-break:break-word">${esc(p.detail || p.message || '')}</div>`);
  const pre = (v) => `<pre class="mono" style="white-space:pre-wrap;word-break:break-all;font-size:12px;margin:8px 0 0;max-height:320px;overflow:auto">${esc(JSON.stringify(v, null, 2))}</pre>`;
  function vDiag() {
    if (!admin || st().connected === false) return '';
    const btn = `<button class="pill sm" data-act="runDiag" ${DG.busy ? 'disabled' : ''}>${DG.busy ? 'Running…' : 'Run Diagnostics'}</button>`;
    const x = DG.x; let body;
    if (DG.busy && !x) body = cb('<div class="empty">Reading the engine… This takes a few seconds.</div>');
    else if (!x) body = cb('<p class="hint">Reads the engine\'s instrument list, shows which markets Trade offers and why the others are left out, and reads the ticker, book, trades and candles of Bitcoin and three other markets exactly as Trade does. Nothing is changed.</p>');
    else if (!x.ok) body = cb(`<p class="dn" role="alert">${esc(x.error)}</p>`);
    else if (x.data.connected === false) body = cb('<div class="empty">Connect the trading engine first.</div>');
    else {
      const d = x.data; const groups = {};
      // which instrument field carried a logo, on how many instruments, and why any were refused (server/pte/logos.js describe)
      const logoLine = (k) => (!k ? '—' : k.logoField ? `<span class="mono">${esc(k.logoField)}</span> on ${num2(k.withLogo)} of ${num2(k.total)}${Object.keys(k.sources || {}).length ? ` <span class="hint">· ${esc(Object.entries(k.sources).map(([r, n]) => r + (/engine base/.test(r) && k.engineBase ? ' (' + k.engineBase + ')' : '') + ' ' + n).join(', '))}</span>` : ''}${Object.keys(k.refused || {}).length ? ` <span class="hint">· refused: ${esc(Object.entries(k.refused).map(([r, n]) => r + ' ' + n).join(', '))}</span>` : ''}` : `<span class="hint">None found (checked ${esc((k.checked || []).join(', '))}; fields: ${esc((k.fields || []).join(', '))})</span>`);
      (d.unmapped || []).forEach((u) => { const g = groups[u.reason] = groups[u.reason] || []; g.push(u.pteId); });
      const gRows = Object.entries(groups).sort((a, c) => c[1].length - a[1].length).map(([r, idsL]) => [esc(r), num2(idsL.length), `<span class="mono hint" style="word-break:break-all">${esc(idsL.slice(0, 6).join(', '))}${idsL.length > 6 ? ' …' : ''}</span>`]);
      const probes = (d.probes || []).map((p) => [`<b>${esc(p.id)}</b><div class="mono hint">${esc(p.pteId || '')}${p.status && p.status !== 'TRADING' ? ' · ' + esc(p.status) : ''}</div>`].concat(p.error ? [`<span class="dn">${esc(p.error)}</span>`, '', '', ''] : [probeCell(p.ticker), probeCell(p.book), probeCell(p.trades), probeCell(p.candles, true) + (p.candlesAlt ? `<div class="hint">From/to form: ${probeCell(p.candlesAlt, true)}</div>` : '')]));
      body = `${d.error ? `<div class="stbar bad"><i></i><b>Instrument List Failed</b><span class="hint">${esc((d.error.status || '') + ' ' + (d.error.code || '') + ' ' + (d.error.detail || d.error.message || ''))}</span></div>` : ''}
        ${cb(kv([['Instruments Listed', num2(d.engineCount)], ['Markets in Trade', num2(d.mappedCount), d.mappedCount ? '' : 'bad'], ['Left Out', num2((d.unmapped || []).length), (d.unmapped || []).length ? 'bad' : ''], ['Kinds', countLine(d.kinds)], ['Quotes', countLine(d.quotes)], ['Statuses', countLine(d.statuses)], ['Logos', logoLine(d.instrumentKeys)], ['Ran', at(d.ranAt) + ' · ' + num2(d.ms) + ' ms']]))}
        <div class="ch"><h3>Market Reads</h3><span class="lab">Same requests Trade sends</span></div>${table(['Market', 'Ticker', 'Book', 'Trades', 'Candles (1h)'], probes, { cls: 'wrapm', empty: 'No market to read.' })}
        <div class="ch"><h3>Left Out of Trade</h3><span class="lab">Grouped by reason</span></div>${table(['Reason', ['Count', 'num'], 'Engine IDs'], gRows, { cls: 'wrapm', empty: 'Every listed instrument is in Trade.' })}
        ${cb(`<details><summary>First 3 Instruments as Listed</summary>${pre(d.sample || [])}</details><details style="margin-top:8px"><summary>Markets in Trade (${num2((d.mapped || []).length)})</summary>${pre((d.mapped || []).map((m) => m.id + ' -> ' + m.pteId + (m.status !== 'TRADING' ? ' (' + m.status + ')' : '')))}</details><details style="margin-top:8px"><summary>Market Reads in Full</summary>${pre(d.probes || [])}</details>`)}`;
    }
    return card('Diagnostics', 'Admins only', body, `<span style="margin-left:auto">${btn}</span>`);
  }
  function vMode() {
    const m = mode(); const v = st().mode || {};
    return `${ph('Rollout', 'Choose which newly opened prop accounts use this engine. Accounts that are already open stay where they are.')}
      ${gcard('New Accounts Use the Trading Engine', '', 'status', 'the current setting', () => cb(`<div class="fl"><div class="seg">${Object.entries(MODES).map(([k, l]) => `<button class="${m === k ? 'on' : ''}" data-act="askMode" data-v="${k}" aria-pressed="${m === k}" ${admin ? '' : 'disabled'}>${l}</button>`).join('')}</div><span class="hint">${m === 'all' ? 'Every new prop account is opened on the engine.' : m === 'staff' ? 'Only accounts opened for staff are opened on the engine.' : 'No new account is opened on the engine.'}</span></div>${v.at ? `<p class="hint">Last changed ${esc(at(v.at))}${v.byName ? ' by ' + esc(v.byName) : ''}${v.reason ? ': ' + esc(v.reason) : ''}</p>` : ''}${admin ? '' : onlyAdmins('change the rollout')}`))}`;
  }
  function vWebhook() {
    const h = hook(); const p = eng('webhook'); const rows = D.deliveries && D.deliveries.ok ? list(D.deliveries.data, 'deliveries') : [];
    const body = () => { const w = h || {}; return cb(`${p && !p.ok ? `<p class="dn">${esc(p.error || '')}</p>` : ''}${kv([['Address', w.url ? `<span class="mono" style="word-break:break-all">${esc(w.url)}</span>` : h ? 'Not registered' : '—'], ['Webhook Secret', secretWord()], ['Waiting', num2(w.pending)], ['Dead', num2(w.dead), w.dead ? 'bad' : ''], ['Last Delivered', at(w.lastDeliveredAtMs)], ['Daily Resets', w.dayRolled === true ? 'On' : w.dayRolled === false ? 'Off: Register Webhook to turn on' : '—', w.dayRolled === false && w.url ? 'bad' : '']].concat(w.previousSecretValidUntilMs ? [['Old Secret Works Until', at(w.previousSecretValidUntilMs)]] : []))}${risk ? `<div class="edact" style="margin-top:14px">${admin ? '<button class="pill pri" data-act="askRegister">Register Webhook</button>' : ''}<button class="pill" data-act="askTest">Send Test</button></div>` : ''}${admin ? '' : onlyAdmins('register the webhook')}`); };
    return `${ph('Webhook', 'Messages the engine sends to FundedSky when something happens on an account.')}
      ${gcard('Our Webhook', '', 'status', 'the webhook', body)}
      ${gcard('Deliveries', rows.length ? 'Newest first' : '', 'deliveries', 'deliveries', () => (rows.length ? table(['Event', 'Account', 'Status', ['Attempts', 'num'], 'Last Problem', 'Delivered', ''], rows.map((d) => [`<b>${esc(word(d.type))}</b>`, `<span class="mono">${esc((d.fs && d.fs.account) || d.accountId || '—')}</span>`, d.status === 'DELIVERED' ? b('Delivered', 'live') : d.status === 'DEAD' ? b('Dead', 'err') : b('Waiting', 'draft'), num2(d.attempts), `<span class="hint">${esc(d.lastError || '—')}</span>`, at(d.deliveredAtMs), d.status === 'DEAD' && risk ? `<button class="pill sm" data-act="askRedrive" data-id="${esc(d.id)}">Redrive</button>` : ''])) : cb('<div class="empty">No deliveries yet.</div>')))}`;
  }
  const ACTS = { CLOSE_ONLY: ['Close Only', 'The trader can close positions but cannot open new ones.'], OPEN: ['Open Trading', 'Removes our restriction, so the trader can open positions again.'], FLATTEN: ['Flatten', 'Closes every open position at market and keeps the account to closing only.'], CLOSE: ['Close Account', 'Closes the account for good and rejects any payout waiting on it. This cannot be undone.'] };
  // ---------- rule history of one account: what changed its terms on the engine. Read only ----------
  const RH = { acct: '', x: null };
  const RTYPE = { RULES_APPLIED: ['Applied', 'live'], RULES_SCHEDULED: ['Scheduled', 'draft'], RULES_CANCELLED: ['Cancelled', 'plain'], RULES_REJECTED: ['Rejected', 'err'], RULES_REPLAYED: ['Repeated', 'plain'] };
  const RACT = { APPLY_NOW: 'Change Now', NEXT_DAY: 'Change Next Day', CANCEL_CHANGE: 'Cancel a Change', PAUSE_TRADING: 'Pause Trading', RESUME_TRADING: 'Resume Trading' };
  async function loadRules(acct) {
    RH.acct = acct; RH.x = null; render();
    const x = await call('/account/' + encodeURIComponent(acct) + '/rules');
    if (RH.acct === acct) { RH.x = x; render(); }
  }
  // the address keeps the account, so a refresh or a shared link shows the same history
  const showRules = () => { const acct = ((root.querySelector('#acct') || {}).value || S.acct || '').trim(); S.acct = acct; if (!acct) { toast('Enter an account ID first.'); return; } history.replaceState(history.state, '', '#accounts?acct=' + encodeURIComponent(acct) + '&history=1'); loadRules(acct); };
  const termName = (k) => word(String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2'));
  const termVal = (v) => (v == null ? '<span class="hint">Default</span>' : `<span class="mono" style="word-break:break-all">${esc(v)}</span>`);
  const termPct = (v) => (v ? ` <span class="hint">${esc(v)}</span>` : '');
  // our staff by name, with the ground and the note; anything else as the engine recorded it
  const byWhy = (e) => { const sub = (e.by ? [e.category, e.note, e.automatic ? 'automatic' : ''] : [e.actor, e.automatic ? 'automatic' : '']).filter(Boolean).join(' · ');
    return `<span style="word-break:break-word">${esc(e.by || e.reason || '—')}</span>` + (sub ? `<div class="hint" style="word-break:${e.by ? 'break-word' : 'break-all'}">${esc(sub)}</div>` : ''); };
  function vRules() {
    if (!RH.acct) return '';
    const x = RH.x; const rows = x && x.ok ? x.data.rows || [] : [];
    let body;
    if (!x) body = cb('<div class="empty">Loading the rule history…</div>');
    else if (!x.ok) body = cb(`<div class="empty"><b>Could Not Load</b><p class="hint" role="alert">${esc(x.error)}</p><p><button class="pill sm" data-act="showRules">Try Again</button></p></div>`);
    else if (!rows.length) body = cb('<div class="empty">No rule changes. The account still has the rules it was opened with.</div>');
    else body = table(['When', 'Change', 'Result', ['Terms', 'dtd'], ['By and Why', 'dtd']], rows.map((e) => { const t = RTYPE[e.type] || [word(e.type), 'plain'];
      return [esc(at(e.at)) + (e.effectiveAt && e.effectiveAt - (e.at || 0) > 60000 ? `<div class="hint">Takes effect ${esc(at(e.effectiveAt))}</div>` : ''),
        `<b>${esc(RACT[e.action] || word(e.action) || '—')}</b>` + (e.version ? `<div class="hint">Version ${num2(e.version)}</div>` : ''),
        b(t[0], t[1]),
        e.changes.length ? e.changes.map((c) => `<div>${esc(c.name || termName(c.field))}: ${termVal(c.from)}${termPct(c.fromPct)} → ${termVal(c.to)}${termPct(c.toPct)}</div>`).join('') : e.type === 'RULES_REJECTED' && (e.code || e.detail) ? `<span class="hint">${esc(word(e.code))}${e.detail ? ' · ' + esc(e.detail) : ''}</span>` : '—',
        byWhy(e)]; }), { cls: 'rhist' });
    const lab = x && x.ok ? `<span class="mono">${esc(x.data.account || RH.acct)}</span> · ${x.data.more ? 'Oldest ' + num2(rows.length) + ' changes only' : 'Newest first'}` : `<span class="mono">${esc(RH.acct)}</span>`;
    return '<div style="margin-top:14px">' + card('Rule History', lab, body) + '</div>';
  }
  // ---------- change rules on one account (server/pte/rulesedit.js): admins and Risk. Always previewed first, then applied ----------
  const ruler = admin || risk;
  const CR = { acct: '', x: null };
  async function loadTerms(acct, quiet) {
    if (!quiet || CR.acct !== acct) { CR.acct = acct; CR.x = null; render(); }
    const x = await call('/account/' + encodeURIComponent(acct) + '/terms');
    if (CR.acct === acct) { CR.x = x; if (!(quiet && S.drawer)) render(); }
  }
  const showTerms = () => { const acct = ((root.querySelector('#acct') || {}).value || S.acct || '').trim(); S.acct = acct; if (!acct) { toast('Enter an account ID first.'); return; } history.replaceState(history.state, '', '#accounts?acct=' + encodeURIComponent(acct) + '&rules=1'); loadTerms(acct); };
  const RST = { previewed: ['Previewed', 'plain'], refused: ['Refused', 'err'], expired: ['Expired', 'plain'], sending: ['Sending', 'draft'], uncertain: ['Not Confirmed', 'warn'], scheduled: ['Scheduled', 'draft'], applied: ['Applied', 'live'], rejected: ['Rejected', 'err'], cancelled: ['Cancelled', 'plain'] };
  const ROP = { change: 'Change Rules', cancel: 'Cancel Scheduled Change', pause: 'Pause Trading', resume: 'Resume Trading', halt: 'Halt a Market', unhalt: 'Reopen a Market' };
  // an engine time in UTC (the engine's day starts at 00:00 UTC), with the viewer's own time after it
  const utcAt = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toUTCString().slice(5, 22) + ' UTC (' + at(t) + ')' : '—'; };
  const chLines = (list) => (list && list.length ? list.map((c) => `<div>${esc(c.n)}: <span class="mono">${esc(c.from)}</span> → <span class="mono">${esc(c.to)}</span></div>`).join('') : '—');
  const tradingWord = (v) => (v.operatorPaused ? b('Paused by Engine Operator', 'warn') : v.platformPaused ? b('Paused by FundedSky', 'warn') : v.pause === 'close_only' ? b('Close Only by FundedSky', 'warn') : v.mode && v.mode !== 'OPEN' ? b(v.payLock ? 'Close Only for a Payout' : 'Close Only (Account Controls)', 'warn') : b('Open', 'live'));
  // the reason staff pick (server/pte/rulesedit.js GROUNDS); needed to change, pause or halt
  const NEEDS_GROUND = ['change', 'pause', 'halt'];
  const groundName = (v, k) => ((v && v.grounds) || []).find((g) => g.k === k);
  function vTerms() {
    if (!CR.acct) return '';
    const x = CR.x; let body;
    if (!x) body = cb('<div class="empty">Loading the account\u2019s rules on the engine…</div>');
    else if (!x.ok) body = cb(`<div class="empty"><b>${x.missing ? 'Not Available Yet' : 'Could Not Load'}</b><p class="hint" role="alert">${esc(x.error)}</p><p><button class="pill sm" data-act="showTerms">Try Again</button></p></div>`);
    else {
      const v = x.data; const s = v.scheduled;
      const rows = v.terms.map((t) => [esc(t.n), esc(t.text)]).concat([['Trading', tradingWord(v)], ['Engine Status', esc(word(v.engineStatus) || '—')], ['Open Positions', num2(v.positions)], ['Rules Version', num2(v.rulesVersion)]]);
      const sched = s ? `<div class="note" style="margin-top:14px"><b>Scheduled Change</b> <span class="hint">${s.effectiveAt ? 'takes effect ' + esc(utcAt(s.effectiveAt)) : 'at the next UTC day'}</span>${chLines(s.changes)}${s.ours ? `<div class="hint" style="word-break:break-word">${esc(s.by || 'Staff')} · ${esc(s.reason || '')}</div>` : `<div class="hint">${s.byOperator ? 'Scheduled by the engine operator: only they can cancel it.' : 'Not made in Back Office.'}</div>`}${s.byOperator ? '' : '<p style="margin-top:10px"><button class="pill sm dng" data-act="askRules" data-k="cancel">Cancel Scheduled Change</button></p>'}</div>` : '';
      const halted = v.halted.length ? `<div style="margin-top:14px"><div class="hint" style="margin-bottom:6px">Halted Markets</div>${v.halted.map((m) => `<span class="b warn" style="margin:0 6px 6px 0">${esc(m.market)}</span><button class="pill sm" data-act="askRules" data-k="unhalt" data-id="${esc(m.id)}" style="margin:0 12px 6px 0">Reopen ${esc(m.market)}</button>`).join('')}</div>` : '';
      const acts = `<div class="edact" style="margin-top:14px"><button class="pill pri" data-act="askRules" data-k="change">Change Rules</button>${v.pause ? '<button class="pill" data-act="askRules" data-k="resume">Resume Trading</button>' : '<button class="pill dng" data-act="askRules" data-k="pause">Pause Trading</button>'}<button class="pill" data-act="askRules" data-k="halt">Halt a Market</button><button class="pill" data-act="showTerms">Refresh</button></div>`;
      const recent = v.recent.length ? '<div style="margin-top:14px">' + table(['When', 'Change', 'Result', ['Before → After', 'dtd'], ['By and Why', 'dtd']], v.recent.map((e) => { const t = RST[e.status] || [word(e.status), 'plain'];
        return [esc(at(Date.parse(e.at))) + (e.effectiveAt && e.status === 'scheduled' ? `<div class="hint">Takes effect ${esc(utcAt(e.effectiveAt))}</div>` : ''), `<b>${esc(ROP[e.op] || word(e.op))}</b>${e.when === 'next_day' ? '<div class="hint">Next UTC Day</div>' : ''}`, b(t[0], t[1]) + (e.code ? `<div class="hint">${esc(word(e.code))}</div>` : '') + (e.automatic ? '<div class="hint">At the day boundary</div>' : ''), chLines(e.changes), (e.categoryName ? `<div>${esc(e.categoryName)}</div>` : '') + `<span style="word-break:break-word">${esc(e.reason || '—')}</span><div class="hint">${esc(e.by || '—')}</div>`]; }), { cls: 'rhist' }) + '</div>' : '';
      body = cb(kv(rows) + sched + halted + acts + '<p class="hint" style="margin-top:12px">Every change is previewed on the engine first. Each preview and change is saved in the audit log with your name, the reason and your note. The trader gets a bell when a change is scheduled and when it takes effect, naming the reason, never your note. Stricter rules apply from the next UTC day.</p>') + recent;
    }
    const lab = x && x.ok ? `<span class="mono">${esc(x.data.account || CR.acct)}</span>` : `<span class="mono">${esc(CR.acct)}</span>`;
    return '<div style="margin-top:14px">' + card('Change Rules', lab, body) + '</div>';
  }
  // the rules drawer: form -> preview (the engine's answer) -> done. Typed values are kept on the drawer between renders
  const askRules = (op, id) => {
    const v = CR.x && CR.x.ok ? CR.x.data : null; if (!v) { toast('Load the account first.'); return 0; }
    const set = {}; v.terms.forEach((t) => { set[t.k] = t.value == null ? (t.off ? 0 : '') : t.value; });
    S.drawer = { id: 'rules', op, acct: v.account, step: 'form', when: op === 'change' ? 'auto' : 'now', set, market: id || '', category: '', reason: '', busy: false, err: '' }; return 1;
  };
  const grab = (d) => {
    if (d.step !== 'form') return;
    const v = CR.x && CR.x.ok ? CR.x.data : { terms: [] };
    v.terms.forEach((t) => { const el = root.querySelector('#rf-' + t.k); if (el) d.set[t.k] = el.value.trim(); });
    const m = root.querySelector('#rmkt'); if (m) d.market = m.value; const w = root.querySelector('#why'); if (w) d.reason = w.value.trim(); const g = root.querySelector('#rcat'); if (g) d.category = g.value;
  };
  async function previewRules() {
    const d = S.drawer; if (!d || d.busy) return; grab(d);
    if (NEEDS_GROUND.includes(d.op) && !d.category) { d.err = 'Pick the reason.'; render(); return; }
    if (d.reason.length < 3) { d.err = 'Write a note (at least 3 characters).'; render(); return; }
    if ((d.op === 'halt') && !d.market) { d.err = 'Pick a market.'; render(); return; }
    const v = CR.x.data; const set = {};
    if (d.op === 'change') v.terms.forEach((t) => { const now = t.value == null ? (t.off ? 0 : '') : t.value; if (String(d.set[t.k]) !== String(now) && d.set[t.k] !== '') set[t.k] = Number(d.set[t.k]); });
    if (d.op === 'change' && !Object.keys(set).length) { d.err = 'Change at least one rule.'; render(); return; }
    d.busy = true; d.err = ''; render();
    const x = await call('/account/' + encodeURIComponent(d.acct) + '/rules/preview', { op: d.op, category: NEEDS_GROUND.includes(d.op) ? d.category : undefined, when: ['change', 'unhalt'].includes(d.op) && d.when !== 'auto' ? d.when : undefined, set: d.op === 'change' ? set : undefined, market: ['halt', 'unhalt'].includes(d.op) ? d.market : undefined, reason: d.reason });
    d.busy = false; if (S.drawer !== d) return;
    if (!x.ok) { d.err = x.error; render(); return; }
    d.p = x.data; d.step = 'preview'; render();
  }
  async function applyRules() {
    const d = S.drawer; if (!d || d.busy || !d.p) return;
    d.busy = true; d.err = ''; render();
    const x = await call('/account/' + encodeURIComponent(d.acct) + '/rules/apply', { edit: d.p.edit, confirm: true });
    d.busy = false;
    if (!x.ok) { if (S.drawer === d) { d.err = x.error; render(); } else toast(x.error); loadTerms(d.acct, true); return; }
    if (S.drawer === d) { d.r = x.data; d.step = 'done'; render(); }
    toast(x.data.status === 'applied' ? 'Change made' : x.data.status === 'scheduled' ? 'Change scheduled' : x.data.status === 'rejected' ? 'The engine refused the change' : 'Sent');
    loadTerms(d.acct, true);
    // the engine's history shows the decision (Rule History)
    if (RH.acct === d.acct || x.data.status !== 'rejected') loadRules(d.acct);
  }
  const OUTB = { now: ['Applies Now', 'live'], next_day: ['Applies Next UTC Day', 'draft'], rejected: ['The Engine Would Refuse This', 'err'] };
  function rulesDrawer(d) {
    const v = CR.x && CR.x.ok ? CR.x.data : null; const title = ROP[d.op] || 'Change Rules';
    const err = d.err ? `<p class="dn" role="alert">${esc(d.err)}</p>` : '';
    if (d.step === 'done') {
      const r = d.r || {}; const t = RST[r.status] || [word(r.status), 'plain'];
      return { title, body: `<p>${b(t[0], t[1])}</p><p class="lead" role="status">${esc(r.text || '')}</p>${r.effectiveAt && r.status === 'scheduled' ? `<p class="hint">Takes effect ${esc(utcAt(r.effectiveAt))}.</p>` : ''}${chLines(d.p.changes)}<p class="hint" style="margin-top:12px">The Rule History below shows the engine\u2019s record.</p>`, foot: '<button class="pill pri" data-act="closeDrw">Done</button>' };
    }
    if (d.step === 'preview') {
      const p = d.p; const o = OUTB[p.outcome] || [word(p.outcome), 'plain'];
      const eff = p.outcome === 'next_day' && p.effectiveAt ? `<p class="hint">Expected at ${esc(utcAt(p.effectiveAt))}. The engine checks it again then and may still refuse it.</p>` : '';
      return { title, body: `<p>${b(o[0], o[1])}</p><p class="lead" role="status">${esc(p.text)}</p>${eff}<div style="margin-top:12px">${kv([['Account', `<span class="mono">${esc(d.acct)}</span>`], ['Rules Version', num2(p.rulesVersion)]].concat(d.category ? [['Reason', esc((groundName(v, d.category) || {}).n || d.category)]] : [], [['Note', `<span style="word-break:break-word">${esc(d.reason)}</span>`]]))}</div><div style="margin-top:12px"><div class="hint" style="margin-bottom:4px">Before → After</div>${chLines(p.changes)}</div>${err}`,
        foot: `<button class="pill" data-act="rulesBack" ${d.busy ? 'disabled' : ''}>Back</button>${p.outcome === 'rejected' ? '' : `<button class="pill ${['pause', 'halt', 'cancel'].includes(d.op) ? 'dng' : 'pri'}" data-act="rulesApply" ${d.busy ? 'disabled' : ''}>${d.busy ? 'Working…' : p.outcome === 'next_day' ? 'Schedule Change' : 'Apply Change'}</button>`}` };
    }
    const whenOpts = d.op === 'change' ? [['auto', 'Automatic'], ['now', 'Now'], ['next_day', 'Next UTC Day']] : [['now', 'Now'], ['next_day', 'Next UTC Day']];
    const whenHint = d.op === 'change' ? '<span class="hint">Automatic: stricter rules apply from the next UTC day (00:00 UTC), looser ones now. Now for a stricter rule is only for a legal requirement or abuse.</span>' : '';
    const when = ['change', 'unhalt'].includes(d.op) ? `<div class="fl"><label>When</label><div class="seg" role="radiogroup" aria-label="When">${whenOpts.map(([k, l]) => `<button role="radio" aria-checked="${d.when === k}" class="${d.when === k ? 'on' : ''}" data-act="rulesWhen" data-k="${k}">${l}</button>`).join('')}</div>${whenHint}</div>` : '';
    const cat = NEEDS_GROUND.includes(d.op) && v ? `<div class="fl"><label for="rcat">Reason</label><select id="rcat"><option value="">Pick a Reason</option>${(v.grounds || []).map((g) => `<option value="${esc(g.k)}" ${d.category === g.k ? 'selected' : ''}>${esc(g.n)}</option>`).join('')}</select><span class="hint">Until the new Terms are in force, these are the only grounds for changing an account a trader has bought. The trader's notice names it.</span></div>` : '';
    let form = '';
    const dMax = v && Number.isInteger(v.planMinDays) ? v.planMinDays : null;
    const dHint = (t) => (t.k !== 'minDays' || dMax == null ? '' : dMax > 0 ? `<span class="hint">Can only be lowered: this account was opened with ${dMax}.</span>` : '<span class="hint">This account was opened with no minimum trading days, so none can be added.</span>');
    if (d.op === 'change' && v) form = v.terms.map((t) => `<div class="fl"><label for="rf-${t.k}">${esc(t.n)}${t.k === 'minDays' ? '' : ' ($)'}</label><input id="rf-${t.k}" type="number" inputmode="decimal" min="0"${t.k === 'minDays' && dMax != null ? ` max="${dMax}"` : ''} step="${t.k === 'minDays' ? 1 : 0.01}" value="${esc(d.set[t.k])}"${t.k === 'minDays' && dMax === 0 && !(Number(t.value) > 0) ? ' disabled' : ''}>${t.off ? '<span class="hint">0 means no daily limit.</span>' : ''}${dHint(t)}</div>`).join('') + '<p class="hint">With open positions only these loss limits, the target and the minimum days can change. A limit the account has already reached is refused.</p>';
    if (d.op === 'halt' && v) { const list = (v.markets || []).filter((m) => !m.halted); form = `<div class="fl"><label for="rmkt">Market</label><select id="rmkt"><option value="">Pick a market</option>${list.map((m) => `<option value="${esc(m.id)}" ${d.market === m.id ? 'selected' : ''}${m.held ? ' disabled' : ''}>${esc(m.market)}${m.held ? ' (Position Open)' : ''}</option>`).join('')}</select><span class="hint">The trader cannot place orders in this market, exits included, and its waiting orders are cancelled. A market the account holds a position in cannot be halted (the trader could not close it): use Pause Trading instead.</span></div>`; }
    const lead = { cancel: 'Cancels the change waiting for the next UTC day. The rules stay as they are now.', pause: 'With open positions the account becomes Close Only: the trader can still reduce and close them, their stop loss and take profit stay, and waiting orders that would open or add are cancelled. With no open positions, trading is paused in full. The preview says which.', resume: 'Lifts the pause this tool set. A payout Close Only, one set in Account Controls or by the risk scan, or an engine operator pause stays in place.', unhalt: 'Lets the trader place orders in ' + esc(((v && v.halted.find((m) => m.id === d.market)) || {}).market || d.market) + ' again. Cancelled orders are not put back.', change: 'Enter the new values. Nothing changes until you preview and apply.', halt: 'Stops trading in one market on this account only, from now. Refused while the account holds a position in it.' }[d.op];
    return { title, body: `<p class="lead">${lead}</p><div class="fg" style="margin-top:12px">${form}${when}${cat}${reasonField(d, NEEDS_GROUND.includes(d.op) ? 'Note for the Audit Log' : 'Reason', true)}</div>${err}`,
      foot: `<button class="pill" data-act="closeDrw">Cancel</button><button class="pill pri" data-act="rulesPreview" ${d.busy ? 'disabled' : ''}>${d.busy ? 'Checking…' : 'Preview'}</button>` };
  }
  function vAccounts() {
    if (!ruler) return ph('Account Controls', 'Change, restrict or close one account that runs on the trading engine.') + `<div class="card m0">${cb('<div class="empty">Only admins and Risk can change an engine account\u2019s rules, and only admins can restrict or close an account.</div>')}</div>`;
    const acts = admin ? Object.entries(ACTS).map(([k, v]) => `<button class="pill ${k === 'FLATTEN' || k === 'CLOSE' ? 'dng' : ''}" data-act="askAcct" data-k="${k}">${v[0]}</button>`).join('') : '';
    return `${ph('Account Controls', admin ? 'Change, restrict or close one account that runs on the trading engine. Each action asks for a reason.' : 'Change the rules of one account that runs on the trading engine. Each change asks for a reason.')}
      ${card('Find the Account', '', cb(`<div class="fl" style="max-width:420px"><label for="acct">Account ID</label><input id="acct" class="mono-in" data-bind="acct" data-quiet="1" value="${esc(S.acct || '')}" maxlength="64" autocomplete="off" placeholder="FundedSky or engine account ID"></div><div class="edact" style="margin-top:14px">${acts}<button class="pill ${admin ? '' : 'pri'}" data-act="showTerms">Change Rules</button><button class="pill" data-act="showRules">Rule History</button></div>${admin ? '' : onlyAdmins('restrict or close an account')}`))}${vTerms()}${vRules()}`;
  }
  const openFlags = () => (D.flags && D.flags.ok ? list(D.flags.data, 'flags') : []);
  const DET = { copy_trading: 'Copy Trading', cross_hedge: 'Cross Hedging', burst_scalping: 'Burst Scalping', martingale: 'Martingale' };
  function vFlags() {
    const head = ph('Risk Flags', 'Patterns the engine noticed. A flag is a signal to look, never an automatic action.');
    if (!risk) return head + `<div class="card m0">${cb('<div class="empty">Flags are reviewed by Risk and admins.</div>')}</div>`;
    const rows = openFlags(); const accts = (f) => (f.fs || (f.accounts || []).map((x) => ({ ext: x }))).map((a) => (a.account && admin ? `<a class="lnk mono" href="#accounts?acct=${encodeURIComponent(a.account)}">${esc(a.account)}</a>` : `<span class="mono">${esc(a.account || a.ext)}</span>`)).join('<br>');
    return `${head}${gcard('Open Flags', 'Source: Engine', 'flags', 'flags', () => (rows.length ? table(['Pattern', 'Accounts', ['Score', 'num'], 'Last Seen', ''], rows.map((f) => [`<b>${esc(DET[f.detector] || word(f.detector))}</b>`, accts(f), esc(f.score), at(f.lastSeenMs), `<span class="il"><button class="pill sm" data-act="askFlag" data-id="${esc(f.id)}" data-k="dismiss">Dismiss</button><button class="pill sm dng" data-act="askFlag" data-id="${esc(f.id)}" data-k="confirm">Confirm</button></span>`])) : cb('<div class="empty">No open flags from the engine.</div>')))}`;
  }
  function vUsage() {
    const u = D.usage && D.usage.ok ? D.usage.data : {}; const days = list(u.days || u, 'days').slice().reverse();
    return `${ph('Usage', 'What we use on the engine each day. The engine bills by usage.')}
      ${gcard('By Day', u.from && u.to ? `${esc(u.from)} to ${esc(u.to)}` : '', 'usage', 'usage', () => (days.length ? table(['Day', ['Accounts Opened', 'num'], ['Active Accounts', 'num'], ['Orders', 'num'], ['Fills', 'num'], ['Liquidations', 'num'], ['Payouts', 'num'], ['API Requests', 'num'], ['API Errors', 'num']], days.map((d) => [esc(d.day)].concat(['accountsCreated', 'activeAccounts', 'ordersAccepted', 'fills', 'liquidations', 'payoutsRequested', 'apiRequests', 'apiErrors'].map((k) => num2(d[k]))))) : cb('<div class="empty">No usage yet.</div>')))}`;
  }

  // ---------- reconciliation: the nightly comparison of every engine account with our copy (kv pte.reconcile.report) ----------
  const rec = () => (D.recon && D.recon.ok ? D.recon.data : {});
  const SEV = { high: ['High', 'err', 0], medium: ['Medium', 'draft', 1], low: ['Low', 'plain', 2] };
  const cap1 = (t) => { const x = String(t || ''); return x ? x[0].toUpperCase() + x.slice(1) : '—'; };
  const val = (v) => (v == null || v === '' ? '—' : typeof v === 'number' ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 6 }) : esc(String(v)));
  const acctCell = (fs, ext) => (fs ? XL('Users', 'acct?id=' + encodeURIComponent(fs), `<span class="mono">${esc(fs)}</span>`) + (ext ? `<div class="mono hint">${esc(ext)}</div>` : '') : ext ? `<span class="mono">${esc(ext)}</span>` : '<span class="hint">Engine-wide</span>');
  const diffBadge = () => { const r = rec().report; return r && r.diffCount ? r.diffCount : null; };
  const RC = { poll: null };
  // after Run Check Now: read the report every 3 s until the new one is in (at most 5 minutes)
  function pollRecon(since) {
    clearTimeout(RC.poll); const t0 = Date.now();
    const step = async () => { await load('recon', true); const d = rec(); const r = d.report; const fresh = r && Date.parse(r.at) >= since - 1000;
      if ((fresh && !d.running) || Date.now() - t0 > 300000 || !root.isConnected) { RC.poll = null; render(); return; } RC.poll = setTimeout(step, 3000); };
    RC.poll = setTimeout(step, 1500); render();
  }
  function vRecon() {
    const d = rec(); const r = d.report; const busy = !!(d.running || RC.poll);
    const btn = risk ? `<button class="pill" data-act="askRecon" ${busy ? 'disabled' : ''}>${busy ? 'Checking…' : 'Run Check Now'}</button>` : '';
    const head = ph('Reconciliation', 'Every night after 03:00 UTC each engine account is compared with our copy: status, balance, fills, payouts and openings. It reports; nothing is changed automatically.', btn);
    const g = gate('recon', 'the last check'); if (g) return head + `<div class="card m0">${g}</div>`;
    const note = risk ? '' : '<p class="hint">Only Risk and admins can run a check.</p>';
    if (!r) return head + card('Last Check', busy ? b('Running', 'draft') : '', cb(`<div class="empty"><b>No Check Yet</b><p class="hint">The first check runs after 03:00 UTC once an account is on the engine${risk ? ', or run one now' : ''}.</p></div>${note}`));
    const diffs = (r.diffs || []).slice().sort((x, y) => (SEV[x.severity] || SEV.low)[2] - (SEV[y.severity] || SEV.low)[2]);
    const behind = Array.isArray(r.behind) ? r.behind.length : 0; const errs = Array.isArray(r.errors) ? r.errors : [];
    const lab = busy ? b('Running', 'draft') : r.ok ? b('All Match', 'live') : b(num2(r.diffCount) + (r.diffCount === 1 ? ' Difference' : ' Differences'), r.diffCount ? 'err' : 'draft');
    const sum = cb(kv([['Ran', esc(at(r.at)) + (r.tookMs != null ? ` <span class="hint">· took ${num2(Math.round(r.tookMs / 100) / 10)} s</span>` : '')], ['Our Engine Accounts', num2(r.accounts)], ['On the Engine', num2(r.engineAccounts)], ['Compared', num2(r.compared)], ['Busy, Compared Next Time', num2(behind)], ['Differences', num2(r.diffCount), r.diffCount ? 'bad' : ''], ['Reads That Failed', num2(errs.length), errs.length ? 'bad' : '']]) + note);
    const errBar = errs.length ? `<div class="stbar warn"><i></i><b>${errs.length === 1 ? 'One Read Failed' : num2(errs.length) + ' Reads Failed'}</b><span class="hint">${esc(errs.slice(0, 3).join(' · '))}${errs.length > 3 ? ' …' : ''}</span></div>` : '';
    const rows = diffs.map((x) => { const sv = SEV[x.severity] || SEV.low; return [acctCell(x.fs, x.ext), esc(cap1(x.what)), `<span class="mono">${val(x.ours)}</span>`, `<span class="mono">${val(x.engine)}</span>`, b(sv[0], sv[1])]; });
    const more = r.diffCount > diffs.length ? `Showing ${num2(diffs.length)} of ${num2(r.diffCount)}` : '';
    return `${head}${card('Last Check', lab, sum)}${errBar}${card('Differences', more || (diffs.length ? 'Most serious first' : ''), table(['Account', 'Field', 'Ours', 'Engine', 'Severity'], rows, { cls: 'wrapm rcdiff', empty: 'No differences.' }))}`;
  }
  // ---------- account opening: failed or stuck engine account openings, with Requeue ----------
  const openRows = () => (D.opening && D.opening.ok ? list(D.opening.data, 'rows') : []);
  const ageTxt = (s) => { s = Math.max(0, Number(s) || 0); const m = Math.floor(s / 60); const hh = Math.floor(m / 60); const dd = Math.floor(hh / 24); return dd ? dd + ' d ' + (hh % 24) + ' h' : hh ? hh + ' h ' + (m % 60) + ' min' : m + ' min'; };
  const kL = (v) => (v ? '$' + (v >= 1000 ? Math.round(v / 100) / 10 + 'K' : v) : '');
  const OST = { failed: ['Failed', 'err'], pending: ['Waiting for Engine', 'draft'], queued: ['Retrying', 'draft'] };
  // read-back of opened accounts (server/pte/provision.js checkOf states)
  const CST = { ok: ['Engine Rules Verified', 'live'], mismatch: ['Mismatch', 'err'], unread: ['Unread', 'draft'], checking: ['Checking', 'draft'] };
  const chk = () => (D.opening && D.opening.ok && D.opening.data.checks) || null;
  const chkRows = () => ((chk() || {}).rows || []);
  const shortV = (v) => { if (v == null) return 'nothing'; const t = typeof v === 'string' ? v : JSON.stringify(v); return t.length > 60 ? t.slice(0, 57) + '…' : t; };
  function vChecks() {
    const c = chk(); if (!c) return '';
    const n = c.counts || {}; const rows = chkRows();
    const sum = cb(kv([[b(CST.ok[0], 'live'), num2(n.ok)], [b(CST.mismatch[0], 'err'), num2(n.mismatch), n.mismatch ? 'bad' : ''], [b(CST.unread[0], 'draft'), num2(n.unread)], [b(CST.checking[0], 'draft'), num2(n.checking)]]) + '<p class="hint">After an account opens we read back the rules the engine holds and compare them with what we sent. A difference is reported only: the account keeps trading and nothing is changed.</p>');
    const tb = rows.length ? table(['Account', 'Trader', 'Plan', 'Result', 'What Differs', 'Checked'], rows.map((x) => { const s0 = CST[x.state] || [word(x.state), 'plain'];
      const what = x.state === 'unread' ? `<span class="hint">${esc(x.error || 'Could not be read back.')}</span>` : x.diffs.map((d) => `<div><span class="mono">${esc(d.field)}</span> <span class="hint">engine ${esc(shortV(d.held))}, we sent ${esc(d.extra ? 'nothing' : shortV(d.sent))}</span></div>`).join('') || '—';
      return [acctCell(x.account, x.ext), x.trader ? `<a class="lnk" href="${esc(F.userHref(x.trader.tid || x.trader.id))}">${esc(x.trader.name)}</a>` : '—', esc([x.plan, kL(x.size)].filter(Boolean).join(' ')) || '—', b(s0[0], s0[1]), what, esc(at(x.at))]; }), { cls: 'wrapm opq rbchk' }) : '';
    return '<div style="margin-top:14px">' + card('Engine Rules Check', rows.length ? num2(rows.length) + (rows.length === 1 ? ' account needs a look' : ' accounts need a look') : 'Every checked account matches', sum + tb) + '</div>';
  }
  function vOpening() {
    const lateMin = (D.opening && D.opening.ok && D.opening.data.lateMin) || 10;
    const head = ph('Account Opening', `New engine accounts that failed to open, or are still not open ${lateMin} minutes after the purchase. Requeue sends the same opening request again, so it can never open a second account. The trader is told in their bell. A refund stays with Finance.`, '<button class="pill" data-act="reload" data-k="opening">Refresh</button>');
    const rows = openRows();
    const body = () => (rows.length ? table(['Account', 'Order', 'Trader', 'Plan', 'Status', 'Problem', ['Age', 'num'], ''], rows.map((x) => { const s0 = OST[x.status] || [word(x.status), 'plain'];
      return [acctCell(x.account, x.ext), x.order ? `<span class="mono">${esc(x.order)}</span>${x.phase2 ? '<div class="hint">Phase 2</div>' : ''}${x.orderStatus && x.orderStatus !== 'paid' ? `<div class="hint">${esc(word(x.orderStatus))}</div>` : ''}` : '<span class="hint">—</span>',
        x.trader ? `<a class="lnk" href="${esc(F.userHref(x.trader.tid || x.trader.id))}">${esc(x.trader.name)}</a>` : '—', esc([x.plan, kL(x.size)].filter(Boolean).join(' ')) || '—',
        b(s0[0], s0[1]) + `<div class="hint">${num2(x.tries)} ${x.tries === 1 ? 'try' : 'tries'}${x.requeuedAt ? ' · requeued ' + esc(F.ago(x.requeuedAt)) : ''}</div>`,
        `<span class="hint" style="word-break:break-word">${esc(x.error || '—')}</span>`, esc(ageTxt(x.ageSec)),
        risk ? (x.canRequeue ? `<button class="pill sm" data-act="askRequeue" data-id="${esc(x.trade)}" data-k="${esc(x.account || x.ext)}">Requeue</button>` : `<span class="hint" title="${esc(x.why || '')}">Not Now</span>`) : ''];
    }), { cls: 'wrapm opq', empty: 'No failed or stuck openings.' }) : cb('<div class="empty">No failed or stuck openings.</div>'));
    return `${head}${gcard('Failed or Stuck Openings', rows.length ? num2(rows.length) + (rows.length === 1 ? ' account' : ' accounts') : '', 'opening', 'openings', body)}${risk ? '' : '<p class="hint" style="margin-top:12px">Only Risk and admins can requeue an opening.</p>'}${vChecks()}`;
  }
  // ---------- confirm drawer ----------
  const ask = (o) => { S.drawer = Object.assign({ id: 'confirm', reason: '', err: '', busy: false }, o); return 1; };
  const reasonField = (d, label, need) => `<div class="fl"><label for="why">${label}</label><textarea id="why" rows="3" maxlength="1000" placeholder="${need ? 'Required. Kept in the audit log.' : 'Optional'}">${esc(d.reason)}</textarea></div>`;
  async function submit() {
    const d = S.drawer; if (!d || d.busy) return; const t = root.querySelector('#why'); d.reason = t ? t.value.trim() : '';
    if (d.vals) root.querySelectorAll('[data-fld]').forEach((i) => { d.vals[i.dataset.fld] = i.value.trim(); });
    if (d.need && d.reason.length < 3) { d.err = 'Write a reason (at least 3 characters).'; render(); return; }
    d.busy = true; d.err = ''; render();
    const x = await call(d.path, Object.assign({ confirm: true }, d.body(d.reason)));
    d.busy = false;
    if (!x.ok) { if (x.uncertain) (d.reload || []).forEach((k) => load(k)); d.err = x.error; if (S.drawer === d) render(); else toast(x.error); return; }
    // an account action keeps the drawer open to show where the account is now
    if (S.drawer === d && d.acct) { d.sent = x.data.pending ? 'Sent. The engine has not confirmed it yet.' : d.done + '.'; d.after = null; d.afterErr = ''; follow(d); }
    else if (S.drawer === d) S.drawer = null;
    toast(x.data.pending ? 'Sent. The engine has not confirmed it yet.' : d.done);
    (d.reload || []).forEach((k) => load(k));
    if (d.then) d.then(x.data);
  }
  // ---------- one account: status and trading mode (our mirror) ----------
  const TMODE = { OPEN: 'Open', CLOSE_ONLY: 'Close Only', CLOSED: 'Closed', NOT_OPEN_YET: 'Not Open Yet' };
  // redraw the drawer without losing the reason being typed
  const redraw = (d) => { if (S.drawer !== d) return; const t = root.querySelector('#why'); const typed = t && document.activeElement === t; const at0 = typed ? t.selectionStart : 0; if (t) d.reason = t.value; render(); const n = root.querySelector('#why'); if (typed && n) { n.focus(); n.setSelectionRange(at0, at0); } };
  const readAcct = (d) => call('/account/' + encodeURIComponent(d.acct));
  async function lookUp(d) { const x = await readAcct(d); d.before = x.ok ? x.data : null; d.beforeErr = x.ok ? '' : x.error; redraw(d); }
  // the engine reports a change back to us a moment later: ask a few times until the mirror shows it
  async function follow(d) {
    for (let i = 0; i < 6 && S.drawer === d; i++) {
      if (i) await new Promise((res) => setTimeout(res, 1000));
      const x = await readAcct(d); if (x.ok) { d.after = x.data; d.afterErr = ''; if (x.data.mode === d.want) break; } else d.afterErr = x.error;
      redraw(d);
    }
    d.settled = true; redraw(d);
  }
  // an account action that cannot apply to this account (the server refuses it too): an ended account keeps only Close Account,
  // a closed one nothing
  const blockedWhy = (d) => { const b = d && d.acct && !d.sent ? d.before : null; if (!b || !b.ended) return ''; if (d.want !== 'CLOSED') return b.ended + ' Its trading mode cannot be changed.'; return b.ended === 'This account is closed.' ? 'This account is already closed.' : ''; };
  const acctRows = (d) => {
    const now = d.sent ? d.after : d.before; const err = d.sent ? d.afterErr : d.beforeErr;
    const val = (f) => (now ? f(now) : err ? '—' : 'Loading…');
    const rows = [['Account', `<span class="mono">${esc((now || d.before || {}).account || d.acct)}</span>`], ['Status', val((s) => esc(word(s.status)))], ['Trading Mode', val((s) => esc(TMODE[s.mode] || word(s.mode)) + (s.payoutWaiting ? ' (Payout Waiting)' : ''))]];
    if (d.sent && d.before) rows.push(['Before', esc(word(d.before.status) + ' · ' + (TMODE[d.before.mode] || word(d.before.mode)))]);
    return kv(rows) + (err && !now ? `<p class="dn" role="alert">${esc(err)}</p>` : '') + (d.sent && d.settled && now && now.mode !== d.want ? '<p class="hint">The engine has not reported the change yet. Open this again in a moment to check.</p>' : '');
  };
  const APP = { title: 'Trading Engine', stats: () => [['New Accounts', MODES[mode()] || '—'], ['Environment', esc(word(st().environment) || '—')], ['Webhook Secret', secretWord()]],
    areas: [{ h: 'Engine' }, { id: 'ov', n: 'Status', tabs: [['status', 'Status']] }, { id: 'md', n: 'Rollout', tabs: [['mode', 'Rollout']] }, { id: 'wh', n: 'Webhook', b: () => (hook() || {}).dead || null, bad: true, tabs: [['webhook', 'Webhook']] }, { id: 'rc', n: 'Reconciliation', b: diffBadge, bad: true, tabs: [['recon', 'Reconciliation']] }, { h: 'Accounts' }, { id: 'op', n: 'Account Opening', b: () => (openRows().length + chkRows().filter((x) => x.state === 'mismatch').length) || null, bad: true, tabs: [['opening', 'Account Opening']] }, { id: 'ac', n: 'Account Controls', tabs: [['accounts', 'Account Controls']] }, { id: 'fl', n: 'Risk Flags', b: () => openFlags().length || null, tabs: [['flags', 'Risk Flags']] }, { id: 'us', n: 'Usage', tabs: [['usage', 'Usage']] }],
    views: { status: vStatus, mode: vMode, webhook: vWebhook, recon: vRecon, opening: vOpening, accounts: vAccounts, flags: vFlags, usage: vUsage },
    route: (hv, P) => { if (hv === 'accounts' && P.acct) { S.acct = P.acct.slice(0, 64); if (P.history && ruler && RH.acct !== S.acct) setTimeout(() => loadRules(S.acct), 0); if (P.rules && ruler && CR.acct !== S.acct) setTimeout(() => loadTerms(S.acct), 0); } },
    click: (a, el, id, k) => { switch (a) {
      case 'refresh': loadAll(); return 0;
      case 'runDiag': runDiag(); return 0;
      case 'reload': D[k] = null; if (k === 'status') loadAll(); else load(k); return 1;
      case 'askMode': { const v = el.dataset.v; if (v === mode()) return 0; return ask({ title: 'Set Rollout to ' + MODES[v], text: v === 'all' ? 'Every new prop account, for every trader, will be opened on the trading engine. Accounts opened there stay there, even if you change this back.' : v === 'staff' ? 'Only new accounts opened for staff will use the trading engine.' : 'No new account will be opened on the trading engine. Accounts already on it keep trading there.', ok: v === 'all' ? 'Turn On for Everyone' : 'Save', danger: v === 'all', need: true, path: '/mode', body: (reason) => ({ mode: v, reason }), done: 'Rollout set to ' + MODES[v], reload: ['status'] }); }
      case 'askRegister': return ask({ title: 'Register Webhook', text: 'Tells the engine where to send its messages and saves the new Webhook Secret on the server. The secret is never shown.', ok: 'Register Webhook', path: '/register-webhook', body: () => ({}), done: 'Webhook registered', reload: ['status', 'deliveries'] });
      case 'askTest': return ask({ title: 'Send Test', text: 'Asks the engine to send one test message to our webhook.', ok: 'Send Test', path: '/test-webhook', body: () => ({}), done: 'Test sent', reload: ['status', 'deliveries'] });
      case 'askRedrive': return ask({ title: 'Redrive Delivery', text: 'The engine will try to send this one message again.', ok: 'Redrive', path: '/redrive', body: () => ({ id: Number(id) }), done: 'Queued to send again', reload: ['status', 'deliveries'] });
      case 'askAcct': { const acct = ((root.querySelector('#acct') || {}).value || '').trim(); S.acct = acct; if (!acct) { toast('Enter an account ID first.'); return 0; } const v = ACTS[k]; const enc = encodeURIComponent(acct);
        const want = k === 'CLOSE' ? 'CLOSED' : k === 'OPEN' ? 'OPEN' : 'CLOSE_ONLY';
        ask({ title: v[0], acct, want, text: v[1], ok: v[0], danger: k === 'FLATTEN' || k === 'CLOSE', need: true, path: `/account/${enc}/${k === 'CLOSE' ? 'close' : 'trading'}`, body: (reason) => (k === 'CLOSE' ? { reason } : { mode: k, reason }), done: k === 'CLOSE' ? 'Account closed' : k === 'FLATTEN' ? 'Flatten sent' : k === 'OPEN' ? 'Trading opened' : 'Set to close only' });
        lookUp(S.drawer); return 1; }
      case 'showRules': showRules(); return 0;
      case 'showTerms': showTerms(); return 0;
      case 'askRules': return askRules(k, id);
      case 'rulesWhen': { const d = S.drawer; if (!d) return 0; grab(d); d.when = ['next_day', 'auto'].includes(k) ? k : 'now'; return 1; }
      case 'rulesPreview': previewRules(); return 0;
      case 'rulesBack': { const d = S.drawer; if (!d) return 0; d.step = 'form'; d.p = null; d.err = ''; return 1; }
      case 'rulesApply': applyRules(); return 0;
      case 'askFlag': return ask({ title: k === 'confirm' ? 'Confirm Flag' : 'Dismiss Flag', text: k === 'confirm' ? 'Records that this pattern is real. Nothing happens to the accounts by itself.' : 'Records that this pattern is not a problem.', ok: k === 'confirm' ? 'Confirm Flag' : 'Dismiss Flag', note: 'Note', path: `/flags/${encodeURIComponent(id)}/review`, body: (note) => Object.assign({ decision: k }, note ? { note } : {}), done: k === 'confirm' ? 'Flag confirmed' : 'Flag dismissed', reload: ['flags'] });
      case 'askRecon': return ask({ title: 'Run Check Now', text: 'Compares every engine account with our copy now, the same check that runs each night. It only reads: nothing is changed. It can take a few minutes; Risk gets the usual alert if anything differs.', ok: 'Run Check Now', path: '/reconcile/run', body: () => ({}), done: 'Check started. The report shows here when it finishes.', then: (r) => pollRecon(Date.parse(r.at) || Date.now()) });
      case 'askRequeue': return ask({ title: 'Requeue Account Opening', text: `Sends the same opening request for ${k} to the engine again. If the engine already has this account with the same settings it is marked open; it can never open a second account. The trader gets a bell when it opens. No refund is made.`, ok: 'Requeue', need: true, path: `/provision/${encodeURIComponent(id)}/requeue`, body: (reason) => ({ reason }), done: 'Requeued. The engine is being asked again.', reload: ['opening', 'status'], then: () => { [3000, 8000].forEach((ms) => setTimeout(() => { if (root.isConnected) load('opening', true); }, ms)); } });
      case 'askCap': { const L = (D.cap && D.cap.ok && D.cap.data.limits) || {};
        return ask({ title: 'Change Stream Limits', text: 'New limits apply at once on this server and within a minute on any other. Accounts already followed stay where they are.', ok: 'Save Limits', need: true, vals: { connections: L.connections, accounts: L.accounts, reserve: L.reserve, warnPct: L.warnPct }, fields: capFields, path: '/capacity', body: (reason) => Object.assign({ reason }, Object.fromEntries(Object.entries(S.drawer.vals).map(([k, v]) => [k, v === '' ? undefined : Number(v)]))), done: 'Stream limits saved', reload: ['cap'] }); }
      case 'askCapReset': return ask({ title: 'Use Default Stream Limits', text: 'Clears the limits set here. The server setting is used where there is one, else the engine default (20 connections of 200 accounts, 4 kept for market data, alert at 80%).', ok: 'Use Defaults', need: true, path: '/capacity', body: (reason) => ({ reset: true, reason }), done: 'Stream limits back to the defaults', reload: ['cap'] });
      case 'doAsk': submit(); return 0;
      default: return 0; } },
    drawer: (d) => { if (d.id === 'rules') return rulesDrawer(d); const no = blockedWhy(d); return (d.sent ? { title: d.title, body: `${acctRows(d)}<p class="lead" role="status">${esc(d.sent)}</p>`, foot: '<button class="pill pri" data-act="closeDrw">Done</button>' } : no ? { title: d.title, body: `${acctRows(d)}<p class="lead" role="status">${esc(no)}</p>`, foot: '<button class="pill pri" data-act="closeDrw">Close</button>' } : { title: d.title, body: `${d.acct ? acctRows(d) : ''}<p class="lead">${esc(d.text)}</p>${d.fields ? d.fields(d) : ''}${d.need || d.note ? reasonField(d, d.need ? 'Reason' : d.note, d.need) : ''}${d.err ? `<p class="dn" role="alert">${esc(d.err)}</p>` : ''}`, foot: `<button class="pill" data-act="closeDrw">Cancel</button><button class="pill ${d.danger ? 'dng' : 'pri'}" data-act="doAsk" ${d.busy ? 'disabled' : ''}>${d.busy ? 'Working…' : d.ok}</button>` }); } };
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
  // an open drawer keeps keyboard focus inside it (Tab and Shift+Tab wrap around)
  document.addEventListener('keydown', (ev) => {
    if (!root.isConnected || ev.key !== 'Tab' || !S.drawer) return;
    const dw = root.querySelector('.drw'); if (!dw) return;
    const f = [...dw.querySelectorAll('button:not([disabled]),input,select,textarea,a[href],[tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0]; const last = f[f.length - 1];
    if (!dw.contains(document.activeElement)) { ev.preventDefault(); first.focus(); return; }
    if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); } else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
  });
  function ROUTE(hv, P) { if (APP.views[hv]) S.view = hv; if (APP.route) APP.route(hv, P); }
  // deep links: Board.dc.html#view?key=value
  const DEEP = () => { try { const raw = decodeURIComponent((location.hash || '').slice(1)); if (!raw) return; const [hv, hq] = raw.split('?'); const P = {}; (hq || '').split('&').forEach((kv) => { const [k, v] = kv.split('='); if (k) P[k] = v || ''; }); ROUTE(hv, P); } catch (e) { /* no deep link */ } };
  DEEP();
  window.addEventListener('hashchange', () => { if (!root.isConnected) return; if ('drawer' in S) S.drawer = null; DEEP(); render(); const mm = root.querySelector('.main'); if (mm) mm.scrollTop = 0; });
  if (APP.tick) { const tk = setInterval(() => { if (!root.isConnected) { clearInterval(tk); return; } APP.tick(); }, 3000); }
  render();

}
