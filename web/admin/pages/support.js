
function startSupport(root) {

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
  /*LIVE*/ const F = window.FSG; const BO = F.BO;
  const ME = F.me();
  const $m = (v) => '$' + Math.round(Number(v) || 0).toLocaleString('en-US');
  const staff = BO.users.filter((u) => u.role !== 'trader');
  const aid = (uid) => (uid == null ? null : +uid === BO.me.id ? 'me' : 'u' + uid);
  const online = (uid) => (BO.staffSessions || []).some((s) => s.user_id === uid && F.within(s.seen_at, 15 / 1440)) ? 'online' : (BO.staffSessions || []).some((s) => s.user_id === uid && F.within(s.seen_at, 1 / 24)) ? 'away' : 'offline';
  const frtOf = (uid) => { const v = BO.tickets.map((t) => { const m = t.msgs.find((x) => x.staff && !x.internal && !x.auto && x.by && staff.find((s) => s.id === uid && x.by.startsWith(s.first))); return m && F.within(t.created, 30) ? (new Date(m.at) - new Date(t.created)) / 6e4 : null; }).filter((x) => x != null).sort((a, b) => a - b); return v.length ? Math.round(v[Math.floor(v.length / 2)]) : 0; };
  const csatOf = (f) => { const r = BO.tickets.filter((t) => t.rating && F.within(t.rated, 30) && f(t)); return r.length ? Math.round(r.filter((t) => t.rating === 'good').length / r.length * 100) : null; };
  const SPS = F.st('support.agents', {});
  const AGENTS = [BO.users.find((u) => u.id === BO.me.id) || { id: BO.me.id, first: BO.me.first, last: BO.me.last, role: BO.me.role }].concat(staff.filter((u) => u.id !== BO.me.id && ['admin', 'support', 'risk', 'finance'].includes(u.role) && !['suspended', 'banned'].includes(u.status))).map((u) => ({ id: aid(u.id), uid: u.id, name: F.full(u), role: u.role === 'admin' ? 'Lead' : u.role === 'risk' ? 'Risk' : u.role === 'finance' ? 'Finance' : 'Agent', st: online(u.id), limit: (SPS[u.id] || {}).limit != null ? SPS[u.id].limit : (u.role === 'admin' ? 500 : u.role === 'risk' ? 0 : 150), open: 0, solved: BO.tickets.filter((t) => t.assignee === u.id && t.status === 'solved' && F.within(t.updated, 30)).length, frt: frtOf(u.id), csat: csatOf((t) => t.assignee === u.id) }));
  const CATS = { payouts: 'Payouts', breach: 'Breach Dispute', billing: 'Billing and Refunds', kyc: 'Identity Check', platform: 'SkyX', rules: 'Rules Question', account: 'Account Changes', affiliates: 'Affiliates', risk: 'Risk Flag', general: 'General' };
  const catKey = (c) => { const e = Object.entries(CATS).find(([, v]) => v.toLowerCase() === String(c || '').toLowerCase()); return e ? e[0] : /breach/i.test(c) ? 'breach' : /payout/i.test(c) ? 'payouts' : /bill|refund/i.test(c) ? 'billing' : /ident|kyc/i.test(c) ? 'kyc' : /platform|login|fundedsky (trade|x)/i.test(c) ? 'platform' : /rule/i.test(c) ? 'rules' : /affil/i.test(c) ? 'affiliates' : /account/i.test(c) ? 'account' : 'general'; };
  const CH = { email: 'Email', chat: 'Live Chat', discord: 'Discord', web: 'Dashboard' };
  const chKey = (c) => (/chat/i.test(c) ? 'chat' : /discord/i.test(c) ? 'discord' : /email/i.test(c) ? 'email' : 'web');
  const PRI = { urgent: ['Urgent', 'var(--no)'], high: ['High', 'var(--wa)'], normal: ['Normal', 'var(--mu)'], low: ['Low', 'var(--fa)'] };
  const STS = { open: 'Open', pending: 'Waiting on Trader', hold: 'On Hold', solved: 'Solved' };
  const SET0 = F.st('support.settings', {});
  const slaT = (p) => ((SET0.sla || {})[p] || { urgent: [15, 240], high: [60, 480], normal: [240, 1440], low: [480, 2880] }[p] || [240, 1440]);
  const TRADERS = {}; const trOf = (uid) => { const k = 't' + uid; if (TRADERS[k]) return k; const u = F.user(uid) || { id: uid, first: 'Unknown', last: '' }; const ac = BO.accounts.filter((a) => a.user === uid); const pos = BO.payouts.filter((p) => p.user === uid && p.status === 'paid'); const aff = ((BO.lists && BO.lists.affiliates) || []).find((x) => x.user === uid && x.status === 'active');
    TRADERS[k] = { id: u.tid || String(uid), uid, name: F.short(u), email: (u.email || '').replace(/^(.).*(@.*)$/, '$1***$2'), country: u.country || '—', tz: '—', joined: u.created_at ? new Date(u.created_at).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '—', spend: F.sum(F.paid().filter((o) => o.user === uid).map((o) => o.total)), orders: BO.orders.filter((o) => o.user === uid && o.status !== 'pending').length, kyc: { verified: 'Verified', submitted: 'In Review', rejected: 'Rejected' }[u.kyc_status] || 'Not Started', payouts: [pos.length, F.sum(pos.map((p) => p.amount))], csat: null,
      accts: ac.map((a) => [a.id, a.kind === 'funded' ? `Funded · ${F.K(a.size)}` : `${F.plan(a.plan).short} ${F.K(a.size)}`, ['active', 'review'].includes(a.phase) ? 'Active' : a.phase === 'passed' ? 'Passed' : 'Closed', $m(a.bal), a.phase === 'breached' ? (/daily/i.test(a.breach || '') ? 'Daily Loss' : 'Max Loss') : (a.bal - a.start >= 0 ? '+' : '−') + $m(Math.abs(a.bal - a.start))]),
      flags: ((F.st('risk.alerts', [])).filter((x) => ['new', 'investigating'].includes(x.st) && (x.uids || []).includes(uid)).map((x) => x.sum)), affiliate: aff ? (aff.code || '').toUpperCase() : '' }; return k; };
  // Live chat from a visitor who is not signed in: no trader record, only the name and email they typed in the chat
  const guestOf = (t) => { const k = 'g' + t.id; if (!TRADERS[k]) TRADERS[k] = { id: 'Visitor', uid: null, guest: true, name: (t.name || '').trim() || 'Visitor', email: (t.email || '').replace(/^(.).*(@.*)$/, '$1***$2') || '—', country: '—', tz: '—', joined: 'Not signed in', spend: 0, orders: 0, kyc: 'Not Signed In', payouts: [0, 0], csat: null, accts: [], flags: [], affiliate: '' }; return k; };
  const REVST = F.st('support.reviews', {});
  const buildTickets = () => BO.tickets.map((t) => { const age = F.hoursSince(t.created) * 60; const pri = t.priority || 'normal'; const firstStaff = t.msgs.find((m) => m.staff && !m.internal && !m.auto); const lastTrader = [...t.msgs].reverse().find((m) => !m.staff);
    const waitingSince = t.status === 'open' ? (lastTrader ? lastTrader.at : t.created) : null; const sla = waitingSince ? Math.round((firstStaff ? slaT(pri)[1] : slaT(pri)[0]) - F.hoursSince(waitingSince) * 60) : null;
    const k = catKey(t.category); const br = (t.review || (SET0.linkReview !== false && k === 'breach')) ? BO.accounts.filter((a) => a.user === t.user && a.phase === 'breached').sort((a, b) => new Date(b.breached) - new Date(a.breached))[0] : null;
    return { id: t.id, subj: t.subject, cat: k, pri, st: t.status, ch: chKey(t.channel), tr: t.user ? trOf(t.user) : guestOf(t), ag: aid(t.assignee), sla, age: age < 60 ? Math.max(1, Math.round(age)) + 'm' : age < 1440 ? Math.round(age / 60) + 'h' : Math.round(age / 1440) + 'd', review: br || REVST['BR-' + t.id] ? 'BR-' + t.id : null, msgs: t.msgs.map((m) => ({ f: m.internal ? 'n' : m.staff ? 'a' : 't', auto: !!m.auto, who: m.by || (m.auto ? 'Automatic Reply' : m.staff ? 'Support' : ''), t: F.when(m.at), b: m.body, fl: m.files || [] })), raw: t }; });
  let TICKETS = buildTickets();
  const countOpen = () => AGENTS.forEach((a) => { a.open = TICKETS.filter((t) => t.ag === a.id && t.st !== 'solved').length; });
  countOpen();
  const MACROS = F.st('support.macros', null) || [
    { id: 'm1', name: 'Breach Explained: Max Loss and Daily Loss', cat: 'breach', uses: 0, body: "Hi {first_name}, thanks for reaching out. On {account} the max loss is measured from your starting balance and does not move. The daily loss is measured from your equity at the start of the day, which is the higher of balance and equity at 00:00 UTC, and the day resets at 00:00 UTC. When either limit is reached, open orders are cancelled and positions are closed at the market price, and the account closes. Your account history shows the time and the numbers." },
    { id: 'm2', name: 'Payout Timeline', cat: 'payouts', uses: 0, body: "Hi {first_name}, payouts are reviewed within 1 to 2 business days. Once approved, your payout is sent in Rise or USDC. We'll email you at each step." },
    { id: 'm3', name: 'Refund Policy: No Trades Placed', cat: 'billing', uses: 0, body: "Hi {first_name}, since no trades were placed on {account} and it's within 14 days, we can refund it. The account will be closed. I've started the refund now." },
    { id: 'm4', name: 'Identity Check: Name Mismatch', cat: 'kyc', uses: 0, body: "Hi {first_name}, the identity check needs the name on your account to match your ID. Please update your name in Settings, then start the check again." },
    { id: 'm5', name: 'Evaluation Rules', cat: 'rules', uses: 0, body: "Hi {first_name}, your evaluation has a profit target, a daily loss limit and a max loss limit. The max loss is static, from your starting balance. The daily loss is measured from your equity at the start of the day. There is no time limit, no minimum number of trading days and no activation fee. The evaluation passes when you are flat and at the target. Your dashboard shows the exact numbers for {account}." },
    { id: 'm6', name: 'Leverage by Market', cat: 'rules', uses: 0, body: "Hi {first_name}, leverage depends on the market: BTC and ETH up to 10x, the top 10 coins up to 5x, other crypto up to 3x, stocks and indices up to 4x, and metals and energy up to 8x. Forex is off. Up to these limits; some markets are lower. SkyX shows each market's maximum in the order ticket." },
    { id: 'm7', name: 'Funding and Funding Rates', cat: 'rules', uses: 0, body: "Hi {first_name}, perpetual futures pay or charge a funding rate while a position is open. It is applied to your account balance on {account} and shows in your account history. Funding is part of your profit and loss, so it counts toward your daily loss and max loss." },
    { id: 'm8', name: 'Daily Reset at 00:00 UTC', cat: 'rules', uses: 0, body: "Hi {first_name}, the trading day runs from 00:00 UTC to 00:00 UTC, weekends included. At 00:00 UTC your daily loss is measured again from your new day-start equity, which is the higher of your balance and equity at that moment." },
    { id: 'm9', name: 'Payout Rules: Funded Accounts', cat: 'payouts', uses: 0, body: "Hi {first_name}, on a funded account your split is 80%, or 90% with the add-on. The minimum payout is $50. Your first payout needs 3 profitable days of at least 0.5% of your starting balance. A payout can be up to 5% of your starting balance for payouts 1 to 3, then up to 8%. Your best day cannot be more than 40% of the profit in the payout window, and you need one new profitable day between payouts." },
    { id: 'm10', name: 'Fee Back', cat: 'payouts', uses: 0, body: "Hi {first_name}, if you bought the Fee Back add-on, your evaluation fee is refunded together with your first payout. It is paid on top of the payout, not taken from your account." },
    { id: 'm11', name: 'Promo Code Not Active Yet', cat: 'billing', uses: 0, body: "Hi {first_name}, that code is not active yet. If you buy before it starts, reply with your order number and we'll help." }];
  // Breach times and trades in UTC, the trading day of SkyX (users.js Trades tab does the same)
  const utcT = (ts) => (ts ? new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) : '');
  const utcWhen = (ts) => (ts ? new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) + ', ' + utcT(ts) + ' UTC' : '—');
  const REVIEWS = TICKETS.filter((t) => t.review).map((t) => { const rs = REVST[t.review] || {}; const a = (rs.acct && BO.accounts.find((x) => x.id === rs.acct)) || BO.accounts.filter((x) => x.user === t.raw.user && x.phase === 'breached').sort((x, y) => new Date(y.breached) - new Date(x.breached))[0]; if (!a) return null;
    return { id: t.review, tk: t.id, tr: t.tr, acct: a.id, rule: /daily/i.test(a.breach || '') ? 'Daily Loss Limit' : 'Max Loss', limit: /daily/i.test(a.breach || '') ? $m(a.dll) : 'Floor ' + $m(a.floor), when: a.breached ? utcWhen(a.breached) : '—', claim: String((t.msgs.find((m) => m.f === 't') || { b: t.subj }).b || '').slice(0, 200), st: rs.st || 'open', first: rs.first || null, firstId: rs.firstId || null, second: rs.second || null, decision: rs.decision, note: rs.note || '', trades: [], uid: t.raw.user, raw: a }; }).filter(Boolean);
  TICKETS.forEach((t) => { if (t.review && !REVIEWS.some((r) => r.id === t.review)) t.review = null; });
  REVIEWS.forEach((r) => F.api('/trades?account=' + encodeURIComponent(r.acct)).then((rows) => { r.trades = rows.slice(0, 14).reverse().map((t) => [utcT(t.ts), t.instrument, t.side, t.qty, '—', (t.pnl >= 0 ? '+' : '−') + $m(Math.abs(t.pnl)), '—', $m(r.raw.floor)]); if (typeof render === 'function' && S.view === 'reviews') render(); }).catch(() => {}));
  const AV = F.st('support.articlestats', {});
  // Help Center: articles are written in Intercom (help.fundedsky.com). The trader dashboard shows a copy the server refreshes
  // every 15 minutes (server/helpcenter.js); this board shows its state, the reading stats ('ic:<article id>') and Refresh Now.
  const HC = { st: null, loading: false, busy: false, err: '' };
  const hcLoad = () => { HC.loading = true; return F.api('/help/status').then((j) => { HC.st = j; HC.err = ''; }).catch((e) => { HC.err = e.message || 'Could not load the Help Center state.'; }).then(() => { HC.loading = false; if (S.view === 'help') render(); }); };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const XL = (board, hash, label, cls) => `<a class="${cls || 'lnk'}" href="/admin/${board.toLowerCase()}${hash ? '#' + hash : ''}">${label}</a>`;
  const money = (v) => '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const rng = (seed) => { let h = 2166136261; for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 10000) / 10000; }; };
  const mins = (m) => m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ' ' + (m % 60) + 'm' : ''}` : m + 'm';
  const agent = (id) => AGENTS.find((a) => a.id === id);
  const tr = (t) => TRADERS[t.tr];
  const first = (t) => tr(t).name.split(' ')[0].replace('[', '');
  let seq = 4831; let tick = 0;

  const S = {
    view: 'inbox', q: 'open', sel: (TICKETS.find((t) => t.st !== 'solved') || TICKETS[0] || {}).id, search: '', sort: 'sla', mconv: false, ctx: false, toast: '', drawer: null,
    compose: { mode: 'reply', text: '' }, review: (REVIEWS[0] || {}).id, range: 30, focus: null,
    set: { email: true, chatDash: true, chatCheckout: true, discord: true, h247: false, wk: ['08:00', '22:00'], we: ['10:00', '18:00'], sla: { urgent: [15, 240], high: [60, 480], normal: [240, 1440], low: [480, 2880] }, assign: 'round', maxOpen: '25', autoClose: '3', csat: true, afterHours: true, ahText: "Thanks for reaching out. We're offline right now and reply first thing at 8:00 AM ET. Risk alerts and payouts keep running.", linkReview: true, escalate: 'chargeback, lawyer, fraud, scam', route: { breach: 'Risk', risk: 'Risk', billing: 'Agents', payouts: 'Leads', kyc: 'Agents', platform: 'Agents', rules: 'Agents', account: 'Agents', affiliates: 'Leads' } }
  };

  Object.assign(S.set, SET0); F.watch(() => S.set, 'support.settings'); F.watch(() => MACROS, 'support.macros');
  const LV = (pr, ok) => pr.then(() => { toast(ok); setTimeout(() => location.reload(), 700); }).catch((e) => toast(e.message));
  // A save from a drawer: it closes once the server agrees; an error shows inside it
  const LVD = (pr, ok) => { const d0 = S.drawer; F.drawerSave(pr, () => { if (S.drawer === d0) S.drawer = null; F.flash(ok); LV(Promise.resolve(), ok); }); };
  // ---------- queues ----------
  const isOpen = (t) => t.st !== 'solved';
  const late = (t) => isOpen(t) && t.sla != null && t.sla < 15;
  const QUEUES = [['open', 'All Open', (t) => isOpen(t)], ['mine', 'Assigned to Me', (t) => isOpen(t) && t.ag === 'me'], ['unassigned', 'Unassigned', (t) => isOpen(t) && !t.ag], ['late', 'Late or Due Soon', late], ['pending', 'Waiting on Trader', (t) => t.st === 'pending'], ['hold', 'On Hold', (t) => t.st === 'hold'], ['solved', 'Solved', (t) => t.st === 'solved']];
  const qfn = (q) => { const x = QUEUES.find((z) => z[0] === q); if (x) return x[2]; const [k, v] = q.split(':'); return k === 'cat' ? (t) => isOpen(t) && t.cat === v : (t) => isOpen(t) && t.ch === v; };
  const qname = (q) => { const x = QUEUES.find((z) => z[0] === q); if (x) return x[1]; const [k, v] = q.split(':'); return k === 'cat' ? CATS[v] : CH[v]; };
  const list = () => { const s = S.search.toLowerCase(); const l = TICKETS.filter(qfn(S.q)).filter((t) => !s || (t.subj + ' ' + tr(t).name + ' #' + t.id + ' ' + tr(t).email).toLowerCase().includes(s));
    const pr = { urgent: 0, high: 1, normal: 2, low: 3 };
    return l.sort((a, b) => S.sort === 'new' ? b.id - a.id : S.sort === 'old' ? a.id - b.id : ((a.sla == null ? 1e6 : a.sla) - (b.sla == null ? 1e6 : b.sla)) || pr[a.pri] - pr[b.pri]); };
  const cur = () => TICKETS.find((t) => t.id === S.sel);
  const slaChip = (t) => t.sla == null || !isOpen(t) ? '' : t.sla < 0 ? `<span class="b err plain">Late ${mins(-t.sla)}</span>` : t.sla <= 30 ? `<span class="b draft plain">Due in ${mins(t.sla)}</span>` : `<span class="sla">Due in ${mins(t.sla)}</span>`;
  const stats = () => { const o = TICKETS.filter(isOpen); return { open: o.length, un: o.filter((t) => !t.ag).length, late: o.filter((t) => t.sla != null && t.sla < 0).length, frt: (() => { const v = TICKETS.map((t) => { const m = t.raw.msgs.find((x) => x.staff && !x.internal && !x.auto); return m && F.within(t.raw.created, 30) ? (new Date(m.at) - new Date(t.raw.created)) / 6e4 : null; }).filter((x) => x != null).sort((a, b) => a - b); return v.length ? mins(Math.round(v[Math.floor(v.length / 2)])) : '—'; })(), solved: TICKETS.filter((t) => t.st === 'solved' && F.today(t.raw.updated)).length, csat: (() => { const v = csatOf(() => true); return v == null ? '—' : v; })() }; };

  // ---------- nav ----------
  const TOOLS = [['reviews', 'Breach Reviews'], ['macros', 'Saved Replies'], ['help', 'Help Center'], ['reports', 'Reports'], ['team', 'Team'], ['settings', 'Settings']];
  function navHtml() {
    const qi = (q, l, n, dot) => `<button class="ni ${S.view === 'inbox' && S.q === q ? 'on' : ''}" data-act="queue" data-k="${q}">${dot ? `<span class="dot" style="background:${dot}"></span>` : ''}<span class="nit">${l}</span><i class="${q === 'late' && n ? 'bad' : ''}">${n}</i></button>`;
    let h = '<h6>Inbox</h6>' + QUEUES.map(([q, l, f]) => qi(q, l, TICKETS.filter(f).length)).join('');
    h += '<h6>Topics</h6>' + Object.entries(CATS).map(([k, l]) => qi('cat:' + k, l, TICKETS.filter(qfn('cat:' + k)).length)).join('');
    h += '<h6>Channels</h6>' + Object.entries(CH).map(([k, l]) => qi('ch:' + k, l, TICKETS.filter(qfn('ch:' + k)).length)).join('');
    h += '<h6>Tools</h6>' + TOOLS.map(([v, l]) => `<button class="ni ${S.view === v ? 'on' : ''}" data-act="go" data-v="${v}"><span class="nit">${l}</span>${v === 'reviews' ? `<i>${REVIEWS.filter((r) => r.st === 'open' || r.st === 'second').length}</i>` : v === 'macros' ? `<i>${MACROS.length}</i>` : ''}</button>`).join('');
    return h;
  }
  function mnavHtml() {
    const o = (v, l) => `<option value="${v}" ${(S.view === 'inbox' && 'q:' + S.q === v) || 'v:' + S.view === v ? 'selected' : ''}>${l}</option>`;
    return '<optgroup label="Inbox">' + QUEUES.map(([q, l, f]) => o('q:' + q, `${l} (${TICKETS.filter(f).length})`)).join('') + '</optgroup><optgroup label="Topics">' + Object.entries(CATS).map(([k, l]) => o('q:cat:' + k, `${l} (${TICKETS.filter(qfn('cat:' + k)).length})`)).join('') + '</optgroup><optgroup label="Channels">' + Object.entries(CH).map(([k, l]) => o('q:ch:' + k, l)).join('') + '</optgroup><optgroup label="Tools">' + TOOLS.map(([v, l]) => o('v:' + v, l)).join('') + '</optgroup>';
  }

  // ---------- inbox ----------
  function vList() {
    const l = list();
    return `<div class="lh"><div class="lht"><h2>${esc(qname(S.q))}</h2><span class="hint">${l.length} ${l.length === 1 ? 'Ticket' : 'Tickets'}</span></div>
      <input type="search" placeholder="Search Subject, Trader or #Number" value="${esc(S.search)}" data-live="search" data-key="srch" aria-label="Search tickets">
      <div class="seg">${[['sla', 'Due First'], ['new', 'Newest'], ['old', 'Oldest']].map(([k, n]) => `<button class="${S.sort === k ? 'on' : ''}" data-act="sort" data-k="${k}">${n}</button>`).join('')}</div></div>
      <div class="tkl">${l.length ? l.map((t) => { const T = tr(t); const last = t.msgs.filter((m) => m.f !== 's' && !m.auto).at(-1) || { f: 't', b: t.subj }; const ag = agent(t.ag);
        return `<button class="tk ${S.sel === t.id ? 'sel' : ''}" data-act="open" data-id="${t.id}"><div class="tk1"><span class="pd" style="background:${PRI[t.pri][1]}" title="${PRI[t.pri][0]} priority"></span><b>${esc(T.name)}</b><span class="tkn">#${t.id}</span><span class="tkt">${t.age}</span></div><div class="tks">${esc(t.subj)}</div><div class="tkp">${last.f === 'n' ? 'Note: ' : last.f === 'a' ? (last.who && last.who !== 'Support' && last.who !== ME ? esc(last.who) + ': ' : 'You: ') : ''}${esc(String(last.b || '').slice(0, 200))}</div><div class="tkm"><span class="b plain">${CATS[t.cat]}</span><span class="chn">${CH[t.ch]}</span>${slaChip(t)}<span class="tka">${t.st === 'solved' ? 'Solved' : ag ? esc(ag.name) : 'Unassigned'}</span></div></button>`; }).join('') : '<div class="empty">Nothing here. Nice work.</div>'}</div>`;
  }
  // Ticket attachments: thumbnails for images, a chip for PDFs; a staff reply can carry up to 3 files (same rules as traders)
  const fsz = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const IDOC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" width="18" height="18"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>';
  const goneL = (fl) => { const n = (fl || []).filter((f) => f.gone).length; return n ? `<p class="attgone">${n === 1 ? 'File' : n + ' files'} removed after 6 months.</p>` : ''; }; /* files on tickets solved over 6 months ago are deleted; the message stays */
  const attList = (fl) => goneL(fl) + ((fl = (fl || []).filter((f) => !f.gone)).length ? `<div class="atts">${fl.map((f) => (/^image\//.test(f.mime) ? `<a class="att img" href="/api/files/${f.id}" target="_blank" rel="noopener" title="${esc(f.name)}" aria-label="Open ${esc(f.name)}"><img src="/api/files/${f.id}" alt="${esc(f.name)}" loading="lazy"></a>` : `<a class="att doc" href="/api/files/${f.id}" download="${esc(f.name)}" title="Download ${esc(f.name)}">${IDOC}<span><b>${esc(f.name)}</b><small>PDF · ${fsz(f.size)}</small></span></a>`)).join('')}</div>` : '');
  // slot 'cmp' = the reply or internal-note composer, 'new' = the New Ticket drawer
  const upFiles = (slot) => (slot === 'new' ? (S.drawer && S.drawer.f ? (S.drawer.f.files = S.drawer.f.files || []) : []) : (S.compose.files = S.compose.files || []));
  const upBox = (slot = 'cmp') => { const L = upFiles(slot); return `<div class="upz" data-drop="${slot}"><label class="pill sm" for="up_${slot}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" width="14" height="14"><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/></svg>Attach Files</label><input type="file" id="up_${slot}" class="upin" data-up="${slot}" multiple accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,.png,.jpg,.jpeg,.webp,.gif,.pdf"><span class="hint upt"><span class="upd">Drop files here. </span>Up to 3 files<span class="upd">: PNG, JPG, WebP, GIF or PDF</span>, 5 MB each.<span class="upd"> Files are deleted 6 months after the ticket is solved.</span></span>${L.length ? `<div class="upl">${L.map((f, i) => `<div class="upc${f.st === 'up' ? ' busy' : ''}">${f.url ? `<img src="${f.url}" alt="">` : IDOC}<span><b>${esc(f.name)}</b><small>${f.st === 'up' ? 'Uploading…' : fsz(f.size)}</small></span><button type="button" class="ic" data-act="upRm" data-id="${i}" data-k="${slot}" aria-label="Remove ${esc(f.name)}">✕</button></div>`).join('')}</div>` : ''}</div>`; };
  function upAdd(files, slot) { const L = upFiles(slot); const add = [...files];
    if (L.length + add.length > 3) { toast('Attach up to 3 files to one message.'); add.splice(Math.max(0, 3 - L.length)); }
    add.forEach((fi) => { if (!/^(image\/(png|jpeg|webp|gif)|application\/pdf)$/.test(fi.type || '') && !/\.(png|jpe?g|webp|gif|pdf)$/i.test(fi.name)) { toast(`${fi.name} is not a PNG, JPG, WebP, GIF or PDF.`); return; } if (fi.size > 5 * 1048576) { toast(`${fi.name} is larger than 5 MB.`); return; }
      const f = { name: fi.name, size: fi.size, st: 'up', url: /^image\//.test(fi.type) ? URL.createObjectURL(fi) : '' }; L.push(f);
      fetch('/api/uploads', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(fi.name) }, body: fi, credentials: 'same-origin' }).then((r) => r.json().catch(() => ({})).then((j) => { if (!r.ok) throw new Error(j.error || 'That file did not upload. Try again.'); return j; }))
        .then((j) => { f.st = 'ok'; f.id = j.id; f.name = j.name; render(); }).catch((e) => { const i = L.indexOf(f); if (i >= 0) L.splice(i, 1); toast(e.message); }); });
    render(); }
  function vConv() {
    const t = cur(); if (!t) return '<div class="empty" style="margin:auto">Pick a ticket.</div>';
    const T = tr(t); const rv = t.review && REVIEWS.find((r) => r.id === t.review);
    const sel = (bind, opts, val, lab) => `<label class="cs"><span>${lab}</span><select data-bind="${bind}">${opts.map(([v, l]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    const msg = (m) => m.f === 's' ? `<div class="ms-s">${esc(m.b)}<span>${esc(m.t)}</span></div>` : `<div class="ms ms-${m.f}"><div class="msh"><b>${m.f === 't' ? esc(T.name) : esc(m.who)}</b>${m.f === 'n' ? '<span class="b draft plain">Internal Note</span>' : ''}<span class="mst">${esc(m.t)}</span></div>${m.b ? `<div class="msb">${esc(m.b)}</div>` : ''}${attList(m.fl)}</div>`;
    const C = S.compose;
    return `<div class="cvh"><button class="ic cvb" data-act="back" aria-label="Back to tickets">←</button><div class="cvt"><h1>${esc(t.subj)}</h1><div class="cvm"><span>#${t.id}</span><span>${CH[t.ch]}</span><span>${esc(T.name)} · ${esc(T.email)}</span>${slaChip(t)}</div></div><button class="pill sm ctxbtn" data-act="ctx">Trader</button></div>
      <div class="cvc">${sel('t.st', Object.entries(STS), t.st, 'Status')}${sel('t.pri', Object.entries(PRI).map(([k, v]) => [k, v[0]]), t.pri, 'Priority')}${sel('t.ag', [['', 'Unassigned'], ...AGENTS.map((a) => [a.id, a.name])], t.ag || '', 'Assignee')}${sel('t.cat', Object.entries(CATS), t.cat, 'Topic')}</div>
      ${rv ? `<button class="rvb" data-act="goReview" data-id="${rv.id}"><span class="b ${rv.st === 'open' ? 'draft' : rv.st === 'second' ? 'sched' : rv.st === 'reinstated' ? 'live' : 'plain'}">${rv.st === 'open' ? 'Needs Review' : rv.st === 'second' ? 'Waiting for Second Reviewer' : rv.st === 'reinstated' ? 'Reinstated' : 'Closure Upheld'}</span><span>Breach review ${rv.id} · ${esc(rv.rule)} on ${rv.acct}</span><b>Open Review →</b></button>` : ''}
      <div class="thr">${t.msgs.length ? t.msgs.map(msg).join('') : '<div class="hint">No messages on this ticket yet.</div>'}</div>
      <div class="cmp ${C.mode === 'note' ? 'note' : ''}"><div class="cmpt"><div class="tabs sm">${[['reply', 'Reply'], ['note', 'Internal Note']].map(([k, l]) => `<button class="${C.mode === k ? 'on' : ''}" data-act="cmode" data-k="${k}">${l}</button>`).join('')}</div><select data-bind="macro" aria-label="Insert a saved reply"><option value="">Insert Saved Reply</option>${MACROS.slice().sort((a, b) => (b.cat === t.cat) - (a.cat === t.cat) || b.uses - a.uses).map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select></div>
        <textarea data-live="compose" data-key="cmp" aria-label="${C.mode === 'note' ? 'Internal note, only your team sees it' : `Reply to ${esc(first(t))}`}" placeholder="${C.mode === 'note' ? 'Only your team sees notes' : `Reply to ${esc(first(t))}`}">${esc(C.text)}</textarea>${upBox()}
        <div class="cmpf"><span class="hint">${C.mode === 'note' ? 'Not sent to the trader. Files on a note stay with your team.' : t.ch === 'email' ? 'Sends from support@fundedsky.com' : t.ch === 'chat' ? 'Sends in the live chat, and by email if they left' : t.ch === 'discord' ? 'Sends as a Discord direct message' : 'Shows in their dashboard and goes to them by email'}</span>${C.mode === 'note' ? '<button class="pill pri" data-act="send" data-k="note">Add Note</button>' : '<button class="pill" data-act="send" data-k="reply">Send</button><button class="pill pri" data-act="send" data-k="solve">Send and Solve</button>'}</div></div>`;
  }
  function vCtx() {
    const t = cur(); if (!t) return ''; const T = tr(t);
    const others = TICKETS.filter((x) => x.tr === t.tr && x.id !== t.id);
    const ast = (s) => s === 'Active' ? 'live' : s === 'Passed' ? 'sched' : s === 'Closed' ? 'err' : 'plain';
    const acts = [['refund', 'Issue a Refund'], ['pw', 'Send Password Reset Link'], ['review', 'Open a Breach Review']];
    return `<div class="cxh"><span class="av">${esc(T.name.replace(/[^A-Za-z ]/g, '').split(' ').map((w) => w[0]).join('').slice(0, 2) || 'T')}</span><div class="cxt"><b>${esc(T.name)}</b><div class="hint">${T.guest ? 'Visitor, not signed in' : 'Trader #' + T.id} · <span class="mono">${esc(T.email)}</span></div></div><button class="ic cxx" data-act="ctx" aria-label="Close">✕</button></div>
      <div class="cxb">
      <div class="cxkv"><div><span>Country</span><b>${esc(T.country)}${T.tz && T.tz !== '—' ? ' · ' + T.tz : ''}</b></div><div><span>Joined</span><b>${T.joined}</b></div><div><span>Identity Check</span><b><span class="b ${T.kyc === 'Verified' ? 'live' : T.kyc === 'Rejected' ? 'err' : 'plain'}">${T.kyc}</span></b></div>${T.affiliate ? `<div><span>Affiliate Code</span><b class="mono">${esc(T.affiliate)}</b></div>` : ''}</div>
      <div class="cxg"><div><span>Spent</span><b>${money(T.spend)}</b></div><div><span>Orders</span><b>${T.orders}</b></div><div><span>Payouts</span><b>${T.payouts[0] ? money(T.payouts[1]) : '—'}</b></div></div>
      ${T.flags.length ? `<div class="cxf">${T.flags.map((f) => `<div><span class="b err plain">Risk Flag</span>${esc(f)}</div>`).join('')}</div>` : ''}
      <h5>Accounts</h5>${T.accts.length ? `<div class="cxa">${T.accts.map(([id, p, s, bal, pl]) => `<div><div class="cxa1"><span class="mono">${esc(id)}</span><span class="b ${ast(s)}">${s}</span></div><div class="cxa2"><span>${esc(p)}</span><span>${bal} · <em class="${pl.startsWith('+') ? 'up' : pl.startsWith('−') || pl === 'Max Loss' ? 'dn' : ''}">${pl}</em></span></div><div class="cxa3 hint"><span>SkyX</span>${XL('Users', 'acct?id=' + encodeURIComponent(id), 'Rules and Equity')}${XL('Platforms', 'trade?fs=' + encodeURIComponent(id), 'Open in Trading Platform Board')}</div></div>`).join('')}</div>` : `<div class="hint">${T.affiliate ? 'No trading accounts. This is an affiliate.' : 'No trading accounts yet.'}</div>`}
      <div class="il" style="flex-wrap:wrap;margin-top:12px">${T.guest ? '<span class="hint" style="white-space:normal">No trader profile: they chatted without signing in.</span>' : XL('Users', 'user?id=' + T.uid, 'Full Profile in Users', 'pill sm')}${T.accts.length ? XL('Risk', 'traders', 'Risk Profile', 'pill sm') : ''}</div><h5>Actions</h5><div class="cxq">${acts.map(([k, l]) => `<button class="qa" data-act="action" data-k="${k}">${l}<span>›</span></button>`).join('')}</div>
      <h5>Other Tickets</h5>${others.length ? others.map((o) => `<button class="cxo" data-act="open" data-id="${o.id}"><span>${esc(o.subj)}</span><span class="b ${o.st === 'solved' ? 'plain' : 'sched'}">${STS[o.st]}</span></button>`).join('') : '<div class="hint">No other tickets.</div>'}
      <h5>Recent Emails</h5><div class="cxe">${(() => { const em = ((F.user(T.uid) || {}).email || '').toLowerCase(); const l = (BO.outbox || []).filter((o) => String(o.to_email || '').toLowerCase() === em).slice(0, 3); return l.length ? l.map((o) => `<div>${esc(o.subject)} · ${F.md(o.created_at)}</div>`).join('') : '<div class="hint">No emails yet.</div>'; })()}<span class="hint">From the ${XL('Emails', 'logs', 'Emails back office')}.</span></div>
      </div>`;
  }

  // ---------- reviews ----------
  function vReviews() {
    const r = REVIEWS.find((x) => x.id === S.review) || REVIEWS[0]; if (!r) return `<div class="ph"><div><h1>Breach Reviews</h1><p>Traders who dispute a closed account show up here.</p></div></div><div class="card"><div class="empty">No breach reviews right now.</div></div>`; const T = TRADERS[r.tr];
    const lab = { open: ['Needs Review', 'draft'], second: ['Waiting for Second Reviewer', 'sched'], upheld: ['Closure Upheld', 'plain'], reinstated: ['Reinstated', 'live'] };
    return `<div class="ph"><div><h1>Breach Reviews</h1><p>Traders who dispute a closed account. Every decision needs two people: one decides, a second confirms. The original breach and trades are in ${XL('Risk', 'breaches', 'Risk')}; formal complaints go to ${XL('Compliance', 'complaints', 'Compliance')}.</p></div></div>
      <div class="two wl2 rvw"><div class="card m0"><div class="ch"><h3>Reviews</h3><span class="lab">${REVIEWS.filter((x) => ['open', 'second'].includes(x.st)).length} Open</span></div>${REVIEWS.map((x) => `<button class="rvi ${x.id === r.id ? 'sel' : ''}" data-act="pickReview" data-id="${x.id}"><div><b>${x.id} · ${esc(x.rule)}</b><div class="hint">${esc(TRADERS[x.tr].name)} · <span class="mono">${esc(x.acct)}</span> · ${esc(x.when)}</div></div><span class="b ${lab[x.st][1]}">${lab[x.st][0]}</span></button>`).join('')}</div>
      <div class="card m0"><div class="ch"><h3>${r.id}</h3><span class="lab">${esc(T.name)} · Ticket #${r.tk}</span><div class="r"><span class="b ${lab[r.st][1]}">${lab[r.st][0]}</span></div></div><div class="cb fg">
        <div class="kv"><div><span>Account</span><b class="mono">${esc(r.acct)}</b></div><div><span>Rule</span><b>${esc(r.rule)}</b></div><div><span>Limit</span><b>${esc(r.limit)}</b></div><div><span>Closed</span><b>${esc(r.when)}</b></div><div><span>Trader Says</span><b>${esc(r.claim)}</b></div></div>
        <div class="card m0"><div class="ch"><h3>Trades Around the Breach</h3><span class="lab">From SkyX</span></div><div class="tsc"><table class="t"><thead><tr><th>Time (UTC)</th><th>Symbol</th><th>Event</th><th class="num">Qty</th><th class="num">Price</th><th class="num">P&amp;L</th><th class="num">Balance</th><th class="num">Floor</th></tr></thead><tbody>${r.trades.map((x, i) => `<tr class="${i === r.trades.length - 1 || /Limit|Open P/.test(x[2]) && x[6] < x[7] ? '' : ''}">${x.map((v, j) => `<td class="${j >= 3 ? 'num' : ''} ${j === 0 ? 'mono' : ''} ${j === 6 && /\$9[0-6]/.test(v) ? 'dn' : ''}">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
        ${r.st === 'open' ? `<div class="fl"><label>Decision Note</label><textarea data-bind="rvnote" placeholder="What the trades show, in plain words. The trader sees this note with the decision."></textarea></div><div class="edact"><button class="pill" data-act="decide" data-k="upheld">Uphold the Closure</button><button class="pill pri" data-act="decide" data-k="reinstated">Reinstate the Account</button></div>`
          : r.st === 'second' ? `<div class="sec"><h4>${r.decision === 'reinstated' ? 'Reinstate' : 'Uphold'}, proposed by ${esc(r.first)}</h4><p class="hint" style="margin:0 0 12px">${esc(r.note || 'No note.')}</p><div class="edact">${r.firstId === BO.me.id ? '<p class="hint" style="margin:0">A different person on the Risk team confirms this.</p>' : '<button class="pill pri" data-act="confirmReview">Confirm Decision</button><button class="pill" data-act="rejectReview">Send Back</button>'}</div></div>`
          : `<div class="hint">Decided by ${esc(r.first)}, confirmed by ${esc(r.second)}.${r.st === 'reinstated' ? ' The account is active again at its balance from the start of the breach day.' : ''} The trader was told by email.</div>`}
        <button class="lnk" data-act="openTicket" data-id="${r.tk}" style="justify-self:start">Open Ticket #${r.tk}</button>
      </div></div></div>`;
  }
  // ---------- macros ----------
  function vMacros() {
    return `<div class="ph"><div><h1>Saved Replies</h1><p>Answers your team sends often. Merge fields fill in the trader's name and account.</p></div><div class="act"><button class="pill" data-act="editMacro" data-id="">+ New Saved Reply</button></div></div>
      <div class="card"><div class="tsc"><table class="t"><thead><tr><th>Name</th><th>Topic</th><th>Starts With</th><th class="num">Used</th></tr></thead><tbody>${MACROS.slice().sort((a, b) => b.uses - a.uses).map((m) => `<tr class="lk" data-act="editMacro" data-id="${m.id}"><td class="nw"><b>${esc(m.name)}</b></td><td class="nw"><span class="b plain">${CATS[m.cat]}</span></td><td class="hint mtrunc">${esc(m.body.slice(0, 90))}…</td><td class="num">${m.uses}</td></tr>`).join('')}</tbody></table></div></div>
      <p class="hint">Merge fields: {first_name}, {account}, {agent}.</p>`;
  }
  // ---------- help center ----------
  function vHelp() { if (!HC.st && !HC.loading && !HC.err) hcLoad();
    const st = HC.st || { list: [] }; const canRef = ['admin', 'support'].includes(BO.me.role);
    const rows = (st.list || []).map((a) => { const v = AV['ic:' + a.id] || {}; return Object.assign({}, a, { views: v.views || 0, yes: v.yes || 0, help: v.help == null ? null : v.help }); });
    const views = rows.reduce((s2, a) => s2 + a.views, 0); const rated = rows.filter((a) => a.help != null); const help = rated.length ? Math.round(rated.reduce((s2, a) => s2 + a.help, 0) / rated.length) : null;
    const asked = (() => { const g = {}; TICKETS.filter((t) => F.within(t.raw.created, 7)).forEach((t) => { const k2 = t.subj.trim().toLowerCase().replace(/[?.!]+$/, ''); if (!k2 || rows.some((a) => a.title.toLowerCase().includes(k2) || k2.includes(a.title.toLowerCase()))) return; (g[k2] = g[k2] || [t.subj.replace(/[?.!]+$/, ''), 0, t.cat])[1]++; }); return Object.values(g).sort((x, y) => y[1] - x[1]).slice(0, 5); })();
    const ext = (href, label, cls) => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
    const when = st.at ? F.when(st.at) : '—';
    const warn = HC.err ? `<p class="hint warnt">${esc(HC.err)}</p>` : !HC.st ? '<p class="hint">Loading…</p>' : st.error ? `<p class="hint warnt">The last refresh did not work: ${esc(st.error)}${st.at ? ` Traders still see the copy from ${esc(when)}.` : ''}</p>` : !st.on ? '<p class="hint warnt">Intercom is switched off or has no access token in Settings › Integrations, so the copy is not refreshed. Traders see the last copy.</p>' : '';
    return `<div class="ph"><div><h1>Help Center</h1><p>Help articles are written in Intercom and published on ${ext(st.home || 'https://help.fundedsky.com/en/', 'help.fundedsky.com', 'lnk')}. Traders see the same collections and articles in Support › Help Center of their dashboard, refreshed every 15 minutes.</p></div><div class="act">${ext('https://app.intercom.com/', 'Write in Intercom', 'pill')}${canRef ? `<button class="pill pri" data-act="hcRefresh"${HC.busy ? ' disabled' : ''}>${HC.busy ? 'Refreshing…' : 'Refresh Now'}</button>` : ''}</div></div>${warn}
      <div class="tiles"><div class="tile"><span>Articles</span><b>${st.articles || 0}</b><small>${st.collections || 0} collection${st.collections === 1 ? '' : 's'}</small></div><div class="tile"><span>Last Synced</span><b>${esc(when)}</b><small>${st.source === 'fixture' ? 'Local test copy' : st.at ? 'From Intercom' : 'Not copied yet'}</small></div><div class="tile"><span>Views</span><b>${views.toLocaleString('en-US')}</b><small>In the dashboard</small></div><div class="tile"><span>Found It Helpful</span><b>${help == null ? '—' : help + '%'}</b><small>${help == null ? 'Starts when traders vote' : 'Average across articles'}</small></div></div>
      <div class="card"><div class="ch"><h3>Asked Often, No Article Yet</h3><span class="lab">From Tickets This Week</span></div><div class="tsc"><table class="t askt"><tbody>${asked.length ? '' : '<tr><td class="hint">Nothing repeated this week.</td></tr>'}${asked.map(([q, n]) => `<tr><td><b>${esc(q)}</b></td><td class="nw hint">${n} Ticket${n === 1 ? '' : 's'}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card"><div class="ch"><h3>Articles</h3><span class="lab">As Traders See Them</span></div><div class="tsc"><table class="t"><thead><tr><th>Title</th><th>Collection</th><th class="num">Views</th><th class="num">Helpful</th></tr></thead><tbody>${rows.length ? '' : '<tr><td class="hint" colspan="4">No articles copied yet.</td></tr>'}${rows.map((a) => `<tr><td class="nw">${ext(a.url, `<b>${esc(a.title)}</b>`, 'lnk')}</td><td class="nw">${esc(a.collection)}</td><td class="num">${a.views.toLocaleString('en-US')}</td><td class="num ${a.help != null && a.help < 80 ? 'warnt' : ''}">${a.help == null ? '—' : a.help + '%'}</td></tr>`).join('')}</tbody></table></div></div>
      <p class="hint">Articles under 80% helpful are marked in amber. Rule amounts must match the live rule sets in the Checkout Catalog.</p>`;
  }
  // ---------- reports ----------
  function vReports() {
    const W = S.range; const inW = (d) => F.within(d, W); const TT = TICKETS.filter((t) => inW(t.raw.created));
    const fr = (t) => { if (t.ch === 'email' && t.raw.msgs[0] && t.raw.msgs[0].staff) return null; const m = t.raw.msgs.find((x) => x.staff && !x.internal && !x.auto); return m ? (new Date(m.at) - new Date(t.raw.created)) / 6e4 : null; };
    // Missed: answered after the first-reply deadline, or still unanswered and already past it
    const missed = (t) => { const f = fr(t); if (f != null) return f > slaT(t.pri)[0]; if (t.ch === 'email' && t.raw.msgs[0] && t.raw.msgs[0].staff) return false; return t.st === 'open' && F.hoursSince(t.raw.created) * 60 > slaT(t.pri)[0]; };
    const sv = (t) => (t.st === 'solved' ? (new Date(t.raw.updated) - new Date(t.raw.created)) / 6e4 : null);
    const med = (a) => { const v = a.filter((x) => x != null).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };
    const fmt = (m) => (m == null ? '—' : m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.round(m % 1440 / 60)}h` : mins(Math.round(m)));
    const solved = TT.filter((t) => t.st === 'solved'); const frs = TT.map(fr); const late = TT.filter(missed).length;
    const n = Math.min(W, 45); const per = F.series(TT.map((t) => t.raw), 'created', null, n); const mx = Math.max(1, ...per);
    const chs = {}; TT.forEach((t) => { chs[CH[t.ch]] = (chs[CH[t.ch]] || 0) + 1; }); const chT = Math.max(1, TT.length);
    const in1h = TT.length ? TT.filter((t) => { const f = fr(t); return f != null && f <= 60; }).length / TT.length * 100 : 0; const s24 = TT.length ? TT.filter((t) => { const v = sv(t); return v != null && v <= 1440; }).length / TT.length * 100 : 0;
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']; const hrs = Array.from({ length: 24 }, (_, h) => `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`); const hm = days.map(() => hrs.map(() => 0)); TT.forEach((t) => { const e = F.et(t.raw.created); hm[(e.getDay() + 6) % 7][e.getHours()]++; });
    const byCat = Object.keys(CATS).map((c) => { const l = TT.filter((t) => t.cat === c); return [c, l.length, fmt(med(l.map(fr))), fmt(med(l.map(sv)))]; }).filter((x) => x[1]);
    return `<div class="ph"><div><h1>Reports</h1><p>How fast the team answers and what traders write about.</p></div><div class="act"><div class="seg">${[7, 30, 90].map((d) => `<button class="${S.range === d ? 'on' : ''}" data-act="range" data-k="${d}">${d} Days</button>`).join('')}</div></div></div>
      <div class="tiles t6"><div class="tile"><span>New Tickets</span><b>${TT.length.toLocaleString('en-US')}</b><small>${(TT.length / W).toFixed(1)} a day</small></div><div class="tile"><span>Solved</span><b>${solved.length.toLocaleString('en-US')}</b><small>${TT.length ? Math.round(solved.length / TT.length * 100) : 0}% of new</small></div><div class="tile"><span>First Reply</span><b>${fmt(med(frs))}</b><small>Median</small></div><div class="tile"><span>Time to Solve</span><b>${fmt(med(TT.map(sv)))}</b><small>Median</small></div>${(() => { const rt = TT.filter((t) => t.raw.rating); const g = rt.filter((t) => t.raw.rating === 'good').length; return `<div class="tile"><span>Satisfaction</span><b>${rt.length ? Math.round(g / rt.length * 100) + '%' : '—'}</b><small>${rt.length ? `${rt.length} rating${rt.length === 1 ? '' : 's'}` : 'Ratings start when traders rate answers'}</small></div>`; })()}<div class="tile"><span>Missed Targets</span><b class="${late ? 'bad' : ''}">${TT.length ? (late / TT.length * 100).toFixed(1) : '0.0'}%</b><small>Late or still waiting past the deadline</small></div></div>
      <div class="two wl"><div class="card m0"><div class="ch"><h3>Tickets per Day</h3><span class="lab">Last ${n} Days</span></div><div class="cb"><div class="bars">${per.map((v) => `<i style="height:${Math.max(2, Math.round(v / mx * 100))}%" title="${v} tickets"></i>`).join('')}</div></div></div>
      <div class="card m0"><div class="ch"><h3>Channels</h3></div><div class="cb fg">${Object.entries(chs).sort((x, y) => y[1] - x[1]).map(([c, v]) => { const pc = Math.round(v / chT * 100); return `<div><div class="rowl"><span>${c}</span><b>${pc}%</b></div><div class="split"><i style="width:${pc}%"></i></div></div>`; }).join('') || '<div class="empty">No tickets yet.</div>'}</div></div></div>
      <div class="two" style="margin-top:14px"><div class="card m0"><div class="ch"><h3>Reply Targets</h3><span class="lab">Last ${W} days</span></div><div class="cb"><div class="gauges">${[[Math.round(in1h), 'Replied within 1 hour'], [Math.round(s24), 'Solved within 24 hours']].map(([p2, l]) => `<div class="cdn1">${VZ.ring(p2, p2 + '%', '', { s: 96, c: p2 >= 90 ? 'var(--ok)' : 'var(--wa)' })}<span class="hint">${l}</span></div>`).join('')}</div></div></div>
      <div class="card m0"><div class="ch"><h3>Open Tickets by Age</h3><span class="lab">Right now</span></div><div class="cb fg">${[['Under 1 hour', 0, 60], ['1 to 4 hours', 60, 240], ['4 to 24 hours', 240, 1440], ['Over a day', 1440, 1e9]].map(([l, lo, hi]) => { const v = TICKETS.filter((t) => t.st !== 'solved' && F.hoursSince(t.raw.created) * 60 >= lo && F.hoursSince(t.raw.created) * 60 < hi).length; return `<div><div class="rowl"><span>${l}</span><b>${v}</b></div><div class="split"><i style="width:${Math.min(100, v / Math.max(1, TICKETS.filter((t) => t.st !== 'solved').length) * 100)}%"></i></div></div>`; }).join('')}</div></div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>When Tickets Come In</h3><span class="lab">Eastern Time · use this to plan shifts in ${XL('Team', 'members', 'Team')}</span></div><div class="cb">${VZ.heat(days, hrs, hm, (v) => v + ' tickets', { skip: 3, cls: 'tall' })}</div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>By Topic</h3></div><div class="tsc"><table class="t"><thead><tr><th>Topic</th><th class="num">Tickets</th><th class="num">First Reply</th><th class="num">Time to Solve</th></tr></thead><tbody>${byCat.map(([c, v, f, s2]) => `<tr><td class="nw"><b>${CATS[c]}</b></td><td class="num">${v}</td><td class="num">${f}</td><td class="num">${s2}</td></tr>`).join('') || '<tr><td colspan="4" class="hint">No tickets in this period.</td></tr>'}</tbody></table></div></div>
      <div class="card"><div class="ch"><h3>By Person</h3></div><div class="tsc"><table class="t"><thead><tr><th>Name</th><th class="num">Solved</th><th class="num">First Reply</th><th class="num">Open Now</th></tr></thead><tbody>${AGENTS.map((a2) => `<tr><td class="nw"><b>${esc(a2.name)}</b></td><td class="num">${TICKETS.filter((t) => t.ag === a2.id && t.st === 'solved' && inW(t.raw.updated)).length}</td><td class="num">${a2.frt ? mins(a2.frt) : '—'}</td><td class="num">${a2.open}</td></tr>`).join('')}</tbody></table></div></div>`;
  }

  // ---------- team ----------
  function vTeam() {
    return `<div class="ph"><div><h1>Team</h1><p>Who answers tickets, what they can do, and how much they can refund without a second person. Staff accounts and roles are managed in ${XL('Team', 'members', 'Team and Approvals')}.</p></div><div class="act"><button class="pill" data-act="invite">+ Invite Someone</button></div></div>
      <div class="card"><div class="tsc"><table class="t"><thead><tr><th>Name</th><th>Role</th><th>Status</th><th class="num">Open Now</th><th class="num">Solved, 30 Days</th><th class="num">First Reply</th><th class="num">Satisfaction</th><th>Refund Limit ($)</th></tr></thead><tbody>${AGENTS.map((a, i) => `<tr><td class="nw"><b>${esc(a.name)}</b></td><td class="nw">${a.role}</td><td><span class="b ${a.st === 'online' ? 'live' : a.st === 'away' ? 'draft' : 'plain'}">${{ online: 'Online', away: 'Away', offline: 'Offline' }[a.st]}</span></td><td class="num">${TICKETS.filter((t) => isOpen(t) && t.ag === a.id).length}</td><td class="num">${a.solved}</td><td class="num">${a.frt ? mins(a.frt) : '—'}</td><td class="num">${a.csat == null ? '—' : a.csat + '%'}</td><td><input type="number" min="0" value="${a.limit}" data-bind="ag.limit" data-i="${i}" aria-label="Refund limit"></td></tr>`).join('')}</tbody></table></div></div>
      <div class="tiles t4">${[['Agent', 'Replies, notes and refunds up to their limit.'], ['Lead', 'Everything agents do, plus approving refunds over an agent\'s limit and editing saved replies.'], ['Risk', 'Breach reviews, account holds and risk flags. Can confirm another reviewer\'s decision.'], ['Finance', 'Replies to tickets and adds notes, mostly billing, refunds and tax questions. Refunds up to their limit.']].map(([r, d]) => `<div class="tile"><span>${r}</span><b style="font-size:16px;margin:6px 0 4px">${AGENTS.filter((a) => a.role === r).length} ${AGENTS.filter((a) => a.role === r).length === 1 ? 'Person' : 'People'}</b><small>${d}</small></div>`).join('')}</div>`;
  }
  // ---------- settings ----------
  function vSettings() {
    const C = S.set; const sw = (k, l) => `<div class="srow"><span>${l}</span><button class="sw ${C[k] ? 'on' : ''}" data-act="setT" data-k="${k}" role="switch" aria-checked="${!!C[k]}" aria-label="${esc(l)}"></button></div>`;
    const opt = (v, list) => list.map(([a, b]) => `<option value="${esc(a)}" ${String(v) === String(a) ? 'selected' : ''}>${esc(b)}</option>`).join('');
    const SLA = [[15, '15m'], [30, '30m'], [60, '1h'], [120, '2h'], [240, '4h'], [480, '8h'], [1440, '1 Day'], [2880, '2 Days']];
    return `<div class="ph"><div><h1>Settings</h1><p>Where traders can reach you, when, how fast you answer, and who gets each ticket.</p></div></div>
      <div class="two"><div class="card m0"><div class="ch"><h3>Channels</h3></div><div class="cb">${sw('email', 'Email · support@fundedsky.com')}${sw('chatDash', 'Live Chat on the Dashboard')}${sw('chatCheckout', 'Live Chat on the Website')}${sw('discord', 'Discord · #support')}</div></div>
      <div class="card m0"><div class="ch"><h3>Hours</h3><span class="lab">Eastern Time</span></div><div class="cb fg">${sw('h247', 'Open 24/7')}${C.h247 ? '' : `<div class="fg2"><div class="fl"><label>Weekdays</label><div class="rowx" style="grid-template-columns:1fr 1fr"><input type="time" value="${C.wk[0]}" data-bind="set.wk.0"><input type="time" value="${C.wk[1]}" data-bind="set.wk.1"></div></div><div class="fl"><label>Weekends</label><div class="rowx" style="grid-template-columns:1fr 1fr"><input type="time" value="${C.we[0]}" data-bind="set.we.0"><input type="time" value="${C.we[1]}" data-bind="set.we.1"></div></div></div>`}<span class="hint">Shown to traders on the Support page. Tickets sent outside these hours get the auto-reply below.</span></div></div></div>
      <div class="two" style="margin-top:14px"><div class="card m0"><div class="ch"><h3>Response Targets</h3></div><div class="tsc"><table class="t"><thead><tr><th>Priority</th><th>First Reply</th><th>Solved Within</th></tr></thead><tbody>${Object.entries(PRI).map(([k, [l, c]]) => `<tr><td class="nw"><span class="il" style="gap:8px"><span class="pd" style="background:${c}"></span><b>${l}</b></span></td><td><select data-bind="set.sla.${k}.0">${opt(C.sla[k][0], SLA)}</select></td><td><select data-bind="set.sla.${k}.1">${opt(C.sla[k][1], SLA)}</select></td></tr>`).join('')}</tbody></table></div></div>
      <div class="card m0"><div class="ch"><h3>Who Gets Each Ticket</h3></div><div class="cb fg"><div class="fl"><label>Assign</label><div class="seg">${[['round', 'In Turn'], ['least', 'Least Busy'], ['manual', 'Manually']].map(([k, l]) => `<button class="${C.assign === k ? 'on' : ''}" data-act="setAssign" data-k="${k}">${l}</button>`).join('')}</div></div><div class="fl"><label>Most Open Tickets per Person</label><select data-bind="set.maxOpen">${opt(C.maxOpen, [['15', '15'], ['25', '25'], ['40', '40']])}</select></div>
        <table class="t rtt"><tbody>${Object.entries(C.route).map(([k, v]) => `<tr><td>${CATS[k]}</td><td><select data-bind="set.route.${k}">${opt(v, [['Agents', 'Agents'], ['Leads', 'Leads'], ['Risk', 'Risk']])}</select></td></tr>`).join('')}</tbody></table></div></div></div>
      <div class="card" style="margin-top:14px"><div class="ch"><h3>Automations</h3></div><div class="cb fg">
        <div class="srow"><span>Close Tickets Waiting on the Trader After</span><select data-bind="set.autoClose" style="width:140px">${opt(C.autoClose, [['2', '2 Days'], ['3', '3 Days'], ['5', '5 Days'], ['7', '7 Days']])}</select></div>
        ${sw('csat', 'Ask for a Rating When a Ticket Is Solved')}${sw('linkReview', 'Open a Breach Review When a Trader Disputes a Closure')}${sw('afterHours', 'Send an Auto-Reply Outside Hours')}
        ${C.afterHours ? `<div class="fl"><label>Auto-Reply</label><textarea data-bind="set.ahText">${esc(C.ahText)}</textarea></div>` : ''}
        <div class="fl"><label>Make Urgent When a Message Mentions</label><input value="${esc(C.escalate)}" data-bind="set.escalate"><span class="hint">Comma separated. Chargeback threats also notify Billing.</span></div>
      </div></div>`;
  }

  // ---------- drawers ----------
  function drawer() {
    if (!S.drawer) return ''; const { kind, f } = S.drawer; const t = cur(); const T = t ? tr(t) : null;
    const accts = T ? T.accts.map((a) => [a[0], `${a[0]} · ${a[1]}`]) : [];
    const opt = (v, l) => l.map(([a, b]) => `<option value="${esc(a)}" ${String(v) === String(a) ? 'selected' : ''}>${esc(b)}</option>`).join('');
    let title, body, save = 'Save';
    if (kind === 'refund') { title = 'Issue a Refund'; save = f.amount > agent('me').limit ? 'Send for Approval' : 'Refund ' + money(f.amount || 0);
      body = `<div class="fl"><label>Order</label><select data-df="order">${opt(f.order, f.orders.map((o) => [o[0], `${o[0]} · ${o[1]} · ${money(o[2])}`]))}</select></div><div class="fl"><label>Amount</label><div class="hint" style="font-size:14px;color:var(--t1)">${money(f.amount || 0)} · Full refund</div></div><div class="fl"><label>Reason</label><select data-df="reason">${opt(f.reason, [['dup', 'Charged Twice'], ['notrade', 'No Trades Placed'], ['tech', 'Problem on Our Side'], ['good', 'Goodwill']])}</select></div><div class="hint">Accounts bought on this order close, and the points it earned are taken back. Your limit is ${money(agent('me').limit)}. Larger refunds go to a Lead to approve. Refunds go back to the original card or wallet.</div>`; }
    else if (kind === 'macro') { title = f.id ? 'Edit Saved Reply' : 'New Saved Reply'; body = `<div class="fl"><label>Name</label><input value="${esc(f.name)}" data-df="name"></div><div class="fl"><label>Topic</label><select data-df="cat">${opt(f.cat, Object.entries(CATS))}</select></div><div class="fl"><label>Reply</label><textarea data-df="body" style="height:200px">${esc(f.body)}</textarea><span class="hint">Use {first_name}, {account} and {agent}.</span></div>`; }
    else if (kind === 'new') { title = 'New Ticket'; save = 'Create Ticket'; const hits = (f.q || '').trim().length >= 2 ? (f.found || []).map((u) => ['t' + u.id, `${u.name} · #${u.tid} · ${u.email}`]) : Object.entries(TRADERS).map(([k, v]) => [k, `${v.name} · #${v.id}`]);
      body = `<div class="fl"><label>Trader</label><input type="search" value="${esc(f.q || '')}" data-live="trq" data-key="ntq" placeholder="Search Name, Email or Trader ID" aria-label="Search all traders"><select data-df="tr" aria-label="Trader" style="margin-top:8px">${hits.length ? opt(f.tr, hits) : `<option value="">${f.busy ? 'Searching…' : 'No trader matches'}</option>`}</select><span class="hint">${(f.q || '').trim().length >= 2 ? (f.busy ? 'Searching all traders…' : `${hits.length} match${hits.length === 1 ? '' : 'es'}${hits.length === 20 ? '. Showing the first 20; type more to narrow it down' : ''}`) : 'Showing traders with a ticket. Search to find any trader.'}</span></div><div class="fl"><label>Subject</label><input value="${esc(f.subj)}" data-df="subj" data-key="nts" maxlength="160"><span class="hint cnt">${f.subj.length} / 160</span></div><div class="fg2"><div class="fl"><label>Topic</label><select data-df="cat">${opt(f.cat, Object.entries(CATS))}</select></div><div class="fl"><label>Priority</label><select data-df="pri">${opt(f.pri, Object.entries(PRI).map(([k, v]) => [k, v[0]]))}</select></div></div><div class="fl"><label>First Message</label><textarea data-df="body" data-key="ntb" maxlength="5000" style="height:140px" placeholder="Sent to the trader by email">${esc(f.body)}</textarea><span class="hint cnt">${f.body.length.toLocaleString('en-US')} / 5,000</span>${upBox('new')}</div>`; }
    else if (kind === 'invite') { title = 'Invite Someone'; save = 'Send Invite'; body = `<div class="fl"><label>Email</label><input value="${esc(f.email)}" data-df="email" placeholder="name@fundedsky.com"></div><div class="fl"><label>Role</label><select data-df="role">${opt(f.role, [['Agent', 'Agent'], ['Lead', 'Lead'], ['Risk', 'Risk']])}</select></div><div class="hint">They log in with two-step login before they can see any trader.</div>`; }
    return `<div class="drw-bg" data-act="closeDrw"></div><div class="drw" role="dialog" aria-label="${esc(title)}"><div class="drw-h"><h3>${title}</h3><button class="ic" data-act="closeDrw" style="margin-left:auto" aria-label="Close">✕</button></div><div class="drw-b">${body}</div><div class="drw-f">${kind === 'macro' && f.id ? '<button class="pill dng" data-act="delMacro" style="margin-right:auto">Delete</button>' : ''}<button class="pill" data-act="closeDrw">Cancel</button><button class="pill pri" data-act="saveDrw">${save}</button></div></div>`;
  }

  // ---------- render ----------
  const toast = (x) => { S.toast = x; render(); clearTimeout(toast.t); toast.t = setTimeout(() => { S.toast = ''; render(); }, 2600); };
  function render() {
    const st = stats(); const keep = {}; ['.tkl', '.thr', '.main', '.cxb'].forEach((s) => { const el = root.querySelector(s); if (el) keep[s] = el.scrollTop; });
    const views = { reviews: vReviews, macros: vMacros, help: vHelp, reports: vReports, team: vTeam, settings: vSettings };
    const inbox = S.view === 'inbox'; const online = AGENTS.filter((a) => a.st === 'online').length;
    root.innerHTML = `<div class="tb"><a class="pill bk" href="AdminHome.dc.html" aria-label="Back to Admin">←<span class="lg"> Back to Admin</span></a><span class="tb-t">Support</span>
      <div class="tb-mid hm"><div class="tb-stats"><div><span>Open</span><b>${st.open}</b></div><div><span>Unassigned</span><b>${st.un}</b></div><div><span>Late</span><b class="${st.late ? 'bad' : ''}">${st.late}</b></div><div><span>First Reply</span><b>${st.frt}</b></div><div><span>Solved Today</span><b>${st.solved}</b></div><div><span>Satisfaction</span><b>${st.csat === '—' ? '—' : st.csat + '%'}</b></div></div></div>
      <div class="igs hm">${[['EM', 'Email', S.set.email], ['LC', 'Live Chat', S.set.chatDash || S.set.chatCheckout], ['DC', 'Discord', S.set.discord]].map(([m, l, on]) => `<button class="ig" data-act="go" data-v="settings" title="${l}: ${on ? 'on' : 'off'}" aria-label="${l}"><span>${m}</span><i style="background:${on ? 'var(--ok)' : 'var(--fa)'}"></i></button>`).join('')}<span class="onl"><i></i>${online} Online</span></div>
      <button class="pill" data-act="newTicket">+ New Ticket</button></div>
    <div class="body ${inbox ? 'inbox' : 'wide'} ${S.mconv ? 'mconv' : ''}"><div class="mnav"><select id="mnavsel" aria-label="Go to section">${mnavHtml()}</select></div><nav class="nav" aria-label="Support">${navHtml()}</nav>
      ${inbox ? `<section class="tl1" aria-label="Tickets">${vList()}</section><section class="cv1" aria-label="Conversation">${vConv()}</section><div class="cx-bg ${S.ctx ? 'open' : ''}" data-act="ctx"></div><aside class="cx ${S.ctx ? 'open' : ''}" aria-label="Trader">${vCtx()}</aside>` : `<main class="main">${views[S.view]()}</main>`}
    </div>${S.fresh ? `<div class="toast" role="status" style="display:flex;gap:12px;align-items:center;bottom:72px">New tickets or replies<button class="pill sm pri" data-act="freshGo">Refresh</button></div>` : ''}${drawer()}${S.toast ? `<div class="toast" role="status">${esc(S.toast)}</div>` : ''}`;
    Object.entries(keep).forEach(([s, v]) => { const el = root.querySelector(s); if (el) el.scrollTop = v; });
    if (S.scrollThread) { const th = root.querySelector('.thr'); if (th) th.scrollTop = th.scrollHeight; S.scrollThread = false; }
    if (S.focus) { const el = root.querySelector(`[data-key="${S.focus.k}"]`); if (el) { el.focus(); try { el.setSelectionRange(S.focus.s, S.focus.s); } catch (x) { /* not text */ } } S.focus = null; }
  }

  const sysMsg = (t, b) => { t.msgs.push({ f: 's', t: 'Just now', b }); S.scrollThread = true; };
  const fillMacro = (m, t) => m.body.replace(/\{first_name\}/g, first(t)).replace(/\{account\}/g, (tr(t).accts[0] || ['your account'])[0]).replace(/\{agent\}/g, ME);

  // ---------- events ----------
  root.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]'); if (!el || !root.contains(el)) return;
    if (el.tagName === 'INPUT' && el.type !== 'checkbox') return;
    const a = el.dataset.act, k = el.dataset.k, id = el.dataset.id; const t = cur(); const D = S.drawer && S.drawer.f;
    switch (a) {
      case 'queue': S.drawer = null; S.view = 'inbox'; S.q = k; S.mconv = false; { const l = list(); if (l.length && !l.some((x) => x.id === S.sel)) S.sel = l[0].id; } break;
      case 'go': S.drawer = null; S.view = el.dataset.v; S.ctx = false; break;
      case 'open': S.view = 'inbox'; S.sel = +id; S.mconv = true; S.ctx = false; S.compose = { mode: 'reply', text: '' }; S.scrollThread = true; break;
      case 'back': S.mconv = false; break;
      case 'ctx': S.ctx = !S.ctx; break;
      case 'sort': S.sort = k; break;
      case 'cmode': S.compose.mode = k; break;
      case 'upRm': { const L = upFiles(k); const f = L[+id]; if (!f || f.st === 'up') return; L.splice(+id, 1); if (f.url) URL.revokeObjectURL(f.url); if (f.id) fetch('/api/uploads/' + f.id + '/remove', { method: 'POST', credentials: 'same-origin' }).catch(() => {}); break; }
      case 'send': { const txt = S.compose.text.trim(); const fl = S.compose.files || []; if (fl.some((f) => f.st === 'up')) { toast('Wait for the files to finish uploading.'); return; } if (!txt && !fl.length) { toast(k === 'note' ? 'Write a note first.' : 'Write a reply first.'); return; }
        if (k === 'note') { LV(F.api('/tickets/' + t.id + '/note', { body: txt, files: fl.map((f) => f.id) }), 'Note added'); return; }
        LV(F.api('/tickets/' + t.id + '/reply', { body: txt, solve: k === 'solve', files: fl.map((f) => f.id) }), k === 'solve' ? `Sent to ${tr(t).name} and solved` : `Sent to ${tr(t).name}. Waiting on their reply.`); return; }
      case 'action': {
        const T = tr(t); const acct = (T.accts.find((a) => a[2] === 'Active') || T.accts[0] || [''])[0];
        if (k === 'pw') { LV(F.api('/users/' + T.uid + '/reset-password', {}).then(() => F.api('/tickets/' + t.id + '/note', { body: `${ME} sent a password reset link.` })), 'Password reset link sent'); return; }
        if (k === 'review') { if (t.review) { S.view = 'reviews'; S.review = t.review; break; } LV(F.api('/tickets/' + t.id + '/review', {}), 'Breach review opened'); return; }
        const ords = BO.orders.filter((o) => o.user === T.uid && o.status === 'paid').map((o) => [o.code, (o.lines || []).map((l) => l.label).join(', ') || o.kind, o.total]);
        if (k === 'refund' && !ords.length) { toast('This trader has no paid orders.'); return; }
        if (!acct && k !== 'refund') { toast('No trading account'); return; }
        const f = { refund: { orders: ords, order: (ords[0] || [])[0], amount: (ords[0] || [])[2], reason: 'notrade', close: true } }[k];
        S.drawer = { kind: k, f }; S.ctx = false; break; }
      case 'closeDrw': S.drawer = null; break;
      case 'saveDrw': saveDrawer(); return;
      case 'delMacro': { const i = MACROS.findIndex((m) => m.id === D.id); MACROS.splice(i, 1); S.drawer = null; toast('Saved reply deleted'); return; }
      case 'goReview': S.view = 'reviews'; S.review = id; break;
      case 'pickReview': S.review = id; break;
      case 'decide': { const r = REVIEWS.find((x) => x.id === S.review); LV(F.api('/reviews/' + r.tk + '/propose', { decision: k, note: S.rvnote || '' }), 'Sent for a second reviewer'); S.rvnote = ''; return; }
      case 'confirmReview': { const r = REVIEWS.find((x) => x.id === S.review); LV(F.api('/reviews/' + r.tk + '/confirm', {}), r.decision === 'reinstated' ? 'Account reinstated. The trader was told.' : 'Closure upheld. The trader was told.'); return; }
      case 'rejectReview': { const r = REVIEWS.find((x) => x.id === S.review); LV(F.api('/reviews/' + r.tk + '/back', {}), 'Sent back for another look'); return; }
      case 'openTicket': S.view = 'inbox'; S.q = 'open'; S.sel = +id; S.mconv = true; S.scrollThread = true; if (!TICKETS.find((x) => x.id === +id)) { toast('That ticket is solved and archived.'); S.sel = TICKETS[0].id; } break;
      case 'editMacro': { const m = MACROS.find((x) => x.id === id) || { id: '', name: '[New Saved Reply]', cat: 'rules', body: 'Hi {first_name}, ', uses: 0 }; S.drawer = { kind: 'macro', f: { ...m } }; break; }
      case 'hcRefresh': if (HC.busy || !['admin', 'support'].includes(BO.me.role)) return; HC.busy = true;
        F.api('/help/refresh', {}).then((j) => { HC.st = j; HC.err = ''; toast(j.error ? 'Not refreshed: ' + j.error : `Help Center refreshed: ${j.articles} articles`); }).catch((e) => toast(e.message)).then(() => { HC.busy = false; render(); }); break;
      case 'range': S.range = +k; break;
      case 'invite': S.drawer = { kind: 'invite', f: { email: '', role: 'Agent' } }; break;
      case 'newTicket': S.drawer = { kind: 'new', f: { tr: Object.keys(TRADERS)[0] || '', q: '', found: [], subj: '', cat: 'account', pri: 'normal', body: '' } }; break;
      case 'setT': S.set[k] = !S.set[k]; break;
      case 'setAssign': S.set.assign = k; break;
      default: return;
    }
    render();
  });
  function saveDrawer() {
    const { kind, f } = S.drawer; const t = cur(); const note = (b) => F.api('/tickets/' + t.id + '/note', { body: b });
    if (kind === 'refund') { const o = BO.orders.find((x) => x.code === f.order); if (!o) { toast('Pick an order.'); return; } if (o.total > agent('me').limit) { LVD(note(`Refund of ${money(o.total)} on ${f.order} needs a Lead. Asked by ${ME}.`).then(() => F.put('finance.refunds', F.st('finance.refunds', []).concat([{ order: o.code, reason: f.reason, ticket: t.id, by: ME, at: new Date().toISOString() }]))), 'Sent to Finance for approval'); return; } LVD(F.api('/orders/' + o.code + '/refund', { note: 'Refunded from ticket #' + t.id }).then(() => note(`${ME} refunded ${money(o.total)} on ${o.code}.`)), `Refunded ${money(o.total)}`); return; }
    if (kind === 'macro') { if (f.id) Object.assign(MACROS.find((m) => m.id === f.id), f); else MACROS.push({ ...f, id: 'm' + Date.now().toString(36) }); toast('Saved reply saved'); }
    else if (kind === 'new') { const uid = +String(f.tr || '').slice(1); if (!uid) { toast('Pick a trader.'); return; } if (!f.subj.trim()) { toast('Add a subject.'); return; } if (!f.body.trim()) { toast('Write a first message.'); return; } const nfl = f.files || []; if (nfl.some((x) => x.st === 'up')) { toast('Wait for the files to finish uploading.'); return; } const d0 = S.drawer; F.drawerSave(F.api('/tickets', { user: uid, subject: f.subj, category: CATS[f.cat], priority: f.pri, body: f.body, files: nfl.map((x) => x.id) }), (r2) => { if (S.drawer === d0) S.drawer = null; F.flash(`Ticket #${r2.id} opened`); toast(`Ticket #${r2.id} opened`); setTimeout(() => { location.hash = 'inbox'; location.reload(); }, 700); }); return; }
    else if (kind === 'invite') { S.drawer = null; location.href = '/admin/team#members'; return; }
    S.drawer = null; render();
  }

  // Search every trader on the server for the New Ticket drawer; keeps the cursor where the person is typing
  const trq = (q) => F.api('/ticket-traders?q=' + encodeURIComponent(q.trim())).then((r) => { const f = S.drawer && S.drawer.kind === 'new' && S.drawer.f; if (!f || f.q !== q) return; f.found = r.rows || []; f.busy = false; f.tr = f.found.length ? 't' + f.found[0].id : ''; const ae = document.activeElement; if (ae && root.contains(ae) && ae.dataset.key) S.focus = { k: ae.dataset.key, s: ae.selectionStart }; render(); }).catch((e) => { const f = S.drawer && S.drawer.f; if (f) f.busy = false; toast(e.message); });
  root.addEventListener('input', (ev) => {
    const el = ev.target; if (S.drawer && el.dataset && el.dataset.df && (el.tagName === 'TEXTAREA' || el.type === 'text')) { S.drawer.f[el.dataset.df] = el.value; const c = el.parentNode.querySelector('.cnt'); if (c && el.maxLength > 0) c.textContent = `${el.value.length.toLocaleString('en-US')} / ${el.maxLength.toLocaleString('en-US')}`; return; }
    const lv = el.dataset && el.dataset.live; if (!lv) return;
    if (lv === 'compose') { S.compose.text = el.value; return; }
    if (lv === 'trq' && S.drawer && S.drawer.kind === 'new') { const f = S.drawer.f; const q = el.value; f.q = q; clearTimeout(trq.t); if (q.trim().length < 2) { f.found = []; f.busy = false; f.tr = Object.keys(TRADERS)[0] || ''; S.focus = { k: 'ntq', s: el.selectionStart }; render(); return; }
      if (!f.busy) { f.busy = true; S.focus = { k: 'ntq', s: el.selectionStart }; render(); } trq.t = setTimeout(() => trq(q), 250); return; }
    if (lv === 'search') { S.search = el.value; S.focus = { k: 'srch', s: el.selectionStart }; render(); }
  });
  root.addEventListener('change', (ev) => { if (ev.target.dataset && ev.target.dataset.up) { upAdd(ev.target.files || [], ev.target.dataset.up); ev.target.value = ''; ev.stopImmediatePropagation(); } }, true);
  ['dragenter', 'dragover'].forEach((ty) => root.addEventListener(ty, (ev) => { const z = ev.target.closest && ev.target.closest('[data-drop]'); if (!z || !ev.dataTransfer || ![...(ev.dataTransfer.types || [])].includes('Files')) return; ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; z.classList.add('over'); }));
  root.addEventListener('dragleave', (ev) => { const z = ev.target.closest && ev.target.closest('[data-drop]'); if (z && !z.contains(ev.relatedTarget)) z.classList.remove('over'); });
  root.addEventListener('drop', (ev) => { const z = ev.target.closest && ev.target.closest('[data-drop]'); if (!z) return; ev.preventDefault(); z.classList.remove('over'); upAdd((ev.dataTransfer && ev.dataTransfer.files) || [], z.dataset.drop); });
  root.addEventListener('change', (ev) => {
    const el = ev.target; const t = cur();
    if (el.id === 'mnavsel') { S.drawer = null; S.ctx = false; const v = el.value; if (v.startsWith('q:')) { S.view = 'inbox'; S.q = v.slice(2); S.mconv = false; const l = list(); if (l.length && !l.some((x) => x.id === S.sel)) S.sel = l[0].id; } else S.view = v.slice(2); render(); return; }
    if (S.drawer && el.dataset.df) { S.drawer.f[el.dataset.df] = el.type === 'number' ? +el.value : el.value; if (['amount', 'order'].includes(el.dataset.df)) { if (el.dataset.df === 'order') { const o = S.drawer.f.orders.find((x) => x[0] === el.value); S.drawer.f.amount = o[2]; } render(); } return; }
    if (S.drawer && el.dataset.dfc) { S.drawer.f[el.dataset.dfc] = el.checked; return; }
    const b = el.dataset.bind; if (!b) return;
    if (b === 'macro') { const m = MACROS.find((x) => x.id === el.value); if (m) { S.compose.text = (S.compose.text ? S.compose.text + '\n\n' : '') + fillMacro(m, t); m.uses += 1; S.compose.mode = 'reply'; S.focus = { k: 'cmp', s: S.compose.text.length }; } render(); return; }
    if (b === 'rvnote') { S.rvnote = el.value; return; }
    const p = b.split('.');
    if (p[0] === 't') { const v = el.value || null; const pr = p[1] === 'st' ? F.api('/tickets/' + t.id + '/status', { status: v }) : p[1] === 'pri' ? F.api('/tickets/' + t.id + '/priority', { priority: v }) : p[1] === 'ag' ? F.api('/tickets/' + t.id + '/assign', { to: v ? (v === 'me' ? 'me' : +String(v).slice(1)) : null }) : F.api('/tickets/' + t.id + '/category', { category: CATS[v] }); LV(pr, 'Saved'); return; }
    else if (p[0] === 'ag') { const a = AGENTS[+el.dataset.i]; a[p[1]] = p[1] === 'limit' ? +el.value : el.value; F.put('support.agents', Object.assign({}, SPS, { [a.uid]: { limit: a.limit } })).catch(() => {}); }
    else if (p[0] === 'set') { let o = S.set; for (let i = 1; i < p.length - 1; i++) o = o[p[i]]; const last = p[p.length - 1]; o[last] = /^\d+$/.test(el.value) && p[1] === 'sla' ? +el.value : el.value; }
    render();
  });
  document.addEventListener('keydown', (ev) => { if (!root.isConnected) return; if (ev.key === 'Escape') { if (S.drawer) S.drawer = null; else if (S.ctx) S.ctx = false; else return; render(); } });

  function ROUTE(hv, P) { const ok = ['inbox', 'reviews', 'macros', 'help', 'reports', 'team', 'settings']; if (ok.includes(hv)) S.view = hv; if (P.q) S.q = P.q; if (P.t) S.sel = +P.t; if (P.review) { S.view = 'reviews'; S.review = P.review; } }
  // deep links: Board.dc.html#view?key=value
  const DEEP = () => { try { const raw = decodeURIComponent((location.hash || '').slice(1)); if (!raw) return; const [hv, hq] = raw.split('?'); const P = {}; (hq || '').split('&').forEach((kv) => { const [k, v] = kv.split('='); if (k) P[k] = v || ''; }); ROUTE(hv, P); } catch (e) { /* no deep link */ } };
  DEEP();
  window.addEventListener('hashchange', () => { if (!root.isConnected) return; if ('drawer' in S) S.drawer = null; DEEP(); render(); const mm = root.querySelector('.main'); if (mm) mm.scrollTop = 0; });
  // Live updates: every few seconds the board checks a small signature of all tickets; when it changes it loads the
  // tickets again and redraws in place. The reply being typed, the open ticket, scroll and cursor all stay as they were.
  let SIG = null, busy = false, unseen = 0; const TITLE = document.title;
  const lastTraderAt = (list) => { let m = 0; list.forEach((t) => t.msgs.forEach((x) => { if (!x.staff) m = Math.max(m, +new Date(x.at)); })); return m; };
  let seenAt = lastTraderAt(BO.tickets);
  const chime = () => { try { const A = window.AudioContext || window.webkitAudioContext; if (!A) return; const c = chime.c = chime.c || new A(); const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = 880; g.gain.setValueAtTime(0.0001, c.currentTime); g.gain.exponentialRampToValueAtTime(0.12, c.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.35); o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.4); } catch (e) { /* no sound */ } };
  const refresh = () => F.api('/tickets/live').then((r) => {
    const known = new Set(BO.users.map((u) => u.id)); (r.users || []).forEach((u) => { if (!known.has(u.id)) BO.users.push(u); });
    const before = (cur() || { msgs: [] }).msgs.filter((m) => m.f !== 's').length;
    BO.tickets = r.tickets; Object.keys(TRADERS).forEach((k) => { if (k[0] === 'g') delete TRADERS[k]; });
    TICKETS = buildTickets(); countOpen(); if ((cur() || { msgs: [] }).msgs.length > before) S.scrollThread = true;
    const newest = lastTraderAt(r.tickets); if (newest > seenAt) { seenAt = newest; chime(); if (document.hidden) { unseen++; document.title = `(${unseen}) ${TITLE}`; } }
    const ae = document.activeElement; if (ae && root.contains(ae) && ae.dataset && ae.dataset.key && !S.focus) S.focus = { k: ae.dataset.key, s: ae.selectionStart, e: ae.selectionEnd };
    S.fresh = false; render();
  });
  const poll = () => { if (!root.isConnected || busy) return; busy = true;
    F.api('/tickets/sig').then((r) => { if (SIG === null) { SIG = r.sig; return; } if (r.sig === SIG) return; SIG = r.sig; return refresh(); }).catch(() => {}).finally(() => { busy = false; }); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { unseen = 0; document.title = TITLE; poll(); } });
  poll(); setInterval(poll, 4000);
  root.addEventListener('click', (ev) => { if (ev.target.closest('[data-act=freshGo]')) { location.hash = S.view === 'inbox' ? `inbox?q=${S.q}${S.sel ? '&t=' + S.sel : ''}` : S.view; location.reload(); } });
  render();

}
