/* Funded Sky sign-in side art: the sliding showcase beside Log In, Sign Up and the account screens.
   Draws into <aside id="fsart"> (outside the page's dc-root, so page re-renders never touch it). Uses the real art modules:
   PackCover (packart.js), SizeBadge (sizeart.js) and the certificate design (cert.js). Hidden on phones by the page CSS. */
(function () {
  const el = document.getElementById('fsart'); if (!el) return;
  const light = () => document.documentElement.dataset.theme === 'light';
  const C = () => (window.DCR && window.DCR.COMP) || {};
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mono = "'Geist Mono',ui-monospace,monospace";

  const CSS = `
#fsart{position:sticky;top:12px;height:calc(100vh - 24px);margin:12px 12px 12px 0;min-width:0}
.aa{position:relative;width:100%;height:100%;overflow:hidden;border-radius:22px;border:1px solid var(--aln);background:var(--sky);color:var(--aink);font-family:'Mona Sans',system-ui,sans-serif;isolation:isolate;-webkit-font-smoothing:antialiased}
.aa-stars{position:absolute;inset:0 0 40%;opacity:.6;background-image:radial-gradient(1px 1px at 20% 30%,#fff 50%,transparent 51%),radial-gradient(1px 1px at 70% 20%,#fff 50%,transparent 51%),radial-gradient(1.5px 1.5px at 40% 70%,#cfe8ff 50%,transparent 51%),radial-gradient(1px 1px at 85% 60%,#fff 50%,transparent 51%),radial-gradient(1px 1px at 10% 80%,#cfe8ff 50%,transparent 51%);background-size:300px 220px;-webkit-mask-image:linear-gradient(180deg,#000,transparent);mask-image:linear-gradient(180deg,#000,transparent)}
.aa-glow{position:absolute;left:-20%;right:-20%;top:30%;height:70%;background:var(--glow)}
.aa-arc{position:absolute;left:50%;top:80%;width:2400px;height:2400px;margin-left:-1200px;border-radius:50%;background:var(--ground);box-shadow:var(--rim)}
.aa-track{position:absolute;inset:0;display:flex;width:500%}
.aa-track.mv{transition:transform 1s cubic-bezier(.65,0,.25,1)}
.aa-slide{position:relative;flex:0 0 20%;height:100%;display:flex;flex-direction:column}
.aa-cap{padding:52px 48px 0;max-width:470px}
.aa-cap h2{margin:0;font-size:40px;line-height:1.04;font-weight:650;font-stretch:112%;letter-spacing:-.035em}
.aa-cap p{margin:14px 0 0;font-size:16px;line-height:1.5;color:var(--asoft);max-width:400px}
.aa-stage{flex:1;position:relative;min-height:0}
.aa-st{position:absolute;left:50%;top:50%;width:600px;height:480px;margin:-250px 0 0 -300px}
.aa-in{position:absolute}
.aa-slide.on .aa-in{animation:aaIn 1s cubic-bezier(.2,.75,.2,1) both;animation-delay:calc(var(--d) + .35s)}
.aa-slide.on .aa-cap{animation:aaCap .8s cubic-bezier(.2,.75,.2,1) .25s both}
.aa-slide.on.st .aa-in,.aa-slide.on.st .aa-cap{animation:none}
.aa-f1{animation:aaF 6s ease-in-out infinite}.aa-f2{animation:aaF 7s ease-in-out -2.5s infinite}.aa-f3{animation:aaF 6.5s ease-in-out -4.5s infinite}
.aa-rays{position:absolute;left:50%;top:46%;width:820px;height:820px;margin:-410px 0 0 -410px;border-radius:50%;background:repeating-conic-gradient(from 0deg,var(--ray) 0deg 4deg,transparent 4deg 14deg);-webkit-mask-image:radial-gradient(closest-side,#000 8%,transparent 70%);mask-image:radial-gradient(closest-side,#000 8%,transparent 70%);animation:aaSpin 60s linear infinite}
.aa-beam{position:absolute;left:50%;top:-60px;width:340px;height:560px;margin-left:-170px;background:conic-gradient(from 180deg at 50% 0%,transparent 160deg,var(--beam) 180deg,transparent 200deg);filter:blur(6px);animation:aaBeam 4s ease-in-out infinite}
.aa-halo{position:absolute;left:50%;width:560px;height:560px;margin:-280px 0 0 -280px;border-radius:50%;background:radial-gradient(closest-side,var(--halo),transparent)}
.aa-sheen{position:absolute;pointer-events:none;mix-blend-mode:overlay;background:linear-gradient(105deg,transparent 35%,rgba(255,255,255,.55) 48%,rgba(255,255,255,.15) 55%,transparent 65%);background-size:250% 100%;animation:aaSheen 5s ease-in-out infinite}
.aa-draw{animation:aaDraw 3s linear infinite}
.aa-dots{position:absolute;z-index:5;left:48px;bottom:36px;display:flex;align-items:center;gap:4px}
.aa-dot{height:28px;padding:0;border:0;background:transparent;cursor:pointer;display:flex;align-items:center;transition:width .3s}
.aa-dot span{position:relative;display:block;width:100%;height:5px;border-radius:3px;background:var(--trk);overflow:hidden}
.aa-dot i{position:absolute;inset:0;border-radius:3px;background:var(--aink);transform-origin:0 50%}
.aa-dot i.run{animation:aaBar 6s linear both}
.aa-dot:focus-visible{outline:2px solid var(--aacc);outline-offset:2px}
.aa-pk .pv{font-size:12px}
@keyframes aaIn{from{opacity:0;transform:translateY(34px) scale(.94);filter:blur(6px)}to{opacity:1;transform:none;filter:none}}
@keyframes aaCap{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
@keyframes aaF{0%,100%{transform:translateY(0)}50%{transform:translateY(-10px)}}
@keyframes aaSpin{to{transform:rotate(360deg)}}
@keyframes aaBeam{0%,100%{opacity:.55}50%{opacity:1}}
@keyframes aaSheen{0%{background-position:160% 0}55%,100%{background-position:-60% 0}}
@keyframes aaDraw{from{stroke-dashoffset:600}to{stroke-dashoffset:0}}
@keyframes aaBar{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@media (prefers-reduced-motion: reduce){.aa *,.aa-slide.on .aa-in,.aa-slide.on .aa-cap{animation:none!important}.aa-track.mv{transition:none}}
@media (max-width:900px){#fsart{display:none}}`;

  const V = () => light()
    ? { sky: 'linear-gradient(180deg,#F3F7FC 0%,#E8F0FA 55%,#F4F5F7 100%)', glow: 'radial-gradient(40% 45% at 50% 55%,rgba(28,132,222,.22),rgba(28,132,222,.06) 55%,transparent 75%)', ground: 'linear-gradient(180deg,#E3EEF9 0,#F4F5F7 360px)', rim: '0 -1px 0 0 rgba(28,132,222,.55),0 -2px 16px 0 rgba(28,132,222,.25),0 -40px 160px -10px rgba(28,132,222,.22)', aink: '#101216', asoft: '#2B2E34', amu: '#5E636C', aln: '#E1E4E9', aacc: '#0F66BA', p1: '#FFFFFF', p2: '#F4F3F2', p3: '#ECEAE8', frame: 'rgba(17,17,19,.10)', halo: 'rgba(28,132,222,.22)', beam: 'rgba(28,132,222,.16)', ray: 'rgba(28,132,222,.10)', pool: 'rgba(28,132,222,.25)', trk: 'rgba(17,17,19,.22)' }
    : { sky: 'linear-gradient(180deg,#050A14 0%,#08101E 55%,#08080A 100%)', glow: 'radial-gradient(40% 45% at 50% 55%,rgba(59,143,224,.45),rgba(59,143,224,.10) 55%,transparent 75%)', ground: 'linear-gradient(180deg,#0A1220 0,#08080A 360px)', rim: '0 -1px 0 0 rgba(150,210,255,.85),0 -2px 18px 0 rgba(124,196,255,.55),0 -40px 160px -10px rgba(59,143,224,.45),inset 0 40px 80px -40px rgba(124,196,255,.35)', aink: '#F4F2F1', asoft: '#D4CFCD', amu: '#9C9693', aln: '#26262A', aacc: '#7CC4FF', p1: '#0E0E11', p2: '#141417', p3: '#1C1C20', frame: 'rgba(255,255,255,.10)', halo: 'rgba(124,196,255,.30)', beam: 'rgba(150,210,255,.22)', ray: 'rgba(124,196,255,.10)', pool: 'rgba(124,196,255,.35)', trk: 'rgba(255,255,255,.3)' };

  const IN = (d, inner, pos) => `<div class="aa-in" style="${pos};--d:${d}s">${inner}</div>`;
  const halo = (top) => `<div class="aa-halo" style="top:${top}"></div>`;
  const comp = (name, p) => { const f = C()[name]; return f ? f(Object.assign({ name }, p)) : ''; };
  const sheen = (inset) => `<i class="aa-sheen" style="inset:${inset}"></i>`;

  function pack(id, w, rot, ry, d, pos, z, flo) {
    const h = Math.round(w * 1.4); const cover = comp('PackCover', { pack: id, size: 'md' });
    return IN(d, `<div class="${flo}"><div class="aa-pk" style="position:relative;transform:perspective(900px) rotateY(${ry}deg) rotate(${rot}deg);filter:drop-shadow(0 34px 34px rgba(0,0,0,.55)) drop-shadow(0 0 30px var(--halo))">${cover}${sheen('7% 4%')}</div>
<div class="aa-pk" style="position:relative;margin-top:6px;height:${Math.round(h * 0.38)}px;overflow:hidden;opacity:.28;transform:perspective(900px) rotateY(${ry}deg) rotate(${-rot * 0.4}deg);-webkit-mask-image:linear-gradient(180deg,#000,transparent 85%);mask-image:linear-gradient(180deg,#000,transparent 85%)"><div style="transform:scaleY(-1);margin-top:-${Math.round(h * 0.62)}px;filter:blur(1.5px)">${cover}</div></div></div>`, `${pos};width:${w}px;z-index:${z}`);
  }
  function cert(kind, sc, rx, ry, rz, d, pos, z, flo) {
    const F = window.FSCERT; if (!F) return '';
    // sample numbers inside the $50K payout caps; payouts come from a funded account, not an evaluation
    const data = Object.assign({}, F.SAMPLE, { kind, amount: '$1,500', host: location.host }, kind === 'payout' || kind === 'funded' ? { what: '$50K Funded Account' } : {});
    const w = Math.round(1000 * sc);
    return IN(d, `<div class="${flo}"><div style="position:relative;width:${w}px;transform:perspective(1400px) rotateX(${rx}deg) rotateY(${ry}deg) rotate(${rz}deg);border-radius:10px;overflow:hidden;box-shadow:0 50px 80px -30px rgba(0,0,0,.8),0 0 0 1px rgba(255,255,255,.08),0 0 60px -10px var(--halo)">${F.render(data, 'aa' + kind)}${sheen('0')}</div></div>`, `${pos};z-index:${z}`);
  }
  function sizes() {
    let s = halo('50%') + `<svg aria-hidden="true" width="600" height="480" viewBox="0 0 600 480" style="position:absolute;inset:0"><defs><linearGradient id="aaLn" x1="0" x2="1"><stop offset="0" stop-color="var(--aacc)" stop-opacity="0"/><stop offset=".5" stop-color="var(--aacc)" stop-opacity=".7"/><stop offset="1" stop-color="var(--aacc)" stop-opacity="0"/></linearGradient></defs><path class="aa-draw" d="M40 430 C 140 420, 170 360, 225 365 S 330 290, 375 285 S 470 190, 560 150" fill="none" stroke="url(#aaLn)" stroke-width="2.5" stroke-dasharray="4 7"/></svg>`;
    [['25000', '$25K', 0, 280], ['50000', '$50K', 150, 206], ['100000', '$100K', 300, 124], ['150000', '$150K', 450, 36]].forEach(([v, l, x, y], i) => {
      const px = 104 + i * 10;
      s += IN(0.05 + i * 0.12, `<div class="aa-f${1 + (i % 3)}" style="display:flex;flex-direction:column;align-items:center"><div style="position:relative;line-height:0;transform:perspective(700px) rotateY(${-10 + i * 2}deg) rotateX(6deg);filter:drop-shadow(0 26px 26px rgba(0,0,0,.55)) drop-shadow(0 0 26px var(--halo));border-radius:22%;overflow:hidden">${comp('SizeBadge', { size: v, px, deco: true, key: 'aa' + v })}${sheen('0')}</div><i style="display:block;width:${px + 30}px;height:22px;margin-top:10px;border-radius:50%;background:radial-gradient(closest-side,var(--pool),transparent)"></i><b style="margin-top:6px;font:600 20px ${mono};letter-spacing:-.03em">${l}</b></div>`, `left:${x}px;top:${y}px;width:150px`);
    });
    return s;
  }
  function dash() {
    const img = '/static/lp/dash' + (light() ? '-light' : '') + '.webp';
    const dot = (c) => `<i style="width:11px;height:11px;border-radius:50%;background:${c};box-shadow:inset 0 0 0 .5px rgba(0,0,0,.25)"></i>`;
    const win = `<div style="position:relative;border-radius:12px;overflow:hidden;background:var(--p1);box-shadow:0 60px 100px -40px rgba(0,0,0,.95),0 0 0 1px var(--frame),inset 0 1px 0 rgba(255,255,255,.08),0 -10px 80px -30px var(--halo)">
<div style="position:relative;display:flex;align-items:center;height:34px;padding:0 12px;gap:7px;background:var(--p2);border-bottom:1px solid var(--frame)">${dot('#FF5F57')}${dot('#FEBC2E')}${dot('#28C840')}<span style="position:absolute;left:50%;top:7px;height:20px;width:220px;margin-left:-110px;border-radius:6px;background:var(--p3);display:flex;align-items:center;justify-content:center;gap:6px;font:500 10.5px 'Mona Sans',system-ui;color:var(--amu)"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>app.fundedsky.com</span></div>
<img src="${img}" alt="" width="1600" height="983" style="display:block;width:100%;height:auto"><i style="position:absolute;inset:0;background:linear-gradient(115deg,rgba(255,255,255,.07) 0%,transparent 30%);pointer-events:none"></i></div>`;
    return halo('55%') + IN(0.05, `<div class="aa-f3" style="transform:perspective(2000px) rotateY(-10deg) rotateX(5deg)">${win}</div>`, 'left:-20px;top:40px;width:640px');
  }
  const certs = () => halo('50%') + cert('passed', 0.40, 8, 18, -6, 0.30, 'left:-10px;top:30px', 1, 'aa-f2') + cert('funded', 0.40, 8, -14, 5, 0.18, 'left:200px;top:10px', 2, 'aa-f3') + cert('payout', 0.46, 10, -4, -1, 0.05, 'left:70px;top:180px', 3, 'aa-f1');
  const packs = () => '<div class="aa-rays"></div><div class="aa-beam"></div>' + halo('46%') + pack('takeoff', 138, -14, 18, 0.30, 'left:0;top:150px', 1, 'aa-f2') + pack('climb', 152, -7, 10, 0.18, 'left:96px;top:104px', 2, 'aa-f3') + pack('strato', 138, 14, -18, 0.30, 'left:462px;top:150px', 1, 'aa-f2') + pack('jet', 152, 7, -10, 0.18, 'left:352px;top:104px', 2, 'aa-f1') + pack('orbit', 196, 0, 0, 0.05, 'left:202px;top:50px', 5, 'aa-f1');

  const S = [
    ['Account sizes', 'From $25K to $150K.', 'Pick your account size and pay once for the evaluation.', sizes],
    ['Dashboard', 'Everything in one dashboard.', 'Balances, rules and payouts for every account, the moment you log in.', dash],
    ['Certificates', 'Every milestone, certified.', 'Passed, funded and paid out. Each one gets a certificate you can share.', certs],
    ['Packs', 'Five packs. Five trading styles.', 'Open packs with your credits for discounts, free resets and free evaluations.', packs]
  ];
  let idx = (+el.dataset.start || 0) % 4, timer = 0, snapT = 0, zoom = 1.1;

  function build() {
    const v = V(); const vars = Object.entries(v).map(([k, x]) => `--${k}:${x}`).join(';');
    const slides = S.concat([S[0]]).map(([, t, sub, art], i) => `<div class="aa-slide" data-i="${i}" aria-hidden="true"><div class="aa-cap"><h2>${t}</h2><p>${sub}</p></div><div class="aa-stage"><div class="aa-st" style="zoom:${zoom}">${art()}</div></div></div>`).join('');
    const dots = S.map(([n], i) => `<button type="button" class="aa-dot" data-go="${i}" aria-label="Show ${n}"><span><i></i></span></button>`).join('');
    el.innerHTML = `<div class="aa" style="${vars}">${light() ? '' : '<div class="aa-stars"></div>'}<div class="aa-glow"></div><div class="aa-arc"></div><div class="aa-track">${slides}</div><div class="aa-dots" role="group" aria-label="Showcase">${dots}</div></div>`;
    el.querySelectorAll('.aa-dot').forEach((b) => b.addEventListener('click', () => { go(+b.dataset.go, true); arm(); }));
    paint(true);
  }
  function paint(snap) {
    const tr = el.querySelector('.aa-track'); if (!tr) return;
    tr.classList.toggle('mv', !snap); tr.style.transform = `translateX(${-idx * 20}%)`;
    el.querySelectorAll('.aa-slide').forEach((s) => { const on = +s.dataset.i === idx; s.classList.toggle('on', on); s.classList.toggle('st', on && !!snap && idx === 0 && s.dataset.i === '0' && paint.loop); s.setAttribute('aria-hidden', on ? 'false' : 'true'); });
    const c = idx % 4;
    el.querySelectorAll('.aa-dot').forEach((b, i) => {
      b.style.width = i === c ? '44px' : '18px'; b.setAttribute('aria-current', i === c ? 'true' : 'false');
      const bar = b.querySelector('i'); bar.style.opacity = i === c ? '1' : '0'; bar.classList.remove('run');
      if (i === c && timer && !reduce) { void bar.offsetWidth; bar.classList.add('run'); }
    });
  }
  function go(i, user) { clearTimeout(snapT); idx = i; paint.loop = false; paint(false); if (idx === 4) snapT = setTimeout(() => { idx = 0; paint.loop = true; paint(true); }, 1050); }
  function arm() { clearInterval(timer); timer = 0; if (reduce) return; timer = setInterval(() => go(idx + 1), 6000); paint(true); }
  function fit() { const w = el.clientWidth, h = el.clientHeight; if (!w) return; const z = Math.max(0.7, Math.min(1.22, (w - 40) / 620, (h - 230) / 480)); if (Math.abs(z - zoom) > 0.01) { zoom = z; el.querySelectorAll('.aa-st').forEach((s) => { s.style.zoom = z; }); } }

  const st = document.createElement('style'); st.id = 'fsart-css'; st.textContent = CSS; document.head.appendChild(st);
  function start() { fit(); build(); fit(); arm(); if (window.ResizeObserver) new ResizeObserver(fit).observe(el); document.addEventListener('visibilitychange', () => { if (document.hidden) { clearInterval(timer); timer = 0; } else arm(); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
