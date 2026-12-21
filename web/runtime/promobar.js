/* The offer bar at the top of the checkout pages: the same bar as the home page, for the promo the back office has live
   (GET /api/promo, the same promo the home page and the trader dashboard show). It can be closed; it stays closed for that
   promo on the home page and the checkout alike (the fs_promo_x cookie, shared by every subdomain, holds the closed promo's code). */
(function () {
  if (window.__fsPromoBar) return; window.__fsPromoBar = 1;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const CSS = `.fspb{--pg:68px;--pbg:#7CC4FF;--pmu:#26394A;--pln:rgba(8,8,10,.22);position:relative;z-index:30;display:block;height:64px;background:var(--pbg);color:#08080A;font:400 14px/1.2 'Mona Sans',system-ui,sans-serif;overflow:hidden;-webkit-font-smoothing:antialiased}
[data-theme=light] .fspb{--pbg:#1C84DE;--pmu:#08080A;--pln:rgba(8,8,10,.32)}
.fspb a{display:block;height:100%;color:inherit;text-decoration:none}
.fspb .in{display:flex;align-items:center;gap:20px;max-width:1400px;height:100%;margin:0 auto;padding:0 calc(var(--pg) + 38px) 0 var(--pg);box-sizing:border-box}
.fspb .big{flex:none;display:inline-flex;align-items:baseline;gap:6px}
.fspb .n{font-size:40px;line-height:1;font-weight:800;font-stretch:125%;letter-spacing:-.045em}
.fspb .u{font-size:20px;line-height:1;font-weight:750;font-stretch:112%;letter-spacing:-.02em}
.fspb .rule{flex:none;width:1px;height:32px;background:var(--pln)}
.fspb .txt{flex:0 1 auto;display:flex;flex-direction:column;min-width:0;gap:1px}
.fspb .nm{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;line-height:16px;font-weight:600;color:var(--pmu);letter-spacing:.005em}
.fspb .ln{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:16px;line-height:21px;font-weight:650;letter-spacing:-.01em}
.fspb .mono{font-family:'Geist Mono',ui-monospace,monospace;font-variant-numeric:tabular-nums}
.fspb .tk{position:relative;flex:none;display:inline-flex;align-items:center;gap:10px;height:40px;padding:0 16px;border:1px solid rgba(124,196,255,.5);border-radius:10px;background:#0B1626;color:#fff;box-shadow:0 4px 10px rgba(8,8,10,.38),0 1px 2px rgba(8,8,10,.4)}
.fspb .tk::before,.fspb .tk::after{content:"";position:absolute;top:50%;width:10px;height:10px;margin-top:-5px;border-radius:50%;background:var(--pbg);border:1px solid rgba(124,196,255,.5);box-sizing:border-box}
.fspb .tk::before{left:-6px;clip-path:inset(0 0 0 50%)}
.fspb .tk::after{right:-6px;clip-path:inset(0 50% 0 0)}
.fspb .cl{padding-right:10px;border-right:1px dashed rgba(124,196,255,.45);font-size:12px;line-height:16px;font-weight:500;color:#9FC6EA}
.fspb .cv{font-size:17px;line-height:20px;font-weight:700;letter-spacing:.07em;color:#fff}
.fspb .mini{display:none}
.fspb a:focus-visible{outline:2px solid #08080A;outline-offset:-4px;border-radius:8px}
.fspb .x{position:absolute;z-index:2;right:calc(max(0px,(100% - 1400px) / 2) + var(--pg));top:50%;transform:translateY(-50%);display:grid;place-items:center;width:14px;height:14px;padding:0;border:0;background:transparent;color:#08080A;cursor:pointer}
.fspb .x::before{content:"";position:absolute;inset:-13px;border-radius:50%;transition:background .15s}
.fspb .x:hover::before{background:rgba(8,8,10,.12)}
.fspb .x:focus-visible{outline:2px solid #08080A;outline-offset:1px}
.fspb .x svg{width:14px;height:14px;display:block}
@media (max-width:1100px){.fspb{--pg:40px}}
@media (max-width:760px){
.fspb{--pg:20px}
.fspb .in{gap:12px;padding:0 calc(var(--pg) + 30px) 0 var(--pg)}
.fspb .n{font-size:32px}.fspb .u{font-size:16px}.fspb .rule{height:30px}
.fspb .ln,.fspb .tk{display:none}
.fspb .mini{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;max-width:100%;height:24px;padding:0 8px;margin-top:2px;border:1px solid rgba(124,196,255,.5);border-radius:7px;background:#0B1626;color:#fff;box-shadow:0 2px 5px rgba(8,8,10,.38);font-size:13px;line-height:16px;font-weight:700;letter-spacing:.04em;white-space:nowrap;overflow:hidden;box-sizing:border-box}
.fspb .mini i{font-style:normal;font-family:'Mona Sans',system-ui,sans-serif;font-size:11.5px;font-weight:500;letter-spacing:0;color:#9FC6EA}
.fspb .mini span{overflow:hidden;text-overflow:ellipsis}
}
@media (max-width:360px){.fspb .in{gap:10px}.fspb .n{font-size:28px}.fspb .u{font-size:14px}.fspb .mini{letter-spacing:0;padding:0 6px}.fspb .mini i{display:none}}`;
  function closed(code) { return !!window.fsCookieGet && window.fsCookieGet('fs_promo_x') === code; }
  function show(p) {
    if (!p || !p.code || closed(p.code)) return;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    const bar = document.createElement('div'); bar.className = 'fspb'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Current offer');
    const names = (ids) => { const n = ids.map((id) => ({ sprint: 'Starter', wide: 'Pro' }[id] || id.charAt(0).toUpperCase() + id.slice(1))); return n; };
    const joinNames = (n, ids) => (n.length > 1 ? n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1] : n.join('')) + (ids.indexOf('instant') >= 0 ? ' Accounts' : ' Evaluations');
    // p.where is the server's wording (web/runtime/plantext.js); the rest is for an older server that did not send it
    const where = p.where || joinNames(names(p.plans || []), p.plans || []);
    const href = '/checkout?promo=' + encodeURIComponent(p.code);
    bar.innerHTML = `<a href="${esc(href)}"><span class="in"><span class="big"><b class="n">${esc(p.pct)}%</b><span class="u">Off</span></span><span class="rule" aria-hidden="true"></span><span class="txt"><span class="nm">${esc(p.title)}</span><b class="ln"><span class="wh">${esc(where)}</span></b><span class="mini"><i>Code</i><span class="mono">${esc(p.code)}</span></span></span><span class="tk"><span class="cl">Code</span><span class="cv mono">${esc(p.code)}</span></span></span></a>`
      + '<button type="button" class="x" aria-label="Close Offer"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    // plan ids become the names the home page shows
    if (!p.where) fetch('/api/catalog', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((c) => { const el = bar.querySelector('.wh'); if (!c || !c.plans || !el) return; const nm = (p.plans || []).map((id) => { const q = c.plans.find((x) => x.id === id); return q ? (q.short || q.name) : id; }); if (nm.length) el.textContent = joinNames(nm, p.plans || []); }).catch(() => {});
    bar.querySelector('.x').addEventListener('click', () => { if (window.fsCookie) window.fsCookie('fs_promo_x', p.code, 90 * 86400); bar.remove(); });
    document.body.insertBefore(bar, document.body.firstChild);
  }
  fetch('/api/promo', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((j) => show(j && j.promo)).catch(() => {});
})();
