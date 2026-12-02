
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
  const table = (head, rows, opts = {}) => `<div class="tsc"><table class="t ${opts.cls || ''}"><thead><tr>${head.map((h) => { const [l, c] = Array.isArray(h) ? h : [h, '']; return `<th class="${c}">${l}</th>`; }).join('')}</tr></thead><tbody>${rows.length ? rows.map((row, i) => `<tr ${opts.row ? opts.row(i) : ''}>${row.map((c, j) => { const h = head[j]; const cls = Array.isArray(h) ? h[1] : ''; return `<td class="${cls}${cls.includes('num') ? ' nw' : ''}" data-l="${esc(String(Array.isArray(h) ? h[0] : h).replace(/<[^>]*>/g, ''))}">${c}</td>`; }).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}"><div class="empty">${opts.empty || 'Nothing here.'}</div></td></tr>`}</tbody></table></div>`;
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
  // ===== Marketing ===== /*LIVE*/
  const F = window.FSG; const BO = F.BO;
  const ROLE = (BO.me || {}).role;
  const NOTE_ADMIN = 'Only admins can see marketing journeys.';
  const REPORT_VIEWS = ['overview', 'reports', 'cohorts', 'insights'];
  const CAN = ROLE === 'admin' ? 'all' : ROLE === 'finance' ? 'rep' : 'none';
  const allowed = (v) => CAN === 'all' || (CAN === 'rep' && REPORT_VIEWS.includes(v));
  const TITLES = { overview: 'Marketing Overview', reports: 'Marketing Reports', journeys: 'Customer Journeys', cohorts: 'Cohorts', insights: 'Insights', links: 'Tracking Links', sync: 'Sending Sales to Ad Platforms', spend: 'Ad Spend' };
  const DENY = { journeys: NOTE_ADMIN, links: 'Only admins can see and build tracking links.', sync: 'Only admins can see what is sent to ad platforms.', spend: 'Only admins can see and import ad spend.' };
  const MODELS = [['first', 'First'], ['last', 'Last'], ['linear', 'Linear'], ['decay', 'Time Decay'], ['position', 'Position']];
  const BYS = [['platform', 'Platform'], ['source', 'Source'], ['campaign', 'Campaign'], ['adset', 'Ad Set'], ['ad', 'Ad'], ['creative', 'Creative']];
  const NEXT = { platform: 'campaign', campaign: 'adset', adset: 'ad' };
  const PLN = { meta: 'Meta', google: 'Google', tiktok: 'TikTok', x: 'X', affiliate: 'Affiliate', email: 'Email', organic: 'Organic', referral: 'Referral', direct: 'Direct' };
  const PI = {"meta": "M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a7 7 0 0 0 .265.86 5.3 5.3 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.7 3.7 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a45 45 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.26 2.26 0 0 1 1.088-.285", "googleads": "M4 22.93a4 4 0 1 1 0-8 4 4 0 0 1 0 8m19.464-6.001-8-13.857a4 4 0 0 0-6.93 4l8.001 13.857a4.001 4.001 0 0 0 6.93-4M7.514 4.844l-5.95 10.304A4.5 4.5 0 0 1 4 14.43c2.56-.008 4.625 2.158 4.494 4.715l3.217-5.573-3.61-6.25a4.46 4.46 0 0 1-.587-2.478", "tiktok": "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07", "x": "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z"};
  const PIC = { meta: '#0866FF', google: '#4285F4' };
  const PIK = { meta: 'meta', google: 'googleads', tiktok: 'tiktok', x: 'x' };
  const NI = { affiliate: '<circle cx="9" cy="8" r="3"/><path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 6.5a2.6 2.6 0 0 1 0 5M18 14c1.8.6 3 2.2 3 4.5"/>', email: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="m4 7.5 8 6 8-6"/>', organic: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.100-3.8 8.500c-2.600-2.400-3.800-5.200-3.800-8.500s1.200-6.100 3.800-8.500"/>', referral: '<path d="M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1"/>', direct: '<path d="M5 12h14M13 6l6 6-6 6"/>' };
  const plIcon = (p, sz) => { const z = sz || 14; if (PI[PIK[p]]) return `<svg class="mkpi" viewBox="0 0 24 24" width="${z}" height="${z}" aria-hidden="true" fill="${PIC[p] || 'currentColor'}"><path d="${PI[PIK[p]]}"/></svg>`; const n = NI[p] || '<circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16v.01"/>'; return `<svg class="mkpi" viewBox="0 0 24 24" width="${z}" height="${z}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${n}</svg>`; };
  const PLC = { meta: 'Me', google: 'Go', tiktok: 'Tk', x: 'X', affiliate: 'Af', email: 'Em', organic: 'Or', referral: 'Rf', direct: 'Di' };
  const ADP = ['meta', 'google', 'tiktok', 'x'];
  const INTEG = { meta: 'meta_capi', google: 'google_ads', tiktok: 'tiktok_events', x: 'x_conversions' };
  const MACROS = { meta: { campaign: '{{campaign.id}}', adset: '{{adset.id}}', ad: '{{ad.id}}', creative: '' }, google: { campaign: '{campaignid}', adset: '{adgroupid}', ad: '{creative}', creative: '' }, tiktok: { campaign: '__CAMPAIGN_ID__', adset: '__AID__', ad: '__CID__', creative: '' }, x: null };
  const PAGES = [['/', 'Home'], ['/signup', 'Sign Up'], ['/rules', 'Rules'], ['/faq', 'FAQ'], ['/blog', 'Blog'], ['custom', 'Other Page']];
  const SITE = 'https://fundedsky.com';
  const TODAY = F.isoET(Date.now());
  const iso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  const dlab = (s) => { if (!iso(s)) return String(s || ''); const p = s.split('-').map(Number); return MON[p[1] - 1] + ' ' + p[2]; };
  const dash = '—';
  const fin = (v) => v != null && isFinite(v);
  const mo = (v, d) => (fin(v) ? money(v, d == null ? 0 : d) : dash);
  const rx = (v) => (fin(v) ? (+v).toFixed(2) + 'x' : dash);
  const nn = (v) => (fin(v) ? num(v) : dash);
  const pw = (v) => (fin(v) ? Math.round((Math.abs(v) <= 1 ? v * 100 : +v)) + '%' : dash);
  const pc = (v) => (fin(v) ? ((Math.abs(v) <= 1 ? v * 100 : +v).toFixed(1) + '%') : dash);
  const tcase = (s) => String(s || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const pname = (p) => PLN[p] || (p ? tcase(p) : 'Unknown');
  const pchip = (p, nm) => `<span class="mkp"><i class="mkc" data-p="${esc(p)}">${plIcon(p)}</i>${nm === false ? '' : `<span>${esc(pname(p))}</span>`}</span>`;
  const enc = (v) => encodeURIComponent(encodeURIComponent(v));
  const dec = (v) => { try { return decodeURIComponent(v); } catch (e) { return v; } };
  const qs = (o) => Object.keys(o).filter((k) => o[k] !== '' && o[k] != null).map((k) => k + '=' + encodeURIComponent(o[k])).join('&');
  const M = { model: 'last', from: F.daysIso(30)[0], to: TODAY, by: 'platform', cust: 'all', platform: '', campaign: '', adset: '', lab: {}, sort: 'revenue', dir: -1, cby: 'week', cdim: 'platform', cm: 'ltv', q: '', jp: 0, u: '', sp: '', ss: '', sg: 0, sf: '', sv: 'day' };
  S.L = { platform: 'meta', page: '/', custom: '', name: '', campaign: '', adset: '', ad: '', creative: '' };
  const C = {};
  const load = (key, path) => {
    let e = C[key]; if (e) return e;
    e = C[key] = { st: 'load' };
    F.api(path).then((d) => { e.st = 'ok'; e.d = d; }).catch((err) => { e.st = 'err'; e.err = err.message || 'Could not load this.'; }).then(() => { if (root.isConnected) render(); });
    return e;
  };
  const reload = (prefix) => { Object.keys(C).forEach((k) => { if (k.indexOf(prefix) === 0) delete C[k]; }); };
  const gate = (e, t, p) => {
    if (e.st === 'load') return `${ph(t, p)}<div class="card m0">${cb('<div class="empty">Loading…</div>')}</div>`;
    if (e.st === 'err') return `${ph(t, p)}<div class="card m0">${cb(`<div class="empty mkerr" role="alert">${esc(e.err)}${/^only /i.test(e.err) ? '' : '<div style="margin-top:12px"><button class="pill sm" data-act="mkRetry">Try Again</button></div>'}</div>`)}</div>`;
    return null;
  };
  const denied = (v) => `${ph(TITLES[v], '')}<div class="card m0">${cb(`<div class="empty"><b style="color:var(--tx);display:block;margin-bottom:6px">${esc(CAN === 'none' ? NOTE_ADMIN : DENY[v] || NOTE_ADMIN)}</b>${CAN === 'none' ? 'Marketing reports are for admins and finance.' : 'Finance can see the reports, cohorts and insights.'}</div>`)}</div>`;
  const hashOf = (v) => {
    const p = {};
    if (['overview', 'reports', 'cohorts', 'insights', 'spend'].includes(v)) { p.from = M.from; p.to = M.to; }
    if (v === 'overview' || v === 'reports') p.model = M.model;
    if (v === 'reports') { p.by = M.by; if (M.cust !== 'all') p.cust = M.cust; ['platform', 'campaign', 'adset'].forEach((k) => { if (M[k]) p[k] = M[k]; }); }
    if (v === 'cohorts') { p.by = M.cby; p.dim = M.cdim; p.m = M.cm; }
    if (v === 'journeys') { if (M.u) p.u = M.u; else { if (M.q) p.q = M.q; if (M.jp) p.page = M.jp; } }
    if (v === 'sync') { if (M.sp) p.platform = M.sp; if (M.ss) p.status = M.ss; if (M.sg) p.page = M.sg; }
    if (v === 'spend' && M.sf) p.platform = M.sf;
    const s = Object.keys(p).map((k) => k + '=' + enc(p[k])).join('&');
    return v + (s ? '?' + s : '');
  };
  const sync = (push) => F.mark(hashOf(S.view), !!push);
  const presetNow = () => { if (M.to !== TODAY) return ''; if (M.from === TODAY.slice(0, 8) + '01') return 'mtd'; return ['7', '30', '90'].find((n) => F.daysIso(+n)[0] === M.from) || ''; };
  const bar = (o) => `<div class="mkbar">
    ${o.model ? `<div class="mkf"><span class="hint">Credit Model</span><div class="seg" role="group" aria-label="Credit model">${MODELS.map((m) => `<button class="${M.model === m[0] ? 'on' : ''}" data-act="mkModel" data-v="${m[0]}">${m[1]}</button>`).join('')}</div></div>` : ''}
    ${o.range === false ? '' : `<div class="mkf"><span class="hint">Date Range (New York Time)</span><div class="mkrg"><div class="seg" role="group" aria-label="Date range">${[['7', '7 Days'], ['30', '30 Days'], ['90', '90 Days'], ['mtd', 'Month to Date']].map((m) => `<button class="${presetNow() === m[0] ? 'on' : ''}" data-act="mkRange" data-v="${m[0]}">${m[1]}</button>`).join('')}</div>
      <input type="date" data-mk="from" value="${esc(M.from)}" max="${TODAY}" aria-label="From date"><span class="hint">to</span><input type="date" data-mk="to" value="${esc(M.to)}" max="${TODAY}" aria-label="To date"></div></div>`}
    ${o.extra || ''}</div>`;
  const platSeg = (act, cur, all) => `<div class="seg mkps" role="group" aria-label="Platform">${(all ? [['', 'All']] : []).concat(ADP.map((p) => [p, pname(p)])).map((m) => `<button class="${cur === m[0] ? 'on' : ''}" data-act="${act}" data-v="${m[0]}" aria-label="${esc(m[1])}">${m[0] ? plIcon(m[0], 15) : ''}<span>${esc(m[1])}</span></button>`).join('')}</div>`;
  const mksel = (k, opts, cur, label) => `<select data-mk="${k}" aria-label="${esc(label)}">${opts.map((o) => `<option value="${esc(o[0])}" ${String(cur) === String(o[0]) ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`;
  const rangeLab = () => `${dlab(M.from)} to ${dlab(M.to)}, ${M.to.slice(0, 4)}`;
  const anyConnected = () => ADP.some((p) => F.on(INTEG[p]));
  const connectBar = (on) => ((on == null ? anyConnected() : on) ? '' : `<div class="stbar warn"><i></i><b>No Ad Platform Connected Yet</b><span class="hint">Spend and sales sending need at least one. Add the keys in ${XL('Settings', 'int', 'Settings › Integrations')}.</span></div>`);
  // Master switch for person-level tracking (server: mk.settings tracking). on: true, false, or null while not known.
  const trackBar = (on) => {
    if (on == null) return ''; const adm = ROLE === 'admin'; const note = adm ? '' : ' Only admins can change this.';
    const btn = adm ? `<button class="pill sm${on ? '' : ' pri'}" data-act="mkTrack" data-v="${on ? 0 : 1}">${on ? 'Turn Off' : 'Turn On Tracking'}</button>` : '';
    return on ? `<div class="stbar mktr" role="status"><i></i><b>Tracking Is On</b><span class="hint">Visitors who accept analytics cookies are tracked, and their sales can be sent to ad platforms.${note}</span>${btn}</div>`
      : `<div class="stbar warn mktr" role="status"><i></i><b>Tracking Is Off</b><span class="hint">Turn it on once the privacy policy update is approved. Until then no visitor is tracked and nothing is sent to ad platforms.${note}</span>${btn}</div>`;
  };
  const sevB = (s) => (s === 'hi' ? b('High', 'err') : s === 'md' ? b('Medium', 'draft') : b('Low', 'plain'));
  const KINDL = { scale: 'Scale Up', cut: 'Cut Back', ltv: 'Lifetime Value', spike: 'Spend Spike', gap: 'Tracking Gap', refunds: 'Refunds' };

  function vOverview() {
    const e = load('sum|' + M.from + '|' + M.to + '|' + M.model, '/mk/summary?' + qs({ from: M.from, to: M.to, model: M.model }));
    const g = gate(e, TITLES.overview, 'Spend, sales and tracking health for the dates you pick.'); if (g) return g;
    const d = e.d; const t = d.totals || {}; const tr = d.tracking || {}; const days = d.byDay || [];
    const none = !(t.orders || t.spend || t.revenue) && days.every((x) => !x.spend && !x.revenue);
    const mdl = (MODELS.find((m) => m[0] === M.model) || [0, 'Last'])[1];
    const tiles7 = tiles([['Spend', mo(t.spend), 'In ad platforms'], ['Net Revenue', mo(t.netRevenue), `${mo(t.revenue)} sold, ${mo(Math.abs(t.refunds || 0) + Math.abs(t.chargebacks || 0))} given back`, 'ok'], ['ROAS', rx(t.roas), 'Net revenue per $1 spent'], ['CAC', mo(t.cac, 2), 'Spend per new customer'], ['LTV (90 Days)', mo(t.ltv90, 2), 'Per new customer'], ['Orders', nn(t.orders), 'Paid orders'], ['New vs Returning', `${nn(t.newCustomers)} / ${nn(t.returningCustomers)}`, 'New customers / returning']], 't7');
    const chart = days.length > 1 ? card('Net Revenue and Spend', rangeLab(), cb(lineChart('mkd', days.map((x) => dlab(x.d)), [{ name: 'Net Revenue', v: days.map((x) => +x.netRevenue || 0) }, { name: 'Spend', v: days.map((x) => +x.spend || 0), cls: 'cmp' }], (v) => mo(v)))) : '';
    const trk = Object.keys(tr).length === 0 || (!tr.consentedVisitors && !tr.anonVisits)
      ? card('Tracking Health', '', cb('<div class="empty"><b style="color:var(--tx);display:block;margin-bottom:6px">No Consent Data Yet</b>Visitors appear here only after they accept analytics cookies. Until then sales stay unattributed and only the Analytics board counts visits.</div>'))
      : card('Tracking Health', 'Only visitors who accepted analytics cookies are tracked', cb(tiles([['Consented Visitors', nn(tr.consentedVisitors), `${nn(tr.anonVisits)} more visits counted without a name`], ['Match Rate', pc(tr.matchRate), 'Orders tied to a known visitor'], ['Unattributed Orders', nn(tr.unattributedOrders), 'No tracked visit before the order', tr.unattributedOrders ? 'warnt' : '']], 't3')));
    return `${ph(TITLES.overview, `Credit model: ${mdl}. ${rangeLab()}.`, `<button class="pill pri" data-act="go" data-v="reports">Open Reports</button>`)}
      ${trackBar(tr.enabled == null ? null : tr.enabled === true)}${bar({ model: true })}${connectBar()}
      ${none ? card('No Marketing Data Yet', '', cb('<div class="empty">Nothing was spent or sold in these dates. Pick a longer range, or connect an ad platform and import spend so ROAS and CAC can be worked out.</div>')) : `${tiles7}${chart}`}
      <div class="mt14">${trk}</div>`;
  }

  const SORTK = { name: (r) => String(r.label || r.key || '').toLowerCase() };
  const repKey = () => `rep|${M.from}|${M.to}|${M.model}|${M.by}|${M.cust}|${M.platform}|${M.campaign}|${M.adset}`;
  function repRows(e) {
    let rows = (e.d.rows || []).slice();
    const lb = (rows[0] || {}).labels; if (lb) { if (lb.campaign && M.campaign) M.lab.campaign = lb.campaign; if (lb.adset && M.adset) M.lab.adset = lb.adset; }
    const k = M.sort; const f = SORTK[k] || ((r) => (fin(r[k]) ? +r[k] : -Infinity * M.dir));
    rows = rows.slice().sort((a, c) => { const x = f(a), y = f(c); return x < y ? -M.dir : x > y ? M.dir : 0; });
    return rows;
  }
  let ROWS = [];
  const sortTh = (k, l, num) => [`<button class="mks ${M.sort === k ? 'on' : ''}" data-act="mkSort" data-k="${k}" aria-label="Sort by ${l}">${l}<em>${M.sort === k ? (M.dir < 0 ? '▾' : '▴') : ''}</em></button>`, num ? 'num' : ''];
  function crumbs() {
    const c = [`<button class="lnk" data-act="mkCrumb" data-k="0">All Platforms</button>`];
    if (M.platform) c.push(`<button class="lnk" data-act="mkCrumb" data-k="1">${esc(pname(M.platform))}</button>`);
    if (M.campaign) c.push(`<button class="lnk" data-act="mkCrumb" data-k="2">${esc(M.lab.campaign || M.campaign)}</button>`);
    if (M.adset) c.push(`<button class="lnk" data-act="mkCrumb" data-k="3">${esc(M.lab.adset || M.adset)}</button>`);
    return c.length > 1 ? `<div class="mkcr" aria-label="Where you are">${c.join('<span class="hint">›</span>')}</div>` : '';
  }
  function vReports() {
    const e = load(repKey(), '/mk/report?' + qs({ from: M.from, to: M.to, model: M.model, by: M.by, cust: M.cust, platform: M.platform, campaign_id: M.campaign, adset_id: M.adset }));
    const g = gate(e, TITLES.reports, 'Spend and sales by where the customer came from.'); if (g) return g;
    ROWS = repRows(e); const t = e.d.totals || {}; const un = e.d.unattributed || {}; const drill = NEXT[M.by];
    const heads = [['Name', ''], sortTh('spend', 'Spend', 1), sortTh('clicks', 'Clicks', 1), sortTh('visits', 'Visits', 1), sortTh('signups', 'Signups', 1), sortTh('orders', 'Orders', 1), sortTh('revenue', 'Revenue', 1), sortTh('refunds', 'Refunds', 1), sortTh('chargebacks', 'Chargebacks', 1), sortTh('netRevenue', 'Net Revenue', 1), sortTh('roas', 'ROAS', 1), sortTh('cac', 'CAC', 1), sortTh('ltv', 'LTV', 1), sortTh('newCustomers', 'New', 1), sortTh('returningCustomers', 'Returning', 1)];
    heads[0] = sortTh('name', 'Name', 0);
    const cells = (r) => [mo(r.spend), nn(r.clicks), nn(r.visits), nn(r.signups), nn(r.orders), mo(r.revenue), mo(Math.abs(r.refunds || 0)), mo(Math.abs(r.chargebacks || 0)), `<b>${mo(r.netRevenue)}</b>`, `<span class="${fin(r.roas) ? (r.roas >= 1 ? 'mkup' : 'mkdn') : ''}">${rx(r.roas)}</span>`, mo(r.cac, 2), mo(r.ltv, 2), nn(r.newCustomers), nn(r.returningCustomers)];
    const nameCell = (r, i) => `${drill ? `<button class="lnk mkdr" data-act="mkDrill" data-id="${i}" aria-label="Open ${esc(r.label || r.key)}">${esc(r.label || r.key || 'Unknown')} <span aria-hidden="true">›</span></button>` : `<b>${esc(r.label || r.key || 'Unknown')}</b>`}${M.by !== 'platform' && r.platform ? `<small class="hint" style="display:block;margin-top:2px">${pchip(r.platform)}</small>` : ''}`;
    const body = ROWS.map((r, i) => [nameCell(r, i)].concat(cells(r)));
    if (ROWS.length) body.push(['<b>Total</b>'].concat(cells(t).map((x) => `<b>${x.replace(/<\/?b>/g, '')}</b>`)));
    const unRow = (un.orders || un.revenue) ? `<p class="hint mkun">Unattributed: ${nn(un.orders)} ${un.orders === 1 ? 'order' : 'orders'}, ${mo(un.revenue)}. These had no tracked visit before the purchase, so no ad gets credit.</p>` : '';
    const lvl = (BYS.find((x) => x[0] === M.by) || [0, ''])[1];
    const extra = `<div class="mkf"><span class="hint">Group By</span>${mksel('by', BYS, M.by, 'Group by')}</div><div class="mkf"><span class="hint">Customers</span><div class="seg" role="group" aria-label="Customers">${[['all', 'All'], ['new', 'New'], ['returning', 'Returning']].map((m) => `<button class="${M.cust === m[0] ? 'on' : ''}" data-act="mkCust" data-v="${m[0]}">${m[1]}</button>`).join('')}</div></div>`;
    return `${ph(TITLES.reports, 'Click a name to go from platform to campaign, ad set and ad. Click a column to sort.', `<button class="pill" data-act="mkCsv" ${ROWS.length ? '' : 'disabled'}>Export CSV</button>`)}
      ${bar({ model: true, extra })}${crumbs()}
      ${card(`By ${lvl}`, `${ROWS.length} ${ROWS.length === 1 ? 'row' : 'rows'} · ${rangeLab()}`, table(heads, body, { cls: 'mkt', empty: 'No sales or spend for these dates and filters yet.' }))}${unRow}`;
  }

  const stBadge = (s) => (s === 'lead' ? b('Lead', 'plain') : s === 'customer' ? b('Customer', 'live') : s === 'refunded' ? b('Refunded', 'draft') : s === 'chargeback' ? b('Chargeback', 'err') : b(tcase(s), 'plain'));
  const touchL = (t) => (t && (t.platform || t.source) ? `${pchip(t.platform || t.source)}${t.campaign ? `<small class="hint" style="display:block;margin-top:2px">${esc(t.campaign)}</small>` : ''}` : '<span class="hint">None</span>');
  function vJourneys() {
    if (M.u) return vJourney();
    const e = load(`jn|${M.q}|${M.jp}`, '/mk/journeys?' + qs({ q: M.q, page: M.jp }));
    const g = gate(e, TITLES.journeys, 'One person at a time: every visit, sign up and purchase, and which ad got the credit.'); if (g) return g;
    const rows = e.d.rows || [];
    const search = `<div class="mkbar"><div class="mkf" style="flex:1;min-width:220px"><span class="hint">Find a Person</span><div class="mkrg"><input id="mkq" type="search" value="${esc(M.q)}" placeholder="Name, email or trader ID" maxlength="80" aria-label="Find a person" style="max-width:360px"><button class="pill pri" data-act="mkSearch">Search</button>${M.q ? '<button class="pill" data-act="mkClear">Clear</button>' : ''}</div></div></div>`;
    const tb = table(['Person', 'First Touch', 'Last Touch', ['Touches', 'num'], ['Orders', 'num'], ['Net Revenue', 'num'], 'Status'], rows.map((r) => [`<b>${esc(r.name || 'Unnamed')}</b><small class="hint" style="display:block;margin-top:2px">${esc(r.email || '')}${r.tid ? ' · <span class="mono">' + esc(r.tid) + '</span>' : ''}</small>`, touchL(r.firstTouch), touchL(r.lastTouch), nn(r.touches), nn(r.orders), mo(r.netRevenue), stBadge(r.status)]), { cls: 'mkt', row: (i) => `class="lk" tabindex="0" data-act="mkJ" data-id="${esc(rows[i].userId)}"`, empty: M.q ? 'Nobody matches that search.' : 'No tracked people yet. People appear here after they accept analytics cookies and visit from an ad or link.' });
    const pager = (M.jp > 0 || e.d.more) ? `<div class="mkpg"><button class="pill sm" data-act="mkJPage" data-v="-1" ${M.jp ? '' : 'disabled'}>Previous</button><span class="hint">Page ${M.jp + 1}</span><button class="pill sm" data-act="mkJPage" data-v="1" ${e.d.more ? '' : 'disabled'}>Next</button></div>` : '';
    return `${ph(TITLES.journeys, 'Only people who accepted analytics cookies. Opening a person is recorded in the audit log.')}${search}${card('People', `${rows.length} shown`, tb)}${pager}`;
  }
  function tlItem(x) {
    const t = x.type; const when = `<span class="mkw">${esc(F.when(x.at))}</span>`;
    if (t === 'touch') {
      const cr = x.credit || {}; const w = +cr[M.model] || 0;
      const sub = [x.adset, x.ad, x.creative].filter(Boolean).map(esc).join(' › ');
      const chips = MODELS.map((m) => (+cr[m[0]] > 0 ? `<span class="mkch ${m[0] === M.model ? 'on' : ''}">${m[1]} ${pw(+cr[m[0]])}</span>` : '')).join('');
      return `<li class="mkti touch ${w > 0 ? 'cr' : ''}"><i class="mkdot" aria-hidden="true"></i><div class="mkbd"><div class="mkh1">${pchip(x.platform || x.source)}${x.campaign ? `<b>${esc(x.campaign)}</b>` : '<span class="hint">No campaign</span>'}${x.clickKind ? b('Click · ' + esc(x.clickKind), 'sched') : b('Visit', 'plain')}</div>${sub ? `<div class="hint">${sub}</div>` : ''}${x.landing ? `<div class="hint mono">${esc(x.landing)}</div>` : ''}<div class="mkcc">${chips || '<span class="hint">No credit in any model</span>'}</div></div>${when}</li>`;
    }
    const L = { signup: ['Signed Up', 'sched'], purchase: ['Purchase', 'live'], refund: ['Refund', 'draft'], chargeback: ['Chargeback', 'err'], chargeback_won: ['Chargeback Won', 'live'] }[t] || [tcase(t), 'plain'];
    const amt = fin(x.amount) && +x.amount !== 0 ? `<b class="${x.amount < 0 ? 'mkdn' : 'mkup'}">${x.amount < 0 ? '−' : '+'}${money(Math.abs(x.amount), 2)}</b>` : '';
    return `<li class="mkti ev"><i class="mkdot ev" aria-hidden="true"></i><div class="mkbd"><div class="mkh1">${b(L[0], L[1])}${x.orderCode ? `<span class="mono">${esc(x.orderCode)}</span>` : ''}${amt}</div></div>${when}</li>`;
  }
  function vJourney() {
    const e = load('jd|' + M.u, '/mk/journeys/' + encodeURIComponent(M.u));
    const g = gate(e, TITLES.journeys, ''); const back = `<button class="pill sm" data-act="mkJBack">← All People</button>`;
    if (g) return `${g}<div style="margin-top:14px">${back}</div>`;
    const p = e.d.person || {}; const tl2 = e.d.timeline || [];
    const orders = tl2.filter((x) => x.type === 'purchase').length;
    const facts = kv([['First Seen', esc(F.when(p.firstSeen))], ['Devices', nn(p.visitors)], ['Consent', esc(tcase(p.consent || 'unknown'))], ['Purchases', nn(orders)]]);
    return `${ph(esc(p.name || 'Unnamed'), `${esc(p.email || '')}${p.tid ? ` · <a class="lnk" href="${F.userHref(p.tid)}">Open Profile</a>` : ''}`, back)}
      ${bar({ model: true, range: false })}
      <div class="two mkj">${card('Timeline', `${tl2.length} ${tl2.length === 1 ? 'step' : 'steps'}`, cb(tl2.length ? `<ol class="mktl">${tl2.map(tlItem).join('')}</ol>` : '<div class="empty">Nothing recorded for this person yet.</div>'))}
      <div>${card('Person', '', cb(facts))}${card('How Credit Works', '', cb(`<p class="hint" style="margin:0">Each purchase is shared across the visits before it. The model picked above decides how: <b>First</b> gives it all to the first visit, <b>Last</b> to the last, <b>Linear</b> splits it evenly, <b>Time Decay</b> favours recent visits, <b>Position</b> favours the first and last.</p>`), '', 'mt14')}</div></div>`;
  }

  function cell(v, mx, f) { if (!fin(v) || !(v > 0)) return `<i class="mkcl z" title="No data yet">${dash}</i>`; return `<i class="mkcl" style="--a:${(0.12 + 0.5 * Math.min(1, v / mx)).toFixed(2)}" title="${esc(f(v))}">${esc(f(v))}</i>`; }
  function vCohorts() {
    const e = load(`co|${M.from}|${M.to}|${M.cby}|${M.cdim}`, '/mk/cohorts?' + qs({ from: M.from, to: M.to, by: M.cby, dim: M.cdim }));
    const g = gate(e, TITLES.cohorts, 'Customers grouped by when they first bought: how much each is worth after 0, 7, 30, 60 and 90 days.'); if (g) return g;
    const rows = e.d.cohorts || []; const K = ['d0', 'd7', 'd30', 'd60', 'd90']; const ltv = M.cm === 'ltv';
    const f = ltv ? (v) => money(v, 2) : (v) => v.toFixed(2) + 'x';
    const mx = Math.max(0.0001, ...rows.map((r) => Math.max(...K.map((k) => +((ltv ? r.ltv : r.roas) || {})[k] || 0))));
    const extra = `<div class="mkf"><span class="hint">Group By</span><div class="seg" role="group" aria-label="Cohort size">${[['week', 'Week'], ['month', 'Month']].map((m) => `<button class="${M.cby === m[0] ? 'on' : ''}" data-act="mkCby" data-v="${m[0]}">${m[1]}</button>`).join('')}</div></div><div class="mkf"><span class="hint">Split By</span>${mksel('cdim', [['platform', 'Platform'], ['source', 'Source'], ['campaign', 'Campaign']], M.cdim, 'Split by')}</div><div class="mkf"><span class="hint">Show</span><div class="seg" role="group" aria-label="Measure">${[['ltv', 'Lifetime Value'], ['roas', 'ROAS']].map((m) => `<button class="${M.cm === m[0] ? 'on' : ''}" data-act="mkCm" data-v="${m[0]}">${m[1]}</button>`).join('')}</div></div>`;
    const grid = rows.length ? `<div class="mkhw"><div class="mkh" role="table" aria-label="${ltv ? 'Lifetime value' : 'ROAS'} by cohort"><span class="mkhh" role="columnheader">Cohort</span><span class="mkhh r">Customers</span><span class="mkhh r">Cost</span>${['Day 0', 'Day 7', 'Day 30', 'Day 60', 'Day 90'].map((x) => `<span class="mkhh r">${x}</span>`).join('')}${rows.map((r) => `<span class="mkhr"><b>${esc(r.cohort)}</b>${r.dim ? `<small class="hint">${esc(PLN[r.dim] || r.dim)}</small>` : ''}</span><span class="mkhn">${nn(r.customers)}</span><span class="mkhn">${mo(r.cost)}</span>${K.map((k) => cell(+((ltv ? r.ltv : r.roas) || {})[k], mx, f)).join('')}`).join('')}</div></div>` : '<div class="empty">No cohorts in these dates yet. They appear once customers have bought.</div>';
    return `${ph(TITLES.cohorts, 'Darker means more. A dash means that day has not been reached yet or nothing was earned.')}${bar({ extra })}${card(ltv ? 'Lifetime Value per Customer' : 'Return on Ad Spend', `${rows.length} ${M.cby === 'week' ? 'weeks' : 'months'} · ${rangeLab()}`, cb(grid))}`;
  }

  const since = (d) => { const a = F.ago(d); return /min|hour/.test(a) ? a + ' ago' : a === 'Just now' ? 'just now' : a === 'Yesterday' ? 'yesterday' : 'on ' + a; };
  const sinceC = (d) => { const s = since(d); return s.charAt(0).toUpperCase() + s.slice(1); };
  const ev2 = (n) => (n == null ? dash : typeof n === 'number' ? (Math.abs(n) >= 100 ? num(n) : String(+n.toFixed(2))) : esc(n));
  function vInsights() {
    const e = load(`in|${M.from}|${M.to}`, '/mk/insights?' + qs({ from: M.from, to: M.to }));
    const g = gate(e, TITLES.insights, 'What to scale, cut or fix, in plain words.'); if (g) return g;
    const rank = { hi: 0, md: 1, lo: 2 }; const items = (e.d.items || []).slice().sort((a, c) => (rank[a.severity] == null ? 3 : rank[a.severity]) - (rank[c.severity] == null ? 3 : rank[c.severity]));
    const one = (x) => { const ev = x.evidence || {}; const lk = /^#(reports|spend|journeys|sync|cohorts|links|overview)(\?|$)/.test(x.link || '') ? x.link : '#reports';
      const evl = Object.keys(ev).length ? `<p class="hint mkev">${esc(tcase(ev.metric || 'Result'))}: <b>${ev2(ev.value)}</b>${ev.baseline != null ? ` against ${ev2(ev.baseline)} usually` : ''}. Based on ${nn(ev.n)} ${ev.n === 1 ? 'order' : 'orders'}${ev.low != null && ev.high != null ? `; the real figure is likely between ${ev2(ev.low)} and ${ev2(ev.high)}` : ''}.</p>` : '';
      return `<div class="card m0 mkin ${esc(x.severity || '')}"><div class="ch"><h3>${esc(x.title)}</h3><span class="lab">${esc(KINDL[x.kind] || tcase(x.kind))}</span>${sevB(x.severity)}</div>${cb(`<p style="margin:0 0 8px">${esc(x.text)}</p>${evl}<a class="pill sm" href="${esc(lk)}">${/^#spend/.test(lk) ? 'Open in Spend' : /^#sync/.test(lk) ? 'Open in Sync' : /^#journeys/.test(lk) ? 'Open in Journeys' : 'Open in Reports'}</a>`)}</div>`; };
    return `${ph(TITLES.insights, `Worked out every night from your sales and spend.${e.d.at ? ` Updated ${esc(since(e.d.at))}.` : ''}`)}${bar({})}
      ${items.length ? `<div class="mkins">${items.map(one).join('')}</div>` : card('Nothing to Flag Yet', '', cb('<div class="empty">Insights appear once there are enough orders to say something reliable. Check back after the next nightly run.</div>'))}`;
  }

  function vLinks() {
    const e = load('ln', '/mk/links'); const g = gate(e, TITLES.links, 'Build a tracked link for an ad, then paste it into the platform.'); if (g) return g;
    const L = S.L; const rows = e.d.rows || []; const mc = MACROS[L.platform];
    const pg = L.page === 'custom' ? L.custom : L.page;
    const fl = (k, label, ph2, hint) => `<div class="fl"><label for="mk-${k}">${label}</label><input id="mk-${k}" data-bind="L.${k}" data-quiet="1" value="${esc(L[k])}" placeholder="${esc(ph2 || '')}" maxlength="120">${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
    const builder = card('Build a Link', '', cb(`<div class="mkform">
      <div class="fl"><label>Platform</label>${platSeg('mkPlat', L.platform, false)}</div>
      ${fl('name', 'Link Name', 'Spring Sale, Video 1')}
      <div class="fl"><label for="mk-page">Page on fundedsky.com</label>${sel('L.page', PAGES, L.page, 'Page')}</div>
      ${L.page === 'custom' ? fl('custom', 'Page Path', '/pricing', 'Starts with a slash.') : ''}
      ${fl('campaign', 'Campaign', mc ? mc.campaign : 'campaign name or id')}
      ${fl('adset', 'Ad Set', mc ? mc.adset : 'ad group name or id')}
      ${fl('ad', 'Ad', mc ? mc.ad : 'ad name or id')}
      ${fl('creative', 'Creative', mc && mc.creative ? mc.creative : 'optional')}</div>
      <div class="mkmac">${mc ? `<span class="hint">${esc(pname(L.platform))} fills these in for you:</span> ${['campaign', 'adset', 'ad'].filter((k) => mc[k]).map((k) => `<code>${esc(mc[k])}</code>`).join(' ')} <button class="lnk" data-act="mkMacros">Use ${esc(pname(L.platform))} Macros</button>` : `<span class="hint">${esc(pname(L.platform))} has no macros. Type the campaign, ad set and ad ids yourself.</span>`}</div>
      <div class="mkbtn"><button class="pill pri" data-act="mkLinkNew">Create Link</button><span class="hint">Preview: ${esc(SITE + (pg || '/'))}</span></div>`));
    const list = card('Your Links', `${rows.length}`, table(['Name', 'Platform', 'Link', ['Clicks', 'num'], ['Orders', 'num'], ['Net Revenue', 'num'], 'Made', ''], rows.map((r, i) => [`<b>${esc(r.name)}</b>`, pchip(r.platform), `<span class="mono mkurl" title="${esc(r.url)}">${esc(r.url)}</span>`, nn(r.clicks), nn(r.orders), mo(r.netRevenue), `<span class="hint">${esc(F.dayLabel(r.createdAt))}</span>`, `<span class="mkact"><button class="pill sm" data-act="mkCopy" data-id="${i}">Copy</button><button class="pill sm dng" data-act="mkLinkDel" data-id="${i}">Delete</button></span>`]), { cls: 'mkt', empty: 'No links yet. Build your first one above.' }));
    return `${ph(TITLES.links, 'Build a tracked link for an ad, then paste it into the platform. Clicks and sales show up in Reports.')}${builder}<div class="mt14">${list}</div>`;
  }

  const obB = (s) => (s === 'sent' ? b('Sent', 'live') : s === 'queued' ? b('Queued', 'sched') : s === 'failed' ? b('Failed', 'err') : s === 'dead' ? b('Gave Up', 'err') : s === 'skipped' ? b('Skipped', 'plain') : b(tcase(s), 'plain'));
  const psB = (p) => (p.status === 'not_connected' ? b('Not Connected', 'plain') : p.status === 'off' ? b('Switched Off', 'draft') : p.status === 'failing' ? b('Failing', 'err') : p.status === 'working' ? b('Working', 'live') : b(tcase(p.status), 'plain'));
  function vSync() {
    const e = load(`sy|${M.sp}|${M.ss}|${M.sg}`, '/mk/sync?' + qs({ platform: M.sp, status: M.ss, page: M.sg }));
    const g = gate(e, TITLES.sync, 'Tells each ad platform about sales so its ads learn who buys.'); if (g) return g;
    const pl = e.d.platforms || []; const rows = e.d.rows || [];
    const cards = `<div class="mkpc">${pl.map((p) => `<div class="card m0 mkpl"><div class="ch"><h3>${pchip(p.id, false)} ${esc(p.name || pname(p.id))}</h3>${psB(p)}</div>${cb(p.status !== 'not_connected' ? `${kv([['Last Sent', esc(p.lastSent ? sinceC(p.lastSent) : 'Never')], ['Sent (24h)', nn(p.sent24h)], ['Failed (24h)', `<span class="${p.failed24h ? 'mkdn' : ''}">${nn(p.failed24h)}</span>`], ['Queued', nn(p.queued)]])}` : `<p class="hint" style="margin:0">Not connected. Add its keys in ${XL('Settings', 'int', 'Settings › Integrations')} and sales can be sent.</p>`)}</div>`).join('')}</div>`;
    const filt = `<div class="mkbar"><div class="mkf"><span class="hint">Platform</span>${platSeg('mkSyP', M.sp, true)}</div><div class="mkf"><span class="hint">Status</span>${mksel('ss', [['', 'Any Status'], ['queued', 'Queued'], ['sent', 'Sent'], ['failed', 'Failed'], ['dead', 'Gave Up'], ['skipped', 'Skipped']], M.ss, 'Status')}</div></div>`;
    const tb = table(['Event', 'Platform', 'Order', 'Status', ['Tries', 'num'], 'Next Try or Sent', 'Last Error', ''], rows.map((r, i) => [`<b>${esc(tcase(r.event))}</b>`, pchip(r.platform), `<span class="mono">${esc(r.orderCode || r.eventId || '')}</span>`, obB(r.status), nn(r.attempts), `<span class="hint">${esc(r.sentAt ? F.when(r.sentAt) : r.nextAt ? F.when(r.nextAt) : dash)}</span>`, r.lastError ? `<span class="mkle" title="${esc(r.lastError)}">${esc(r.lastError)}</span>` : dash, ['failed', 'dead'].includes(r.status) ? `<button class="pill sm" data-act="mkRetrySend" data-id="${i}">Retry</button>` : '']), { cls: 'mkt', empty: 'Nothing in the queue for this filter.' });
    const pager = (M.sg > 0 || e.d.more) ? `<div class="mkpg"><button class="pill sm" data-act="mkSPage" data-v="-1" ${M.sg ? '' : 'disabled'}>Previous</button><span class="hint">Page ${M.sg + 1}</span><button class="pill sm" data-act="mkSPage" data-v="1" ${e.d.more ? '' : 'disabled'}>Next</button></div>` : '';
    return `${ph(TITLES.sync, 'Only people who accepted cookies and came from that platform are sent, as scrambled (hashed) details.', `<button class="pill" data-act="mkSyncSet">Sending Settings</button>`)}${trackBar(e.d.settings && typeof e.d.settings.tracking === 'boolean' ? e.d.settings.tracking : null)}${connectBar(pl.some((p) => p.status !== 'not_connected'))}${cards}<div class="mt14">${filt}${card('Queue', `${rows.length} shown`, tb)}${pager}</div>`;
  }

  function vSpend() {
    const e = load(`sd|${M.from}|${M.to}|${M.sf}`, '/mk/spend?' + qs({ from: M.from, to: M.to, platform: M.sf }));
    const g = gate(e, TITLES.spend, 'What was spent on each ad platform, by day.'); if (g) return g;
    const rows = e.d.rows || []; const last = e.d.last || {};
    const cards = `<div class="mkpc">${ADP.map((p) => { const l = last[p]; const on = F.on(INTEG[p]) || !!l;
      const st = l ? (l.ok ? (l.error ? b('Synced With a Note', 'draft') : b('Synced', 'live')) : b('Failed', 'err')) : on ? b('Not Synced Yet', 'draft') : b('Not Connected', 'plain');
      const note = l ? (l.ok ? `Last pulled ${esc(since(l.at))}.${l.error ? ` <span style="color:var(--wa)">${esc(l.error)}</span>` : ''}` : `Last try ${esc(since(l.at))}: ${esc(l.error || 'it failed')}`) : on ? 'Connected. Use Sync Now or wait for the next pull.' : `Not connected. Add keys in ${XL('Settings', 'int', 'Settings › Integrations')}, or import a CSV.`;
      return `<div class="card m0 mkpl"><div class="ch"><h3>${pchip(p)}</h3>${st}</div>${cb(`<p class="hint" style="margin:0">${note}</p>`)}</div>`; }).join('')}</div>`;
    const tot = rows.reduce((a, r) => ({ s: a.s + (+r.spend || 0), i: a.i + (+r.impressions || 0), c: a.c + (+r.clicks || 0) }), { s: 0, i: 0, c: 0 });
    let body; let head;
    if (M.sv === 'day') {
      const m = {}; rows.forEach((r) => { const k = r.d + '|' + r.platform; const o = m[k] = m[k] || { d: r.d, platform: r.platform, s: 0, i: 0, c: 0, src: {} }; o.s += +r.spend || 0; o.i += +r.impressions || 0; o.c += +r.clicks || 0; o.src[r.src || 'api'] = 1; });
      const ag = Object.values(m).sort((a, c) => (a.d < c.d ? 1 : a.d > c.d ? -1 : a.platform < c.platform ? -1 : 1));
      head = ['Day', 'Platform', ['Spend', 'num'], ['Impressions', 'num'], ['Clicks', 'num'], ['Cost per Click', 'num'], 'Source']; body = ag.slice(0, 500).map((o) => [esc(dlab(o.d) + ', ' + o.d.slice(0, 4)), pchip(o.platform), `<b>${mo(o.s, 2)}</b>`, nn(o.i), nn(o.c), o.c ? mo(o.s / o.c, 2) : dash, esc(Object.keys(o.src).map((x) => (x === 'csv' ? 'CSV' : 'API')).join(' and '))]);
    } else {
      head = ['Day', 'Platform', 'Campaign', 'Ad Set', 'Ad', ['Spend', 'num'], ['Impressions', 'num'], ['Clicks', 'num'], 'Source']; body = rows.slice(0, 500).map((r) => [esc(dlab(r.d)), pchip(r.platform), esc(r.campaign || dash), esc(r.adset || dash), esc(r.ad || dash), `<b>${mo(r.spend, 2)}</b>`, nn(r.impressions), nn(r.clicks), r.src === 'csv' ? 'CSV' : 'API']);
    }
    const extra = `<div class="mkf"><span class="hint">Platform</span>${platSeg('mkSpP', M.sf, true)}</div><div class="mkf"><span class="hint">Show</span><div class="seg" role="group" aria-label="Detail">${[['day', 'By Day and Platform'], ['line', 'Every Ad Line']].map((m) => `<button class="${M.sv === m[0] ? 'on' : ''}" data-act="mkSv" data-v="${m[0]}">${m[1]}</button>`).join('')}</div></div>`;
    return `${ph(TITLES.spend, 'Pulled from each ad platform every 6 hours, or imported from a CSV.', `<button class="pill" data-act="mkSpendImp">Import CSV</button><button class="pill pri" data-act="mkSpendSync">Sync Now</button>`)}${connectBar(anyConnected() || ADP.some((p) => last[p]))}${cards}
      <div class="mt14">${bar({ extra })}${tiles([['Spend', mo(tot.s, 2), rangeLab()], ['Impressions', nn(tot.i), ''], ['Clicks', nn(tot.c), ''], ['Cost per Click', tot.c ? mo(tot.s / tot.c, 2) : dash, '']], 't4')}${card('Spend', `${rows.length} ${rows.length === 1 ? 'line' : 'lines'}`, table(head, body, { cls: 'mkt', empty: 'No spend in these dates. Connect an ad platform in Settings › Integrations, or import a CSV.' }))}${rows.length > 500 ? '<p class="hint">Showing the first 500 rows. Narrow the dates to see the rest.</p>' : ''}</div>`;
  }

  const chk = (bind, on, label) => `<input type="checkbox" data-bind="${bind}" ${on ? 'checked' : ''} aria-label="${esc(label)}" style="width:18px;height:18px;margin:0;padding:0">`;
  function syncDrawer() {
    const d = S.sd; const sv = d.send || {};
    const trk = typeof d.tracking !== 'boolean' ? '' : `<div class="mktrow"><div><b>Tracking</b> ${d.tracking ? b('On', 'live') : b('Off', 'draft')}<span class="hint">${d.tracking ? 'Visitors who accept analytics cookies are tracked and their sales can be sent.' : 'Nothing is recorded or sent to ad platforms while tracking is off.'}</span></div><button class="pill sm${d.tracking ? '' : ' pri'}" data-act="mkTrack" data-v="${d.tracking ? 0 : 1}" data-from="sync">${d.tracking ? 'Turn Off' : 'Turn On Tracking'}</button></div>`;
    return { title: 'Sending Settings', body: `${trk}${d.known ? '' : '<p class="hint" style="color:var(--wa)">The current settings could not be read, so these are the defaults. Saving replaces what is stored.</p>'}<p class="hint askintro">Pick which sales and sign ups are sent to each ad platform. Only people who accepted cookies are ever sent.</p>
      ${table(['Platform', ['Sale', 'num'], ['Sign Up', 'num']], ADP.map((p) => [pchip(p), `<span class="mkck">${chk(`sd.send.${p}.purchase`, (sv[p] || {}).purchase, pname(p) + ' sales')}</span>`, `<span class="mkck">${chk(`sd.send.${p}.signup`, (sv[p] || {}).signup, pname(p) + ' sign ups')}</span>`]))}
      <label style="display:flex;gap:10px;align-items:flex-start;margin-top:16px;cursor:pointer">${chk('sd.requireTouch', d.requireTouch, 'Only send people who came from that platform')}<span>Only send people who came from that platform<span class="hint" style="display:block;margin-top:2px">Recommended. A sale goes to Meta only if the person clicked a Meta ad first.</span></span></label>
      <div class="fl" style="margin-top:14px"><label for="mk-win">Look-Back Window (Days)</label><input id="mk-win" type="number" min="1" max="90" step="1" data-bind="sd.windowDays" data-quiet="1" value="${esc(d.windowDays)}"><span class="hint">How recent the platform click must be. Platforms drop sales older than 7 days (Google 90).</span></div>`,
      foot: `<button class="pill" data-act="closeDrw">Cancel</button><button class="pill pri" data-act="mkSaveSync">Save Settings</button>` };
  }
  function trackDrawer() {
    const d = S.tr; const back = d.from === 'sync' ? 'mkTrBack' : 'closeDrw';
    if (d.on) return { title: 'Turn On Tracking', body: `<div class="mkwarn" role="note"><b>Approve the privacy and cookie policy update first.</b><span>The live Privacy and Cookie policy must say that FundedSky records which ad or link a visitor came from and sends hashed details of their sales to ad platforms. Turn tracking on only once that update is approved and published.</span></div>
      <p class="hint mkli">Turning tracking on:</p><ul class="mkul"><li>Records where visitors came from (ad, campaign or link), only for those who accept analytics cookies. A first-party cookie keeps them recognised for 13 months.</li><li>Links those visits to the trader's account when they sign in.</li><li>Sends their sales and sign ups, as hashed details, to the ad platforms that are connected and switched on in Sending Settings.</li></ul>
      <label class="mkack">${chk('tr.ack', d.ack, 'The privacy and cookie policy update is approved and published')}<span>The privacy and cookie policy update is approved and published.</span></label>`,
      foot: `<button class="pill" data-act="${back}">Cancel</button><button class="pill pri" data-act="mkTrackSave" ${d.ack ? '' : 'disabled'}>Turn On Tracking</button>` };
    return { title: 'Turn Off Tracking', body: `<p class="hint mkli">Turning tracking off:</p><ul class="mkul"><li>Stops recording new visits and linking visitors to trader accounts.</li><li>Stops sending sales and sign ups to ad platforms. Ones already waiting stay in the queue until tracking is on again; any past the platform's window are given up. Sales made while tracking is off are never sent.</li><li>Keeps what was already recorded, so reports still show it. Visitors who turn cookies off are still forgotten.</li></ul>`,
      foot: `<button class="pill" data-act="${back}">Cancel</button><button class="pill pri" data-act="mkTrackSave">Turn Off Tracking</button>` };
  }
  function importDrawer() {
    const d = S.imp; const r = d.res;
    const res = r ? `<div class="mkres"><b>Import Finished</b>${kv([['Added', nn(r.added)], ['Updated', nn(r.updated)], ['Skipped', nn(r.skipped)]])}${(r.errors || []).length ? `<div class="hint" style="margin-top:10px"><b>${r.errors.length} ${r.errors.length === 1 ? 'line' : 'lines'} had a problem</b></div><ul class="mkerrs">${r.errors.slice(0, 100).map((x) => `<li><span class="mono">Line ${esc(x.line)}</span> ${esc(x.msg)}</li>`).join('')}</ul>` : '<p class="hint">Every line was read.</p>'}</div>` : '';
    return { title: 'Import Spend From CSV', body: `${res}${r ? '' : `<p class="hint askintro">Paste or choose a CSV with one line per day and ad. First line: column names. Columns: date, campaign, adset, ad, spend, impressions, clicks. Optional: campaign_id, adset_id, ad_id, currency (USD only). Lines that cannot be read are listed so you can fix them. Nothing is changed until you press Import.</p>
      <div class="fl"><label for="mk-ip">Platform</label>${sel('imp.platform', ADP.map((p) => [p, pname(p)]), d.platform, 'Platform')}</div>
      <div class="fl"><label for="mk-file">CSV File</label><input id="mk-file" type="file" accept=".csv,text/csv"></div>
      <div class="fl"><label for="mk-csv">Or Paste Here</label><textarea id="mk-csv" rows="8" data-bind="imp.csv" data-quiet="1" class="mono" placeholder="date,campaign,adset,ad,spend,impressions,clicks">${esc(d.csv)}</textarea></div>`}`,
      foot: r ? `<button class="pill pri" data-act="closeDrw">Done</button>` : `<button class="pill" data-act="closeDrw">Cancel</button><button class="pill pri" data-act="mkImport">Import</button>` };
  }
  function spendSyncDrawer() {
    const d = S.ssd; const on = ADP.filter((p) => F.on(INTEG[p]));
    return { title: 'Sync Spend Now', body: on.length ? `<p class="hint askintro">Asks the ad platform for its latest spend now, instead of waiting for the next 6-hour pull. It runs in the background; refresh the page in a minute.</p><div class="fl"><label for="mk-sp">Platform</label>${sel('ssd.platform', on.map((p) => [p, pname(p)]), d.platform, 'Platform')}</div>` : `<p class="hint askintro">No ad platform is connected, so there is nothing to pull. Add keys in ${XL('Settings', 'int', 'Settings › Integrations')}, or import a CSV instead.</p>`,
      foot: `<button class="pill" data-act="closeDrw">Cancel</button>${on.length ? '<button class="pill pri" data-act="mkDoSpendSync">Sync Now</button>' : ''}` };
  }

  const guard = (v, fn) => () => (allowed(v) ? fn() : denied(v));
  const csvName = () => `marketing-${M.by}-${M.from}-to-${M.to}.csv`;
  const copyText = (t) => { try { return navigator.clipboard.writeText(t); } catch (e) { return Promise.reject(e); } };
  function applyParams(hv, P) {
    const g = (k) => (P[k] == null ? '' : dec(P[k]));
    if (MODELS.some((m) => m[0] === g('model'))) M.model = g('model');
    if (iso(g('from'))) M.from = g('from');
    if (iso(g('to'))) M.to = g('to');
    if (M.from > M.to) M.from = M.to;
    if (hv === 'reports') {
      M.by = BYS.some((x) => x[0] === g('by')) ? g('by') : 'platform'; M.cust = ['new', 'returning'].includes(g('cust')) ? g('cust') : 'all';
      ['platform', 'campaign', 'adset'].forEach((k) => { if (M[k] !== g(k)) M.lab[k] = ''; M[k] = g(k); });
    }
    if (hv === 'cohorts') { if (['week', 'month'].includes(g('by'))) M.cby = g('by'); if (['platform', 'source', 'campaign'].includes(g('dim'))) M.cdim = g('dim'); if (['ltv', 'roas'].includes(g('m'))) M.cm = g('m'); }
    if (hv === 'journeys') { M.u = g('u').replace(/[^0-9a-zA-Z_-]/g, ''); M.q = g('q'); M.jp = Math.max(0, parseInt(g('page'), 10) || 0); }
    if (hv === 'sync') { M.sp = ADP.includes(g('platform')) ? g('platform') : ''; M.ss = g('status'); M.sg = Math.max(0, parseInt(g('page'), 10) || 0); }
    if (hv === 'spend') M.sf = ADP.includes(g('platform')) ? g('platform') : '';
  }
  const AREAS_ALL = [{ h: 'Results' }, { id: 'ov', n: 'Overview', tabs: [['overview', 'Overview']] }, { id: 'rp', n: 'Reports', tabs: [['reports', 'Reports']] }, { id: 'jn', n: 'Journeys', tabs: [['journeys', 'Journeys']] }, { id: 'co', n: 'Cohorts', tabs: [['cohorts', 'Cohorts']] }, { id: 'in', n: 'Insights', tabs: [['insights', 'Insights']] }, { h: 'Connections' }, { id: 'ln', n: 'Links', tabs: [['links', 'Links']] }, { id: 'sy', n: 'Sync', tabs: [['sync', 'Sync']] }, { id: 'sp', n: 'Spend', tabs: [['spend', 'Spend']] }];
  const areasFor = () => (CAN === 'none' ? [{ id: 'ov', n: 'Marketing', tabs: [['overview', 'Overview']] }] : AREAS_ALL.filter((x, i, a) => (x.h ? allowed(a[i + 1].tabs[0][0]) : allowed(x.tabs[0][0]))));
  const act = (fn, ok, pre) => fn().then(() => { if (pre) reload(pre); toast(ok); }).catch((e) => toast(e.message));
  const APP = { title: 'Marketing', areas: areasFor(),
    views: { overview: guard('overview', vOverview), reports: guard('reports', vReports), journeys: guard('journeys', vJourneys), cohorts: guard('cohorts', vCohorts), insights: guard('insights', vInsights), links: guard('links', vLinks), sync: guard('sync', vSync), spend: guard('spend', vSpend) },
    route: (hv, P) => { applyParams(hv, P); },
    change: (el) => {
      const k = el.dataset.mk; const v = el.value;
      if (el.id === 'mk-file') { const f = el.files && el.files[0]; if (!f) return 0; if (f.size > 2e6) { toast('That file is over 2 MB. Split it and import in parts.'); return 0; } const rd = new FileReader(); rd.onload = () => { S.imp.csv = String(rd.result || ''); render(); }; rd.readAsText(f); return 0; }
      if (!k) return 0;
      if (k === 'from' || k === 'to') { if (!iso(v)) return 1; M[k] = v > TODAY ? TODAY : v; if (M.from > M.to) { if (k === 'from') M.to = M.from; else M.from = M.to; } sync(false); return 1; }
      if (k === 'by') { M.by = v; const o = ['platform', 'campaign', 'adset']; const i = o.indexOf(v); o.forEach((x, j) => { if (i >= 0 && j >= i) { M[x] = ''; M.lab[x] = ''; } }); sync(false); return 1; }
      if (k === 'cdim') { M.cdim = v; sync(false); return 1; }
      if (k === 'sp') { M.sp = v; M.sg = 0; sync(false); return 1; }
      if (k === 'ss') { M.ss = v; M.sg = 0; sync(false); return 1; }
      if (k === 'sf') { M.sf = v; sync(false); return 1; }
      return 0;
    },
    click: (a, el, id, k) => { switch (a) {
      case 'go': return 1;
      case 'mkModel': M.model = el.dataset.v; sync(false); return 1;
      case 'mkRange': { const v = el.dataset.v; M.to = TODAY; M.from = v === 'mtd' ? TODAY.slice(0, 8) + '01' : F.daysIso(+v)[0]; sync(false); return 1; }
      case 'mkCust': M.cust = el.dataset.v; sync(false); return 1;
      case 'mkSort': if (M.sort === k) M.dir = -M.dir; else { M.sort = k; M.dir = k === 'name' ? 1 : -1; } return 1;
      case 'mkDrill': { const r = ROWS[+id]; if (!r) return 0; F.markFrom(hashOf(S.view)); const ids = r.ids || {}; if (M.by === 'platform') { M.platform = r.platform || r.key; M.lab.platform = pname(M.platform); } else if (M.by === 'campaign') { M.platform = r.platform || M.platform; M.campaign = ids.campaign || r.key; M.lab.campaign = r.label || r.key; } else if (M.by === 'adset') { M.platform = r.platform || M.platform; M.campaign = ids.campaign || M.campaign; M.adset = ids.adset || r.key; M.lab.adset = r.label || r.key; } M.by = NEXT[M.by]; sync(true); return 1; }
      case 'mkCrumb': { const n = +k; F.markFrom(hashOf(S.view)); if (n < 3) { M.adset = ''; M.lab.adset = ''; } if (n < 2) { M.campaign = ''; M.lab.campaign = ''; } if (n < 1) { M.platform = ''; M.lab.platform = ''; } M.by = ['platform', 'campaign', 'adset', 'ad'][n]; sync(true); return 1; }
      case 'mkCsv': { const heads = ['Name', 'Platform', 'Spend', 'Clicks', 'Visits', 'Signups', 'Orders', 'Revenue', 'Refunds', 'Chargebacks', 'Net Revenue', 'ROAS', 'CAC', 'LTV', 'New Customers', 'Returning Customers']; const line = (r) => [r.label || r.key || '', r.platform || '', r.spend, r.clicks, r.visits, r.signups, r.orders, r.revenue, r.refunds, r.chargebacks, r.netRevenue, r.roas, r.cac, r.ltv, r.newCustomers, r.returningCustomers].map((x) => (x == null ? '' : x)); const e = C[repKey()]; const tot = e && e.d && e.d.totals ? [Object.assign({ label: 'Total' }, e.d.totals)] : []; F.csvDl(csvName(), [heads].concat(ROWS.concat(tot).map(line))); return 0; }
      case 'mkRetry': Object.keys(C).forEach((x) => { if (C[x].st === 'err') delete C[x]; }); return 1;
      case 'mkSearch': { F.markFrom(hashOf(S.view)); const i = root.querySelector('#mkq'); M.q = i ? i.value.trim() : ''; M.jp = 0; sync(true); return 1; }
      case 'mkClear': F.markFrom(hashOf(S.view)); M.q = ''; M.jp = 0; sync(true); return 1;
      case 'mkJPage': M.jp = Math.max(0, M.jp + +el.dataset.v); sync(false); return 1;
      case 'mkJ': F.markFrom(hashOf(S.view)); M.u = String(id); sync(true); return 1;
      case 'mkJBack': M.u = ''; sync(true); return 1;
      case 'mkCby': M.cby = el.dataset.v; sync(false); return 1;
      case 'mkCm': M.cm = el.dataset.v; sync(false); return 1;
      case 'mkSv': M.sv = el.dataset.v; return 1;
      case 'mkSPage': M.sg = Math.max(0, M.sg + +el.dataset.v); sync(false); return 1;
      case 'mkSyP': M.sp = el.dataset.v; M.sg = 0; sync(false); return 1;
      case 'mkSpP': M.sf = el.dataset.v; sync(false); return 1;
      case 'mkPlat': S.L.platform = el.dataset.v; return 1;
      case 'mkMacros': { const mc = MACROS[S.L.platform]; if (mc) { S.L.campaign = mc.campaign; S.L.adset = mc.adset; S.L.ad = mc.ad; S.L.creative = mc.creative; } return 1; }
      case 'mkCopy': { const r = ((C.ln || {}).d || {}).rows || []; const x = r[+id]; if (!x) return 0; copyText(x.url).then(() => toast('Link copied'), () => F.show('Copy This Link', 'Your browser would not copy it. Select the link and copy it by hand.', 'Link', x.url)); return 0; }
      case 'mkLinkNew': { const L = S.L; const pg = L.page === 'custom' ? L.custom.trim() : L.page;
        if (!L.name.trim()) { toast('Give the link a name first.'); return 0; }
        if (!/^\/[A-Za-z0-9\-._~\/%]*$/.test(pg)) { toast('The page path must start with a slash, like /pricing.'); return 0; }
        F.confirm('Create Link', `Creates a tracked ${pname(L.platform)} link called "${L.name.trim()}" to ${SITE + pg}. Campaign: ${L.campaign || 'none'}. Ad set: ${L.adset || 'none'}. Ad: ${L.ad || 'none'}.`, 'Create Link', false).then((y) => { if (!y) return; act(() => F.api('/mk/links', { name: L.name.trim(), platform: L.platform, base: SITE + pg, campaign: L.campaign.trim(), adset: L.adset.trim(), ad: L.ad.trim(), creative: L.creative.trim() }).then(() => { S.L = Object.assign({}, L, { name: '', campaign: '', adset: '', ad: '', creative: '' }); }), 'Link created. Use Copy to take it.', 'ln'); }); return 0; }
      case 'mkLinkDel': { const x = (((C.ln || {}).d || {}).rows || [])[+id]; if (!x) return 0; F.confirm('Delete Link', `Deletes "${x.name}". The link stops being listed here; visits that already came through it stay in your reports.`, 'Delete Link', true).then((y) => { if (y) act(() => F.api('/mk/links/' + encodeURIComponent(x.id) + '/delete', {}), 'Link deleted', 'ln'); }); return 0; }
      case 'mkRetrySend': { const x = (((C[`sy|${M.sp}|${M.ss}|${M.sg}`] || {}).d || {}).rows || [])[+id]; if (!x) return 0; F.confirm('Retry Send', `Sends ${tcase(x.event)} ${x.orderCode || x.eventId || ''} to ${pname(x.platform)} again. It is skipped if the platform already has it.`, 'Retry Now', false).then((y) => { if (y) act(() => F.api('/mk/sync/' + encodeURIComponent(x.id) + '/retry', {}), 'Queued to send again', 'sy'); }); return 0; }
      case 'mkSyncSet': { const e = C[`sy|${M.sp}|${M.ss}|${M.sg}`]; const st = e && e.d && e.d.settings; const send = {}; ADP.forEach((p) => { const o = st && st.send && st.send[p] || {}; send[p] = { purchase: st ? !!o.purchase : true, signup: st ? !!o.signup : false }; }); S.sd = { k: 'syncset', known: !!st, send, requireTouch: st ? st.requireTouch !== false : true, windowDays: st && st.windowDays ? st.windowDays : 28, tracking: st && typeof st.tracking === 'boolean' ? st.tracking : null }; S.drawer = S.sd; return 1; }
      case 'mkSaveSync': { const d = S.sd; const w = parseInt(d.windowDays, 10); if (!(w >= 1 && w <= 90)) { F.drawerErr('Enter a look-back window between 1 and 90 days.', '#mk-win'); return 0; } F.drawerSave(F.api('/mk/sync/settings', { send: d.send, requireTouch: !!d.requireTouch, windowDays: w }), () => { S.drawer = null; reload('sy'); toast('Sending settings saved'); }); return 0; }
      case 'mkTrack': if (ROLE !== 'admin') return 0; S.tr = { k: 'track', on: el.dataset.v === '1', ack: false, from: el.dataset.from || '' }; S.drawer = S.tr; return 1;
      case 'mkTrBack': S.drawer = S.sd || null; return 1;
      case 'mkTrackSave': { const d = S.tr; if (!d) return 0; if (d.on && !d.ack) { F.drawerErr('Tick the box once the privacy and cookie policy update is approved.'); return 0; }
        F.drawerSave(F.api('/mk/sync/settings', { tracking: !!d.on }), (r) => { const on = !!(r && r.settings && r.settings.tracking); reload('sum'); reload('sy'); if (d.from === 'sync' && S.sd) { S.sd.tracking = on; S.drawer = S.sd; } else S.drawer = null; toast(on ? 'Tracking is on' : 'Tracking is off'); }); return 0; }
      case 'mkSpendImp': S.imp = { k: 'spendimp', platform: 'meta', csv: '', res: null }; S.drawer = S.imp; return 1;
      case 'mkImport': { const d = S.imp; const t = root.querySelector('#mk-csv'); if (t) d.csv = t.value; if (!d.csv.trim()) { F.drawerErr('Paste or choose a CSV first.', '#mk-csv'); return 0; } F.drawerSave(F.api('/mk/spend/import', { platform: d.platform, csv: d.csv }), (r) => { d.res = r; reload('sd'); render(); }); return 0; }
      case 'mkSpendSync': S.ssd = { k: 'spendsync', platform: ADP.find((p) => F.on(INTEG[p])) || 'meta' }; S.drawer = S.ssd; return 1;
      case 'mkDoSpendSync': { const d = S.ssd; F.drawerSave(F.api('/mk/spend/sync', { platform: d.platform }), () => { S.drawer = null; toast('Sync started. Refresh in a minute to see new spend.'); setTimeout(() => { reload('sd'); if (root.isConnected) render(); }, 8000); }); return 0; }
      default: return 0; } },
    drawer: (d) => (d.k === 'syncset' ? syncDrawer() : d.k === 'track' ? trackDrawer() : d.k === 'spendimp' ? importDrawer() : d.k === 'spendsync' ? spendSyncDrawer() : null) };
  root.addEventListener('keydown', (ev) => { const t = ev.target; if (ev.key === 'Enter' && t && t.id === 'mkq') { ev.preventDefault(); M.q = t.value.trim(); M.jp = 0; sync(true); render(); } else if (ev.key === 'Enter' && t && t.matches && t.matches('tr.lk')) { t.click(); } });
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
      case 'go': F.markFrom(hashOf(S.view)); S.view = el.dataset.v; F.mark(hashOf(S.view), true); S.drawer = null; S.gq = ''; break;
      case 'area': { const x = AREAS.find((y) => y.id === k); F.markFrom(hashOf(S.view)); S.view = lastTab[x.id] || x.tabs[0][0]; F.mark(hashOf(S.view), true); S.drawer = null; const m = root.querySelector('.main'); if (m) m.scrollTop = 0; break; }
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
    if (el.id === 'mnavsel') { const x = AREAS.find((y) => 'a:' + y.id === el.value); if (!x) return; F.markFrom(hashOf(S.view)); S.view = lastTab[x.id] || x.tabs[0][0]; F.mark(hashOf(S.view), true); S.drawer = null; render(); const m = root.querySelector('.main'); if (m) m.scrollTop = 0; return; }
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
