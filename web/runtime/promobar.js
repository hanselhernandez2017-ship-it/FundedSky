/* The offer bar at the top of the checkout pages: the same bar as the home page, for the promo the back office has live
   (GET /api/promo, the same promo the home page and the trader dashboard show). It can be closed; it stays closed for that
   promo on the home page and the checkout alike (the fs_promo_x cookie, shared by every subdomain, holds the closed promo's code). */
(function () {
  if (window.__fsPromoBar) return; window.__fsPromoBar = 1;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const CSS = `.fspb{position:relative;z-index:30;display:flex;align-items:center;justify-content:center;height:44px;padding:0 48px 0 16px;background:linear-gradient(90deg,#0A1624,#0F2236 50%,#0A1624);border-bottom:1px solid rgba(124,196,255,.18);color:#C2D3E2;font:400 14px/1.2 'Mona Sans',system-ui,sans-serif;white-space:nowrap;overflow:hidden;-webkit-font-smoothing:antialiased}
.fspb a{display:inline-flex;align-items:center;gap:12px;color:inherit;text-decoration:none;min-width:0}
.fspb .t{display:inline-block;padding:3px 8px;border-radius:5px;background:#7CC4FF;color:#08080A;font-weight:600;font-size:12.5px;letter-spacing:-.01em}
.fspb b{color:#fff;font-weight:650}
.fspb .c{display:inline-block;padding:1px 7px;border:1px dashed rgba(124,196,255,.6);border-radius:5px;color:#fff;font-weight:650;letter-spacing:.02em}
.fspb .g{color:#7CC4FF;font-weight:600;text-decoration:underline;text-underline-offset:3px}
.fspb a:hover .g{color:#fff}
.fspb .x{position:absolute;right:8px;top:50%;transform:translateY(-50%);display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:50%;background:transparent;color:#9FB3C6;cursor:pointer}
.fspb .x::after{content:"";position:absolute;inset:-6px}
.fspb .x:hover{color:#fff;background:rgba(255,255,255,.08)}
.fspb .x:focus-visible,.fspb a:focus-visible{outline:2px solid #7CC4FF;outline-offset:2px}
.fspb .x svg{width:16px;height:16px;display:block}
.fspb .s{display:none}
@media (max-width:760px){.fspb{justify-content:flex-start;padding:0 44px 0 12px;font-size:13.5px}.fspb .l,.fspb .w,.fspb .g{display:none}.fspb .s{display:inline}.fspb .x{right:4px}}`;
  function closed(code) { return !!window.fsCookieGet && window.fsCookieGet('fs_promo_x') === code; }
  function show(p) {
    if (!p || !p.code || closed(p.code)) return;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    const bar = document.createElement('div'); bar.className = 'fspb'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Current offer');
    const href = '/checkout?promo=' + encodeURIComponent(p.code);
    bar.innerHTML = `<a href="${esc(href)}"><span class="t">${esc(p.title)}</span><span><b class="l">${esc(p.short)}</b><b class="s">${esc(p.pct)}% Off</b> <span class="w">with code</span> <span class="c">${esc(p.code)}</span></span><span class="g">Apply Code</span></a>`
      + '<button type="button" class="x" aria-label="Close offer"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    // on the checkout, once the code is in the cart the link says so instead of offering it again
    const g = bar.querySelector('.g'); const mark = () => { try { const c = window.FSX && FSX.cart && FSX.cart.get(); const on = !!(c && c.promo && String(c.promo).toUpperCase() === String(p.code).toUpperCase()); g.textContent = on ? 'Applied' : 'Apply Code'; } catch (e) { /* no cart here */ } };
    mark(); setInterval(mark, 1500);
    bar.querySelector('.x').addEventListener('click', () => { if (window.fsCookie) window.fsCookie('fs_promo_x', p.code, 90 * 86400); bar.remove(); });
    document.body.insertBefore(bar, document.body.firstChild);
  }
  fetch('/api/promo', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((j) => show(j && j.promo)).catch(() => {});
})();
