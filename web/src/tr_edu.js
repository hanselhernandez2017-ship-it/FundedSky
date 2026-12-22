  // ===== Education (Direction A, "Instrument"): one course with modules, each lesson a full page =====
  // Data: COURSES / LESSONS from server/trader.js. A course with modules has c.modules and, per lesson, k (key), m (module),
  // min, no ("2.3") and dia (diagram numbers). Drafts never reach the dashboard. Progress is c.dk, the keys marked done.
  // Links: #education is the course page, #education?lesson=<key> a lesson (a hash change, so Back works without a reload).
  // Lesson text is light markup drawn by edBody(): every piece of text goes through esc(), so nothing in it is used as HTML.
  const ED_IC = {
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"></path>', x: '<path d="M6 6l12 12M18 6L6 18"></path>', right: '<path d="M9 5l7 7-7 7"></path>', left: '<path d="M15 5l-7 7 7 7"></path>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"></rect><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"></path>', info: '<circle cx="12" cy="12" r="8.5"></circle><path d="M12 11v5.5M12 7.8h.01"></path>',
    alert: '<path d="M12 3.5L21.5 20h-19z"></path><path d="M12 10v4.5M12 17.3h.01"></path>', pause: '<path d="M9.5 7v10M14.5 7v10"></path>',
    shield: '<path d="M12 3l7.5 3v5.5c0 4.5-3.2 8-7.5 9.5-4.3-1.5-7.5-5-7.5-9.5V6z"></path><path d="M8.8 12l2.3 2.3 4.4-4.6"></path>'
  };
  const edI = (n, sw = '1.8', cls = '') => `<svg${cls ? ` class="${cls}"` : ''} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ED_IC[n]}</svg>`;
  const edMob = () => MOBILE || window.innerWidth <= 860;
  const edMoney = (v) => (v < 0 ? '−' : '') + '$' + Math.abs(Math.round(v)).toLocaleString('en-US');
  const edSigned = (v) => (v > 0 ? '+' : '') + edMoney(v);
  const ed2 = (n) => String(n).padStart(2, '0');
  const edMin = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`);
  // The course page shows the first course with modules; any older course made in the Back Office is listed under it
  const edCourse = () => COURSES.find((c) => c.modules && c.modules.length && c.l > 0) || null;
  const edLessons = (c) => (c ? LESSONS[c.id] || [] : []);
  const edFind = (k) => { const c = edCourse(); const L = edLessons(c); const i = L.findIndex((l) => l.k === k); return i < 0 ? null : { c, L, i, l: L[i] }; };
  const edDone = (c, k) => !!(c && (c.dk || []).includes(k));
  const edMods = (c) => { const L = edLessons(c); return c.modules.map((m, i) => { const ls = L.filter((l) => l.m === m.id); const d = ls.filter((l) => edDone(c, l.k)).length; return { ...m, n: i + 1, ls, dn: d, min: ls.reduce((s, l) => s + (l.min || 0), 0), st: ls.length && d >= ls.length ? 'done' : d ? 'cur' : 'todo' }; }).filter((m) => m.ls.length); };
  // Called by route(): ?lesson=<key> opens that lesson; an old or hidden one shows the course page with a note
  function edRoute(k) { const f = k ? edFind(decodeURIComponent(k)) : null; S.lesson = f ? f.l.k : null; S.lessonBad = k && !f ? 1 : 0; }
  const edOpen = (k) => { try { const u = new URL(location.href); const a = u.searchParams.get('lesson'); if (a != null) { u.searchParams.delete('lesson'); history.replaceState(history.state, '', u.pathname + u.search + (u.hash || '#education?lesson=' + encodeURIComponent(a))); } } catch (e) { /* the address stays as it is */ } location.hash = k ? 'education?lesson=' + encodeURIComponent(k) : 'education'; };
  const edHref = (k) => go('education', k ? 'lesson=' + encodeURIComponent(k) : '');

  // ---------- quiz answers: this browser tab only ----------
  const edQ = () => { try { return JSON.parse(sessionStorage.getItem('fs_edu_quiz') || '{}') || {}; } catch (e) { return {}; } };
  const edQSet = (k, qi, oi) => { const a = edQ(); if (oi == null) delete a[k]; else { if (!Object.hasOwn(a, k) || typeof a[k] !== 'object') a[k] = {}; if (a[k][qi] == null) a[k][qi] = oi; } try { sessionStorage.setItem('fs_edu_quiz', JSON.stringify(a)); } catch (e) { /* storage off: answers last until the next redraw */ edQSet.mem = a; } };

  // ---------- small SVG helpers (every colour comes from the theme through classes) ----------
  const edT = (x, y, s, cls = 'f-mu', o = {}) => `<text class="${o.m === false ? '' : 'm '}${cls}" x="${(+x).toFixed(1)}" y="${(+y).toFixed(1)}" font-size="${o.fs || 11}"${o.a ? ` text-anchor="${o.a}"` : ''}${o.w ? ` font-weight="${o.w}"` : ''}>${esc(s)}</text>`;
  const edWrap = (s, n) => { const out = []; let cur = ''; String(s).split(/\s+/).forEach((w) => { if (cur && (cur + ' ' + w).length > n) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w; }); if (cur) out.push(cur); return out; };
  const edTL = (x, y, lines, lh, cls, o = {}) => lines.map((t, i) => edT(x, y + i * lh, t, cls, o)).join('');
  const edGrid = (W, H, step = 20) => { let d = ''; for (let x = step; x < W; x += step) d += `M${x} 0V${H}`; for (let y = step; y < H; y += step) d += `M0 ${y}H${W}`; return `<path class="k-grid" d="${d}" stroke-width="1" opacity=".6"></path>`; };
  const edLock = (x, y, r, cls = 'k-no') => { const sc = (r * 1.25) / 24; return `<circle class="f-bg ${cls}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" stroke-width="1.6"></circle><g transform="translate(${(x - 12 * sc).toFixed(1)} ${(y - 12 * sc).toFixed(1)}) scale(${sc.toFixed(3)})" class="${cls}" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${ED_IC.lock}</g>`; };
  const edSvg = (W, H, label, body) => `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${body}</svg>`;
  const edLgd = (items) => `<div class="lgd">${items.map(([c, t, dash]) => `<span class="lgi"><svg width="18" height="14" viewBox="0 0 18 14" aria-hidden="true">${dash === 'box' ? `<rect class="${c}" x="1" y="3" width="16" height="8" rx="2" stroke-width="1.2"></rect>` : `<path class="${c}" d="M1 7h16" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}></path>`}</svg>${esc(t)}</span>`).join('')}</div>`;
  // a round step that gives at most about n ticks between lo and hi, so a tick loop always ends quickly
  const edTick = (lo, hi, n) => { const r = Math.abs(hi - lo) / n; if (!(r > 0) || !isFinite(r)) return Infinity; const e = Math.pow(10, Math.floor(Math.log10(r))); return [1, 2, 5, 10].map((k) => k * e).find((v) => v >= r); };
  const edTmin = (s) => { const m = /^(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(String(s)); return m ? ((+m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0)) * 60 + +m[2] : 0; };

  // ---------- the six lesson diagrams: each returns { cap, svg, lgd, keys, fn } ----------
  const ED_DIA = {
    'drawdown-trail': (p, mob) => {
      const W = mob ? 390 : 754, H = mob ? 290 : 360, L = mob ? 50 : 70, R = mob ? 16 : 150, Tp = 22, B = 34, fs = mob ? 10.5 : 11.5;
      const n = p.days.length; p = { ...p, start: +p.start, maxLoss: +p.maxLoss }; const cl = [p.start].concat(p.days.map((d) => +d.bal)); const fl = [p.start - p.maxLoss].concat(p.days.map((d) => +d.floor)); const lk = Math.max(0, Math.min(n, Math.round(+p.lockDay) || 0));
      const hiC = (d) => Math.max(...cl.slice(0, d + 1));
      const lo = Math.floor((Math.min(...fl) - 400) / 1000) * 1000, hi = Math.ceil((Math.max(...cl) + 400) / 1000) * 1000;
      const x = (d) => L + ((W - L - R) * d) / n, y = (v) => Tp + ((H - Tp - B) * (hi - v)) / (hi - lo);
      const o = [];
      const tk = Math.max(1000, edTick(lo, hi, 8)); for (let v = Math.ceil((lo + 1) / tk) * tk; v < hi; v += tk) { o.push(`<path class="k-grid" d="M${L} ${y(v).toFixed(1)}H${W - R + 8}" stroke-width="1"></path>`); o.push(edT(L - 8, y(v) + 4, mob ? '$' + v / 1000 + 'K' : edMoney(v), 'f-mu', { fs, a: 'end' })); }
      for (let d = 0; d <= n; d++) { o.push(`<path class="k-grid" d="M${x(d).toFixed(1)} ${Tp}V${H - B + 4}" stroke-width="1"></path>`); o.push(edT(x(d), H - 12, d === 0 ? 'Start' : mob ? String(d) : 'Day ' + d, 'f-mu', { fs, a: 'middle' })); }
      o.push(`<path class="k-mu" d="M${L} ${y(p.start).toFixed(1)}H${W - R}" stroke-width="1" stroke-dasharray="3 4" opacity=".8"></path>`);
      if (!mob) o.push(edT(x(0) + 8, y(p.start) + 15, 'Starting Balance ' + edMoney(p.start), 'f-mu', { fs: fs - 1 }));
      // the floor: a step up after each new highest close, then flat once it locks
      let fp = `M${x(0).toFixed(1)} ${y(fl[0]).toFixed(1)}`; for (let d = 1; d <= (lk || n); d++) fp += `H${x(d).toFixed(1)}V${y(fl[d]).toFixed(1)}`;
      if (!lk) fp += `H${x(n).toFixed(1)}`;
      o.push(`<path class="k-no f-none" d="${fp}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"></path>`);
      if (lk) {
        // what the floor would do without the lock (an evaluation keeps trailing)
        let g = `M${x(lk).toFixed(1)} ${y(fl[lk]).toFixed(1)}`; for (let d = lk + 1; d <= n; d++) g += `H${x(d).toFixed(1)}V${y(hiC(d) - p.maxLoss).toFixed(1)}`;
        g += `H${(x(n) + (mob ? 0 : 10)).toFixed(1)}`;
        if (lk < n) o.push(`<path class="k-mu f-none" d="${g}" stroke-width="1.2" stroke-dasharray="2 3"></path>`);
        o.push(`<path class="k-no" d="M${x(lk).toFixed(1)} ${y(fl[lk]).toFixed(1)}H${x(n).toFixed(1)}" stroke-width="3" stroke-linecap="round"></path>`);
      }
      o.push(`<polyline class="k-sky f-none" points="${cl.map((v, d) => `${x(d).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></polyline>`);
      cl.forEach((v, d) => o.push(`<circle class="k-sky f-bg" cx="${x(d).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.4" stroke-width="1.8"></circle>`));
      if (lk) o.push(edLock(x(lk), y(fl[lk]), mob ? 9 : 11));
      if (!mob) {
        const rx = W - R + 14;
        o.push(edT(rx, y(cl[n]) + 4, 'Balance at Close', 'f-skytx', { m: false, fs: 12, w: 500 }));
        o.push(edT(rx, y(fl[n]) + 4, 'Floor ' + edMoney(fl[n]), 'f-no', { m: false, fs: 12, w: 500 }));
        if (lk) o.push(edT(rx, y(fl[n]) + 19, 'Locked', 'f-mu', { m: false, fs: 11 }));
        if (lk && lk < n) o.push(edTL(rx, y(hiC(n) - p.maxLoss) - 10, ['Without the Lock', edMoney(hiC(n) - p.maxLoss)], 13, 'f-mu', { fs: 10.5 }));
        o.push(edTL(x(0) + 8, y(fl[0]) + 18, ['Floor Starts ' + edMoney(fl[0]), edMoney(p.start) + ' − ' + edMoney(p.maxLoss) + ' Max Loss'], 14, 'f-t2', { fs: 10.5 }));
        // the first losing day: the floor holds
        const ld = cl.findIndex((v, d) => d > 0 && v < cl[d - 1]);
        if (ld > 0 && (!lk || ld < lk)) o.push(edTL(x(Math.max(0, ld - 1)) + 8, y(fl[ld]) + 18, [`Day ${ld} Loss: Floor Holds`, 'Never Moves Down'], 14, 'f-t2', { fs: 10.5 }));
        if (lk) { o.push(`<path class="k-mu" d="M${x(lk).toFixed(1)} ${(y(fl[lk]) + 12).toFixed(1)}V${(y(fl[lk]) + 34).toFixed(1)}" stroke-width="1"></path>`); o.push(edTL(x(lk) + 8, y(fl[lk]) + 46, [`Day ${lk} Close ${edMoney(cl[lk])}`, `Floor Reaches ${edMoney(fl[lk])}, Locks`], 14, 'f-t2', { fs: 10.5 })); }
      } else if (lk) o.push(edT(x(lk) - 14, y(fl[lk]) - 14, 'Locks ' + edMoney(fl[lk]), 'f-no', { fs: 10.5, a: 'end' }));
      const lg = [['k-sky', 'Balance at Close'], ['k-no', 'Max Loss Floor'], ['k-mu', 'Starting Balance', '3 4']].concat(lk && lk < n ? [['k-mu', 'Without the Lock', '2 3']] : []);
      return { cap: `Example ${p.label} · Max Loss ${edMoney(p.maxLoss)}`, svg: edSvg(W, H, `Example: an example ${p.label} account. The floor starts at ${edMoney(fl[0])}, rises after each new highest close, never moves down${lk ? ` and locks at ${edMoney(fl[lk])} after day ${lk}` : ''}.`, o.join('')), lgd: edLgd(lg), w: W,
        fn: lk ? `Example figures. The lock shown applies ${String(p.lockNote || '').toLowerCase() || 'where your rules say so'}. Your own limits are on the Rules tab of your account.` : 'Example figures. Your own limits are on the Rules tab of your account.' };
    },
    'daily-loss': (p, mob) => {
      const W = mob ? 390 : 754, H = mob ? 250 : 300, L = mob ? 52 : 70, R = mob ? 16 : 40, Tp = 26, B = 30, fs = mob ? 10.5 : 11.5;
      p = { ...p, limit: Math.abs(+p.limit) }; const pts = [0].concat(p.pts.map(Number)); const hiV = Math.max(0, ...pts) + p.limit * 0.3, loV = -p.limit * 1.3;
      const hitX = L + (W - L - R) * (mob ? 0.56 : 0.6), endX = W - R - (mob ? 10 : 60);
      const x = (i) => L + ((hitX - L) * i) / (pts.length - 1), y = (v) => Tp + ((H - Tp - B) * (hiV - v)) / (hiV - loV);
      const o = [];
      [0, -p.limit / 2, -p.limit].forEach((v) => { o.push(`<path class="k-grid" d="M${L} ${y(v).toFixed(1)}H${W - R}" stroke-width="1"></path>`); o.push(edT(L - 8, y(v) + 4, edSigned(v).replace('+', ''), 'f-mu', { fs, a: 'end' })); });
      o.push(`<path class="k-mu" d="M${L} ${y(0).toFixed(1)}H${W - R}" stroke-width="1" stroke-dasharray="3 4"></path>`);
      o.push(`<path class="k-no" d="M${L} ${y(-p.limit).toFixed(1)}H${W - R}" stroke-width="1.4" stroke-dasharray="5 4"></path>`);
      o.push(edT(L + 4, y(-p.limit) + 16, 'Daily Loss Limit ' + edMoney(-p.limit), 'f-no', { fs, m: false, w: 500 }));
      o.push(`<polyline class="k-sky f-none" points="${pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></polyline>`);
      pts.forEach((v, i) => { if (i === pts.length - 1) return; o.push(`<circle class="k-sky f-bg" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.2" stroke-width="1.8"></circle>`); if (i) o.push(edT(x(i), y(v) + (v >= pts[i - 1] ? -10 : 18), edSigned(v), 'f-t2', { fs: fs - 0.5, a: 'middle' })); });
      // paused for the rest of the day, until the new trading day
      // on a perps account reaching the daily line is a breach: the account closes, it is not paused
      const hy = y(-p.limit).toFixed(1);
      o.push(`<path class="k-mu" d="M${(hitX + 12).toFixed(1)} ${hy}H${endX}" stroke-width="2" stroke-dasharray="1 5" stroke-linecap="round"></path>`);
      if (p.breach) o.push(`<circle class="f-bg k-no" cx="${hitX.toFixed(1)}" cy="${hy}" r="11" stroke-width="1.5"></circle><path class="k-no" d="M${(hitX - 4).toFixed(1)} ${(y(-p.limit) - 4).toFixed(1)}l8 8M${(hitX + 4).toFixed(1)} ${(y(-p.limit) - 4).toFixed(1)}l-8 8" stroke-width="2" stroke-linecap="round"></path>`);
      else o.push(`<circle class="f-bg k-tx" cx="${hitX.toFixed(1)}" cy="${hy}" r="11" stroke-width="1.5"></circle><path class="k-tx" d="M${(hitX - 3.5).toFixed(1)} ${(y(-p.limit) - 4.5).toFixed(1)}v9M${(hitX + 3.5).toFixed(1)} ${(y(-p.limit) - 4.5).toFixed(1)}v9" stroke-width="2" stroke-linecap="round"></path>`);
      if (!mob) o.push(edTL(hitX + 18, y(-p.limit) - 30, [edMoney(-p.limit) + ' Reached', p.breach ? 'Account Breached' : 'Paused for the Day'], 14, 'f-t2', { fs: fs - 0.5 }));
      o.push(`<path class="k-sky" d="M${endX} ${Tp - 8}V${H - B + 4}" stroke-width="1.4"></path>`);
      o.push(edT(endX, H - 10, p.reset, 'f-skytx', { fs, a: 'end' }));
      if (!mob) o.push(edTL(endX - 8, Tp + 6, p.breach ? ['Next Day Would', 'Start Here'] : ['New Trading Day', 'Limit Resets'], 14, 'f-t2', { fs: 10.5, a: 'end' }));
      o.push(edT(L, H - 10, p.start || 'Day Starts', 'f-mu', { fs }));
      return { cap: `Example ${p.label} · Daily Loss Limit ${edMoney(p.limit)}`, svg: edSvg(W, H, `Example: profit and loss through one trading day on an example ${p.label} account. It reaches ${edMoney(-p.limit)}, ${p.breach ? 'the account is breached' : 'the account pauses for the rest of the day, and the limit resets at ' + p.reset}.`, o.join('')), w: W,
        lgd: edLgd([['k-sky', p.breach ? 'Loss Since Day Start' : 'Profit and Loss Today'], ['k-no', 'Daily Loss Limit', '5 4'], ['k-mu', p.breach ? 'Closed' : 'Paused', '1 5']]), keys: mob ? [[edMoney(-p.limit) + ' reached', p.breach ? 'The account is breached and closes' : 'The account is paused for the rest of the day'], [p.reset, p.breach ? 'The next UTC day starts a new day start equity' : 'New trading day, the limit resets']] : null, fn: 'Example figures. Your own limits are on the Rules tab of your account.' };
    },
    consistency: (p, mob) => {
      const W = mob ? 390 : 754, H = mob ? 240 : 280, L = mob ? 50 : 70, R = mob ? 16 : 190, Tp = 24, B = 30, fs = mob ? 10.5 : 11.5;
      p = { ...p, days: p.days.map(Number), total: +p.total, limitPct: +p.limitPct, need: +p.need, target: +p.target }; const best = Math.max(...p.days); const lim = (p.total * p.limitPct) / 100; const top = Math.ceil((Math.max(best, lim) * 1.15) / 500) * 500;
      const y = (v) => Tp + ((H - Tp - B) * (top - v)) / top; const slot = (W - L - R) / p.days.length; const bw = Math.min(44, slot * 0.5);
      const o = [];
      const tk = Math.max(500, edTick(0, top, 5)); for (let v = 0; v <= top; v += tk) { o.push(`<path class="k-grid" d="M${L} ${y(v).toFixed(1)}H${W - R}" stroke-width="1"></path>`); o.push(edT(L - 8, y(v) + 4, edMoney(v), 'f-mu', { fs, a: 'end' })); }
      p.days.forEach((v, i) => { const cx = L + slot * (i + 0.5); const big = v > lim;
        o.push(`<rect class="${big ? 'f-not k-no' : 'f-skyt2 k-sky'}" x="${(cx - bw / 2).toFixed(1)}" y="${y(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(y(0) - y(v)).toFixed(1)}" rx="2" stroke-width="1.4"></rect>`);
        o.push(edT(cx, y(v) - 7, edMoney(v), big ? 'f-no' : 'f-t2', { fs: fs - 0.5, a: 'middle' })); o.push(edT(cx, H - 10, mob ? 'D' + (i + 1) : 'Day ' + (i + 1), 'f-mu', { fs, a: 'middle' })); });
      o.push(`<path class="k-tx" d="M${L} ${y(lim).toFixed(1)}H${W - R + (mob ? 0 : 10)}" stroke-width="1.2" stroke-dasharray="5 4"></path>`);
      if (!mob) { o.push(edTL(W - R + 16, y(lim) + 16, [`${p.limitPct}% of Total`, edMoney(lim)], 15, 'f-t2', { fs: 11.5 })); o.push(edTL(W - R + 16, y(best) - 10, ['Best Day ' + edMoney(best), `${Math.round((best * 100) / p.total)}% of ${edMoney(p.total)}`], 15, 'f-no', { fs: 11.5 })); }
      else o.push(edT(W - R, y(lim) - 6, `${p.limitPct}% Line ${edMoney(lim)}`, 'f-t2', { fs: 10, a: 'end' }));
      return { cap: p.cap || `Example ${p.label} · Target ${edMoney(p.target)}`, svg: edSvg(W, H, `Example: daily profits on an example ${p.label} evaluation. The best day is ${edMoney(best)}, ${Math.round((best * 100) / p.total)}% of the ${edMoney(p.total)} total, above the ${p.limitPct}% limit.`, o.join('')), w: W,
        lgd: edLgd([['f-skyt2 k-sky', 'Daily Profit', 'box'], ['f-not k-no', 'Over the Limit', 'box'], ['k-tx', `${p.limitPct}% of Total${p.plan ? ', ' + p.plan : ''}`, '5 4']]),
        stats: [['Total Profit', edMoney(p.total)], ['Best Day', `${edMoney(best)} · ${Math.round((best * 100) / p.total)}%`], ['Limit', p.limitPct + '%'], ['Total Needed', edMoney(p.need)]],
        fn: `Example figures. For ${edMoney(best)} to be ${p.limitPct}% of the total, the total needs to reach ${edMoney(p.need)}.` };
    },
    'trading-day': (p, mob) => {
      if (p.utc) {
        // perps: a UTC day is 24 hours, every day of the week, with no break
        const W = mob ? 390 : 754, H = mob ? 120 : 150, L = mob ? 18 : 24, R = mob ? 18 : 24, Y = mob ? 46 : 56, bh = 22, fs = mob ? 10.5 : 11.5; const xe = W - R; const o = [];
        o.push(`<rect class="f-skyt2 k-sky" x="${L}" y="${Y}" width="${xe - L}" height="${bh}" rx="3" stroke-width="1.2"></rect>`);
        const step = mob ? 6 : 3; for (let h = 0; h <= 24; h += step) { const xx = L + ((W - L - R) * h) / 24; o.push(`<path class="k-mu" d="M${xx.toFixed(1)} ${Y + bh}v6" stroke-width="1"></path>`); o.push(edT(xx, Y + bh + 20, ed2(h % 24) + ':00', 'f-mu', { fs, a: h === 0 ? 'start' : h === 24 ? 'end' : 'middle' })); }
        o.push(`<path class="k-sky" d="M${L} ${Y - 18}V${Y + bh + 4}" stroke-width="2"></path><path class="k-sky" d="M${xe} ${Y - 18}V${Y + bh + 4}" stroke-width="2"></path>`);
        o.push(edT(L + 6, Y - 10, mob ? 'Day starts' : 'Day Start Equity Recorded', 'f-skytx', { fs, m: false, w: 500 }));
        o.push(edT(xe - 6, Y - 10, mob ? 'Next day' : 'Next Day Starts', 'f-skytx', { fs, a: 'end', m: false, w: 500 }));
        if (!mob) o.push(edT(xe, Y + bh + 40, 'Open 24 Hours, 7 Days a Week', 'f-mu', { fs: 10.5, a: 'end', m: false }));
        return { cap: 'One Trading Day, UTC', svg: edSvg(W, H, 'A trading day runs from 00:00 UTC to 00:00 UTC the next day. Markets are open the whole time, every day of the week.', o.join('')), w: W,
          lgd: edLgd([['f-skyt2 k-sky', 'Trading Day (UTC)', 'box']]), keys: [['00:00 UTC', 'A new trading day starts. FundedSky Trade records the day start equity, the higher of your balance and equity, and the daily loss line is set from it'], ['Any time', 'Trade, hold overnight or over the weekend. There is no market break and no flat-by time'], ['00:00 UTC', 'The day ends and the next one starts, on weekends too']], fn: 'All times are UTC. Your own clock is shown at the top of the dashboard.' };
      }
      const W = mob ? 390 : 754, H = mob ? 120 : 150, L = mob ? 18 : 24, R = mob ? 18 : 24, Y = mob ? 46 : 56, bh = 22, fs = mob ? 10.5 : 11.5;
      const o0 = edTmin(p.open); const off = (t) => (((edTmin(t) - o0) % 1440) + 1440) % 1440; const x = (t) => L + ((W - L - R) * off(t)) / 1440; const xe = W - R;
      const o = [];
      o.push(`<rect class="f-skyt2 k-sky" x="${L}" y="${Y}" width="${(x(p.close) - L).toFixed(1)}" height="${bh}" rx="3" stroke-width="1.2"></rect>`);
      o.push(`<rect class="f-p2 k-mu" x="${x(p.close).toFixed(1)}" y="${Y}" width="${(xe - x(p.close)).toFixed(1)}" height="${bh}" rx="2" stroke-width="1" stroke-dasharray="2 2"></rect>`);
      const step = mob ? 360 : 180; for (let m = 0; m <= 1440; m += step) { const t = (o0 + m) % 1440; const h = Math.floor(t / 60); const lab = `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`; const xx = L + ((W - L - R) * m) / 1440;
        o.push(`<path class="k-mu" d="M${xx.toFixed(1)} ${Y + bh}v6" stroke-width="1"></path>`); o.push(edT(xx, Y + bh + 20, lab, 'f-mu', { fs, a: m === 0 ? 'start' : m === 1440 ? 'end' : 'middle' })); }
      o.push(`<path class="k-no" d="M${x(p.flat).toFixed(1)} ${Y - 18}V${Y + bh + 4}" stroke-width="2"></path>`);
      o.push(edT(x(p.flat) - 6, Y - 24, (mob ? 'Flat by ' : 'All Positions Closed by ') + p.flat, 'f-no', { fs, a: 'end', m: false, w: 500 }));
      o.push(edT(L, Y - 10, (mob ? 'Opens ' : 'Trading Day Opens ') + p.open, 'f-skytx', { fs, m: false, w: 500 }));
      if (!mob) o.push(edT(xe, Y + bh + 40, 'Market Break ' + p.close + ' to ' + p.open, 'f-mu', { fs: 10.5, a: 'end', m: false }));
      const keys = [[p.open + ' ET', 'Trading day opens' + (p.reset === p.open ? '; the daily loss limit resets' : '')], [p.flat + ' ET', 'All positions must be closed'], [p.close + ' ET', 'Trading day ends' + (p.floor ? '; the max loss floor is recalculated at the end of the day' : '')], [p.close + ' to ' + p.open + ' ET', 'Daily market break']];
      if (p.reset !== p.open) keys.push([p.reset + ' ET', 'The daily loss limit resets']);
      return { cap: 'One Trading Day, Eastern Time', svg: edSvg(W, H, `A trading day from ${p.open} to ${p.close} Eastern Time. Positions must be closed by ${p.flat}. The market breaks from ${p.close} to ${p.open}.`, o.join('')), w: W,
        lgd: edLgd([['f-skyt2 k-sky', 'Trading Day', 'box'], ['k-no', 'Flat By'], ['f-p2 k-mu', 'Market Break', 'box']]), keys, fn: 'All times are Eastern Time (ET).' };
    },
    'news-window': (p, mob) => {
      const W = mob ? 390 : 754, H = mob ? 170 : 200, L = mob ? 16 : 24, R = mob ? 16 : 24, Y = mob ? 70 : 84, bh = 30, fs = mob ? 10.5 : 11.5;
      p = { ...p, before: Math.max(0, Math.min(30, Math.round(+p.before) || 0)), after: Math.max(0, Math.min(30, Math.round(+p.after) || 0)) }; const r = edTmin(p.release), a0 = r - p.before - 4, a1 = r + p.after + 4; const x = (m) => L + ((W - L - R) * (m - a0)) / (a1 - a0);
      const lab = (m) => `${((Math.floor(m / 60) + 11) % 12) + 1}:${ed2(m % 60)}`;
      const o = [];
      o.push(`<path class="k-mu" d="M${L} ${Y + bh}H${W - R}" stroke-width="1"></path>`);
      for (let m = a0; m <= a1; m++) { o.push(`<path class="k-mu" d="M${x(m).toFixed(1)} ${Y + bh}v${(m - r) % 2 === 0 ? 6 : 3}" stroke-width="1"></path>`); if ((m - r) % (mob ? 4 : 2) === 0) o.push(edT(x(m), Y + bh + 20, lab(m), m === r ? 'f-tx' : 'f-mu', { fs, a: 'middle' })); }
      o.push(`<rect class="f-not k-no" x="${x(r - p.before).toFixed(1)}" y="${Y}" width="${(x(r + p.after) - x(r - p.before)).toFixed(1)}" height="${bh}" rx="3" stroke-width="1.4"></rect>`);
      o.push(`<rect class="f-okt" x="${L}" y="${Y + 8}" width="${(x(r - p.before) - L - 4).toFixed(1)}" height="${bh - 16}" rx="2"></rect><rect class="f-okt" x="${(x(r + p.after) + 4).toFixed(1)}" y="${Y + 8}" width="${(W - R - x(r + p.after) - 4).toFixed(1)}" height="${bh - 16}" rx="2"></rect>`);
      o.push(`<path class="k-tx" d="M${x(r).toFixed(1)} ${Y - 26}V${Y + bh}" stroke-width="1.4" stroke-dasharray="3 3"></path>`);
      o.push(edT(x(r), Y - 32, 'News Release ' + p.release, 'f-tx', { fs, a: 'middle', m: false, w: 500 }));
      o.push(edT(x(r - p.before), Y - 8, '−' + p.before + ' Min', 'f-no', { fs: fs - 0.5, a: 'middle' })); o.push(edT(x(r + p.after), Y - 8, '+' + p.after + ' Min', 'f-no', { fs: fs - 0.5, a: 'middle' }));
      if (!mob) { o.push(edT((L + x(r - p.before)) / 2, Y + bh + 42, 'New Orders Allowed', 'f-ok', { fs: 11, a: 'middle', m: false })); o.push(edT((x(r + p.after) + W - R) / 2, Y + bh + 42, 'New Orders Allowed', 'f-ok', { fs: 11, a: 'middle', m: false })); o.push(edT(x(r), Y + bh + 42, 'Restricted Window', 'f-no', { fs: 11, a: 'middle', m: false, w: 500 })); }
      const keys = [[`${p.from} to ${p.to} ET`, (p.inside || []).join('. ')], [`Before ${p.from}, after ${p.to}`, p.outside || 'New orders allowed']];
      return { cap: p.sample ? `Example Release at ${p.release} ET` : `Release at ${p.release} ET`, svg: edSvg(W, H, `A news release at ${p.release} Eastern Time with a restricted window from ${p.from} to ${p.to}.`, o.join('')), w: W,
        lgd: edLgd([['f-not k-no', 'Restricted Window', 'box'], ['f-okt', 'New Orders Allowed', 'box']]), keys, fn: p.sample ? 'The release time is an example. The news calendar in Resources lists the real events.' : 'Times are Eastern Time (ET).' };
    },
    'eval-path': (p, mob) => {
      const st = p.steps || []; const br = p.branch || { at: -1, steps: [] }; const o = [];
      if (mob) {
        // phone: one box per step, top to bottom, with the side branch indented under its step
        const W = 390, bx = 16, bw = 358; let yy = 14; const lh = 15;
        st.forEach((s, i) => { const tl = edWrap(s.t, 38), dl = s.d ? edWrap(s.d, 46) : []; const h = 16 + tl.length * lh + dl.length * 14 + (dl.length ? 4 : 0);
          o.push(`<rect class="${i === st.length - 1 ? 'f-skyt k-sky' : 'f-p1 k-ln'}" x="${bx}" y="${yy}" width="${bw}" height="${h}" rx="8" stroke-width="1.2"></rect>`);
          o.push(edT(bx + 14, yy + 20, ed2(i + 1), 'f-mu', { fs: 10.5 })); o.push(edTL(bx + 40, yy + 20, tl, lh, 'f-tx', { fs: 12.5, m: false, w: 600 })); if (dl.length) o.push(edTL(bx + 40, yy + 22 + tl.length * lh, dl, 14, 'f-mu', { fs: 11, m: false }));
          yy += h;
          if (i === br.at && br.steps.length) { const bl = edWrap(br.steps.join(' → '), 40); const bh2 = 14 + bl.length * 14; o.push(`<path class="k-no" d="M${bx + 24} ${yy}v${10 + bh2 / 2}h14" stroke-width="1.2" fill="none"></path>`); o.push(`<rect class="f-not k-no" x="${bx + 40}" y="${yy + 10}" width="${bw - 40}" height="${bh2}" rx="8" stroke-width="1" stroke-dasharray="4 3"></rect>`); o.push(edTL(bx + 54, yy + 27, bl, 14, 'f-no', { fs: 11, m: false })); yy += bh2 + 10; }
          if (i < st.length - 1) { o.push(`<path class="k-sky" d="M${bx + 24} ${yy}v14M${bx + 20} ${yy + 10}l4 4 4-4" stroke-width="1.4" fill="none"></path>`); yy += 14; } });
        return { cap: p.label, svg: edSvg(W, yy + 14, 'The path: ' + st.map((s) => s.t).join(', then '), o.join('')), w: W, fn: 'An example path. Your plan, size and rules are shown at checkout and on the Rules tab of your account.' };
      }
      const W = 754, n = st.length, gap = 16, bx0 = 16, bw = (W - 32 - gap * (n - 1)) / n, cpl = Math.max(10, Math.floor((bw - 20) / 6.9)), T0 = 16;
      // each step is one box: number, title, then its details in smaller text
      const tls = st.map((s) => edWrap(s.t, cpl)); const dls = st.map((s) => (s.d ? edWrap(s.d, cpl + 3) : []));
      const bh = 40 + Math.max(...tls.map((t, i) => t.length * 15 + (dls[i].length ? 8 + dls[i].length * 13 : 0)));
      st.forEach((s, i) => { const xx = bx0 + i * (bw + gap); const last = i === n - 1;
        o.push(`<rect class="${last ? 'f-skyt k-sky' : 'f-p1 k-ln'}" x="${xx.toFixed(1)}" y="${T0}" width="${bw.toFixed(1)}" height="${bh}" rx="8" stroke-width="1.2"></rect>`);
        o.push(edT(xx + 10, T0 + 18, ed2(i + 1), last ? 'f-skytx' : 'f-mu', { fs: 10 })); o.push(edTL(xx + 10, T0 + 38, tls[i], 15, 'f-tx', { fs: 12, m: false, w: 600 }));
        if (dls[i].length) o.push(edTL(xx + 10, T0 + 38 + tls[i].length * 15 + 6, dls[i], 13, 'f-mu', { fs: 10.5, m: false }));
        if (!last) o.push(`<path class="k-sky" d="M${(xx + bw + 3).toFixed(1)} ${T0 + 28}h${gap - 6}M${(xx + bw + gap - 7).toFixed(1)} ${T0 + 24}l4 4-4 4" stroke-width="1.4" fill="none"></path>`); });
      let H = T0 + bh + 8;
      if (br.at >= 0 && br.steps.length) {
        const ax = bx0 + br.at * (bw + gap) + bw / 2; const m = br.steps.length; const bx1 = ax + 18; const bgap = 22; const bbw = Math.min(170, (W - 16 - 18 - bx1 - bgap * (m - 1)) / m); const by2 = T0 + bh + 26;
        o.push(`<path class="k-no" d="M${ax.toFixed(1)} ${T0 + bh}V${by2 + 18}H${bx1.toFixed(1)}" stroke-width="1.2" fill="none" stroke-dasharray="4 3"></path>`);
        br.steps.forEach((s, i) => { const xx = bx1 + i * (bbw + bgap); const tl = edWrap(s, Math.floor((bbw - 20) / 6.4));
          o.push(`<rect class="f-not k-no" x="${xx.toFixed(1)}" y="${by2}" width="${bbw.toFixed(1)}" height="36" rx="8" stroke-width="1" stroke-dasharray="4 3"></rect>`); o.push(edTL(xx + 10, by2 + (tl.length > 1 ? 15 : 22), tl.slice(0, 2), 13, 'f-no', { fs: 11.5, m: false, w: 500 }));
          if (i < m - 1) o.push(`<path class="k-no" d="M${(xx + bbw + 4).toFixed(1)} ${by2 + 18}h${bgap - 8}" stroke-width="1.2"></path>`); });
        const lx = bx1 + (m - 1) * (bbw + bgap) + bbw;
        // a reset goes back to the step the branch left from
        if (/reset|back/i.test(br.steps[m - 1])) o.push(`<path class="k-mu f-none" d="M${lx.toFixed(1)} ${by2 + 18}h10V${by2 + 50}H${(ax - 24).toFixed(1)}V${T0 + bh + 6}" stroke-width="1.2" stroke-dasharray="2 3"></path><path class="k-mu" d="M${(ax - 28).toFixed(1)} ${T0 + bh + 10}l4-4 4 4" stroke-width="1.2" fill="none"></path>`);
        H = by2 + 62;
      }
      return { cap: p.label, svg: edSvg(W, H, 'The path: ' + st.map((s) => s.t).join(', then ') + (br.steps.length ? '. If ' + br.steps.join(', ') : ''), o.join('')), w: W,
        lgd: edLgd([['f-p1 k-ln', 'Step', 'box'], ['f-not k-no', 'If a Loss Limit Is Reached', 'box']]), fn: 'An example path. Your plan, size and rules are shown at checkout and on the Rules tab of your account.' };
    }
  };
  function edFig(name, p) {
    let f; try { f = Object.hasOwn(ED_DIA, name) && p && typeof p === 'object' ? ED_DIA[name](p, edMob()) : null; } catch (e) { f = null; }
    if (!f) return '';
    const mob = edMob();
    return `<figure class="fig"><div class="fh"><span class="tag">Example</span><span>${esc(f.cap || '')}</span>${!mob && f.lgd ? '<span class="sp"></span>' + f.lgd : ''}</div>${mob && f.lgd ? `<div class="fl2">${f.lgd}</div>` : ''}
      <div class="plot">${f.svg}</div>${f.stats ? `<div class="fst">${f.stats.map(([k, v]) => `<div><span>${esc(k)}</span><b class="mono">${esc(v)}</b></div>`).join('')}</div>` : ''}${f.keys ? `<dl class="fk">${f.keys.map(([k, v]) => `<div><dt class="mono">${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}<figcaption class="fn">${esc(f.fn || 'Example figures.')}</figcaption></figure>`;
  }

  // ---------- module covers: a small real chart of each module's rule (360 x 200; labels hidden at row size) ----------
  function edCover(key, small) {
    const W = 360, H = 200; const o = [edGrid(W, H)]; const t = (x, y, s, cls = 'f-mu', a = 'start') => (small ? '' : edT(x, y, s, cls, { fs: 10.5, a }));
    if (key === 'path') {
      const pts = [[24, 160], [60, 148], [92, 152], [128, 128], [164, 134], [200, 106], [236, 110], [272, 82], [304, 62]];
      o.push('<path class="k-ok" d="M20 58H340" stroke-width="1.4" stroke-dasharray="5 4"></path>', t(292, 50, 'Target +$5,000', 'f-ok', 'end'));
      o.push(`<polyline class="k-sky f-none" points="${pts.map((q) => q.join(',')).join(' ')}" stroke-width="2" stroke-linejoin="round"></polyline><path class="k-sky" d="M304 62V30" stroke-width="1.6"></path><path class="f-sky" d="M304 30h18l-5 6 5 6h-18z"></path>`);
      pts.slice(1).forEach(([x]) => o.push(`<path class="k-mu" d="M${x} 176v6" stroke-width="1.2"></path>`)); o.push(t(24, 194, 'Trading Days'), t(24, 26, 'Start $50,000'));
    } else if (key === 'trail') {
      const cl = [50000, 50600, 51000, 49800, 51800, 52100, 52800]; const fl = cl.map(() => 47000);
      const x = (d) => 30 + d * 50, y = (v) => 30 + ((53300 - v) * 140) / 6300;
      o.push(`<path class="k-mu" d="M24 ${y(50000).toFixed(1)}H336" stroke-width="1" stroke-dasharray="3 4"></path>`);
      o.push(`<path class="k-no" d="M${x(0)} ${y(47000).toFixed(1)}H${x(6) + 20}" stroke-width="2.4" stroke-linecap="round"></path>`);
      o.push(`<polyline class="k-sky f-none" points="${cl.map((v, d) => `${x(d)},${y(v).toFixed(1)}`).join(' ')}" stroke-width="2" stroke-linejoin="round"></polyline>`); cl.forEach((v, d) => o.push(`<circle class="k-sky f-bg" cx="${x(d)}" cy="${y(v).toFixed(1)}" r="2.6" stroke-width="1.5"></circle>`));
      o.push(t(28, 186, 'Floor −$3,000, Never Moves', 'f-no'), t(340, y(47000) - 8, 'Floor $47,000', 'f-no', 'end'), t(28, 18, 'Equity', 'f-skytx'));
    } else if (key === 'daily') {
      const pts = [[24, 60], [52, 70], [80, 58], [108, 92], [136, 86], [164, 120], [190, 112], [214, 146]];
      o.push('<path class="k-no" d="M20 146H340" stroke-width="1.4" stroke-dasharray="5 4"></path>', t(338, 164, 'Daily Loss Line', 'f-no', 'end'));
      o.push(`<polyline class="k-sky f-none" points="${pts.map((q) => q.join(',')).join(' ')}" stroke-width="2" stroke-linejoin="round"></polyline><path class="k-mu" d="M214 146H300" stroke-width="2" stroke-dasharray="1 5" stroke-linecap="round"></path>`);
      o.push('<circle class="f-bg k-no" cx="214" cy="146" r="11" stroke-width="1.5"></circle><path class="k-no" d="M210 142l8 8M218 142l-8 8" stroke-width="2" stroke-linecap="round"></path>', t(232, 116, 'Line Touched:', 'f-mu'), t(232, 128, 'Account Breached', 'f-t2'), t(24, 26, 'One UTC Day'));
    } else if (key === 'consistency') {
      const hs = [22, 34, 16, 142, 28, 36, 20, 30]; const base = 176; const thr = hs.reduce((s, v) => s + v, 0) * 0.4;
      hs.forEach((h, k) => o.push(`<rect class="${h > thr ? 'f-not k-no' : 'f-skyt2 k-sky'}" x="${40 + k * 36}" y="${base - h}" width="22" height="${h}" rx="2" stroke-width="1.4"></rect>`));
      o.push(`<path class="k-mu" d="M30 ${base}H330" stroke-width="1"></path><path class="k-tx" d="M30 ${(base - thr).toFixed(0)}H330" stroke-width="1.2" stroke-dasharray="5 4"></path>`, t(330, base - thr - 8, 'Best Day Limit', 'f-t2', 'end'), t(132, 24, 'One Huge Day', 'f-no'), t(30, 194, 'Daily Profit, Sample'));
    } else if (key === 'rules') {
      [['BTC, ETH', 10], ['Top 10', 5], ['Other Crypto', 3], ['Stocks', 4], ['Metals, Energy', 8]].forEach(([n, v], k) => { const yy = 44 + k * 28; o.push(`<rect class="f-skyt2 k-sky" x="120" y="${yy}" width="${v * 20}" height="16" rx="3" stroke-width="1.2"></rect>`, t(112, yy + 12, n, 'f-t2', 'end'), t(126 + v * 20, yy + 12, v + 'x', 'f-skytx')); });
      o.push(t(24, 26, 'Leverage by Market'), t(24, 190, 'Forex 0x · Example, Check Your Rules Tab', 'f-mu'));
    } else if (key === 'funded') {
      const xs = [60, 180, 300]; const labs = ['Passed', 'Funded', 'Payout'];
      o.push('<path class="k-ln" d="M60 100H300" stroke-width="2"></path><path class="k-sky" d="M60 100H180" stroke-width="2"></path>');
      xs.forEach((x, k) => { o.push(k === 0 ? `<circle class="f-sky" cx="${x}" cy="100" r="12"></circle><path class="k-bg" d="M${x - 5} 100l3.5 3.5 6.5-7" stroke-width="2" fill="none" stroke-linecap="round"></path>` : `<circle class="f-bg ${k === 1 ? 'k-sky' : 'k-mu'}" cx="${x}" cy="100" r="12" stroke-width="1.6"></circle>`); o.push(t(x, 134, labs[k], k < 2 ? 'f-t2' : 'f-mu', 'middle')); });
      o.push(`<g transform="translate(172 92) scale(.66)" class="k-sky" fill="none" stroke-width="2.2" stroke-linecap="round">${ED_IC.shield}</g>`, t(24, 26, 'From Passing to Funded'));
    } else if (key === 'payout') {
      o.push('<rect class="f-sky" x="24" y="70" width="250" height="26" rx="3"></rect><rect class="f-ln" x="278" y="70" width="58" height="26" rx="3"></rect>', t(24, 60, 'Your Share 80%', 'f-skytx'), t(336, 60, '20%', 'f-mu', 'end'));
      ['Request', 'Review', 'Paid'].forEach((s, k) => { const x = 24 + k * 112; o.push(`<rect class="f-none ${k === 0 ? 'k-sky' : 'k-ln'}" x="${x}" y="128" width="96" height="30" rx="6" stroke-width="1.2"></rect>`, t(x + 48, 147, s, 'f-t2', 'middle')); if (k < 2) o.push(`<path class="k-mu" d="M${x + 100} 143h8" stroke-width="1.2"></path>`); });
      o.push(t(24, 26, 'Example Split'));
    } else o.push('<polyline class="k-sky f-none" points="24,150 90,120 150,132 220,84 300,70 336,52" stroke-width="2"></polyline>');
    return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${o.join('')}</svg>`;
  }

  // ---------- lesson text ----------
  // Inline: **bold**, and "Lesson 2.3" links to that lesson when traders can open it
  function edInline(s, c) {
    const L = edLessons(c);
    return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\bLesson (\d+\.\d+)\b/g, (m, no) => { const l = L.find((x) => x.no === no); return l ? `<a href="${edHref(l.k)}" data-act="edOpen" data-id="${esc(l.k)}">${m}</a>` : m; });
  }
  function edQuiz(l, src) {
    const qs = src.trim().split(/\n\s*\n/).map((b) => { const L = b.split('\n'); const q = { q: '', o: [], a: -1, why: '' }; L.forEach((ln) => { let m; if ((m = /^Q:\s*(.*)$/.exec(ln))) q.q = m[1]; else if ((m = /^- \[( |x)\]\s*(.*)$/.exec(ln))) { if (m[1] === 'x') q.a = q.o.length; q.o.push(m[2]); } else if ((m = /^Why:\s*(.*)$/.exec(ln))) q.why = m[1]; }); return q; }).filter((q) => q.q && q.o.length > 1 && q.a >= 0);
    if (!qs.length) return '';
    edQuiz.n = (edQuiz.n || 0) + 1; const base = (edQuiz.n - 1) * 100; const qa = edQ(); const qm = edQSet.mem || {}; const ans = (Object.hasOwn(qa, l.k) && qa[l.k]) || (Object.hasOwn(qm, l.k) && qm[l.k]) || {}; const n = qs.filter((q, i) => ans[base + i] != null).length;
    return `<section class="quiz" id="ed-quiz"><div class="qh"><b>Check Your Understanding</b><span class="mono">${n} of ${qs.length} Answered</span>${n ? `<button class="lnk" data-act="edQuizReset">Try Again</button>` : ''}</div>${qs.map((q, i) => { const qi = base + i; const pick = ans[qi]; const done = pick != null; const right = done && +pick === q.a;
      return `<div class="q"><p class="qt"><span class="mono">Q${i + 1}</span><span>${edInline(q.q, edCourse())}</span></p><div class="os" role="group" aria-label="Answers to question ${i + 1}">${q.o.map((o, k) => { const cls = !done ? '' : k === q.a ? 'ok' : k === +pick ? 'bad' : 'dim'; const mk = done && k === q.a ? edI('check', '2.6') : done && k === +pick ? edI('x', '2.6') : '';
        return `<button class="o ${cls}" data-act="edQuiz" data-id="${qi}" data-k="${k}"${done ? ' aria-disabled="true"' : ''}${done && k === +pick ? ' aria-pressed="true"' : ''}><i>${mk}</i><span>${edInline(o, edCourse())}</span></button>`; }).join('')}</div>
        ${done ? `<p class="why ${right ? '' : 'no'}" role="status">${edI(right ? 'check' : 'x', '2.2')}<span><b>${right ? 'Correct.' : 'Not Quite.'}</b> ${edInline(q.why, edCourse())}</span></p>` : ''}</div>`; }).join('')}</section>`;
  }
  function edTable(rows, c) {
    const cells = rows.map((r) => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((x) => x.trim()));
    const head = cells[0]; const body = cells.slice(2); const isNum = (v) => /^[−+\-$\d,.%\s]+$/.test(v) && /\d/.test(v);
    const numCol = head.map((h, j) => j > 0 && body.length && body.every((r) => !r[j] || isNum(r[j])));
    return `<div class="tw" role="region" aria-label="Table" tabindex="0"><table><thead><tr>${head.map((h, j) => `<th class="${numCol[j] ? 'n' : ''}">${edInline(h, c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${head.map((h, j) => `<td class="${numCol[j] ? 'n mono' : ''}">${edInline(r[j] || '', c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  // The body: blocks separated by blank lines; returns { html, toc }
  function edBody(l, c) {
    const lines = String(l.x || '').replace(/\r/g, '').split('\n'); const out = []; const toc = []; let i = 0; edQuiz.n = 0;
    const para = (buf) => { if (buf.length) out.push(`<p class="body">${edInline(buf.join(' '), c)}</p>`); };
    while (i < lines.length) {
      const ln = lines[i]; let m;
      if (!ln.trim()) { i++; continue; }
      if ((m = /^(#{2,4})\s+(.*)$/.exec(ln))) { const id = 'ed-s-' + toc.length; if (m[1].length === 2) toc.push([id, m[2]]); out.push(m[1].length === 2 ? `<h3 class="st" id="${id}">${edInline(m[2], c)}</h3>` : `<h4 class="st2">${edInline(m[2], c)}</h4>`); i++; continue; }
      if (/^\[\[quiz\]\]\s*$/.test(ln)) { const buf = []; i++; while (i < lines.length && !/^\[\[\/quiz\]\]\s*$/.test(lines[i])) buf.push(lines[i++]); i++; const q = edQuiz(l, buf.join('\n')); if (q) { out.push(q); if (!toc.some((t) => t[0] === 'ed-quiz')) toc.push(['ed-quiz', 'Quiz']); } continue; }
      if ((m = /^\[\[diagram:([a-z-]+)\]\]\s*$/.exec(ln.trim()))) { out.push(edFig(m[1], l.dia && Object.hasOwn(l.dia, m[1]) ? l.dia[m[1]] : null)); i++; continue; }
      if (/^\[\[/.test(ln.trim())) { i++; continue; }
      if (/^>/.test(ln)) { const buf = []; while (i < lines.length && /^>/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, '')); let s = buf.join(' ').trim(); const km = /^\[!(KEY|MISTAKE|NOTE)\]\s*/i.exec(s); const kind = km ? km[1].toUpperCase() : 'NOTE'; if (km) s = s.slice(km[0].length);
        out.push(`<div class="call ${kind === 'KEY' ? 'k' : kind === 'MISTAKE' ? 'm' : ''}">${edI(kind === 'MISTAKE' ? 'alert' : 'info')}<b>${kind === 'KEY' ? 'Key Point' : kind === 'MISTAKE' ? 'Common Mistake' : 'Note'}</b><p>${edInline(s, c)}</p></div>`); continue; }
      if (/^\s*\|/.test(ln)) { const buf = []; while (i < lines.length && /^\s*\|/.test(lines[i])) buf.push(lines[i++]); out.push(buf.length > 2 ? edTable(buf, c) : `<p class="body">${edInline(buf.join(' '), c)}</p>`); continue; }
      if (/^\s*(-|\d+\.)\s+/.test(ln)) { const ord = /^\s*\d+\./.test(ln); const buf = []; while (i < lines.length && /^\s*(-|\d+\.)\s+/.test(lines[i])) buf.push(lines[i++].replace(/^\s*(-|\d+\.)\s+/, '')); out.push(`<${ord ? 'ol' : 'ul'} class="body">${buf.map((x) => `<li>${edInline(x, c)}</li>`).join('')}</${ord ? 'ol' : 'ul'}>`); continue; }
      const buf = []; while (i < lines.length && lines[i].trim() && !/^(#{2,4}\s|>|\s*\||\s*(-|\d+\.)\s|\[\[)/.test(lines[i])) buf.push(lines[i++].trim()); para(buf);
      if (!buf.length) i++;
    }
    return { html: out.join(''), toc };
  }

  // ---------- the course page ----------
  function edHero(c, mods, bad) {
    const L = edLessons(c); const left = L.filter((l) => !edDone(c, l.k)).reduce((x, l) => x + (l.min || 0), 0); const pct = c.l ? Math.round((c.done / c.l) * 100) : 0;
    const next = L.find((l) => !edDone(c, l.k)); const btn = !next ? 'Review Any Lesson' : c.done > 0 ? 'Continue Lesson' : 'Start Course'; const k = (next || L[0]).k;
    const mdone = mods.filter((m) => m.st === 'done').length;
    const viz = `<div class="hviz">${donut([{ v: c.done, c: 'var(--sky)' }, { v: Math.max(0, c.l - c.done), c: 'var(--ln)' }], pct + '%', 'complete', { s: 172, w: 4.5 })}${legend([{ c: 'var(--sky)', l: 'Lessons Done', t: String(c.done) }, { c: 'var(--ln)', l: 'Lessons Left', t: String(Math.max(0, c.l - c.done)) }])}</div>`;
    return `<div class="sec first"><div class="hgrid"><div><div class="eyebrow">Education</div><h2 class="hero">${esc(c.n)}, <em class="s">Rule by Rule.</em></h2>
      <p class="lede">${esc(c.d)} ${c.paid ? 'You earned 100 credits for finishing it.' : 'Finish the course to earn 100 credits, once.'}</p><div class="hbtns"><a class="btn pri" href="${edHref(k)}" data-act="edOpen" data-id="${esc(k)}">${btn}</a></div>${c.note ? `<p class="small">${esc(c.note)}</p>` : ''}</div>${viz}</div>
      <div style="margin-top:28px">${stats([['Modules Done', `${mdone} of ${mods.length}`, 'Course modules'], ['Lessons Done', `${c.done} of ${c.l}`, 'Across the course'], ['Time Left', left ? edMin(left) : '0 min', 'To finish the course'], ['Credits', '100', c.paid ? 'Earned' : 'For finishing']])}</div></div>`;
  }
  function edCont(c, mods, bad) {
    const L = edLessons(c); const next = L.find((l) => !edDone(c, l.k)); const mob = edMob();
    let hd, lab, h, sub, btn, pr, cov, k;
    if (!next) { hd = 'Course Complete'; lab = 'Every Lesson Stays Here'; h = `All ${mods.length} Modules Done`; sub = `You finished ${c.n}. Every lesson stays here to revisit.${c.paid ? ' You earned 100 credits for it.' : ''}`; btn = 'Review Any Lesson'; pr = ['Course Progress', c.l, c.l]; cov = mods[mods.length - 1].cover; k = L[0].k; }
    else { const m = mods.find((x) => x.id === next.m) || mods[0]; const started = c.done > 0; hd = started ? 'Pick Up Where You Left Off' : 'Start Here'; lab = `Module ${ed2(m.n)}`; h = m.t; sub = `Lesson ${next.no}: ${next.t} · ${next.min || 5} min`; btn = started ? 'Continue Lesson' : 'Start Course'; pr = started ? ['Module Progress', m.dn, m.ls.length] : ['Course Progress', 0, c.l]; cov = m.cover; k = next.k; }
    const pct = pr[2] ? (pr[1] / pr[2]) * 100 : 0;
    return `<div class="sec ed">${bad || ''}${sh(hd, lab)}<div class="cont"><span class="cv">${edCover(cov)}</span><div><h3>${esc(h)}</h3><p>${esc(sub)}</p>
      <div class="pr"><span>${pr[0]}</span><span class="mono">${pr[1]} of ${pr[2]}</span></div><div class="bar"><i class="${pct >= 100 ? 'ok' : ''}" style="width:${pct.toFixed(1)}%"></i></div>
      <div class="acts"><a class="btn" href="${edHref(k)}" data-act="edOpen" data-id="${esc(k)}">${btn}</a>${mob ? '' : '<button class="btn ghost" data-act="edAll">See All Lessons</button>'}</div></div></div></div>`;
  }
  function edRows(c, mods) {
    const mob = edMob();
    return `<div class="mods" id="ed-mods">${mods.map((m) => { const nx = m.ls.find((l) => !edDone(c, l.k)) || m.ls[0];
      const st = m.st === 'done' ? `<span class="tag ok">${edI('check', '2.4')}Done</span>` : m.st === 'cur' ? `<span class="mono">${m.dn} of ${m.ls.length}</span><div class="bar"><i style="width:${((m.dn / m.ls.length) * 100).toFixed(0)}%"></i></div>` : '<span>Not Started</span>';
      const meta = `${m.ls.length} Lesson${m.ls.length === 1 ? '' : 's'} · ${m.min} min`;
      return mob ? `<a class="mr ${m.st === 'cur' ? 'cur' : ''}" href="${edHref(nx.k)}" data-act="edOpen" data-id="${esc(nx.k)}"><span class="no mono">${ed2(m.n)}</span><div><b>${esc(m.t)}</b><p class="mono">${meta}</p></div>${edI('right', '1.8', 'ch')}<div class="st">${st}</div></a>`
        : `<a class="mr ${m.st === 'cur' ? 'cur' : ''}" href="${edHref(nx.k)}" data-act="edOpen" data-id="${esc(nx.k)}"><span class="no mono">${ed2(m.n)}</span><span class="cv">${edCover(m.cover, true)}</span><div><b>${esc(m.t)}</b><p>${esc(m.d)}</p></div><span class="meta mono">${meta}</span><div class="st">${st}</div>${edI('right', '1.8', 'ch')}</a>`; }).join('')}</div>`;
  }
  function pEducation() {
    const c = edCourse(); const others = COURSES.filter((x) => x !== c && x.l > 0);
    if (c && S.lesson && edFind(S.lesson)) return pLesson();
    if (!c && !others.length) return `<div class="sec first"><div class="eyebrow">Education</div><h2 class="hero">Learn the Rules <em class="s">Before</em> They Cost You.</h2></div><div class="sec"><div class="empty" style="padding:48px 20px">${ico('education', 'width="22" height="22"')}<b>No Courses Right Now</b><span>New courses will show up here. Until then, every rule for every plan is in Resources.</span><a class="btn sm pri" href="#resources?tab=rules" style="margin-top:8px">See the Rules</a></div></div>`;
    const more = others.length ? `<div class="sec ed">${sh(c ? 'More Courses' : 'Courses', `${others.length} Course${others.length === 1 ? '' : 's'}`)}<div class="mods">${others.map((x, i) => { const fin = x.done >= x.l; return `<button class="mr" data-act="course" data-id="${esc(x.id)}"><span class="no mono">${ed2(i + 1)}</span>${edMob() ? '' : `<span class="cv">${edCover('', true)}</span>`}<div><b>${esc(x.n)}</b><p>${esc(x.d)}</p></div>${edMob() ? edI('right', '1.8', 'ch') : `<span class="meta mono">${x.l} Lessons · ${x.min} min</span>`}<div class="st">${fin ? `<span class="tag ok">${edI('check', '2.4')}Done</span>` : x.done ? `<span class="mono">${x.done} of ${x.l}</span><div class="bar"><i style="width:${((x.done / x.l) * 100).toFixed(0)}%"></i></div>` : '<span>Not Started</span>'}</div>${edMob() ? '' : edI('right', '1.8', 'ch')}</button>`; }).join('')}</div></div>` : '';
    if (!c) return `<div class="sec first"><div class="eyebrow">Education</div><h2 class="hero">Learn the Rules <em class="s">Before</em> They Cost You.</h2></div>${more}`;
    const mods = edMods(c);
    const bad = S.lessonBad ? `<div class="note" role="status" style="margin:0 0 20px">${ico('info')}<div>That lesson is not available right now. Pick up the course below.</div></div>` : '';
    return `${edHero(c, mods)}${edCont(c, mods, bad)}
      <div class="sec ed" id="ed-modsec">${sh('Modules', `${c.l} Lessons · ${edMin(c.min)}`)}${edRows(c, mods)}</div>${more}`;
  }

  // ---------- one lesson, as a full page ----------
  function pLesson() {
    const f = edFind(S.lesson); const { c, L, i, l } = f; const mods = edMods(c); const m = mods.find((x) => x.id === l.m) || mods[0]; const mob = edMob();
    const inMod = m.ls.findIndex((x) => x.k === l.k); const prev = L[i - 1], next = L[i + 1]; const done = edDone(c, l.k); const B = edBody(l, c);
    const eyebrow = `<div class="eyebrow">Module ${ed2(m.n)} · Lesson ${esc(l.no)} <span>· ${l.min || 5} min</span>${done ? ` <span class="tag ok">${edI('check', '2.4')}Done</span>` : ''}</div>`;
    const main = `<article class="lmain">${eyebrow}<h2 class="lh">${esc(l.t)}</h2>${B.html || '<p class="body mu">This lesson has no text yet.</p>'}</article>`;
    const rail = `<aside class="rail"><div class="bx"><h5>Module ${ed2(m.n)} · ${esc(m.t)}</h5>${m.ls.map((x) => { const y = edDone(c, x.k), on = x.k === l.k; return `<a class="rl${y ? ' y' : ''}${on ? ' on' : ''}" href="${edHref(x.k)}" data-act="edOpen" data-id="${esc(x.k)}"${on ? ' aria-current="page"' : ''}><i>${y ? edI('check', '2.6') : ''}</i><div>${esc(x.t)}<small>${on ? 'Reading Now · ' : y ? 'Done · ' : ''}${x.min || 5} min</small></div></a>`; }).join('')}</div>
      ${B.toc.length ? `<div class="bx toc"><h5>On This Page</h5>${B.toc.map(([id, t]) => `<button data-act="edToc" data-id="${id}">${edInline(t, c)}</button>`).join('')}</div>` : ''}</aside>`;
    const markBtn = done ? `<span class="btn eddn" aria-disabled="true">${edI('check', '2.4')}Completed</span>` : `<button class="btn" data-act="edMark" data-id="${esc(l.k)}" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Saving…' : 'Mark Complete'}</button>`;
    const nextBtn = next ? `<a class="btn pri" href="${edHref(next.k)}" data-act="edOpen" data-id="${esc(next.k)}">Next Lesson${edI('right', '2')}</a>` : `<a class="btn pri" href="${edHref('')}" data-act="edOpen" data-id="">Back to Course</a>`;
    const pg = `<span class="edpg"><span class="mono">Lesson ${inMod + 1} of ${m.ls.length}</span><span class="bar"><i style="width:${(((inMod + 1) / m.ls.length) * 100).toFixed(0)}%"></i></span></span>`;
    const back = `<a class="lk hc-back" href="${edHref('')}" data-act="edOpen" data-id="">${ico('back', 'width="13" height="13"')} Back to ${esc(c.n)}</a>`;
    if (mob) {
      return `<div class="sec first ed p">${back}${main}<details class="rail-m"><summary>${esc(m.t)}: ${m.dn} of ${m.ls.length} Done</summary>${rail}</details><div class="ftp${prev ? '' : ' np'}" data-fs-overlay="bar">${pg}${prev ? `<a class="btn ghost pv" href="${edHref(prev.k)}" data-act="edOpen" data-id="${esc(prev.k)}" aria-label="Previous Lesson">${edI('left', '2')}<span class="tx">Previous Lesson</span></a>` : ''}${markBtn}${nextBtn}</div></div>`;
    }
    const foot = `<div class="ft">${prev ? `<a class="btn ghost" href="${edHref(prev.k)}" data-act="edOpen" data-id="${esc(prev.k)}">${edI('left', '2')}Previous Lesson</a>` : `<a class="btn ghost" href="${edHref('')}" data-act="edOpen" data-id="">${edI('left', '2')}All Modules</a>`}<span class="sp"></span>${pg}${markBtn}${nextBtn}</div>`;
    return `<div class="sec first ed">${back}<div class="lgrid">${main}${rail}</div>${foot}</div>`;
  }
  // After each draw: mark tables that are wider than their box (.edov) and whether they are scrolled to the end (.edend); .ov is the app's drawer overlay
  function edTw() { root.querySelectorAll('.ed .tw').forEach((t) => { const f = () => t.classList.toggle('edend', t.scrollLeft + t.clientWidth >= t.scrollWidth - 2); t.classList.toggle('edov', t.scrollWidth > t.clientWidth + 1); f(); t.onscroll = f; }); }
  // Click actions for this page (called from the click handler in tr_pages3.js); true when handled
  function edClick(a, el, id, k, ev) {
    switch (a) {
      case 'edOpen': if (ev && (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button > 0)) return true; if (ev) ev.preventDefault(); edOpen(id); return true;
      case 'edAll': { const n = root.querySelector('#ed-mods'); if (n) n.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); return true; }
      case 'edToc': { const n = root.querySelector('#' + id); if (n) n.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); return true; }
      case 'edQuiz': { if (!S.lesson || el.getAttribute('aria-disabled') === 'true') return true; edQSet(S.lesson, id, +k); render(); return true; }
      case 'edQuizReset': if (S.lesson) { edQSet(S.lesson, null, null); render(); } return true;
      case 'edMark': { const f = edFind(id); if (!f || S.busy || edDone(f.c, id)) return true; S.busy = true; render();
        API('/api/courses/' + encodeURIComponent(f.c.id) + '/lesson', { key: id }).then((r) => { S.busy = false; window.__FSrefresh(keep({ toast: r.paid ? 'Course finished. +100 credits' : r.done >= f.c.l ? 'Course finished' : 'Lesson done' })); }).catch((e) => { S.busy = false; toast(e.message); render(); });
        return true; }
      default: return false;
    }
  }
