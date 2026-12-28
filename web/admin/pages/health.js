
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
    const H = opt.h || 220; const vals = sers.flatMap((s) => s.v.filter((x) => x != null)); 
    // opt.int: counts, so the top is a multiple of the four steps and every label is a whole number
    const top = nice(Math.max(...vals, 0) * 1.08); const max = opt.int ? Math.max(1, Math.ceil(top / 4)) * 4 : top; const n = labels.length;
    const X = (i) => (n === 1 ? 50 : i / (n - 1) * 100); const Y = (v) => 100 - v / max * 100; CHARTS[id] = { labels, sers, fmt };
    const path = (v) => v.map((y, i) => (y == null ? null : `${X(i).toFixed(2)},${Y(y).toFixed(2)}`)).filter(Boolean).join(' ');
    const xt = Array.from({ length: Math.min(n, 6) }, (_, k) => Math.round(k * (n - 1) / Math.max(1, Math.min(n, 6) - 1)));
    return `<div class="chw" data-chart="${id}" style="height:${H + 26}px"><div class="cha" style="height:${H}px">${[0, 1, 2, 3, 4].map((g) => `<div class="gl" style="top:${g * 25}%"><span>${fmt(max * (1 - g / 4))}</span></div>`).join('')}<svg viewBox="0 0 100 100" preserveAspectRatio="none" class="lc">${sers.map((s, k) => `${k === 0 && !s.dash ? `<polygon class="ar" points="0,100 ${path(s.v)} 100,100"/>` : ''}<polyline class="ln ${s.cls || ''}" points="${path(s.v)}" vector-effect="non-scaling-stroke"/>`).join('')}</svg><div class="chx" style="display:none"></div><div class="tip" style="display:none"></div></div><div class="xl">${xt.map((i) => `<span style="left:${X(i)}%">${esc(labels[i])}</span>`).join('')}</div></div>`;
  }
  function vbars(items, fmt, opt = {}) { const mx = Math.max(1, ...items.map((x) => Math.max(x[1], x[2] || 0)));
    return `<div class="vb" style="height:${opt.h || 200}px">${items.map((x) => `<div title="${esc(x[0])}: ${fmt(x[1])}${x[2] != null ? ' · ' + fmt(x[2]) : ''}"><div class="vbb"><i style="height:${x[1] / mx * 100}%"></i>${x[2] != null ? `<i class="b2" style="height:${x[2] / mx * 100}%"></i>` : ''}</div><span>${esc(x[0])}</span></div>`).join('')}</div>`; }
  const series30 = (seed, base, vol, grow) => { const g = rng(seed); return Array.from({ length: 30 }, (_, k) => Math.round(base * (1 + (grow || 0) * k / 30) * (0.85 + g() * 0.3))); };
  const days30 = Array.from({ length: 30 }, (_, k) => day(29 - k));
  // ===== System Health ===== /*LIVE*/
  const F = window.FSG; const BO = F.BO;
  let HD = null; F.api('/health').then((d) => { HD = d; render(); }).catch((e) => toast(e.message));
  setInterval(() => { if (!root.isConnected) return; F.api('/health').then((d) => { HD = d; if (!S.drawer) render(); }).catch(() => {}); }, 30000);
  const wait = () => (HD ? '' : `<div class="card m0">${cb('<div class="empty">Checking every service…</div>')}</div>`);
  const I2 = BO.integrations || [];
  const iv = (id) => I2.find((x) => x.id === id) || {};
  // A service whose real calls fail (the server records each one, integrations.seen) is Failing; switched on but never checked is On, Not Tested
  const svcSt = (x) => (!x.enabled ? 'off' : x.status === 'live' ? 'ok' : x.status === 'error' ? 'down' : 'untested');
  const SV = [
    { g: 'FundedSky', n: 'Website and Checkout', st: 'ok' }, { g: 'FundedSky', n: 'Trader Dashboard', st: 'ok' }, { g: 'FundedSky', n: 'Back Office', st: 'ok' }, { g: 'FundedSky', n: 'Public API', st: 'ok' },
    ...[['tailoredpay', 'Payments · TailoredPay', 'Finance#processor'], ['stripe', 'Backup Payments · Stripe', 'Finance#processor'], ['confirmo', 'Crypto · Confirmo', 'Settings#int'], ['rise', 'Payouts · Rise', 'Finance#rails'], ['sumsub', 'KYC · Sumsub', 'Users#kprov'], ['track1099', 'Tax Forms · Track1099', 'Compliance#forms'], ['resend', 'Email · Resend', 'Emails#logs'], ['intercom', 'Live Chat · Intercom', 'Settings#int'], ['crisp', 'Live Chat · Crisp', 'Settings#int'], ['posthog', 'Analytics · PostHog', 'Settings#int'], ['slack', 'Alerts · Slack', 'Settings#int'], ['discord', 'Community · Discord', 'Settings#int']].filter(([id]) => id !== 'crisp' || iv(id).enabled).map(([id, n, go]) => ({ g: 'Outside Services', n, id, st: svcSt(iv(id)), go, note: iv(id).enabled ? (iv(id).lastError || '') : 'Not connected' }))];
  const dayKey = (i) => F.isoET(Date.now() - (89 - i) * 864e5);
  const dayName = (s) => (s.id ? iv(s.id).name : s.n);
  const stOn = (s, i) => { const d = (HD.days || {})[dayKey(i)]; if (!d) return null; return d[dayName(s)] === undefined ? null : d[dayName(s)]; };
  const upPct = (s) => { const v = Array.from({ length: 90 }, (_, i) => stOn(s, i)).filter((x) => x != null); return v.length ? v.filter((x) => x === 'ok').length / v.length * 100 : null; };
  const bars90 = (s) => `<div class="upb" aria-label="90 days">${Array.from({ length: 90 }, (_, i) => { const x = stOn(s, i); return `<i class="${x === 'd' ? 'd' : x === 'w' ? 'w' : x === 'ok' ? 'ok' : 'none'}" title="${F.md(dayKey(i) + 'T12:00:00')}${x == null ? ': not tracked' : x === 'ok' ? ': normal' : ': problem'}"></i>`; }).join('')}</div>`;
  const stB = (st) => (st === 'ok' ? b('Normal', 'live') : st === 'slow' ? b('Needs Attention', 'draft') : st === 'untested' ? b('On, Not Tested', 'draft') : st === 'off' ? b('Not Connected', 'ret') : b('Failing', 'err'));
  // FundedSky Trade checks. HD.trade is what the server reports: { priceFeed: { at, source }, engine: { at }, outbox: { pending, oldestAt }, dayRoll: { at, ok } }. Missing parts show Not Reported Yet.
  const T0 = () => (HD && HD.trade) || {};
  const ageSec = (at) => (at ? Math.max(0, (Date.now() - new Date(at).getTime()) / 1000) : null);
  const agoTxt = (sec) => (sec == null ? '' : sec < 90 ? Math.round(sec) + ' seconds ago' : sec < 5400 ? Math.round(sec / 60) + ' minutes ago' : sec < 172800 ? Math.round(sec / 3600) + ' hours ago' : Math.round(sec / 86400) + ' days ago');
  const TCHK = () => { const t = T0(); const pf = t.priceFeed, en = t.engine, ob = t.outbox, dr = t.dayRoll;
    const pfS = pf && pf.at ? ageSec(pf.at) : null, enS = en && en.at ? ageSec(en.at) : null, drS = dr && dr.at ? ageSec(dr.at) : null; const pend = ob && ob.pending != null ? Number(ob.pending) : null; const obS = ob && ob.oldestAt ? ageSec(ob.oldestAt) : null;
    return [
      { n: 'Price Feed (Hyperliquid)', v: pfS == null ? null : agoTxt(pfS), sub: pfS == null ? 'Time of the last price received' : (pf.source ? 'Source: ' + pf.source + '. ' : '') + 'Prices older than 30 seconds hold rule checks and the day roll', st: pfS == null ? 'nr' : pfS > 30 ? 'slow' : 'ok' },
      { n: 'Engine Loop (Last Tick)', v: enS == null ? null : agoTxt(enS), sub: 'Checks every open account against its rules', st: enS == null ? 'nr' : enS > 30 ? 'slow' : 'ok' },
      { n: 'Trade Events Outbox', v: pend == null ? null : pend === 0 ? 'Empty' : pend + ' waiting', sub: pend == null ? 'Emails, bell and Discord messages waiting to go out' : pend && obS != null ? 'Oldest waiting ' + agoTxt(obS) : 'Nothing waiting to be sent', st: pend == null ? 'nr' : pend > 100 || (obS != null && obS > 600) ? 'slow' : 'ok' },
      { n: 'Day Roll (00:00 UTC)', v: drS == null ? null : agoTxt(drS), sub: dr && dr.ok === false ? 'The last run reported a problem' : 'Last run of the daily reset of day start equity', st: drS == null ? 'nr' : dr.ok === false || drS > 90000 ? 'slow' : 'ok' }]; };
  const tradeCard = () => card('FundedSky Trade', 'Live checks', cb(`<div class="tiles">${TCHK().map((c) => `<div class="tile"><span>${esc(c.n)}</span><b style="font-size:20px">${c.v ? esc(c.v) : '—'}</b><small>${esc(c.sub)}</small><div style="margin-top:6px">${c.st === 'ok' ? b('Normal', 'live') : c.st === 'slow' ? b('Needs Attention', 'draft') : b('Not Reported Yet', 'plain')}</div></div>`).join('')}</div>`), `<div class="r">${XL('Platforms', 'trade', 'Open in Trading Platform Board')}</div>`, 'mt14');
  const issues = () => SV.filter((s) => s.st === 'slow' || s.st === 'down').concat(HD ? TCHK().filter((c) => c.st === 'slow').map((c) => ({ n: c.n })) : []);
  const hrsSeries = () => { const hs = Array.from({ length: 24 }, (_, i) => new Date(Date.now() - (23 - i) * 36e5).toISOString().slice(0, 13)); return hs.map((h) => ((HD.hours || {})[h] || {}).p50 || 0); };
  const INC = ((BO.lists && BO.lists.incidents) || []).map((x, i) => ({ i, id: x.id || 'INC-' + (i + 1), t: x.t || x.text || '', st: x.st || (x.resolved ? 'resolved' : 'watching'), svc: x.service || '', body: x.body || '', sev: x.sev || 'Minor', start: F.when(x.at), who: x.who || '—', upd: (x.upd || []).map((u) => (typeof u === 'string' ? u : `${F.time(u.at)} · ${u.text}`)), raw: x }));
  const OPEN = INC.filter((x) => x.st !== 'resolved');
  const SEVN = { Minor: 1, Major: 2, 'Everything Down': 3 };
  const worstSev = () => OPEN.reduce((m, x) => Math.max(m, SEVN[x.sev] || 1), 0);
  const hdrCls = (is) => (worstSev() >= 2 ? 'bad' : OPEN.length || is.length ? 'warn' : '');
  const hdrTitle = (is) => (OPEN.length ? `${OPEN.length} Open ${OPEN.length === 1 ? 'Incident' : 'Incidents'}` : is.length ? `${is.length} ${is.length === 1 ? 'service needs' : 'services need'} attention` : 'Everything is working');
  const hdrHint = (is) => `${OPEN.length ? OPEN.map((x) => (x.svc ? esc(x.svc) + ': ' : '') + esc(x.sev)).join(' · ') + ' · ' : ''}${is.length ? is.map((s) => esc(s.n)).join(' and ') + (OPEN.length ? ' need attention · ' : ' · ') : ''}checked ${F.ago(new Date()) === 'Just now' ? 'just now' : 'recently'}`;
  const incSt = (st) => (st === 'resolved' ? b('Resolved', 'live') : st === 'investigating' ? b('Investigating', 'err') : b('Watching', 'draft'));
  const ROTA = F.st('health.oncall', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => [d, F.me(), '']));
  function vOverview() { const w = wait(); if (w) return ph('System Health', 'Every part of FundedSky and every outside service it depends on.') + w; const is = issues();
    return `${ph('System Health', 'Every part of FundedSky and every outside service it depends on, checked every 5 minutes.', `<a class="pill" href="/status" target="_blank">Public Status Page</a><button class="pill pri" data-act="newInc">Report a Problem</button>`)}
      <div class="stbar ${hdrCls(is)}"><i></i><b>${hdrTitle(is)}</b><span class="hint">${hdrHint(is)}</span>${OPEN.length ? `<button class="lnk" style="margin-left:auto" data-act="go" data-v="incidents">View ${OPEN.length === 1 ? 'Incident' : 'Incidents'}</button>` : ''}</div>
      ${HD.kycDelete && HD.kycDelete.n ? `<div class="stbar warn"><i></i><b>${HD.kycDelete.n} Identity ${HD.kycDelete.n === 1 ? 'Check' : 'Checks'} to Delete at Sumsub</b><span class="hint">These traders' personal data was deleted here; their identity checks are still at Sumsub. Ask Sumsub to delete the applicants with these external user IDs: ${HD.kycDelete.rows.map((x) => `<span class="mono">${esc(x.ref)}</span> (${F.md(x.at)})`).join(', ')}${HD.kycDelete.n > HD.kycDelete.rows.length ? ` and ${HD.kycDelete.n - HD.kycDelete.rows.length} more` : ''}.</span></div>` : ''}
      ${(HD.warnings || []).map((t) => `<div class="stbar warn" style="border-color:var(--no)"><i style="background:var(--no);box-shadow:0 0 0 4px var(--not)"></i><b style="color:var(--no)">Security Setting</b><span class="hint">${esc(t)}</span></div>`).join('')}
      ${card('Right Now', '', cb(`<div class="gauges">${VZ.gauge(Math.min(100, HD.p95 / 10), Math.round(HD.p95) + ' ms', 'Slowest 5% of requests', { c: 'var(--sky)' })}${VZ.gauge(Math.min(100, HD.failPct * 10), HD.failPct.toFixed(2) + '%', 'Requests failing', { c: HD.failPct > 1 ? 'var(--no)' : 'var(--ok)' })}${VZ.gauge(Math.min(100, HD.memory / 1048576 / 5), Math.round(HD.memory / 1048576) + ' MB', 'Server memory', { warn: 60 })}${VZ.gauge(Math.min(100, ((BO.live || {}).online || 0)), num((BO.live || {}).online || 0), 'Traders logged in', { c: 'var(--sky)' })}</div>`))}
      ${['FundedSky', 'FundedSky Trade', 'Outside Services'].map((g) => g === 'FundedSky Trade' ? tradeCard() : card(g, '90 days', `<div>${SV.filter((s) => s.g === g).map((s) => { const up = upPct(s); const st = s.st; return `<div class="uprow"><b>${s.go ? XL(s.go.split('#')[0], s.go.split('#')[1], esc(s.n), 'plk') : esc(s.n)}</b>${bars90(s)}<span class="num">${up == null || st === 'off' ? '—' : up.toFixed(2) + '%'}</span>${s.g === 'FundedSky' ? VZ.spark(hrsSeries(), { h: 26, c: st === 'ok' ? 'var(--sky)' : 'var(--wa)' }) : '<span aria-hidden="true"></span>'}<span style="justify-self:end">${st === 'ok' && up != null && up < 99 ? `<span title="Only ${up.toFixed(0)}% of tracked days in the last 90 were normal">${b('Normal Now', 'draft')}</span>` : stB(st)}</span></div>`; }).join('')}</div>`, '', 'mt14')).join('')}`; }
  function vJobs() { const w = wait(); if (w) return ph('Background Jobs', '') + w; const by = {}; HD.jobs.forEach((j) => { const k = j.job; by[k] = by[k] || { done: 0, fail: 0, last: j.created_at }; if (F.today(j.created_at)) by[k].done++; if (!j.ok) by[k].fail++; });
    const NM = { 'feed.tick': 'Price Feed and Rule Checks' }; const hrs = Array.from({ length: 12 }, (_, i) => `${(i * 2) % 12 || 12}${i * 2 < 12 ? 'a' : 'p'}`); const per = hrs.map((h, i) => [h, HD.jobs.filter((j) => F.today(j.created_at) && Math.floor(F.et(j.created_at).getHours() / 2) === i).length]);
    const FAILED = HD.jobs.filter((j) => !j.ok);
    return `${ph('Background Jobs', 'Work that runs behind the scenes: the price feed, rule checks, the 00:00 UTC day roll and form checks.')}
      ${card('Queues', '', table(['Queue', ['Waiting', 'num'], ['Running', 'num'], ['Failed', 'num'], 'Last Run', ['Done Today', 'num']], Object.entries(by).map(([k, v]) => [`<b>${esc(NM[k] || k)}</b>`, '0', '0', v.fail ? `<span class="neg">${v.fail}</span>` : '0', `<span class="hint">${F.ago(v.last)}</span>`, num(v.done)]), { empty: 'No jobs have run yet.' }))}
      <div class="two mt14">${card('Jobs Done', 'Today, every 2 hours', cb(vbars(per, (v) => num(v) + ' jobs', { h: 170 })))}
      ${card('Failed Jobs', `${FAILED.length}`, `<div>${FAILED.slice(0, 12).map((f) => `<div class="srow pad fj"><span><b>${esc(NM[f.job] || f.job)}</b><small class="hint" style="display:block;margin-top:2px">${esc(f.detail || '')} · ${F.ago(f.created_at)}</small></span></div>`).join('') || '<div class="empty">No failed jobs.</div>'}</div>`)}</div>`; }
  // Trading engine rows keep the account and event ids as JSON in detail (admins only)
  const pteRef = (h) => { if (h.provider !== 'pte') return ''; let d; try { d = JSON.parse(h.detail); } catch (e) { return ''; } const t = d ? [d.account, d.event].filter(Boolean).join(' · ') : ''; return t ? `<small class="hint mono" style="display:block;margin-top:2px;overflow-wrap:anywhere">${esc(t)}</small>` : ''; };
  function vHooks() { const w = wait(); if (w) return ph('Webhooks', '') + w; const by = {}; HD.hooks.forEach((h) => { by[h.provider] = by[h.provider] || { n: 0, ok: 0, ev: new Set() }; by[h.provider].n++; if (h.ok) by[h.provider].ok++; by[h.provider].ev.add(h.event); });
    const fails = F.series(HD.hooks.filter((h) => !h.ok), 'created_at', null, 30);
    return `${ph('Webhooks', `Messages coming in from payment processors, identity checks and payouts. Addresses to give each provider are in ${XL('Settings', 'hooks', 'Settings')}.`)}
      <div class="two">${card('Failed to Process', 'Last 30 days', cb(lineChart('hkb', days30, [{ name: 'Failed', v: fails }], (v) => num(v), { h: 200, int: true })))}
      ${card('Coming In', '', table(['From', 'What', ['Received', 'num'], ['Failed', 'num'], 'Delivered'], Object.entries(by).map(([k, v]) => [`<b>${esc(k)}</b>`, `<span class="hint">${esc([...v.ev].slice(0, 3).join(', '))}</span>`, num(v.n), v.n - v.ok ? `<span class="neg">${v.n - v.ok}</span>` : '0', meter(v.ok / v.n * 100, v.ok / v.n < 0.98 ? 'var(--wa)' : 'var(--ok)')]), { empty: 'Nothing received yet. Webhooks arrive once providers are connected.' }))}</div>
      <div class="card mt14">${table(['When', 'From', 'Event', 'Result'], HD.hooks.slice(0, 50).map((h) => [F.when(h.created_at), esc(h.provider), `<span class="mono">${esc(h.event)}</span>${pteRef(h)}`, h.ignored ? b(/old/.test(h.event) ? 'Old Event Ignored' : 'Repeat Ignored', 'plain') : h.ok ? b('OK', 'live') : b(String(h.detail || 'Failed').slice(0, 60), 'err')]), { empty: 'None yet.' })}</div>`; }
  function vErrors() { const w = wait(); if (w) return ph('API Errors', '') + w; const hs = Array.from({ length: 24 }, (_, i) => new Date(Date.now() - (23 - i) * 36e5).toISOString().slice(0, 13)); const hrs = hs.map((h) => { const d = new Date(h + ':00:00Z'); const x = F.et(d).getHours(); return `${x % 12 || 12}${x < 12 ? 'a' : 'p'}`; });
    const EP = Object.keys(HD.routes || {}).sort((a, c) => Object.values(HD.routes[c]).reduce((s2, x) => s2 + x, 0) - Object.values(HD.routes[a]).reduce((s2, x) => s2 + x, 0)).slice(0, 8);
    const m = EP.map((e) => hs.map((h) => (HD.routes[e] || {})[h] || 0)); const common = {}; HD.errors.forEach((e) => { const k = (e.msg || '').slice(0, 80); common[k] = common[k] || [k, e.path, 0, e.created_at]; common[k][2]++; });
    return `${ph('API Errors', 'Failed requests by address and hour, last 24 hours. Hover a square for the count.')}
      ${card('Errors by Address', 'Last 24 hours', cb(EP.length ? VZ.heat(EP, hrs, m, (v) => v + ' errors', { lw: 150, skip: 3, c: '242,119,127' }) : '<div class="empty">No failed requests since the server started.</div>'))}
      ${card('Most Common Server Errors', '', table(['Error', 'Address', ['Count', 'num'], 'Last Seen'], Object.values(common).sort((a, c) => c[2] - a[2]).slice(0, 10).map((x) => [`<b>${esc(x[0])}</b>`, `<span class="mono">${esc(x[1])}</span>`, num(x[2]), `<span class="hint">${F.ago(x[3])}</span>`]), { empty: 'No server errors.' }), '', 'mt14')}`; }
  function vIncidents() { return `${ph('Incidents', 'Problems that affected traders, with updates. Open ones show on the public status page.', '<button class="pill pri" data-act="newInc">Report a Problem</button>')}
      ${INC.map((x) => card(`${x.id} · ${esc(x.t)}`, '', cb(`<div class="r" style="gap:8px;margin-bottom:12px">${incSt(x.st)}${x.svc ? b(esc(x.svc), 'plain') : ''}${b(x.sev, 'plain')}<span class="hint">Started ${x.start} · ${esc(x.who)}</span></div>${x.body ? `<p style="margin:0 0 12px">${esc(x.body)}</p>` : ''}${tl(x.upd.map((u) => (u.includes(' · ') ? [u.split(' · ')[0], esc(u.split(' · ').slice(1).join(' · '))] : [x.start, esc(u)])))}`), x.st !== 'resolved' ? `<div class="il"><button class="pill sm" data-act="upd" data-k="${x.i}">Add Update</button>${x.st === 'investigating' ? `<button class="pill sm" data-act="watch" data-k="${x.i}">Mark Watching</button>` : ''}<button class="pill sm" data-act="resolve" data-k="${x.i}">Mark Resolved</button></div>` : '', 'mt14')).join('') || `<div class="card m0">${cb('<div class="empty">No incidents.</div>')}</div>`}`; }
  function vOncall() { const staff = BO.users.filter((u) => u.role !== 'trader');
    return `${ph('On Call', `Who gets woken up. Alerts go out as set in ${XL('Settings', 'notif', 'Staff Notifications')}. People are managed in ${XL('Team', 'members', 'Team')}.`)}
      <div class="two">${card('This Week', '', table(['Day', 'First', 'Backup'], ROTA.map((r, i) => [F.et(Date.now()).toLocaleDateString('en-US', { weekday: 'short' }) === r[0] ? `<b>${r[0]}</b> ${b('Today', 'sched')}` : r[0], `<select data-rota="${i}:1" aria-label="First on ${r[0]}" style="width:180px">${staff.map((u) => `<option ${F.full(u) === r[1] ? 'selected' : ''}>${esc(F.full(u))}</option>`).join('')}</select>`, `<select data-rota="${i}:2" aria-label="Backup on ${r[0]}" style="width:180px"><option value="">Nobody</option>${staff.map((u) => `<option ${F.full(u) === r[2] ? 'selected' : ''}>${esc(F.full(u))}</option>`).join('')}</select>`])))}
      ${card('Escalation', '', cb(tl([['Right away', F.on('slack') ? 'Slack alert to the team channel' : 'Email to the first person (connect Slack for chat alerts)'], ['After 10 minutes', 'Email to the first person'], ['After 20 minutes', 'Email to the backup'], ['After 30 minutes', 'Email to every admin']])))}</div>`; }
  root.addEventListener('change', (ev) => { const r2 = ev.target.dataset && ev.target.dataset.rota; if (!r2) return; const [i, j] = r2.split(':').map(Number); const v = ROTA.map((x) => x.slice()); v[i][j] = ev.target.value; F.put('health.oncall', v).then(() => toast('Saved')).catch((e) => toast(e.message)); });
  const done = (ok) => () => { toast(ok); setTimeout(() => location.reload(), 700); };
  const RAWI = (BO.lists && BO.lists.incidents) || [];
  const putI = (v, ok) => F.api('/list/incidents', { value: v }, 'PUT').then(done(ok)).catch((e) => toast(e.message));
  const APP = { title: 'System Health', stats: () => [['Status', HD ? (issues().length ? `${issues().length} Need Attention` : 'Normal') : '…', HD && issues().length ? 'warnt' : ''], ['Uptime', HD ? Math.floor(HD.uptime / 3600) + ' h' : '…'], ['Failed Jobs', HD ? HD.jobs.filter((j) => !j.ok).length : '…']],
    areas: [{ h: 'Health' }, { id: 'ov', n: 'Status', b: () => (HD && issues().length) || null, bad: true, tabs: [['overview', 'Status']] }, { id: 'jb', n: 'Background Jobs', b: () => (HD && HD.jobs.filter((j) => !j.ok).length) || null, tabs: [['jobs', 'Background Jobs']] }, { id: 'hk', n: 'Webhooks', tabs: [['hooks', 'Webhooks']] }, { id: 'er', n: 'API Errors', tabs: [['errors', 'API Errors']] }, { h: 'Response' }, { id: 'in', n: 'Incidents', b: () => INC.filter((x) => x.st !== 'resolved').length || null, tabs: [['incidents', 'Incidents']] }, { id: 'oc', n: 'On Call', tabs: [['oncall', 'On Call']] }],
    views: { overview: vOverview, jobs: vJobs, hooks: vHooks, errors: vErrors, incidents: vIncidents, oncall: vOncall },
    click: (a, el, id, k) => { switch (a) {
      case 'upd': F.form({ title: 'Post an Update', intro: 'Added to this incident with the time.', fields: [{ k: 't', label: 'Update', type: 'textarea', req: 'Write the update.', max: 600 }], ok: 'Post Update' }).then((f) => { if (!f) return; const v = RAWI.slice(); v[+k] = Object.assign({}, v[+k], { upd: (v[+k].upd || []).concat([{ at: new Date().toISOString(), text: f.t }]) }); putI(v, 'Update posted'); }); return 0;
      case 'watch': { const v = RAWI.slice(); const x = v[+k]; v[+k] = Object.assign({}, x, { st: 'watching', upd: (x.upd || []).concat([{ at: new Date().toISOString(), text: 'A fix is in place. We are watching it. Updated by ' + F.me() }]) }); putI(v, 'Marked as watching'); return 0; }
      case 'resolve': { const v = RAWI.slice(); const x = v[+k]; v[+k] = Object.assign({}, x, { st: 'resolved', resolved: new Date().toISOString(), lasted: (() => { const m = Math.round((Date.now() - new Date(x.at)) / 6e4); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; })(), upd: (x.upd || []).concat([{ at: new Date().toISOString(), text: 'Resolved by ' + F.me() }]) }); putI(v, 'Resolved. The status page is updated.'); return 0; }
      case 'newInc': S.drawer = { id: 'new' }; return 1;
      case 'saveInc': { const t = ((root.querySelector('#it') || {}).value || '').trim(); if (!t) { toast('Say what is wrong.'); return 0; } const svc = root.querySelector('#isc').value; const d0 = S.drawer; F.drawerSave(F.api('/list/incidents', { value: [{ id: 'INC-' + Date.now().toString(36).toUpperCase(), t, text: t, service: svc, sev: root.querySelector('#isv').value, body: ((root.querySelector('#ibd') || {}).value || '').trim().slice(0, 600), st: 'investigating', at: new Date().toISOString(), who: F.me(), pub: root.querySelector('#ipb').checked, upd: [{ at: new Date().toISOString(), text: t }] }].concat(RAWI) }, 'PUT'), () => { if (S.drawer === d0) S.drawer = null; done('Reported')(); }, '#it'); return 0; }
      default: return 0; } },
    drawer: (d) => (d.id === 'new' ? { title: 'Report a Problem', body: `${fld('it', 'What Is Wrong', '', 'placeholder="For example: Checkout is slow"')}<div class="fl"><label for="ibd">Details (Optional, Shown on the Status Page)</label><textarea id="ibd" rows="3" maxlength="600" placeholder="What traders may notice and what we are doing"></textarea></div><div class="fl"><label for="isc">Service</label><select id="isc">${SV.map((s) => `<option>${esc(s.n)}</option>`).join('')}</select></div><div class="fl"><label for="isv">How Bad</label><select id="isv"><option>Minor</option><option>Major</option><option>Everything Down</option></select></div><div class="srow"><span>Show on Public Status Page</span><label class="chk"><input type="checkbox" id="ipb" checked aria-label="Show on status page"></label></div>`, foot: '<button class="pill pri" data-act="saveInc">Report</button>' } : null) };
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
  function ROUTE(hv, P) { if (APP.views[hv]) S.view = hv; if (APP.route) APP.route(hv, P); }
  // deep links: Board.dc.html#view?key=value
  const DEEP = () => { try { const raw = decodeURIComponent((location.hash || '').slice(1)); if (!raw) return; const [hv, hq] = raw.split('?'); const P = {}; (hq || '').split('&').forEach((kv) => { const [k, v] = kv.split('='); if (k) P[k] = v || ''; }); ROUTE(hv, P); } catch (e) { /* no deep link */ } };
  DEEP();
  window.addEventListener('hashchange', () => { if (!root.isConnected) return; if ('drawer' in S) S.drawer = null; DEEP(); render(); const mm = root.querySelector('.main'); if (mm) mm.scrollTop = 0; });
  if (APP.tick) { const tk = setInterval(() => { if (!root.isConnected) { clearInterval(tk); return; } APP.tick(); }, 3000); }
  render();

}
