/* The home page welcome popup: join the FundedSky email list for the welcome offer (Back Office › Emails › Email List).
   Shown once to a visitor who is not logged in: after the delay the back office sets, or when they scroll halfway down the page,
   whichever comes first. Closing it keeps it away for 14 days; joining keeps it away for good. A dialog in the middle on a
   computer, a sheet from the bottom on a phone; follows the page's light or dark theme. Served as /static/welcome.js.
   window.FSWELCOME.show(cfg, { preview: true }) draws it straight away without the server (the design canvas uses this). */
(function () {
  var KEY = 'fs_welcome';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var get = function () { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } };
  var put = function (v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* storage off */ } };
  // where the popup is a sheet from the bottom: a narrow screen, or a short one
  var SHEET = '(max-width:720px),(max-height:560px)';
  var CSS = '.fsw-bg{position:fixed;inset:0;z-index:2000;display:grid;place-items:center;padding:20px;background:rgba(4,6,10,.62);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);animation:fswFade .2s ease-out}'
    + '.fsw{--cbl:#3A3A40;--cbt:#08080A;--bg:#101114;--ln:#26272C;--tx:#F4F2F1;--mu:#9C9693;--in:#0B0C0E;--sky:#7CC4FF;--btn:#fff;--btx:#111113;position:relative;width:min(760px,100%);display:flex;flex-direction:column;max-height:calc(100vh - 40px);max-height:calc(100dvh - 40px);border-radius:18px;overflow:hidden;background:var(--bg);color:var(--tx);border:1px solid var(--ln);box-shadow:0 30px 80px -20px rgba(0,0,0,.6);font:15px/1.5 "Mona Sans",system-ui,-apple-system,"Segoe UI",sans-serif;animation:fswUp .28s cubic-bezier(.2,.7,.2,1)}'
    + 'html[data-theme=light] .fsw{--cbl:#C9CDD4;--cbt:#fff;--bg:#fff;--ln:#E3E5E9;--tx:#111316;--mu:#5E636C;--in:#F6F7F9;--sky:#1C84DE;--btn:#101216;--btx:#fff;box-shadow:0 30px 80px -24px rgba(16,18,22,.35)}'
    + '.fsw-sc{display:grid;grid-template-columns:300px minmax(0,1fr);min-height:0;overflow:auto;overscroll-behavior:contain}'
    + '.fsw-art{position:relative;overflow:hidden;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:30px 18px 34px;color:#fff;text-align:center;isolation:isolate;background:radial-gradient(90% 55% at 50% 0%,rgba(124,196,255,.34),transparent 70%),linear-gradient(180deg,#0C1D35 0%,#081322 55%,#05070B 100%)}'
    + '.fsw-art::before{content:"";position:absolute;inset:0;z-index:-1;opacity:.7;background-image:radial-gradient(1px 1px at 18% 14%,#fff,transparent),radial-gradient(1px 1px at 72% 9%,#cfe8ff,transparent),radial-gradient(1.4px 1.4px at 86% 26%,#fff,transparent),radial-gradient(1px 1px at 34% 31%,#9fd3ff,transparent),radial-gradient(1.2px 1.2px at 9% 44%,#fff,transparent),radial-gradient(1px 1px at 58% 20%,#fff,transparent),radial-gradient(1px 1px at 92% 52%,#cfe8ff,transparent)}'
    + '.fsw-art::after{content:"";position:absolute;left:-40%;right:-40%;bottom:-6%;height:44%;z-index:-1;background-image:linear-gradient(rgba(124,196,255,.38) 1px,transparent 1px),linear-gradient(90deg,rgba(124,196,255,.3) 1px,transparent 1px);background-size:34px 26px;transform:perspective(260px) rotateX(62deg);transform-origin:50% 0;-webkit-mask-image:linear-gradient(180deg,transparent,#000 35%,#000 70%,transparent);mask-image:linear-gradient(180deg,transparent,#000 35%,#000 70%,transparent)}'
    + '.fsw-hz{position:absolute;left:0;right:0;top:58%;height:1px;z-index:-1;background:linear-gradient(90deg,transparent,rgba(124,196,255,.9),transparent);box-shadow:0 0 18px 3px rgba(124,196,255,.45)}'
    + '.fsw-stack{position:relative;width:236px;height:236px}.fsw-stack.one{height:190px}'
    + '.fsw-tk{position:absolute;left:-8px;top:8px;width:196px;height:112px;display:grid;grid-template-columns:1fr 46px;border-radius:12px;color:#06213D;text-align:left;transform:rotate(-7deg);background:linear-gradient(135deg,#BFE3FF 0%,#7CC4FF 45%,#3C93E6 100%);box-shadow:0 20px 36px -12px rgba(0,0,0,.7),inset 0 1px 0 rgba(255,255,255,.7);-webkit-mask:radial-gradient(circle 8px at calc(100% - 46px) 0,#0000 97%,#000) top/100% 51% no-repeat,radial-gradient(circle 8px at calc(100% - 46px) 100%,#0000 97%,#000) bottom/100% 51% no-repeat;mask:radial-gradient(circle 8px at calc(100% - 46px) 0,#0000 97%,#000) top/100% 51% no-repeat,radial-gradient(circle 8px at calc(100% - 46px) 100%,#0000 97%,#000) bottom/100% 51% no-repeat;animation:fswTk .7s .12s cubic-bezier(.2,.8,.2,1) both}'
    + '.fsw-tk .m{display:flex;flex-direction:column;justify-content:center;padding:0 0 0 16px}.fsw-tk .m b{display:flex;align-items:flex-start;font-size:56px;line-height:.9;font-weight:800;letter-spacing:-.05em}.fsw-tk .m b i{font-style:normal;font-size:24px;margin:5px 0 0 2px;letter-spacing:0}.fsw-tk .m span{font-size:12px;font-weight:600;line-height:1.25;margin-top:6px;opacity:.82}'
    + '.fsw-tk .st{border-left:2px dashed rgba(6,33,61,.32);display:grid;place-items:center}.fsw-tk .st svg{width:22px;height:22px;opacity:.75}'
    + '.fsw-stack.one .fsw-tk{left:20px;top:40px}'
    + '.fsw-art .pk{position:absolute;right:4px;bottom:0;width:128px;transform:rotate(8deg);filter:drop-shadow(0 22px 26px rgba(0,0,0,.6)) drop-shadow(0 0 24px rgba(124,196,255,.25));animation:fswPk .75s .26s cubic-bezier(.2,.8,.2,1) both}.fsw-art .pk>*{width:100%!important;height:auto!important}.fsw-stack.one .pk{right:54px;bottom:10px}'
    + '.fsw-plus{position:absolute;left:96px;top:128px;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:#fff;color:#0A1B30;font-weight:800;font-size:20px;line-height:1;box-shadow:0 8px 18px rgba(0,0,0,.45);z-index:3;animation:fswPop .4s .62s cubic-bezier(.3,1.6,.5,1) both}'
    + '.fsw p.fsw-cap{font-size:13px;line-height:1.4;color:rgba(255,255,255,.78);max-width:24ch;margin:0}.fsw-cap b{color:#fff;font-weight:600}'
    + '.fsw-b{position:relative}.fsw-b::before{content:"";position:absolute;left:0;top:18px;bottom:18px;border-left:2px dashed var(--ln)}'
    + '@keyframes fswTk{from{opacity:0;transform:translate(-18px,26px) rotate(-16deg)}}@keyframes fswPk{from{opacity:0;transform:translate(16px,34px) rotate(18deg)}}@keyframes fswPop{from{opacity:0;transform:scale(.3)}}'
    + '.fsw-b{padding:34px 34px 28px;display:flex;flex-direction:column;gap:14px;min-width:0}.fsw h2{margin:0;font-size:27px;line-height:1.12;font-weight:700;letter-spacing:-.03em;padding-right:28px;text-wrap:balance}.fsw p{margin:0;color:var(--mu)}'
    + '.fsw-x{position:absolute;top:14px;right:14px;width:36px;height:36px;display:grid;place-items:center;border-radius:50%;border:1px solid var(--ln);background:var(--bg);color:var(--tx);cursor:pointer;z-index:2}'
    + '.fsw label,.fsw input,.fsw button,.fsw p,.fsw h2{box-shadow:none;text-transform:none;letter-spacing:normal}.fsw label{display:block;border:0;background:none;padding:0;margin:0;width:auto;height:auto;min-height:0}.fsw .cb{display:flex}'
    + '.fsw form{display:flex;flex-direction:column;gap:12px;margin-top:4px}.fsw label.em span{display:block;font-size:13px;font-weight:500;margin-bottom:6px}'
    + '.fsw input[type=email]{width:100%;box-sizing:border-box;height:48px;padding:0 14px;border-radius:10px;border:1px solid var(--ln);background:var(--in);color:var(--tx);font:inherit;font-size:16px}'
    + '.fsw input[type=email]:focus{outline:none;border-color:var(--sky);box-shadow:0 0 0 3px color-mix(in srgb,var(--sky) 22%,transparent)}'
    + '.fsw .cb{display:flex;gap:10px;align-items:flex-start;font-size:13px;color:var(--mu);cursor:pointer}.fsw .cb input{appearance:none;-webkit-appearance:none;flex:none;width:20px;height:20px;margin:0;border:1.5px solid var(--cbl);border-radius:5px;background:var(--in);display:inline-grid;place-content:center;cursor:pointer;transition:background .15s,border-color .15s}'
    + '.fsw .cb input::before{content:"";width:11px;height:11px;background:var(--cbt);clip-path:polygon(12% 50%,0 63%,40% 100%,100% 22%,87% 10%,40% 74%);transform:scale(0);transition:transform .12s}'
    + '.fsw .cb input:hover{border-color:var(--sky)}.fsw .cb input:checked{background:var(--sky);border-color:var(--sky)}.fsw .cb input:checked::before{transform:scale(1)}.fsw .cb input:focus-visible{outline:2px solid var(--sky);outline-offset:2px}.fsw .cb a{color:var(--sky)}'
    + '.fsw .go{height:48px;border:0;border-radius:10px;background:var(--btn);color:var(--btx);font:inherit;font-weight:600;font-size:15px;cursor:pointer}.fsw .go[disabled]{opacity:.6;cursor:default}'
    + '.fsw .no{align-self:center;border:0;background:none;color:var(--mu);font:inherit;font-size:13.5px;cursor:pointer;text-decoration:underline;text-underline-offset:3px}'
    + '.fsw .err{margin:0;color:#F07A6E;font-size:13.5px}html[data-theme=light] .fsw .err{color:#C2382B}'
    + '.fsw .hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}'
    + '.fsw-code{display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;border-radius:12px;border:1.5px dashed var(--sky);background:color-mix(in srgb,var(--sky) 8%,transparent)}'
    + '.fsw-code b{flex:1;font:600 20px/1 "Geist Mono",ui-monospace,Menlo,monospace;letter-spacing:.02em}.fsw-code button{height:38px;padding:0 14px;border:0;border-radius:8px;background:var(--btn);color:var(--btx);font:inherit;font-weight:600;font-size:14px;cursor:pointer}'
    + '.fsw .row{display:flex;gap:10px}.fsw .row a{flex:1;display:inline-flex;align-items:center;justify-content:center;height:46px;border-radius:10px;font-weight:600;font-size:14.5px;text-decoration:none}'
    + '.fsw .row .pri{background:var(--btn);color:var(--btx)}.fsw .row .sec{border:1px solid var(--ln);color:var(--tx)}'
    + '.fsw :focus-visible{outline:2px solid var(--sky);outline-offset:2px}.fsw h2:focus{outline:none}'
    + '@keyframes fswFade{from{opacity:0}}@keyframes fswUp{from{opacity:0;transform:translateY(14px) scale(.98)}}'
    + '@media ' + SHEET + '{.fsw-bg{place-items:end center;padding:0}.fsw{width:100%;box-sizing:border-box;border-radius:22px 22px 0 0;border-bottom:0;max-height:94vh;max-height:94dvh;animation:fswSheet .3s cubic-bezier(.2,.7,.2,1)}}'
    + '@media (max-width:720px){.fsw-sc{grid-template-columns:minmax(0,1fr)}.fsw-art{flex-direction:row;justify-content:center;gap:14px;padding:18px 56px 18px 16px;text-align:left}.fsw-art::after{height:60%}.fsw-hz{top:70%}.fsw-stack{flex:none;zoom:.56}.fsw-stack.one{height:200px}.fsw p.fsw-cap{max-width:none}.fsw-b::before{display:none}.fsw-b{padding:22px 22px calc(20px + env(safe-area-inset-bottom))}.fsw h2{font-size:23px;padding-right:0}.fsw .row{flex-direction:column}.fsw .row a{flex:none;width:100%}}'
    // small phones: tighter spacing so the whole sheet, No Thanks included, is on screen
    + '@media (max-width:720px) and (max-height:700px){.fsw-art{padding-top:12px;padding-bottom:12px}.fsw-stack{zoom:.48}.fsw-b{padding-top:16px;padding-bottom:calc(14px + env(safe-area-inset-bottom));gap:10px}.fsw h2{font-size:21px}.fsw form{gap:10px;margin-top:0}}'
    // short and wide (a phone on its side): the sheet keeps the art beside the form, so the form fits the height
    + '@media (max-height:560px) and (min-width:600px){.fsw{width:min(760px,100%)}.fsw-sc{grid-template-columns:220px minmax(0,1fr)}.fsw-art{flex-direction:column;justify-content:center;gap:12px;padding:16px 14px;text-align:center}.fsw-stack{zoom:.66}.fsw p.fsw-cap{max-width:24ch}.fsw-b::before{display:block}.fsw-b{padding:18px 24px calc(14px + env(safe-area-inset-bottom));gap:8px}.fsw h2{font-size:21px;padding-right:44px}.fsw form{gap:8px;margin-top:0}.fsw label.em span{margin-bottom:4px}.fsw input[type=email],.fsw .go{height:44px}.fsw .row{flex-direction:row}.fsw .row a{flex:1;width:auto}}'
    + '@keyframes fswSheet{from{transform:translateY(40px);opacity:0}}@media (prefers-reduced-motion:reduce){.fsw,.fsw-bg,.fsw-tk,.fsw-art .pk,.fsw-plus{animation:none}.fsw .cb input,.fsw .cb input::before{transition:none}}';

  var el = null, last = null;
  function close(remember) {
    if (!el) return; el.remove(); el = null; document.documentElement.style.overflow = '';
    if (remember && !(get() || {}).joined) put({ until: Date.now() + 14 * 864e5 });
    if (last && last.focus) try { last.focus(); } catch (e) { /* gone */ }
  }
  function trap(ev) {
    if (!el) return;
    if (ev.key === 'Escape') { ev.preventDefault(); close(true); return; }
    if (ev.key !== 'Tab') return;
    var f = el.querySelectorAll('a[href],button:not([disabled]),input:not([type=hidden]):not(.hp)'); if (!f.length) return;
    var a = f[0], z = f[f.length - 1];
    if (ev.shiftKey && document.activeElement === a) { ev.preventDefault(); z.focus(); } else if (!ev.shiftKey && document.activeElement === z) { ev.preventDefault(); a.focus(); }
  }
  // The offer drawn as two things you get: a sky-blue coupon for the discount and the pack itself, over a night sky with a glowing horizon
  function art(cfg) {
    var PC = cfg.pack && window.DCR && window.DCR.COMP && window.DCR.COMP.PackCover; var pk = PC ? '<div class="pk">' + PC({ pack: cfg.pack.id, label: cfg.pack.short, badge: cfg.pack.badge, size: 'md' }) + '</div>' : '';
    var plane = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/></svg>';
    var tk = cfg.pct ? '<div class="fsw-tk"><div class="m"><b>' + esc(cfg.pct) + '<i>%</i></b><span>off your first<br>evaluation</span></div><div class="st">' + plane + '</div></div>' : '';
    var both = tk && pk;
    var cap = cfg.pct && cfg.pack ? '<b>' + esc(cfg.pct) + '% off</b> your first evaluation, plus a <b>free ' + esc(cfg.pack.name) + '</b>' : cfg.pct ? '<b>' + esc(cfg.pct) + '% off</b> your first evaluation' : 'A <b>free ' + esc(cfg.pack ? cfg.pack.name : 'pack') + '</b> when you sign up';
    return '<div class="fsw-art" aria-hidden="true"><span class="fsw-hz"></span><div class="fsw-stack' + (both ? '' : ' one') + '">' + tk + (both ? '<span class="fsw-plus">+</span>' : '') + pk + '</div><p class="fsw-cap">' + cap + '</p></div>';
  }
  function form(cfg) {
    return '<h2 id="fsw-h">' + esc(cfg.title) + '</h2><p>' + esc(cfg.text) + '</p>'
      + '<form novalidate><label class="em"><span>Email Address</span><input type="email" name="email" autocomplete="email" inputmode="email" required placeholder="you@example.com"></label>'
      + '<input class="hp" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">'
      + '<label class="cb"><input type="checkbox" name="consent"><span>Email me offers and news from FundedSky. Unsubscribe anytime. See our <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>'
      + '<p class="err" role="alert" hidden></p><button class="go" type="submit">' + esc(cfg.button) + '</button></form>'
      + '<button class="no" type="button" data-no>No Thanks</button>';
  }
  // Create My Account: sign-up fills in the address from a short-lived cookie the server set with this answer
  // (POST /api/welcome/handoff), never from the link, so the address stays out of analytics, logs and Referer headers
  function done(cfg, r) {
    if (r.again) return '<h2 id="fsw-h">You\'re Already on the List</h2><p>We just emailed your welcome code to you again. Check your inbox, and your spam folder just in case.</p><div class="row"><a class="pri" href="/signup">Create My Account</a></div>';
    var exp = r.expires ? new Date(r.expires).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
    return '<h2 id="fsw-h">Here\'s Your Code</h2><p>' + (r.pct ? esc(r.pct) + '% off your first evaluation' + (exp ? ', until ' + esc(exp) : '') + '. We also emailed it to you.' : 'We emailed it to you too.') + '</p>'
      + '<div class="fsw-code"><b>' + esc(r.code) + '</b><button type="button" data-copy>Copy</button></div>'
      + (r.pack ? '<p>Create your account with this email and confirm it to get your free ' + esc(r.pack) + '.</p>' : '')
      + '<div class="row"><a class="pri" href="/signup">Create My Account</a><a class="sec" href="/checkout?promo=' + encodeURIComponent(r.code) + '">Use It Now</a></div>';
  }
  function show(cfg, opt) {
    opt = opt || {}; if (el) return;
    if (!document.getElementById('fsw-css')) { var st = document.createElement('style'); st.id = 'fsw-css'; st.textContent = CSS; document.head.appendChild(st); }
    last = document.activeElement;
    el = document.createElement('div'); el.className = 'fsw-bg';
    el.innerHTML = '<div class="fsw" role="dialog" aria-modal="true" aria-labelledby="fsw-h"><button class="fsw-x" type="button" aria-label="Close"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>'
      + '<div class="fsw-sc">' + art(cfg) + '<div class="fsw-b">' + (opt.result ? done(cfg, opt.result) : form(cfg)) + '</div></div></div>';
    (opt.into || document.body).appendChild(el);
    if (!opt.into) document.documentElement.style.overflow = 'hidden';
    el.addEventListener('mousedown', function (ev) { if (ev.target === el && !opt.into) close(true); });
    el.querySelector('.fsw-x').addEventListener('click', function () { close(true); });
    el.addEventListener('click', function (ev) {
      if (ev.target.closest('[data-no]')) { close(true); return; }
      var cp = ev.target.closest('[data-copy]'); if (cp) { var code = el.querySelector('.fsw-code b').textContent; var ok = function () { cp.textContent = 'Copied'; setTimeout(function () { cp.textContent = 'Copy'; }, 2000); };
        try { navigator.clipboard.writeText(code).then(ok, function () {}); } catch (e) { /* no clipboard */ } }
    });
    var f = el.querySelector('form');
    if (f) f.addEventListener('submit', function (ev) {
      ev.preventDefault(); var em = f.email.value.trim(); var er = f.querySelector('.err'); var b = f.querySelector('.go');
      var fail = function (m) { er.textContent = m; er.hidden = false; };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { fail('Enter a valid email address.'); f.email.focus(); return; }
      if (!f.consent.checked) { fail('Tick the box to agree to emails from FundedSky.'); f.consent.focus(); return; }
      if (opt.preview) return;
      b.disabled = true; b.textContent = 'Sending…'; er.hidden = true;
      fetch('/api/welcome', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: em, consent: true, website: f.website.value }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) { if (!x.ok) { b.disabled = false; b.textContent = cfg.button; fail(x.j.error || 'Something went wrong. Try again.'); return; }
          put({ joined: true }); el.querySelector('.fsw-b').innerHTML = done(cfg, x.j); var h = el.querySelector('#fsw-h'); if (h) { h.tabIndex = -1; h.focus(); } })
        .catch(function () { b.disabled = false; b.textContent = cfg.button; fail('Could not reach FundedSky. Check your connection and try again.'); });
    });
    // phone: drag the sheet down to close it (from its top edge, or from anywhere once its own scrolling is at the top)
    if (!opt.into) (function () {
      var sh = el.querySelector('.fsw'), sc = el.querySelector('.fsw-sc'), g = null; var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      var reset = function () { sh.style.transition = ''; sh.style.transform = ''; sh.style.willChange = ''; };
      sh.addEventListener('touchstart', function (ev) { g = null; if (!(window.matchMedia && matchMedia(SHEET).matches) || ev.touches.length !== 1) return; var t = ev.touches[0]; var top = t.clientY - sh.getBoundingClientRect().top < 56;
        if (!top && (sc.scrollTop > 0 || ev.target.closest('input[type=email],input[type=text]'))) return; g = { x: t.clientX, y: t.clientY, sy: 0, ly: t.clientY, lt: Date.now(), v: 0, dy: 0, on: false, dead: false }; }, { passive: true });
      sh.addEventListener('touchmove', function (ev) { if (!g || g.dead) return; var t = ev.touches[0]; var ry = t.clientY - g.y, dx = t.clientX - g.x;
        if (!g.on) { if (Math.abs(dx) > Math.abs(ry) && Math.abs(dx) > 8) { g.dead = true; return; } if (Math.abs(ry) <= 8) return; if (ry < 0) { g.dead = true; return; } g.on = true; g.sy = t.clientY; g.ly = t.clientY; g.lt = Date.now(); sh.style.transition = 'none'; sh.style.willChange = 'transform'; }
        if (ev.cancelable) ev.preventDefault(); g.dy = Math.max(0, t.clientY - g.sy); var n = Date.now(); if (n > g.lt) { var sp = (t.clientY - g.ly) / (n - g.lt); g.v = g.v ? 0.5 * g.v + 0.5 * sp : sp; g.ly = t.clientY; g.lt = n; } sh.style.transform = 'translateY(' + g.dy + 'px)'; }, { passive: false });
      var end = function (cancel) { var w = g; g = null; if (!w || !w.on) return;
        if (!cancel && (w.dy > 80 || (w.v > 0.5 && w.dy > 20))) { if (calm) { close(true); return; } sh.style.transition = 'transform .2s ease-out'; sh.style.transform = 'translateY(' + Math.max(sh.offsetHeight, 160) + 'px)'; setTimeout(function () { close(true); }, 200); return; }
        if (calm) { reset(); return; } sh.style.transition = 'transform .22s cubic-bezier(.2,.7,.2,1)'; sh.style.transform = 'translateY(0)'; setTimeout(reset, 240); };
      sh.addEventListener('touchend', function () { end(false); }); sh.addEventListener('touchcancel', function () { end(true); });
    })();
    document.addEventListener('keydown', trap);
    if (!opt.into) setTimeout(function () { var i = el && el.querySelector('input[type=email]') || el && el.querySelector('#fsw-h'); if (i) { if (i.id === 'fsw-h') i.tabIndex = -1; i.focus({ preventScroll: true }); } }, 60);
  }
  window.FSWELCOME = { show: show, close: close };

  // On the live home page: once per visitor, never for someone logged in or already on the list
  if (window.FSWELCOME_PREVIEW || !/^\/?$/.test(location.pathname)) return;
  var s = get(); if (s && (s.joined || (s.until && s.until > Date.now()))) return;
  fetch('/api/welcome', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (cfg) {
    if (!cfg || !cfg.on) return;
    // not before the cookie choice (consent.js), or the popup would cover its banner; nor while Cookie Settings is open
    var asking = function () { var c = window.FSCONSENT; return !!c && (!c.get() || !!document.querySelector('.fsck')); };
    var fired = false; var fire = function () { if (fired) return; fired = true; window.removeEventListener('scroll', onScroll); clearTimeout(t);
      if (asking()) { setTimeout(function () { fired = false; fire(); }, 1000); return; }
      // never on top of an open menu or dialog
      if (document.querySelector('[aria-modal="true"]')) { setTimeout(function () { fired = false; fire(); }, 4000); return; }
      show(cfg); };
    var onScroll = function () { var h = document.documentElement; if ((h.scrollTop + innerHeight) / Math.max(1, h.scrollHeight) > 0.5) fire(); };
    var t = setTimeout(fire, Math.max(0, +cfg.delay || 0) * 1000); window.addEventListener('scroll', onScroll, { passive: true });
  }).catch(function () { /* no popup */ });
})();
