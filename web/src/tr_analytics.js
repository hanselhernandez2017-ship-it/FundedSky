  // ===== Analytics, one page per account: /accounts/<id>/analytics (server/analytics.js) =====
  // The figures come from GET /api/trader/accounts/:id/analytics. They are kept on window so the dashboard's 60-second rebuild
  // shows the last ones while the new ones load.
  const AN = (window.__FSAN = window.__FSAN || {});
  const AN_RANGES = [['7', '7D', 'Last 7 Days'], ['30', '30D', 'Last 30 Days'], ['all', 'All', 'All Time']];
  const anHref = (id) => APPB + '/accounts/' + encodeURIComponent(id) + '/analytics';
  function anLoad(id) {
    const c = (AN[id] = AN[id] || {}); if (c.busy || (c.at && Date.now() - c.at < 20000)) return c;
    c.busy = true;
    fetch('/api/trader/accounts/' + encodeURIComponent(id) + '/analytics', { credentials: 'same-origin', cache: 'no-store' })
      .then(async (r) => { const j = await r.json().catch(() => null); if (r.ok && j) { c.data = j; c.err = ''; } else c.err = r.status === 404 ? 'gone' : 'fail'; })
      .catch(() => { c.err = 'fail'; })
      .then(() => { c.busy = false; c.at = Date.now(); if (root.isConnected && S.page === 'analytics' && S.anId === id) render(); });
    return c;
  }
  const anNum = (v, d = 2) => (v == null ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const anUsd = (v) => (v == null ? '—' : (v < 0 ? '−' : '') + money2(Math.abs(v)));
  const anSg = (v) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + money2(Math.abs(v)));
  const anCls = (v) => (v > 0 ? 'an-up' : v < 0 ? 'an-dn' : '');
  const anPct = (v, d = 1) => (v == null ? '—' : anNum(v, Number.isInteger(v) ? 0 : d) + '%');
  const anDay = (d) => (d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
  const anHold = (ms) => { if (ms == null) return '—'; if (ms < 60000) return Math.round(ms / 1000) + 's'; const m = Math.round(ms / 60000); if (m < 60) return m + 'm'; if (m < 1440) return Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : ''); const h = Math.round(m / 60); return Math.floor(h / 24) + 'd' + (h % 24 ? ' ' + (h % 24) + 'h' : ''); };
  const anUntil = (iso) => { const m = Math.max(0, Math.ceil((new Date(iso) - Date.now()) / 60000)); return Math.floor(m / 60) + 'h ' + (m % 60) + 'm'; };
  const anTip = (label, text) => `<span class="an-q"><button type="button" aria-label="About ${esc(label)}">?</button><span role="tooltip">${esc(text)}</span></span>`;
  const anCard = (label, value, sub, cls, tip) => `<div class="an-card"><span class="an-l">${label}${tip ? anTip(label, tip) : ''}</span><b class="${cls || ''}">${value}</b><small>${sub || '&nbsp;'}</small></div>`;
  const anPanel = (title, body, right) => `<section class="an-panel"><div class="an-ph"><h3>${title}</h3>${right || ''}</div>${body}</section>`;
  const anNone = (title, text) => `<div class="empty an-empty">${ico('journal', 'width="22" height="22"')}<b>${title}</b><span>${text}</span></div>`;

  // ---------- equity and drawdown ----------
  // round steps for the dollar axis
  const anTicks = (lo, hi) => { const raw = (hi - lo) / 4 || 1; const p = Math.pow(10, Math.floor(Math.log10(raw))); const step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw); const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v); return out; };
  function anSeries(r) {
    const D = r.days; const first = D[0];
    // the first point is where the range started, so one day of trading already draws a line
    const base = { day: '', start: true, eq: first.start, dll: first.dll, max: first.max, dd: 0, btcRaw: r.btc0, net: null };
    const P = [base].concat(D.map((d) => ({ day: d.day, eq: d.end, dll: d.dll, max: d.max, dd: d.dd, btcRaw: d.btc, net: d.net })));
    const ref = P.find((p) => p.btcRaw); const hasBtc = P.filter((p) => p.btcRaw).length > 1;
    P.forEach((p) => { p.btc = hasBtc && p.btcRaw ? ref.eq * (p.btcRaw / ref.btcRaw) : null; });
    return { P, hasBtc };
  }
  function anChart(r, rangeKey) {
    if (!r.days.length) return anNone('No Trading Days in This Range', 'The equity line starts with your first trade.');
    const { P, hasBtc } = anSeries(r); const btc = hasBtc && S.anBtc; const lines = S.anLines !== false;
    const vals = []; P.forEach((p) => { vals.push(p.eq); if (lines) { if (p.max != null) vals.push(p.max); if (p.dll != null) vals.push(p.dll); } if (btc && p.btc != null) vals.push(p.btc); });
    let lo = Math.min(...vals), hi = Math.max(...vals); if (hi - lo < Math.max(4, hi * 0.01)) { const md = (hi + lo) / 2, sp = Math.max(4, hi * 0.01); lo = md - sp / 2; hi = md + sp / 2; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const n = P.length; const X = (i) => (n > 1 ? (i / (n - 1)) * 1000 : 0); const Y = (v) => (1 - (v - lo) / (hi - lo)) * 260;
    const path = (k) => { let d = '', on = false; P.forEach((p, i) => { if (p[k] == null) { on = false; return; } d += (on ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p[k]).toFixed(1); on = true; }); return d; };
    const ticks = anTicks(lo, hi); const span = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
    const yl = (v) => (span < 1000 ? '$' + Math.round(v).toLocaleString('en-US') : '$' + (v / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'K');
    const minDd = Math.min(-1, ...P.map((p) => p.dd)); const DY = (v) => (v / minDd) * 60;
    const ddLine = P.map((p, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + DY(p.dd).toFixed(1)).join('');
    const xs = [...new Set([1, Math.round((n - 1) / 2), n - 1])].filter((i) => i > 0 && i < n);
    const key = (c, l, dash) => `<span><i class="${dash ? 'dash' : ''}" style="--c:${c}"></i>${l}</span>`;
    const hasMax = P.some((p) => p.max != null); const hasDll = P.some((p) => p.dll != null);
    const data = P.map((p) => [p.start ? 'Start of Range' : anDay(p.day), anUsd(p.eq), p.net == null ? '' : anSg(p.net), anPct(Math.abs(p.dd), 2), lines && p.max != null ? anUsd(p.max) : '', lines && p.dll != null ? anUsd(p.dll) : '', btc && p.btc != null ? anUsd(p.btc) : '', +(Y(p.eq) / 260 * 100).toFixed(2)]);
    return `<div class="an-legend">${key('var(--sky)', 'Equity')}${lines && hasMax ? key('var(--no)', 'Max Loss Line') : ''}${lines && hasDll ? key('var(--wa)', 'Daily Loss Line', 1) : ''}${btc ? key('var(--mu)', 'BTC, Same Start', 1) : ''}</div>
      <div class="an-plotw" data-n="${n}" data-pts="${esc(JSON.stringify(data))}">
        <div class="an-plot" role="img" aria-label="Equity from ${anUsd(P[0].eq)} to ${anUsd(P[n - 1].eq)}, ${esc(AN_RANGES.find((x) => x[0] === rangeKey)[2].toLowerCase())}">
          <svg viewBox="0 0 1000 260" preserveAspectRatio="none" aria-hidden="true">${ticks.map((v) => `<line class="gl" x1="0" x2="1000" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/>`).join('')}${lines && hasMax ? `<path d="${path('max')}" class="ln max"/>` : ''}${lines && hasDll ? `<path d="${path('dll')}" class="ln dll"/>` : ''}${btc ? `<path d="${path('btc')}" class="ln btc"/>` : ''}<path d="${path('eq')}" class="ln eq"/></svg>
          ${ticks.map((v) => `<span class="yl" style="top:${(Y(v) / 260 * 100).toFixed(2)}%">${yl(v)}</span>`).join('')}
        </div>
        <div class="an-ddh">Drawdown From Peak <span>${anPct(r.maxDrawdownPct, 2)} at most</span></div>
        <div class="an-dd"><svg viewBox="0 0 1000 60" preserveAspectRatio="none" aria-hidden="true"><path class="fill" d="M0 0${ddLine.replace(/^M/, 'L')}L1000 0Z"/><path class="ln" d="${ddLine}"/></svg></div>
        <div class="an-x">${xs.map((i) => `<span style="left:${(X(i) / 10).toFixed(2)}%">${anDay(P[i].day)}</span>`).join('')}</div>
        <i class="an-cur" hidden></i><i class="an-dot" hidden></i><div class="an-tt" hidden></div>
      </div>`;
  }
  function anHover(ev) {
    const w = ev.target.closest && ev.target.closest('.an-plotw');
    root.querySelectorAll('.an-plotw').forEach((o) => { if (o !== w) o.querySelectorAll('.an-cur,.an-dot,.an-tt').forEach((e) => { e.hidden = true; }); });
    if (!w) return;
    const plot = w.querySelector('.an-plot'); const r = plot.getBoundingClientRect(); const n = +w.dataset.n; if (!r.width || n < 2) return;
    const i = Math.max(0, Math.min(n - 1, Math.round(((ev.clientX - r.left) / r.width) * (n - 1)))); const d = JSON.parse(w.dataset.pts)[i];
    const x = (i / (n - 1)) * r.width; const cur = w.querySelector('.an-cur'), dot = w.querySelector('.an-dot'), tt = w.querySelector('.an-tt');
    cur.hidden = dot.hidden = tt.hidden = false; const left = plot.offsetLeft + x; cur.style.left = left + 'px'; dot.style.left = left + 'px'; dot.style.top = plot.offsetTop + (d[7] / 100) * r.height + 'px';
    tt.innerHTML = `<b>${d[0]}</b>${[['Equity', d[1]], ['Day P&L', d[2]], ['Drawdown', d[3]], ['Max Loss Line', d[4]], ['Daily Loss Line', d[5]], ['BTC', d[6]]].filter((z) => z[1]).map((z) => `<div><span>${esc(z[0])}</span><em>${z[1]}</em></div>`).join('')}`;
    tt.style.left = Math.max(0, Math.min(w.clientWidth - tt.offsetWidth, left + (x > r.width / 2 ? -tt.offsetWidth - 12 : 12))) + 'px';
  }

  // ---------- account status ----------
  function anStatus(d) {
    const s = d.status; const open = s.state === 'active' || s.state === 'paused'; const rows = []; const NL = 'Not live: open positions could not be read';
    const tone = (p) => (p == null ? '' : p >= 80 ? 'no' : p >= 60 ? 'wa' : 'ok');
    if (s.target) rows.push(prog('Profit Target', anPct(s.target.pct), s.target.pct, s.target.pct >= 100 ? 'ok' : '', `${anSg(s.target.gain)} of ${anUsd(s.target.amount)}, closed P&L`));
    if (s.maxLoss) rows.push(prog('Drawdown Used', s.maxLoss.pct == null ? 'Not Live' : anPct(s.maxLoss.pct), s.maxLoss.pct || 0, tone(s.maxLoss.pct), s.maxLoss.used == null ? NL : `${anUsd(s.maxLoss.used)} of ${anUsd(s.maxLoss.amount)}. ${s.maxLoss.trailing ? 'Trailing floor' : 'Floor'} ${anUsd(s.maxLoss.floor)}`));
    if (s.daily && open) rows.push(prog('Daily Loss Used', s.daily.pct == null ? 'Not Live' : anPct(s.daily.pct), s.daily.pct || 0, tone(s.daily.pct), `${s.daily.used == null ? NL : `${anUsd(s.daily.used)} of ${anUsd(s.daily.amount)}`}. Today started at ${anUsd(s.daily.dayStart)}. Resets in <span data-anreset="${esc(s.daily.resetsAt)}">${anUntil(s.daily.resetsAt)}</span>`));
    rows.push(`<div class="prog"><div class="l"><span>Days Remaining</span><b>${open ? 'Unlimited' : 'Ended'}</b></div><small>${s.tradingDays} trading ${s.tradingDays === 1 ? 'day' : 'days'} so far</small></div>`);
    return anPanel('Account Status', `<div class="an-st">${rows.join('')}</div>`, bd({ active: 'Active', paused: 'Paused', breached: 'Breached', passed: 'Passed', closed: 'Closed' }[s.state] || 'Active', s.state === 'breached' ? 'no' : s.state === 'paused' ? 'wa' : s.state === 'closed' ? 'pl' : 'ok'));
  }

  function anOverview(d, r, label, key) {
    const hasBtc = r.days.length && anSeries(r).hasBtc;
    const gauge = `<span class="an-gauge" aria-hidden="true"><i style="width:${r.winRate || 0}%"></i></span>`;
    const need = r.returnDays < 5 ? `Needs 5 days, ${r.returnDays} so far` : label;
    const cards = [
      anCard('24H Net P&L', anSg(d.net24h), 'Closed trades, fees, funding', anCls(d.net24h)),
      anCard('Lifetime P&L', anSg(d.lifetime), 'All time, after fees', anCls(d.lifetime)),
      anCard('Equity', d.equity == null ? 'Not Live' : anUsd(d.equity), d.equity == null ? 'Open SkyX for live numbers' : `Started at ${anUsd(d.start)}`),
      anCard('Win Rate', anPct(r.winRate), r.trades ? `${r.wins} won · ${r.losses} lost${r.even ? ` · ${r.even} even` : ''}${gauge}` : 'No closed trades'),
      anCard('Profit Factor', anNum(r.profitFactor), r.profitFactor == null ? (r.trades ? 'No losing trades' : 'No closed trades') : label, '', 'Money won on winning trades divided by money lost on losing trades. Above 1 means you made more than you lost.'),
      anCard('Sharpe Ratio', anNum(r.sharpe), need, '', 'From daily returns: each day\'s P&L after fees and funding divided by that day\'s starting equity, quiet days included. Average over standard deviation, times the square root of 365. No risk-free rate.')
    ];
    const tog = (k, on, l) => `<button type="button" class="an-tog${on ? ' on' : ''}" aria-pressed="${on}" data-an="${k}">${l}</button>`;
    return `<div class="an-cards six">${cards.join('')}</div>
      <div class="an-main">${anPanel('Equity and Drawdown', anChart(r, key), `<div class="an-togs">${tog('lines', S.anLines !== false, 'Loss Lines')}${hasBtc ? tog('btc', !!S.anBtc, 'vs BTC') : ''}</div>`)}${anStatus(d)}</div>`;
  }

  // ---------- performance ----------
  // signed bars around zero. rows: [{ label, pnl, tip }]
  function anBars(rows, every) {
    const mx = Math.max(0, ...rows.map((x) => x.pnl)), mn = Math.min(0, ...rows.map((x) => x.pnl)); const span = mx - mn || 1; const z = (mx / span) * 100;
    return `<div class="an-bars"><div class="ya"><span style="top:0">${mx ? anSg(mx) : ''}</span><span style="top:${z}%">$0</span>${mn && z < 88 ? `<span style="top:100%">${anSg(mn)}</span>` : ''}</div><div class="bw"><div class="ar${rows.length > 60 ? ' dense' : ''}"><i class="z" style="top:${z}%"></i>${rows.map((x) => `<span class="c" title="${esc(x.tip)}">${x.pnl ? `<i class="${x.pnl > 0 ? 'u' : 'd'}" style="top:${x.pnl > 0 ? z - (x.pnl / span) * 100 : z}%;height:${(Math.abs(x.pnl) / span) * 100}%"></i>` : ''}</span>`).join('')}</div><div class="xa">${rows.map((x, i) => `<span>${i % every === 0 ? `<em>${x.label}</em>` : ''}</span>`).join('')}</div></div></div>`;
  }
  function anPerformance(d, r, label) {
    if (!r.trades && !r.fills) return anNone(d.traded ? 'No Trades in This Range' : 'No Trades Yet', d.traded ? 'Pick a longer range to see your earlier trades.' : 'Your performance shows up here after your first trade on SkyX.');
    const two = (a, b) => `<div class="an-two">${[a, b].map(([l, v, c]) => `<div><span>${l}</span><b class="${c || ''}">${v}</b></div>`).join('')}</div>`;
    const card = (title, body, sub, tip) => `<div class="an-card"><span class="an-l">${title}${tip ? anTip(title, tip) : ''}</span>${body}<small>${sub}</small></div>`;
    const sd = (s, n) => `${n} ${s.share == null ? '—' : anPct(s.share, 0)}${s.winRate == null ? '' : ` (${anPct(s.winRate, 0)} won)`}`;
    const trade = (t) => (t ? `${t.market} ${t.side}, ${anDay(t.day)}` : '');
    const cards = [
      card('Average Win and Loss', two(['Win', anSg(r.avgWin), 'an-up'], ['Loss', anSg(r.avgLoss), 'an-dn']), `${sd(r.long, 'Long')} · ${sd(r.short, 'Short')}`),
      card('Best and Worst Trade', two(['Best', r.best ? anSg(r.best.pnl) : '—', r.best ? anCls(r.best.pnl) : ''], ['Worst', r.worst ? anSg(r.worst.pnl) : '—', r.worst ? anCls(r.worst.pnl) : '']), `Average hold ${anHold(r.avgHoldMs)}${r.best ? ` · best ${esc(trade(r.best))}` : ''}`),
      card('Sortino and Calmar', two(['Sortino', anNum(r.sortino)], ['Calmar', anNum(r.calmar)]), `Expectancy ${anSg(r.expectancy)} per trade`, 'Sortino is like Sharpe but counts only losing days as risk. Calmar is the average daily return times 365, divided by the largest drawdown. Both need 5 days and at least one losing day.'),
      card('Net and Gross P&L', two(['Net', anSg(r.net), anCls(r.net)], ['Gross', anSg(r.gross), anCls(r.gross)]), `Fees ${anUsd(r.fees)} · Funding ${anSg(r.funding)}`)
    ];
    const day = (x) => (x ? `<b class="${anCls(x.pnl)}">${anSg(x.pnl)}</b><small>${anDay(x.day)}</small>` : '<b>—</b><small>&nbsp;</small>');
    const val = (v, c, s) => `<b class="${c || ''}">${v}</b><small>${s || '&nbsp;'}</small>`;
    const facts = [['Best Day', day(r.bestDay)], ['Worst Day', day(r.worstDay)], ['Average Profit Day', val(anSg(r.avgProfitDay), anCls(r.avgProfitDay))], ['Average Loss Day', val(anSg(r.avgLossDay), anCls(r.avgLossDay))],
      ['Winning Days', val(anPct(r.dayWinRate, 0))], ['Closed Trades', val(r.trades.toLocaleString('en-US'), '', `${r.fills.toLocaleString('en-US')} fills`)], ['Total Volume', val(money(r.volume))], ['Active Days', val(r.activeDays)]];
    if (r.slippage) facts.push(['Average Slippage', val(anPct(r.slippage.avgBps / 100, 3), '', `Max ${anPct(r.slippage.maxBps / 100, 3)}`)]);
    const every = (n) => Math.max(1, Math.ceil(n / (window.innerWidth <= 860 ? 4 : 10)));
    const daily = anBars(r.days.map((x) => ({ label: anDay(x.day), pnl: x.net, tip: `${anDay(x.day)}: ${anSg(x.net)}` })), every(r.days.length));
    const dow = anBars(r.dow.map((x) => ({ label: x.label, pnl: x.pnl, tip: `${x.label}: ${anSg(x.pnl)} over ${x.days} trading ${x.days === 1 ? 'day' : 'days'}` })), 1);
    const PER = 8; const all = S.anAll === 'm'; const mk = all ? r.markets : r.markets.slice(0, PER);
    const table = `<table class="t an-t"><thead><tr><th>Market</th><th class="r">Trades</th><th class="r an-hide">Volume</th><th class="r">Net P&L</th></tr></thead><tbody>${mk.map((m) => `<tr><td><b>${esc(m.market)}</b></td><td class="r mono">${m.trades}</td><td class="r mono an-hide">${anUsd(m.volume)}</td><td class="r mono ${anCls(m.pnl)}">${anSg(m.pnl)}</td></tr>`).join('')}</tbody></table>${r.markets.length > PER ? `<button type="button" class="lk an-more" data-an="allm">${all ? 'Show Fewer' : `Show All ${r.markets.length} Markets`}</button>` : ''}`;
    const dmax = Math.max(1, ...r.durations.map((x) => x.win + x.loss));
    const dur = `<div class="an-legend"><span><i style="--c:var(--ok)"></i>Profitable</span><span><i style="--c:var(--no)"></i>Unprofitable</span></div><div class="an-hist">${r.durations.map((x) => `<div title="${esc(x.label)}: ${x.win} profitable, ${x.loss} unprofitable"><b>${x.win + x.loss || ''}</b><span class="col">${x.loss ? `<i class="d" style="height:${(x.loss / dmax) * 100}%"></i>` : ''}${x.win ? `<i class="u" style="height:${(x.win / dmax) * 100}%"></i>` : ''}</span><em>${esc(x.label)}</em></div>`).join('')}</div>`;
    const fm = r.markets.filter((m) => m.fees > 0).sort((a, b) => b.fees - a.fees); const top = fm.slice(0, 5); const rest = fm.slice(5).reduce((s, m) => s + m.fees, 0); if (rest > 0) top.push({ market: 'Other', fees: rest });
    const fees = `<div class="an-mini"><div><span>Total Fees</span><b>${anUsd(r.fees)}</b></div><div><span>Of Gross P&L</span><b>${r.feesOfGross == null ? '—' : anPct(r.feesOfGross)}</b></div><div><span>Per Trade</span><b>${anUsd(r.avgFee)}</b></div></div>${top.length ? top.map((m) => `<div class="an-hb"><span>${esc(m.market)}</span><span class="tr"><i style="width:${(m.fees / top[0].fees) * 100}%"></i></span><b class="mono">${anUsd(Math.round(m.fees * 100) / 100)}</b></div>`).join('') : '<p class="mu">No fees in this range.</p>'}`;
    const st = r.streak; const run = (n) => `${n} ${n === 1 ? 'trade' : 'trades'}`;
    const streak = `<div class="an-mini four"><div><span>Current</span><b class="${st.current > 0 ? 'an-up' : st.current < 0 ? 'an-dn' : ''}">${st.current ? `${Math.abs(st.current)} ${st.current > 0 ? (st.current === 1 ? 'win' : 'wins') : st.current === -1 ? 'loss' : 'losses'}` : '—'}</b></div><div><span>Longest Win</span><b>${run(st.longestWin)}</b></div><div><span>Longest Loss</span><b>${run(st.longestLoss)}</b></div><div><span>Average Streak</span><b>${st.average == null ? '—' : anNum(st.average, 1)}</b></div></div>
      <div class="an-sub">Last ${r.lastDays.length} Trading ${r.lastDays.length === 1 ? 'Day' : 'Days'}</div><div class="an-chips">${r.lastDays.map((x) => `<a class="${x.pnl > 0 ? 'w' : x.pnl < 0 ? 'l' : ''}" href="${go('journal', 'day=' + x.day)}" aria-label="${anDay(x.day)}: ${anSg(x.pnl)}" title="${anDay(x.day)}: ${anSg(x.pnl)}">${x.pnl > 0 ? 'W' : x.pnl < 0 ? 'L' : '0'}</a>`).join('')}</div>`;
    return `<div class="an-cards four">${cards.join('')}</div>
      <div class="an-facts">${facts.map(([k, v]) => `<div><span>${k}</span>${v}</div>`).join('')}</div>
      ${anPanel('Daily P&L', daily, `<span class="an-note">${label}, after fees and funding</span>`)}
      <div class="an-grid">${anPanel('By Market', table)}${anPanel('Fees by Market', fees)}${anPanel('Trade Duration', dur)}${anPanel('P&L by Day of the Week', dow, '<span class="an-note">UTC Days</span>')}</div>
      ${anPanel('Streaks', streak)}`;
  }

  function pAnalytics() {
    const id = S.anId; const c = anLoad(id); const d = c.data;
    const back = `<div class="eyebrow">${ico('back', 'width="13" height="13" style="vertical-align:-2px"')} <a href="#account?acct=${encodeURIComponent((d && d.account.id) || id)}">Account</a> <span>· Analytics</span></div>`;
    const state = (t, x, btn) => `<div class="sec first">${back}<div class="empty an-empty">${ico('journal', 'width="22" height="22"')}<b>${t}</b><span>${x}</span>${btn || ''}</div></div>`;
    if (!d && c.err === 'gone') return state('Account Not Found', `There is no account <span class="mono">${esc(id)}</span> on your login.`, '<a class="btn" href="#accounts">See All Accounts</a>');
    if (!d && c.err) return state('Could Not Load Analytics', 'Check your connection and try again.', '<button type="button" class="btn" data-an="retry">Try Again</button>');
    if (!d) return `<div class="sec first" aria-busy="true">${back}<div class="an-cards six">${'<div class="an-card an-skel"></div>'.repeat(6)}</div><div class="an-panel an-skel tall"></div><span class="an-sr" role="status">Loading analytics</span></div>`;
    if (!d.skyx) return state('No Analytics for This Account', 'Analytics covers accounts traded on SkyX.', '<a class="btn" href="#journal">Open Journal</a>');
    const key = AN_RANGES.some((x) => x[0] === S.anRange) ? S.anRange : 'all'; const r = d.ranges[key]; const label = AN_RANGES.find((x) => x[0] === key)[2];
    const list = ACC.concat(HIST || []); const aid = d.account.id; const tab = tabOf('an', 'overview') === 'performance' ? 'performance' : 'overview';
    const exp = (what, l) => `<a class="btn sm" download href="/api/trader/accounts/${encodeURIComponent(aid)}/analytics.csv?what=${what}&amp;range=${key}">${l}</a>`;
    const opt = (x) => `<option value="${esc(x.id)}"${x.id === aid ? ' selected' : ''}>$${x.size} ${kindWord(x)} · ${esc(String(x.id).split('-').pop())}</option>`;
    return `<div class="sec first an">${back}
      <div class="an-head"><select id="ansel" class="acsel" aria-label="Account">${list.map(opt).join('')}</select><span class="mono fa">${esc(aid)}</span>
        <div class="an-ctl"><div class="seg" role="group" aria-label="Range">${AN_RANGES.map((x) => `<button type="button" class="${key === x[0] ? 'on' : ''}" aria-pressed="${key === x[0]}" aria-label="${x[2]}" data-an="range" data-v="${x[0]}">${x[1]}</button>`).join('')}</div>
        <div class="an-exp"><span>Export Data</span>${exp('trades', 'Trades')}${exp('days', 'Daily')}</div></div></div>
      ${tabs('an', [['overview', 'Overview'], ['performance', 'Performance']])}
      ${tab === 'performance' ? anPerformance(d, r, label) : anOverview(d, r, label, key)}</div>`;
  }
  const anAddr = (k, v) => { try { const q = new URLSearchParams(location.search); q.set(k, v); history.replaceState(history.state, '', location.pathname + '?' + q + location.hash); } catch (e) { /* the address stays */ } };
  root.addEventListener('click', (ev) => { const b = ev.target.closest && ev.target.closest('[data-an]'); if (!b) return; const a = b.dataset.an;
    if (a === 'range') { S.anRange = b.dataset.v; anAddr('range', S.anRange); }
    else if (a === 'btc') S.anBtc = !S.anBtc;
    else if (a === 'lines') S.anLines = S.anLines === false;
    else if (a === 'allm') S.anAll = S.anAll === 'm' ? '' : 'm';
    else if (a === 'retry') delete AN[S.anId];
    render(); });
  root.addEventListener('change', (ev) => { if (ev.target.id === 'ansel') location.href = anHref(ev.target.value) + location.search; });
  root.addEventListener('pointermove', anHover);
  root.addEventListener('pointerdown', anHover);
  // a mouse leaving takes the tooltip away; after a tap it stays until the next tap
  root.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') anHover(ev); });
  // the daily reset countdown, and fresh figures once a minute while the page is open
  const anTimer = setInterval(() => { if (!root.isConnected) { clearInterval(anTimer); return; } if (S.page !== 'analytics' || document.hidden) return; root.querySelectorAll('[data-anreset]').forEach((n) => { n.textContent = anUntil(n.dataset.anreset); }); }, 15000);
