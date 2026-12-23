// ===== live layer shared by every designed board: API calls, names, dates, search index and notifications =====
(function () {
  const BO = window.__BO;
  const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const TZ = 'America/New_York';
  const ETF = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' }); const ETC = new Map();
  // users by id, rebuilt when the list changes (F.user is called for every row on every board)
  let UMAP = null; let UARR = null; const uById = (id) => { if (UARR !== BO.users || UMAP.size !== BO.users.length) { UARR = BO.users; UMAP = new Map((BO.users || []).map((u) => [u.id, u])); } return UMAP.get(id); };
  const F = {
    BO,
    demoOff: () => { try { return localStorage.getItem('fs_bo_demo') === '0'; } catch (e) { return false; } },
    async api(path, body, method) {
      let r; try { r = await fetch('/api/admin' + path, { method: method || (body === undefined ? 'GET' : 'POST'), headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' }); } catch (e) { throw new Error('Could not reach the server. Check your connection and try again; nothing was saved.'); }
      let j = {}; try { j = await r.json(); } catch (e) { /* empty */ }
      if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); throw new Error('Log in again.'); }
      // handSent: the stops a Record Hand-Sent Payout may pass (server/core.js sendCheck), so Finance can offer it
      if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong'), Array.isArray(j.handSent) ? { handSent: j.handSent } : {});
      return j;
    },
    async reload() { const r = await fetch('/api/admin/boot', { credentials: 'same-origin' }); if (r.ok) { const d = await r.json(); Object.keys(d).forEach((k) => { BO[k] = d[k]; }); } },
    // Names as the design shows them: "Jane D." and "Jane Dalton"
    short: (u) => (u && u.first ? `${u.first}${u.last ? ' ' + u.last.charAt(0) + '.' : ''}` : '—'),
    full: (u) => (u && u.first ? `${u.first} ${u.last || ''}`.trim() : '—'),
    // A user by ID. Every row the boards load comes with its owner; if one is ever missing, the name sent on the row itself is used, so a board never prints "undefined"
    user: (id) => uById(+id) || F.stub(+id),
    stub: (id) => { const r = [BO.accounts, BO.orders, BO.payouts, BO.tickets].map((l) => (l || []).find((x) => x.user === id)).find(Boolean); if (!r) return undefined; const nm = String(r.name || '').trim().split(/\s+/); return { id, tid: r.tid || '', first: nm[0] || 'Unknown', last: nm.slice(1).join(' '), email: r.email || '', country: r.country || '', role: 'trader', status: 'active', kyc_status: r.kyc || 'none', settings: {}, agreements: {}, stub: true }; },
    // The user list is capped at the newest sign-ups. For an older trader, build the name from their account, order or payout row (never "undefined").
    userOr: (id) => F.user(id) || (() => { const r = BO.accounts.find((x) => x.user === +id) || BO.orders.find((x) => x.user === +id) || BO.payouts.find((x) => x.user === +id); if (!r) return {}; const nm = String(r.name || '').trim().split(/\s+/); return { id: +id, tid: r.tid, email: r.email, first: nm[0] || '', last: nm.slice(1).join(' '), country: r.country, partial: true }; })(),
    byShort: (n) => BO.users.find((u) => F.short(u) === n || F.full(u) === n),
    // Dates in the design's style, Eastern time
    // Eastern wall-clock time of a moment, with one shared formatter and a cache (boards call this hundreds of thousands of times;
    // a new toLocaleString per call froze the admin home for 12-18 s with production-size data). A copy is returned, so callers may change it.
    et: (d) => { const t = +new Date(d); if (Number.isNaN(t)) return new Date(NaN); let o = ETC.get(t);
      if (o === undefined) { const p = {}; ETF.formatToParts(t).forEach((x) => { p[x.type] = x.value; }); o = new Date(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second).getTime(); if (ETC.size > 200000) ETC.clear(); ETC.set(t, o); }
      return new Date(o); },
    dayLabel: (d) => { if (!d) return '—'; const x = F.et(d); const n = F.et(Date.now()); const days = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - new Date(x.getFullYear(), x.getMonth(), x.getDate())) / 864e5); return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : `${MONS[x.getMonth()]} ${x.getDate()}${x.getFullYear() !== n.getFullYear() ? ', ' + x.getFullYear() : ''}`; },
    time: (d) => (d ? new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }) : ''),
    when: (d) => { if (!d) return '—'; const l = F.dayLabel(d); return l === 'Today' || l === 'Yesterday' ? `${l}, ${F.time(d)}` : l; },
    md: (d) => { if (!d) return '—'; const x = F.et(d); return `${MONS[x.getMonth()]} ${x.getDate()}`; },
    ago: (d) => { if (!d) return '—'; const s = (Date.now() - new Date(d)) / 1000; return s < 60 ? 'Just now' : s < 3600 ? Math.floor(s / 60) + ' min' : s < 86400 ? Math.floor(s / 3600) + (s < 7200 ? ' hour' : ' hours') : s < 172800 ? 'Yesterday' : F.md(d); },
    hoursSince: (d) => (d ? (Date.now() - new Date(d)) / 36e5 : 0),
    within: (d, days) => !!d && Date.now() - new Date(d) < days * 864e5,
    K: (z) => '$' + z / 1000 + 'K',
    plan: (id) => (BO.catalog.plans.find((p) => p.id === id) || { id, short: id, name: id }),
    pname: (a) => `${F.plan(a.plan).short} ${F.K(a.size)}`,
    paid: () => BO.orders.filter((o) => o.status === 'paid'),
    integ: (id) => (BO.integrations || []).find((x) => x.id === id) || { id, enabled: false },
    on: (id) => { const x = F.integ(id); return !!x.enabled; },
    can: (...roles) => BO.me.role === 'admin' || roles.includes(BO.me.role),
    me: () => `${BO.me.first} ${BO.me.last}`
  };
  // Daily series for the last n days (Eastern dates), oldest first
  const ISOC = new Map();
  F.isoET = (d) => { const t = +new Date(d); const hit = ISOC.get(t); if (hit) return hit; const x = F.et(d); if (ISOC.size > 200000) ISOC.clear(); const v = Number.isNaN(t) ? 'NaN-NaN-NaN' : `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; ISOC.set(t, v); return v; };
  // calendar days back from today's Eastern date (steps of 24 hours skipped or doubled a day around the clock change)
  F.daysIso = (n) => { const [y, m, d] = F.isoET(Date.now()).split('-').map(Number); return Array.from({ length: n }, (_, k) => new Date(Date.UTC(y, m - 1, d - (n - 1 - k))).toISOString().slice(0, 10)); };
  // The last 30 New York days including today: the one definition of "last 30 days" for money on Finance and Risk
  F.in30 = (d) => !!d && F.isoET(d) >= F.daysIso(30)[0];
  F.series = (rows, key, fn, n) => { const days = F.daysIso(n || 30); const m = {}; rows.forEach((r) => { if (!r[key]) return; const k = F.isoET(r[key]); m[k] = (m[k] || 0) + (fn ? fn(r) : 1); }); return days.map((d) => Math.round((m[d] || 0) * 100) / 100); };
  F.sum = (a) => a.reduce((s, x) => s + x, 0);
  // Audit rows: say what a user.update did (lock, unlock, ban, KYC, credits, role, edits) from the row's metadata instead of "User update"
  F.auditWhat = (action, meta) => { const A = String(action || '').replace(/^ui\./, ''); const m = meta || {}; const was = m.was || {};
    if (A !== 'user.update') return A.replace(/^store\./, '').replace(/[._]/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
    if (m.status === 'suspended') return 'Locked Account';
    if (m.status === 'banned') return 'Banned User';
    if (m.status === 'active') return was.status === 'banned' ? 'Ban Lifted' : was.status === 'suspended' ? 'Unlocked Account' : 'Unlocked Account or Ban Lifted';
    if (m.kyc_status) return ({ verified: 'KYC Approved', rejected: 'KYC Rejected', submitted: 'KYC Set to Waiting', none: 'KYC Cleared' })[m.kyc_status] || 'KYC Changed';
    if (m.points !== undefined) return 'Credits Changed';
    if (m.role) return 'Role Changed';
    const f = Object.keys(m).filter((k) => k !== 'was' && k !== 'reason'); return f.length ? 'Profile Edited (' + f.map((k) => k.replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase())).join(', ') + ')' : 'Profile Edited'; };
  F.today = (d) => !!d && F.isoET(d) === F.isoET(Date.now());
  F.greet = () => { const h = F.et(Date.now()).getHours(); return h < 12 ? 'Good Morning' : h < 18 ? 'Good Afternoon' : 'Good Evening'; };
  F.longDate = () => new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: TZ });
  // Board settings kept on the server (kv store.*)
  BO.store = BO.store || {};
  F.st = (k, def) => (BO.store[k] === undefined || BO.store[k] === null ? def : BO.store[k]);
  F.put = (k, v) => { BO.store[k] = v; return F.api('/store/' + k, { value: v }, 'PUT'); };
  // Save an object whenever it changes (settings switches and inputs bound by the board kit)
  // ===== Paged lists (server-side search, filters and pages; the boot data holds only part of the big tables) =====
  // F.paged(key, path, params, redraw): the current page of a list; it is fetched when params or the page change, then redraw() runs.
  // F.pager(key): "1–50 of 5,039" with Previous and Next. Buttons carry data-pg, handled here for every board.
  const PG = {};
  F.paged = (key, path, params, redraw) => { const st = PG[key] = PG[key] || { sig: null, rows: null, total: 0, page: 0, per: 50, want: 0 }; st.redraw = redraw;
    const base = JSON.stringify(params); if (st.base !== base) { st.base = base; st.want = 0; }
    const all = Object.assign({}, params, { page: st.want }); const sig = JSON.stringify(all);
    if (st.sig !== sig) { st.sig = sig; st.loading = true; clearTimeout(st.t);
      st.t = setTimeout(() => { const q = new URLSearchParams(Object.entries(all).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString();
        F.api(path + (q ? '?' + q : '')).then((j) => { if (st.sig !== sig) return; Object.assign(st, { rows: j.rows || [], total: j.total || 0, page: j.page || 0, per: j.per || 50, meta: j, loading: false, err: '' }); st.redraw && st.redraw(); })
          .catch((e) => { if (st.sig !== sig) return; st.loading = false; st.err = e.message; st.redraw && st.redraw(); }); }, st.rows ? 250 : 0); }
    return st; };
  F.pager = (key) => { const st = PG[key]; if (!st || !st.rows) return ''; const a = st.total ? st.page * st.per + 1 : 0; const z = Math.min(st.total, (st.page + 1) * st.per); const last = Math.max(0, Math.ceil(st.total / st.per) - 1);
    return `<div class="pgr" style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-top:1px solid var(--ln2);font-size:13px;color:var(--mu)"><span>${st.loading ? 'Loading…' : st.total ? `${a.toLocaleString('en-US')}–${z.toLocaleString('en-US')} of ${st.total.toLocaleString('en-US')}` : 'Nothing matches'}</span><span style="display:flex;gap:8px"><button class="pill sm" data-pg="${key}" data-to="${st.page - 1}" ${st.page > 0 && !st.loading ? '' : 'disabled'}>Previous</button><button class="pill sm" data-pg="${key}" data-to="${st.page + 1}" ${st.page < last && !st.loading ? '' : 'disabled'}>Next</button></span></div>`; };
  F.pageState = (key) => PG[key] || {};
  // A long list that is already loaded, drawn a page at a time (F.pager shows the controls). sig: the filters; a new one goes back to page 1.
  F.lpage = (key, list, redraw, per, sig) => { per = per || 50; const st = PG[key] = PG[key] || { want: 0 }; st.redraw = redraw; if (sig !== undefined && st.lsig !== sig) { st.lsig = sig; st.want = 0; }
    const last = Math.max(0, Math.ceil(list.length / per) - 1); const pg = Math.min(st.want || 0, last); Object.assign(st, { rows: [], total: list.length, page: pg, per, loading: false }); return list.slice(pg * per, (pg + 1) * per); };
  F.pagedEmpty = (st, what) => (st.err ? `<div class="empty">${String(st.err).replace(/</g, '&lt;')}</div>` : !st.rows ? `<div class="empty">Loading ${what}…</div>` : '');
  document.addEventListener('click', (ev) => { const b = ev.target.closest && ev.target.closest('[data-pg]'); if (!b || b.disabled) return; const st = PG[b.dataset.pg]; if (!st) return; ev.preventDefault(); ev.stopPropagation(); st.want = Math.max(0, +b.dataset.to || 0); st.redraw && st.redraw(); }, true);
  // A short notice at the bottom of the screen, for errors that happen away from a form (a setting that did not save)
  F.notice = (msg, act) => { try { let n = document.getElementById('fsnotice'); if (!n) { n = document.createElement('div'); n.id = 'fsnotice'; n.setAttribute('role', 'alert'); n.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:9999;max-width:min(560px,calc(100vw - 32px));padding:12px 16px;border-radius:10px;background:#2A1416;border:1px solid #6B2A2F;color:#F6D6D8;font:500 13.5px/1.45 "Mona Sans",system-ui;box-shadow:0 8px 30px rgba(0,0,0,.4);display:flex;gap:12px;align-items:center'; document.body.appendChild(n); }
    n.innerHTML = ''; const t = document.createElement('span'); t.textContent = msg; n.appendChild(t); if (act) { const bt = document.createElement('button'); bt.textContent = act[0]; bt.style.cssText = 'all:unset;cursor:pointer;font-weight:600;text-decoration:underline;white-space:nowrap'; bt.onclick = act[1]; n.appendChild(bt); }
    clearTimeout(F.notice.t); F.notice.t = setTimeout(() => n.remove(), 9000); } catch (e) { /* no page */ } };
  // Settings that save as they change: a change that is refused (a role that cannot save it) says so instead of looking saved
  F.watch = (get, k) => { let last = JSON.stringify(get()); setInterval(() => { const now = JSON.stringify(get()); if (now !== last) { last = now; F.put(k, JSON.parse(now)).catch((e) => { console.error(e); F.notice(`Not saved: ${e.message} Your change will be undone when the page reloads.`, ['Reload', () => location.reload()]); }); } }, 800); };
  // ---- Payout liability: ONE definition for Home, Analytics (and its nightly history, server/sim.js) and the Risk board.
  //   withdrawable: what live funded traders (not breached or closed) could ask for today: each account's available amount after the split,
  //                 the buffer, minimum winning days and payout caps (the account's "avail"), never below 0
  //   owed:         payouts already asked for and not paid yet (requested or approved)
  //   total = withdrawable + owed, shown as "Payout Liability" ("If everyone asked today").
  // Risk's "Profit at Split" is a different, larger measure on purpose: all profit on live funded accounts × split, before buffer, minimum days and caps.
  F.LIAB_TIP = 'Payout Liability: what live funded traders could withdraw today (after the split, buffer, minimum days and payout caps) plus payouts already requested or approved and not yet paid. Risk\'s Profit at Split is larger: all funded profit × split, before those limits.';
  F.liability = () => { const live = BO.accounts.filter((a) => a.kind === 'funded' && !['breached', 'closed'].includes(a.phase)); const withdrawable = F.sum(live.map((a) => Math.max(0, +a.avail || 0))); const owed = F.sum(BO.payouts.filter((p) => ['requested', 'approved'].includes(p.status)).map((p) => +p.amount || 0)); return { withdrawable, owed, total: withdrawable + owed }; };
  // Email: the provider's own status only changes when someone tests it, so the outbox decides too. When most sends in the last 24 hours
  // failed, Resend shows as Failing everywhere (Health, Settings, Home, top-bar badges), with how many failed.
  F.svcFix = (list) => { const C = BO.counts || {}; const fl = +C.mailFailed24 || 0, ok = +C.mailSent24 || 0; (list || []).forEach((x) => { if (x && x.id === 'resend' && x.enabled && fl > 0 && fl >= ok && x.status !== 'error') { x.status = 'error'; x.lastError = `${fl} of ${fl + ok} emails failed to send in the last 24 hours`; } }); return list; };
  F.svcFix(BO.integrations);
  F.staff = (id) => { const u = F.user(id); return u ? F.full(u) : ''; };
  // Search index for the global search
  F.index = () => ({
    traders: BO.users.filter((u) => u.role === 'trader').slice(0, 600).map((u) => [F.short(u), F.full(u), u.country || '', u.tid]),
    accts: BO.accounts.slice(0, 1500).map((a) => a.id),
    pos: BO.payouts.slice(0, 600).map((p) => p.code),
    ords: (BO.orders || []).slice(0, 1500).filter((o) => o.code).map((o) => [o.code, o.name || '', o.total, o.status || '']),
    tks: BO.tickets.slice(0, 400).map((t) => [String(t.id), t.subject]),
    cbs: (BO.disputes || []).map((d) => { const u = F.user(d.user); return [d.id, F.short(u), d.reason]; }),
    cls: []
  });
  // ---- Tax form: ONE wording for Risk, Finance, Users and Compliance. The server decides whether a form is required before a payout
  // (flows.taxRequired: Track1099 connected and Compliance's Hold Payouts Until a Tax Form Is on File not switched off) and sends it as BO.taxReq.
  //   on:   a W-9 or W-8BEN is on file (through Track1099 or the dashboard form)
  //   need: required and not on file, so payouts are held
  //   off:  not checked, because Track1099 is not connected
  //   opt:  Track1099 is connected but Compliance does not hold payouts for it
  // Returns { k, label, cls } with cls a badge class, and fail true only when a payout is really stopped.
  F.tax = (u) => { const on = !!u && (u.tax_status === 'on_file' || u.tax === 'on_file');
    if (on) return { k: 'on', label: 'Tax Form: On File', short: 'On File', cls: 'live', fail: false };
    if (!BO.taxOn) return { k: 'off', label: 'Not Checked: Track1099 not connected', short: 'Not Checked', cls: 'plain', fail: false };
    if (BO.taxReq === false) return { k: 'opt', label: 'Tax Form: Not Required (Compliance does not hold payouts for it)', short: 'Not Required', cls: 'plain', fail: false };
    return { k: 'need', label: 'Tax Form: Required, Not on File', short: 'Required, Missing', cls: 'err', fail: true }; };
  // Bell notifications worked out from live data
  F.notes = () => {
    const N = []; const add = (id, cat, t, s, at, href, bad) => N.push({ id, cat, t, s, ago: F.ago(at), href, bad: bad ? 1 : 0, at: new Date(at || Date.now()).getTime() });
    BO.payouts.filter((p) => p.status === 'cancelled' && F.within(p.cancelled, 1)).slice(0, 5).forEach((p) => add('pc' + p.code, 'Payments', 'Payout cancelled by trader', `${p.code} · ${p.name} · $${Math.round(p.amount).toLocaleString('en-US')}`, p.cancelled, '/admin/risk#payouts?payout=' + p.code));
    BO.payouts.filter((p) => p.status === 'requested').slice(0, 5).forEach((p) => add('po' + p.code, 'Payments', 'Payout waiting for review', `${p.code} · ${p.name} · $${Math.round(p.amount).toLocaleString('en-US')}`, p.requested, '/admin/risk#payouts?payout=' + p.code));
    BO.users.filter((u) => u.role === 'trader' && u.kyc_status === 'submitted').slice(0, 5).forEach((u) => add('kyc' + u.id, 'Identity', 'Identity check needs a person', F.short(u), u.kyc && u.kyc.at, '/admin/users#kycq'));
    BO.tickets.filter((t) => { if (t.status !== 'open') return false; const sla = ((F.st('support.settings', {}).sla || {})[t.priority || 'normal']) || { urgent: [15, 240], high: [60, 480], normal: [240, 1440], low: [480, 2880] }[t.priority || 'normal'] || [240, 1440]; const replied = (t.msgs || []).some((m) => m.staff && !m.internal); return F.hoursSince(t.updated) * 60 > (replied ? sla[1] : sla[0]); }).slice(0, 5).forEach((t) => add('tk' + t.id, 'Support', 'Ticket past its reply target', `#${t.id} · ${t.subject}`, t.updated, '/admin/support#inbox?q=late&t=' + t.id, 1));
    (BO.disputes || []).filter((d) => d.status === 'open').forEach((d) => add('cb' + d.id, 'Disputes', d.due ? `Chargeback due ${F.md(d.due)}` : 'Chargeback opened', `${d.id} · ${d.order}`, d.opened, '/admin/disputes#open?cb=' + d.id, 1));
    (BO.integrations || []).filter((x) => x.enabled && x.status !== 'live' && x.lastError).forEach((x) => add('int' + x.id, 'System', `${x.name} needs attention`, x.lastError, x.lastCheck, '/admin/settings#int', 1));
    (BO.hooks || []).filter((h) => !h.ok).slice(0, 3).forEach((h, i) => add('wh' + i + h.created_at, 'System', 'Webhook failed', `${h.provider} · ${h.event}`, h.created_at, '/admin/health#hooks', 1));
    // Finance's Monday batch suggestion (server/aml.js suggestBatch), while some of its payouts are still waiting to be sent
    { const sg = F.st('finance.suggested', null); const left = sg && (sg.codes || []).filter((c) => BO.payouts.some((p) => p.code === c && p.status === 'approved')); if (sg && left.length && F.within(sg.at, 7)) add('sb' + sg.day, 'Payments', 'Suggested payout batch ready', `${left.length} approved ${left.length === 1 ? 'payout' : 'payouts'} to send · Finance, Batches`, sg.at, '/admin/finance#batches'); }
    // marketing campaigns held because their promo was not live at send time (server/campaigns.js), until they are scheduled again or cancelled
    (F.st('emails.campheld', []) || []).filter((c) => c && c.id && F.within(c.at, 14)).slice(0, 5).forEach((c) => add('cph' + c.id, 'Emails', 'Campaign held: promo not live', `${c.name}${c.promo ? ' · ' + c.promo : ''}`, c.at, '/admin/emails#campaigns?id=' + c.id, 1));
    // Record Hand-Sent Payout (server/core.js sendCheck): Finance hears of each one, Compliance (Risk, admins) when its hold was bypassed
    { const HSL = { breached: 'breached', closed: 'closed', dispute: 'payment dispute', chargeback: 'lost chargeback', payouts_paused: 'Pause Payouts on', compliance_hold: 'compliance hold', balance: 'under the floor buffer', risk_hold: 'risk alert hold', month_cap: 'over the monthly limit' };
      (BO.audit || []).filter((x) => x.action === 'payout.pay' && x.meta && x.meta.override && F.within(x.at, 7)).slice(0, 5).forEach((x) => { const ks = x.meta.overrides || [x.meta.override]; const sub = `${x.target} · ${ks.map((k) => HSL[k] || k).join(', ')} · ${x.by}`;
        if (F.can('finance')) add('hs' + x.target, 'Payments', 'Payout recorded as hand-sent past a stop', sub, x.at, '/admin/finance#queue', 1);
        if (ks.includes('compliance_hold') && F.can('risk')) add('hc' + x.target, 'Risk', 'Compliance hold bypassed by a hand-sent payout', sub, x.at, '/admin/compliance#aml', 1); }); }
    BO.accounts.filter((a) => a.phase === 'active' && a.dll && a.today < 0 && -a.today / a.dll >= 0.8).slice(0, 5).forEach((a) => add('dll' + a.id, 'Risk', 'Account near daily loss limit', `${a.id} · ${a.name} · ${Math.round(-a.today / a.dll * 100)}% used`, BO.now, '/admin/risk#accounts?acct=' + a.id));
    // only notes that lead to a board this role opens (server/boroles.js), and no identity queue for a role without identity work
    const bs = Array.isArray(BO.boards) ? BO.boards : null; const noId = !F.can('support', 'risk');
    return N.filter((n) => { const m = /^\/admin\/(\w+)/.exec(n.href || ''); return (!bs || !m || bs.includes(m[1])) && !(noId && /#kycq/.test(n.href || '')); }).sort((a, b) => b.at - a.at);
  };
  // CSV files built in the browser: every cell quoted, and text that a spreadsheet would run as a formula (=, +, -, @, tab, return) gets a leading '
  F.csvCell = (v) => { let t = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
  F.csv = (rows) => rows.map((r) => r.map(F.csvCell).join(',')).join('\r\n');
  F.csvDl = (name, rows) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + F.csv(rows)], { type: 'text/csv;charset=utf-8' })); a.download = /\.csv$/i.test(name) ? name : name + '.csv'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); };
  // Referral link clicks for a set of codes (links are stored as typed, so letter case is ignored)
  F.clicksOf = (codes) => { const want = new Set(codes.filter(Boolean).map((c) => String(c).toUpperCase())); let n = 0; Object.entries(BO.clicks || {}).forEach(([k, v]) => { if (want.has(k.toUpperCase())) n += typeof v === 'object' && v ? Object.values(v).reduce((a, x) => a + (+x || 0), 0) : (+v || 0); }); return n; };
  // One definition of affiliate quality and customer value, shared by the Affiliates board and Analytics.
  // Quality starts at 100 and loses 4 for each point of refund rate, 10 for each chargeback, and up to 40 for payouts as a share of revenue.
  F.affQuality = (r) => Math.max(0, Math.min(100, Math.round(100 - (r.refundRate || 0) * 4 - (r.cbs || 0) * 10 - (r.rev > 0 ? Math.min(1, (r.pay || 0) / r.rev) * 40 : 0))));
  // Net value per customer: revenue minus payouts and commission, for each customer who bought
  F.affNet = (r) => (r.buyers ? ((r.rev || 0) - (r.pay || 0) - (r.com || 0)) / r.buyers : 0);
  // ---- Lists at any size. The boards hold the newest rows of each kind plus everything still waiting on a person; counts come from SQL (BO.counts).
  const CNT = BO.counts || {}; const CAPD = CNT.capped || {}; const LOADED = CNT.loaded || {}; const CAPS = CNT.cap || {};
  const KINDS = { users: ['lu', 'users', 20000], accounts: ['la', 'accounts', 50000], orders: ['lo', 'orders', 30000], payouts: ['lp', 'payouts', 20000] };
  F.capped = (kind) => !!CAPD[kind];
  F.total = (kind) => (CNT[kind] == null ? (BO[kind] || []).length : CNT[kind]);
  // A link to a trader, account or payout always carries its id; opening one that is not loaded reloads the board with it (see __BOQ)
  // Puts where staff are on a board into the address (#area, #user?id=..&tab=..) so refresh, Back and a copied link keep it.
  // push: a new step Back returns to; otherwise the current entry is updated (a tab inside the same place)
  F.mark = (hash, push) => { try { const want = '#' + hash; if (decodeURIComponent(location.hash || '') === decodeURIComponent(want)) return; const u = location.pathname + location.search + want; if (push) history.pushState(null, '', u); else history.replaceState(history.state, '', u); } catch (e) { /* address stays as it was */ } };
  // before the first move, the page opened with no #area: name the one it showed, so Back returns to it
  F.markFrom = (hash) => { try { if (!location.hash && hash) history.replaceState(history.state, '', location.pathname + location.search + '#' + hash); } catch (e) { /* fine */ } };
  F.userHref = (u) => '/admin/users#user?id=' + encodeURIComponent(typeof u === 'object' && u ? (u.tid || u.id) : u);
  F.openUser = (idOrTid) => { location.href = F.userHref(idOrTid); if (/\/admin\/users$/.test(location.pathname)) location.reload(); };
  F.loadMore = (kinds) => { let m = {}; try { m = JSON.parse(sessionStorage.getItem('fs_bo_more') || '{}'); } catch (e) { m = {}; } kinds.forEach((k) => { const [q, , max] = KINDS[k]; m[q] = Math.min(max, (CAPS[k] || 0) * 4); }); try { sessionStorage.setItem('fs_bo_more', JSON.stringify(m)); } catch (e) { /* storage off */ } location.reload(); };
  // Which lists each board reads; a board whose lists are cut says so under its tabs
  const BOARD_LISTS = { risk: ['accounts', 'payouts'], finance: ['orders', 'payouts'], analytics: ['orders', 'accounts', 'users'], insights: ['orders', 'accounts', 'users'], affiliates: ['users', 'orders'], rewards: ['users'], compliance: ['users', 'payouts'], fraud: ['users', 'accounts'], platforms: ['accounts'], disputes: ['orders'], competitions: ['users'], catalog: ['orders'], content: ['users'] };
  // Boards where only one view reads the lists: the note shows on that view only (matched by its heading)
  const BOARD_VIEW = { content: /^Education$/ };
  F.capNote = (kinds) => { const cut = (kinds || []).filter((k) => CAPD[k]); if (!cut.length) return ''; const nf = (n) => Number(n || 0).toLocaleString('en-US');
    const parts = cut.map((k) => `${nf(LOADED[k])} of ${nf(CNT[k])} ${k}`); const more = cut.filter((k) => (CAPS[k] || 0) < KINDS[k][2]);
    return `<div class="capnote" role="note"><span><b>Not everything is loaded.</b> This board has the newest ${parts.join(parts.length > 2 ? ', ' : ' and ')}, plus everything still waiting on a person. Charts and totals built from these lists cover the loaded rows only. Search Everything finds older ones by name, email or ID.</span>${more.length ? `<button class="pill sm" data-capmore="${more.join(',')}">Load More</button>` : ''}</div>`; };
  (function () { const key = (location.pathname.split('/').filter(Boolean)[1] || 'home').toLowerCase(); const kinds = BOARD_LISTS[key]; if (!kinds || !F.capNote(kinds)) return;
    const put = () => { const root = document.getElementById('fsbo'); const m = root && root.querySelector('.main'); if (!m || m.querySelector('.capnote')) return; if (BOARD_VIEW[key]) { const h = m.querySelector('h1'); if (!h || !BOARD_VIEW[key].test(h.textContent.trim())) return; } const t = document.createElement('div'); t.innerHTML = F.capNote(kinds); const n = t.firstChild; const sub = m.querySelector(':scope > .subt'); if (sub) sub.after(n); else m.prepend(n); };
    const start = () => { const root = document.getElementById('fsbo'); if (!root) return; new MutationObserver(put).observe(root, { childList: true, subtree: true }); put(); }; setTimeout(start, 0); })();
  document.addEventListener('click', (ev) => { const b = ev.target.closest && ev.target.closest('[data-capmore]'); if (b) F.loadMore(b.dataset.capmore.split(',')); });
  F.find = (q) => F.api('/find?q=' + encodeURIComponent(q));
  // ---- One form drawer for every board, instead of the browser's prompt boxes. Resolves with the values, or null when closed.
  // fields: { k, label, value, type: text | textarea | number | date | select | copy, options, hint, req, max, check(v, all) => message }
  // warn: [bold first words, rest] shown as a warning box under the intro
  // A transparent cover over the page for a moment after a drawer closes, so the second click of a double-click cannot land on what is underneath
  F.shield = (ms) => { const sh = document.createElement('div'); sh.setAttribute('aria-hidden', 'true'); sh.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:transparent;cursor:default'; const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); }; ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend'].forEach((t) => sh.addEventListener(t, stop, true)); document.body.appendChild(sh); setTimeout(() => sh.remove(), ms || 450); };
  // Any button in a board drawer's footer covers the page briefly after the click, so a double-click cannot reach the page once the drawer is gone
  document.addEventListener('click', (ev) => { const b = ev.target.closest && ev.target.closest('.drw-f button'); if (!b || b.closest('.fsask')) return; setTimeout(() => F.shield(350), 0); });
  F.form = (o) => new Promise((resolve) => {
    const root = document.getElementById('fsbo'); const E = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const host = document.createElement('div'); host.className = 'fsbo fsask' + (root && root.classList.contains('light') ? ' light' : ''); const fields = o.fields || [];
    const fld = (f, i) => { const id = 'fsask' + i; const v = f.value == null ? '' : f.value;
      const inp = f.type === 'textarea' ? `<textarea id="${id}" rows="${f.rows || 4}" maxlength="${f.max || 2000}">${E(v)}</textarea>` : f.type === 'select' ? `<select id="${id}">${(f.options || []).map((x) => { const [val, lab] = Array.isArray(x) ? x : [x, x]; return `<option value="${E(val)}" ${String(val) === String(v) ? 'selected' : ''}>${E(lab)}</option>`; }).join('')}</select>`
        : f.type === 'copy' ? `<div class="askcopy"><input id="${id}" class="mono" readonly value="${E(v)}"><button type="button" class="pill sm" data-askcopy="${id}">Copy</button></div>` : `<input id="${id}" type="${f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}" ${f.type === 'number' ? 'step="any" inputmode="decimal"' : ''} maxlength="${f.max || 300}" value="${E(v)}" ${f.ph ? `placeholder="${E(f.ph)}"` : ''}>`;
      return `<div class="fl"><label for="${id}">${E(f.label)}</label>${inp}${f.hint ? `<span class="hint">${E(f.hint)}</span>` : ''}</div>`; };
    host.innerHTML = `<div class="drw-bg" data-ask="x"></div><div class="drw" role="dialog" aria-modal="true" aria-label="${E(o.title)}"><div class="drw-h"><h3>${E(o.title)}</h3><button class="ic" data-ask="x" style="margin-left:auto" aria-label="Close">✕</button></div>
      <div class="drw-b fg">${o.change ? `<div class="askchg"><span class="hint">${E(o.change[0])}</span><b><span>${E(o.change[1])}</span><span aria-hidden="true">→</span><span class="sr">to</span><span>${E(o.change[2])}</span></b></div>` : ''}${o.intro ? `<p class="hint askintro">${E(o.intro)}</p>` : ''}${o.warn ? `<p class="askwarn" role="note"><b>${E(o.warn[0])}</b> ${E(o.warn[1] || '')}</p>` : ''}${fields.map(fld).join('')}<p class="askerr" role="alert" hidden></p></div>
      <div class="drw-f">${o.only ? `<button class="pill pri" data-ask="x">${E(o.only)}</button>` : `<button class="pill" data-ask="x">Cancel</button><button class="pill ${o.dng ? 'dng' : 'pri'}" data-ask="ok">${E(o.ok || 'Save')}</button>`}</div></div>`;
    (root && root.parentNode ? root.parentNode : document.body).appendChild(host);
    const done = (v) => { document.removeEventListener('keydown', onKey, true); host.querySelectorAll('button').forEach((b) => { b.disabled = true; }); F.shield(); host.remove(); resolve(v); };
    const submit = () => { const out = {}; const err = host.querySelector('.askerr'); let msg = '';
      fields.forEach((f, i) => { const el = host.querySelector('#fsask' + i); out[f.k] = String(el.value == null ? '' : el.value).trim(); });
      fields.forEach((f) => { if (msg) return; const v = out[f.k]; if (f.req && !v) msg = typeof f.req === 'string' ? f.req : `Fill in ${f.label}`; else if (f.type === 'number' && v !== '' && isNaN(+v)) msg = `${f.label} must be a number`; else if (f.check) msg = f.check(v, out) || ''; });
      if (msg) { err.textContent = msg; err.hidden = false; return; } done(out); };
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); done(null); } else if (ev.key === 'Enter' && ev.target.tagName === 'INPUT' && host.contains(ev.target) && !o.only) { ev.preventDefault(); submit(); } };
    document.addEventListener('keydown', onKey, true);
    host.addEventListener('click', (ev) => { const c = ev.target.closest('[data-askcopy]'); if (c) { const el = host.querySelector('#' + c.dataset.askcopy); el.select(); try { navigator.clipboard.writeText(el.value).then(() => { c.textContent = 'Copied'; }, () => { document.execCommand('copy'); c.textContent = 'Copied'; }); } catch (e) { try { document.execCommand('copy'); c.textContent = 'Copied'; } catch (e2) { /* select and copy by hand */ } } return; }
      const b = ev.target.closest('[data-ask]'); if (!b) return; if (b.dataset.ask === 'ok') submit(); else done(null); });
    const first = host.querySelector('.drw-b input:not([readonly]), .drw-b textarea, .drw-b select') || host.querySelector('.drw-b input'); if (first) { first.focus(); if (first.select && first.tagName !== 'SELECT') first.select(); }
  });
  // ---- Saving from a board's drawer: the drawer stays open (buttons paused) until the server answers. On an error it stays open with what was typed,
  // and the message shows inside it, next to the field it is about (marked aria-invalid) when that can be told.
  const openDrw = () => { const ds = [...document.querySelectorAll('.drw')].filter((d) => d.getClientRects().length); return ds[ds.length - 1] || null; };
  F.drawerBusy = (on) => { const d = openDrw(); if (!d) return; d.setAttribute('aria-busy', on ? 'true' : 'false'); d.querySelectorAll('.drw-f button,.drw-f .pill').forEach((b) => { if (on) { b.dataset.wasOff = b.disabled ? '1' : ''; b.disabled = true; } else if (b.dataset.wasOff !== undefined) { b.disabled = b.dataset.wasOff === '1'; delete b.dataset.wasOff; } }); };
  F.drawerErr = (msg, sel) => { const d = openDrw(); if (!d) return false; let p = d.querySelector('.drwerr');
    if (!p) { p = document.createElement('p'); p.className = 'drwerr'; p.id = 'drwerr' + Date.now().toString(36); p.setAttribute('role', 'alert'); const b = d.querySelector('.drw-b') || d; b.insertBefore(p, b.firstChild); }
    p.textContent = msg; d.querySelectorAll('[aria-invalid]').forEach((e) => { e.removeAttribute('aria-invalid'); });
    let f = sel ? d.querySelector(sel) : null;
    if (!f) { const m = String(msg).toLowerCase(); const fs = [...d.querySelectorAll('input,select,textarea')].filter((e) => e.getClientRects().length && !e.readOnly);
      const lab = (e) => ((e.id && d.querySelector('label[for="' + e.id + '"]')) || e.closest('.fl') || {}).textContent || e.placeholder || e.name || e.id || '';
      f = fs.find((e) => /email/.test(m) && (e.type === 'email' || /email/i.test(lab(e)))) || fs.find((e) => { const w = lab(e).toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter((x) => x.length > 3); return w.some((x) => m.includes(x)); }) || null; }
    if (f) { f.setAttribute('aria-invalid', 'true'); f.setAttribute('aria-describedby', p.id); f.focus({ preventScroll: false }); } else p.scrollIntoView({ block: 'nearest' });
    return true; };
  document.addEventListener('input', (ev) => { const t = ev.target; if (t && t.getAttribute && t.getAttribute('aria-invalid') === 'true' && t.closest('.drw')) t.removeAttribute('aria-invalid'); }, true);
  // Run a save from a drawer: on success close() runs (the board closes the drawer and confirms); on failure the drawer stays as it is with the error shown in it
  F.drawerSave = (promise, close, sel) => { F.drawerBusy(true); return Promise.resolve(promise).then((r) => { F.shield(); close(r); return r; }, (e) => { F.drawerBusy(false); if (!F.drawerErr((e && e.message) || 'Something went wrong. Try again.', sel)) throw e; }); };
  // A confirmation that survives the reload a board does after saving ("Ticket #12 opened"): shown once on the next page load
  F.flash = (m) => { try { sessionStorage.setItem('fs_bo_flash', JSON.stringify({ m: String(m || ''), at: Date.now() })); } catch (e) { /* storage off */ } };
  setTimeout(() => { let x = null; try { x = JSON.parse(sessionStorage.getItem('fs_bo_flash') || 'null'); sessionStorage.removeItem('fs_bo_flash'); } catch (e) { x = null; } if (!x || !x.m || Date.now() - x.at > 20000) return;
    const root = document.getElementById('fsbo'); const h = document.createElement('div'); h.className = 'fsbo fsflash' + (root && root.classList.contains('light') ? ' light' : ''); h.innerHTML = '<div class="toast" role="status"></div>'; h.firstChild.textContent = x.m; (root && root.parentNode ? root.parentNode : document.body).appendChild(h); setTimeout(() => h.remove(), 3200); }, 400);
  // Swipe a drawer down or right (past 80px) to close it like Cancel; ignored for swipes that start on a field or in a scrolling area
  (() => { let t = null; const scrolls = (el, d) => { for (; el && el.nodeType === 1 && !el.classList.contains('drw'); el = el.parentElement) { const o = getComputedStyle(el); if (/(auto|scroll)/.test(d === 'y' ? o.overflowY : o.overflowX) && (d === 'y' ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1)) return true; } return false; };
    document.addEventListener('touchstart', (ev) => { const dr = ev.target.closest && ev.target.closest('.drw'); if (!dr || ev.touches.length !== 1 || ev.target.closest('input,textarea,select,[contenteditable]')) { t = null; return; } const p = ev.touches[0]; t = { dr, x: p.clientX, y: p.clientY, el: ev.target }; }, { passive: true });
    document.addEventListener('touchend', (ev) => { const s = t; t = null; if (!s || !s.dr.isConnected || s.dr.getAttribute('aria-busy') === 'true') return; const p = ev.changedTouches[0]; const dx = p.clientX - s.x, dy = p.clientY - s.y; const down = dy > 80 && dy > Math.abs(dx) * 1.5; const right = dx > 80 && dx > Math.abs(dy) * 1.5; if (!down && !right) return; if (scrolls(s.el, down ? 'y' : 'x')) return; const b = [...s.dr.querySelectorAll('.drw-f button')].find((x) => /^cancel$/i.test(x.textContent.trim())) || s.dr.querySelector('.drw-h .ic'); if (b && !b.disabled) b.click(); }, { passive: true }); })();
  // A yes or no question in the same drawer
  F.confirm = (title, text, ok, dng) => F.form({ title, intro: text, ok: ok || 'Confirm', dng: !!dng }).then((v) => !!v);
  // A setting that changes from one value to another: the drawer shows the setting and "from → to", with Cancel and Confirm
  F.confirmChange = (what, from, to, ok, note) => F.form({ title: 'Confirm Change', change: [what, from, to], intro: note || 'This takes effect as soon as you confirm. The change is kept in the audit log.', ok: ok || 'Confirm' }).then((v) => !!v);
  // Setting switches that change a business rule, money, privacy or compliance behaviour ask first (back-office.md: write actions confirm in
  // a drawer). One list for every board, by the board's address and the switch's data-k; data-act docT is Users > KYC Setup > Accepted Documents.
  // Not on the list, so they still switch at once: display filters, staff notifications and support-desk preferences. Maintenance Mode asks in settings.js.
  F.ASK_SET = {
    users: ['mask', 'reason', 'docT'], affiliates: ['hold30', 'selfRef', 'autoApprove'], competitions: ['pubLb', 'hideName', 'showCtry', 'kycWin'],
    compliance: ['holdNoForm', 'reaccept'], disputes: ['autoEv', 'autoRef', 'cbBlock', 'cbPause', 'cbEmail'], finance: ['receipts', 'hold48', 'autoBatch'],
    platforms: ['proBlock', 'autoCreate', 'autoReset', 'closeInactive', 'retrySetup', 'live*'], rewards: ['refOn'], risk: ['twoClose', 'twoReinstate', 'email'],
    support: ['email', 'chatDash', 'chatCheckout', 'discord', 'linkReview'], team: ['newDevice', 'ipOnly']
  };
  // Which staff roles may save a setting: the server sends its own list (STORE_ROLES) in the boot data, so this can never drift from it
  F.storeWho = (k) => { const m = (BO.storeRoles || []).find((x) => new RegExp(x[0]).test(k)); return m ? m[1] : []; };
  F.canStore = (k) => BO.me.role === 'admin' || F.storeWho(k).includes(BO.me.role);
  // The store key a board's setting switches save to (users: Accepted Documents is its own key)
  F.setKeyOf = (board, act) => (board === 'users' && act === 'docT' ? 'users.docs' : board === 'team' ? 'team.security' : ['users', 'affiliates', 'competitions', 'compliance', 'disputes', 'finance', 'platforms', 'rewards', 'risk', 'support'].includes(board) ? board + '.settings' : '');
  // A switch the role cannot save is shown as its value (On or Off) with the standard note, as KYC Setup does, not as a switch that fails with a 403
  F.roNote = (roles) => { const nm = roles.map((r) => r.charAt(0).toUpperCase() + r.slice(1)); return 'Only admins' + (nm.length > 1 ? ', ' + nm.slice(0, -1).join(', ') + ' and ' + nm[nm.length - 1] : nm.length ? ' and ' + nm[0] : '') + ' can change these.'; };
  (() => { let busy = false, q = 0;
    const run = () => { q = 0; if (busy || !BO.me || !document.body) return; busy = true;
      try { const board = location.pathname.replace(/\/+$/, '').split('/').pop().toLowerCase();
        document.querySelectorAll('button.sw[data-act="setT"],button.sw[data-act="docT"]').forEach((el) => { const key = F.setKeyOf(board, el.dataset.act); if (!key || F.canStore(key)) return;
          const on = el.getAttribute('aria-checked') === 'true'; const b = document.createElement('span'); b.className = 'b ' + (on ? 'live' : 'ended'); b.textContent = el.dataset.act === 'docT' ? (on ? 'Accepted' : 'Not Accepted') : (on ? 'On' : 'Off'); b.setAttribute('data-ro', '1');
          const card = el.closest('.card') || el.parentElement; el.replaceWith(b);
          if (card && !card.querySelector(':scope [data-ronote]') ) { const p = document.createElement('p'); p.className = 'hint'; p.setAttribute('data-ronote', '1'); p.style.cssText = 'margin:8px 0 0'; p.textContent = F.roNote(F.storeWho(key)); (card.querySelector('.cb') || card).appendChild(p); } });
        document.querySelectorAll('input[type=number][data-bind^="set."],input[type=number][data-bind^="cost."],input[type=number][data-bind^="pi.cost."]').forEach((el) => { const bd = el.getAttribute('data-bind'); const key = bd.indexOf('set.') === 0 ? F.setKeyOf(board, 'setT') : 'risk.costs'; if (!key || F.canStore(key)) return;
          const b = document.createElement('span'); b.className = 'b plain'; b.setAttribute('data-ro', '1'); b.textContent = el.value; const card = el.closest('.card') || el.parentElement; el.replaceWith(b);
          if (card && !card.querySelector(':scope [data-ronote]')) { const p = document.createElement('p'); p.className = 'hint'; p.setAttribute('data-ronote', '1'); p.style.cssText = 'margin:8px 0 0'; p.textContent = F.roNote(F.storeWho(key)); (card.querySelector('.cb') || card).appendChild(p); } });
      } finally { busy = false; } };
    const go = () => { if (!q) q = requestAnimationFrame(run); };
    const start = () => { new MutationObserver(go).observe(document.body, { childList: true, subtree: true }); go(); };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start); })();
  (() => { let pass = null;
    document.addEventListener('click', (ev) => { const el = ev.target.closest && ev.target.closest('[data-act="setT"],[data-act="docT"]'); if (!el || el.disabled) return;
      if (pass === el) { pass = null; return; }
      const board = location.pathname.replace(/\/+$/, '').split('/').pop().toLowerCase(); const doc = el.dataset.act === 'docT'; const k = doc ? 'docT' : el.dataset.k;
      if (!(F.ASK_SET[board] || []).some((x) => x === k || (x.slice(-1) === '*' && String(k).indexOf(x.slice(0, -1)) === 0))) return;
      ev.preventDefault(); ev.stopImmediatePropagation();
      const on = el.getAttribute('aria-checked') === 'true'; const h3 = el.closest('.card') && el.closest('.card').querySelector('.ch h3');
      const label = (!doc && h3 ? h3.textContent.trim() + ': ' : '') + String(el.getAttribute('aria-label') || k).replace(/^Accept /, '');
      const sel = doc ? `[data-act="docT"][data-i="${el.dataset.i}"]` : `[data-act="setT"][data-k="${k}"]`;
      const ask = doc ? F.confirmChange('Accepted Documents: ' + label, on ? 'Accepted' : 'Not Accepted', on ? 'Not Accepted' : 'Accepted', on ? 'Stop Accepting' : 'Accept')
        : F.confirmChange(label, on ? 'On' : 'Off', on ? 'Off' : 'On', on ? 'Turn Off' : 'Turn On');
      ask.then((y) => { if (!y) return; const again = document.querySelector(sel) || el; if (!again.isConnected || (again.getAttribute('aria-checked') === 'true') !== on) return; pass = again; again.click(); pass = null; }); }, true); })();
  // A tab strip that runs wider than the screen scrolls sideways in one row: keep where it was scrolled to (left) after a redraw, bring the
  // open tab fully into view (centred the first time), fade the edge that hides more tabs, and let a mouse wheel scroll it sideways.
  F.tabInView = (strip, left) => { if (!strip) return; if (left) strip.scrollLeft = left;
    const edge = () => { const more = strip.scrollWidth > strip.clientWidth + 1; strip.classList.toggle('tabfl', more && strip.scrollLeft > 2); strip.classList.toggle('tabfr', more && strip.scrollLeft < strip.scrollWidth - strip.clientWidth - 2); };
    const fit = (centre) => { const on = strip.querySelector('[aria-selected="true"]');
      if (on && strip.isConnected && strip.scrollWidth > strip.clientWidth + 1) { const sr = strip.getBoundingClientRect(); const r = on.getBoundingClientRect(); const pad = 32;
        if (centre) strip.scrollLeft += r.left + r.width / 2 - (sr.left + sr.width / 2); else if (r.left < sr.left + pad) strip.scrollLeft -= sr.left + pad - r.left; else if (r.right > sr.right - pad) strip.scrollLeft += r.right - (sr.right - pad); }
      edge(); };
    fit(left == null);
    // the web font can arrive after the first draw and widen the tabs: fit again once it has
    if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(() => fit(left == null));
    strip.addEventListener('scroll', edge, { passive: true });
    strip.addEventListener('wheel', (ev) => { if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX) || strip.scrollWidth <= strip.clientWidth + 1) return; const max = strip.scrollWidth - strip.clientWidth; if ((ev.deltaY < 0 && strip.scrollLeft <= 0) || (ev.deltaY > 0 && strip.scrollLeft >= max - 1)) return; ev.preventDefault(); strip.scrollLeft += ev.deltaY; }, { passive: false }); };
  // Something to read or copy (a full address, a key shown once)
  F.show = (title, text, label, value) => F.form({ title, intro: text, fields: [{ k: 'v', label, value, type: 'copy' }], only: 'Done' });
  // ---- Drawers behave as modal dialogs on every board: aria-modal, focus moves in when one opens, Tab stays inside, and focus goes back to what opened it on close.
  // Boards redraw their whole page on each change, so the opener is remembered by its data-act / data-id and found again after the redraw.
  (function () {
    const FOC = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    let open = false; let opener = null; let last = null; let inside = null;
    const sig = (el) => { if (!el || el === document.body) return null; const a = el.closest('[data-act],[data-gl],button,a,[tabindex]'); if (!a || a.closest('.drw')) return null; return { el: a, act: a.dataset.act, id: a.dataset.id, k: a.dataset.k, v: a.dataset.v }; };
    document.addEventListener('focusin', (ev) => { const s2 = sig(ev.target); if (s2) last = s2; }, true);
    document.addEventListener('pointerdown', (ev) => { const s2 = sig(ev.target); if (s2) last = s2; }, true);
    const cur = () => { const ds = [...document.querySelectorAll('.drw')].filter((d) => d.getClientRects().length); return ds[ds.length - 1] || null; };
    const vis = (d) => [...d.querySelectorAll(FOC)].filter((e) => e.getClientRects().length);
    const back = () => { const o = opener; opener = null; if (!o) return; let el = o.el && o.el.isConnected ? o.el : null;
      if (!el && o.act) { const q = '[data-act="' + o.act + '"]' + (o.id != null ? '[data-id="' + CSS.escape(o.id) + '"]' : '') + (o.k != null ? '[data-k="' + CSS.escape(o.k) + '"]' : '') + (o.v != null ? '[data-v="' + CSS.escape(o.v) + '"]' : ''); el = document.querySelector(q); }
      if (el && el.getClientRects().length) { if (!el.matches(FOC) && !el.hasAttribute('tabindex')) el.tabIndex = -1; el.focus({ preventScroll: true }); } };
    const check = () => { const d = cur();
      if (!d) { if (open) { open = false; back(); } return; }
      if (!d.getAttribute('role')) d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
      if (!d.hasAttribute('aria-label') && !d.hasAttribute('aria-labelledby')) { const h = d.querySelector('h2,h3'); if (h) d.setAttribute('aria-label', h.textContent.trim().slice(0, 80)); }
      const first = !open; if (first) { open = true; opener = last; inside = null; }
      if (d.contains(document.activeElement)) return;
      if (!first && document.activeElement && document.activeElement !== document.body) return;
      // the board redrew the drawer while someone was in it: put focus back on the same field
      if (!first && inside) { const m = [...d.querySelectorAll(inside.tag)].find((e) => ['id', 'data-bind', 'data-key', 'data-k', 'name', 'data-act'].every((k) => (e.getAttribute(k) || '') === (inside[k] || ''))); if (m) { m.focus({ preventScroll: true }); try { if (m.setSelectionRange && /text|search|email|url|tel|password|number/.test(m.type || 'text')) m.setSelectionRange(m.value.length, m.value.length); } catch (e) { /* not text */ } return; } }
      // on open, focus the drawer's heading (screen readers announce it; Tab then moves through the drawer); without one, its first control
      const h = d.querySelector('.drw-h h2,.drw-h h3,h2,h3'); const f = vis(d)[0];
      if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } else if (f) f.focus({ preventScroll: true }); else { d.tabIndex = -1; d.focus({ preventScroll: true }); } };
    document.addEventListener('focusin', (ev) => { const t = ev.target; if (!t || !t.closest || !t.closest('.drw')) return; inside = { tag: t.tagName.toLowerCase() }; ['id', 'data-bind', 'data-key', 'data-k', 'name', 'data-act'].forEach((k) => { inside[k] = t.getAttribute(k) || ''; }); }, true);
    // Clickable rows and tiles drawn as <tr>/<div> (Catalog tiles, Risk "Closest to a Limit", Insights rows…) can be reached with Tab and opened with Enter or Space
    const KB = 'tr[data-act],div[data-act],li[data-act],span[data-act].lk,td[data-act]';
    const kb = () => { document.querySelectorAll(KB).forEach((e) => { if (e.hasAttribute('tabindex') || /(^|\s)[\w-]*-bg(\s|$)/.test(e.className)) return; e.tabIndex = 0; if (!e.getAttribute('role')) e.setAttribute('role', 'button'); }); };
    document.addEventListener('keydown', (ev) => { if (ev.key !== 'Enter' && ev.key !== ' ') return; const t = ev.target; if (!t || !t.matches || !t.matches(KB) || t !== document.activeElement) return; ev.preventDefault(); t.click(); }, true);
    new MutationObserver(() => { check(); kb(); }).observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('keydown', (ev) => { if (ev.key !== 'Tab') return; const d = cur(); if (!d) return; const f = vis(d); if (!f.length) { ev.preventDefault(); return; }
      const i = f.indexOf(document.activeElement);
      if (i < 0) { ev.preventDefault(); f[ev.shiftKey ? f.length - 1 : 0].focus(); } else if (ev.shiftKey && i === 0) { ev.preventDefault(); f[f.length - 1].focus(); } else if (!ev.shiftKey && i === f.length - 1) { ev.preventDefault(); f[0].focus(); } }, true);
  })();
  window.FSG = F;
})();
