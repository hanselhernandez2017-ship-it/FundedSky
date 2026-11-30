// Share buttons: one module for the trader app (Affiliates, Refer a Friend, certificates) and the public certificate page.
// The logos are the platforms' own marks (from Simple Icons, CC0), drawn in their brand colour; the white under-layer keeps the
// cut-out parts of each mark (the f, the plane, the phone, the alien) white on dark backgrounds too, as the platforms draw them.
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; else root.FSSHARE = api; })(typeof self !== 'undefined' ? self : this, function () {
  const B = {"x":{"t":"X","c":"#000000","p":"M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z"},"facebook":{"t":"Facebook","c":"#0866FF","p":"M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z"},"linkedin":{"t":"LinkedIn","c":"#0A66C2","p":"M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"},"whatsapp":{"t":"WhatsApp","c":"#25D366","p":"M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"},"telegram":{"t":"Telegram","c":"#26A5E4","p":"M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"},"reddit":{"t":"Reddit","c":"#FF4500","p":"M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z"}};
  // white under-layer per mark: a circle (cx, cy, r) or a rect, so the cut-outs read white in both themes
  const UNDER = { facebook: '<circle cx="12" cy="12" r="11.4" fill="#fff"/>', telegram: '<circle cx="12" cy="12" r="10" fill="#fff"/>', whatsapp: '<circle cx="12" cy="12" r="9.6" fill="#fff"/>', reddit: '<circle cx="12" cy="12" r="11" fill="#fff"/>', linkedin: '<rect x="2" y="2" width="20" height="20" fill="#fff"/>' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Each platform's button is its own app icon: the round marks (Facebook, Telegram, Reddit) fill the circle with their cut-outs
  // white; WhatsApp, LinkedIn and X sit white on their brand colour. The platforms draw their icons this way.
  const FULL = { facebook: 1, telegram: 1, reddit: 1 };
  const BG = { x: '#000', whatsapp: '#25D366', linkedin: '#0A66C2' };
  const svg = (k, px) => { const b = B[k]; px = px || 24; return '<svg viewBox="0 0 24 24" width="' + px + '" height="' + px + '" aria-hidden="true" focusable="false">' + (UNDER[k] || '') + '<path fill="' + (k === 'x' ? 'currentColor' : b.c) + '" d="' + b.p + '"/></svg>'; };
  const mark = (k) => { if (FULL[k]) return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + UNDER[k] + '<path fill="' + B[k].c + '" d="' + B[k].p + '"/></svg>';
    return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="#fff" d="' + B[k].p + '"/></svg>'; };
  const line = (d) => '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';
  const GLY = { email: line('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 6.5 8.5 6.5 8.5-6.5"/>'), copy: line('<path d="M10 13.5a4.5 4.5 0 0 0 6.4.4l2.6-2.6a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10.5a4.5 4.5 0 0 0-6.4-.4L5 12.7a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>'), more: line('<circle cx="5.5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18.5" cy="12" r="1.2"/>'), share: line('<path d="M12 15V3.5"/><path d="m7.5 8 4.5-4.5L16.5 8"/><path d="M5 12.5v6A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5v-6"/>') };
  const ORDER = ['x', 'facebook', 'linkedin', 'whatsapp', 'telegram', 'reddit', 'email'];
  const NAME = { x: 'X', facebook: 'Facebook', linkedin: 'LinkedIn', whatsapp: 'WhatsApp', telegram: 'Telegram', reddit: 'Reddit', email: 'Email' };
  // The address each platform's own share page takes. Facebook and LinkedIn read the title, text and picture from the shared page itself.
  function href(k, o) { const u = encodeURIComponent(o.url), t = encodeURIComponent(o.text || ''), both = encodeURIComponent((o.text ? o.text + ' ' : '') + o.url);
    switch (k) {
      case 'x': return 'https://x.com/intent/post?text=' + t + '&url=' + u;
      case 'facebook': return 'https://www.facebook.com/sharer/sharer.php?u=' + u;
      case 'linkedin': return 'https://www.linkedin.com/sharing/share-offsite/?url=' + u;
      case 'whatsapp': return 'https://api.whatsapp.com/send?text=' + both;
      case 'telegram': return 'https://t.me/share/url?url=' + u + '&text=' + t;
      case 'reddit': return 'https://www.reddit.com/submit?url=' + u + '&title=' + encodeURIComponent(o.title || o.text || '');
      case 'email': return 'mailto:?subject=' + encodeURIComponent(o.subject || o.title || '') + '&body=' + both;
    } return '#'; }
  const data = (o) => ' data-url="' + esc(o.url) + '" data-text="' + esc(o.text || '') + '" data-title="' + esc(o.title || '') + '"';
  const ico = (k) => '<span class="fs-shc fs-shc-' + k + '"' + (BG[k] ? ' style="background:' + BG[k] + '"' : '') + '>' + (k === 'email' ? GLY.email : k === 'more' ? GLY.more : mark(k)) + '</span>';
  const opt = (k, lbl) => '<a class="fs-sho fs-sho-' + k + '" data-share="' + k + '" href="' + '%H' + k + '%"' + (k === 'email' ? '' : ' target="_blank" rel="noopener noreferrer"') + ' aria-label="Share on ' + NAME[k] + '"' + (lbl ? '' : ' title="' + NAME[k] + '"') + '>' + ico(k) + (lbl ? '<span class="fs-shn">' + NAME[k] + '</span>' : '') + '</a>';
  const fill = (h, o) => h.replace(/%H(\w+)%/g, (m, k) => esc(href(k, o)));
  // The share sheet: the platforms as round app icons (and "More", the phone's own share sheet, where there is one), then the
  // link with a Copy button. o: { url, text, title, subject, label, noLink }
  function sheet(o) { const ks = (o.only || ORDER).filter((k) => NAME[k]);
    return fill('<div class="fs-sh fs-shs" role="group" aria-label="' + esc(o.label || 'Share') + '"' + data(o) + '><div class="fs-shg">'
      + ks.map((k) => opt(k, true)).join('')
      + '<button type="button" class="fs-sho fs-sho-more" data-share="more" hidden>' + ico('more') + '<span class="fs-shn">More</span></button></div>'
      + (o.noLink ? '' : '<div class="fs-shl"><span class="fs-shu">' + esc(String(o.url).replace(/^https?:\/\//, '')) + '</span><button type="button" class="fs-shcp" data-share="copy">' + GLY.copy + '<span class="fs-shn">Copy</span></button></div>') + '</div>', o); }
  // A compact row of the same icons (no labels) for a wide page next to its own link field
  function row(o) { const ks = (o.only || ORDER).filter((k) => NAME[k]);
    return fill('<div class="fs-sh fs-shr" role="group" aria-label="' + esc(o.label || 'Share') + '"' + data(o) + '>' + ks.map((k) => opt(k, false)).join('') + '</div>', o); }
  const render = sheet; // older name
  const CSS = '.fs-sh .fs-sho,.fs-sh .fs-sho:hover,.fs-sh .fs-sho:visited{color:inherit;text-decoration:none}'
    + '.fs-shg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:6px}'
    + '.fs-sh .fs-sho{display:flex;flex-direction:column;align-items:center;gap:8px;min-width:0;margin:0;padding:4px 0;border:0;background:none;box-shadow:none;color:inherit;font-family:inherit;cursor:pointer;border-radius:12px;width:auto;height:auto}'
    + '.fs-sh .fs-sho[hidden]{display:none}.fs-sh .fs-sho:focus-visible,.fs-sh .fs-shcp:focus-visible{outline:2px solid #7CC4FF;outline-offset:2px}'
    + '.fs-shc{position:relative;display:grid;place-items:center;width:52px;height:52px;border-radius:50%;background:color-mix(in srgb,currentColor 10%,transparent);color:inherit;transition:transform .15s,filter .15s}'
    + '.fs-shc svg{width:26px;height:26px}.fs-shc-whatsapp svg{width:30px;height:30px}.fs-shc-linkedin svg{width:24px;height:24px}.fs-shc-x svg{width:22px;height:22px}.fs-shc-email svg,.fs-shc-more svg{width:24px;height:24px}'
    + '.fs-shc-facebook,.fs-shc-telegram,.fs-shc-reddit{background:none}.fs-shc-facebook svg,.fs-shc-telegram svg,.fs-shc-reddit svg{width:100%;height:100%}'
    + '.fs-shc-x{box-shadow:inset 0 0 0 1px rgba(255,255,255,.2)}'
    + '.fs-sh .fs-sho:hover .fs-shc{transform:translateY(-1px);filter:brightness(1.08)}'
    + '.fs-sh .fs-shn{font-size:12px;font-weight:500;line-height:1.2;white-space:nowrap;opacity:.88}'
    + '.fs-shl{display:flex;align-items:center;gap:10px;margin-top:20px;padding:6px 6px 6px 14px;border-radius:12px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);background:color-mix(in srgb,currentColor 4%,transparent)}'
    + '.fs-shu{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;opacity:.9}'
    + '.fs-sh .fs-shcp{display:inline-flex;align-items:center;gap:7px;flex:none;height:38px;margin:0;padding:0 14px;border-radius:9px;border:0;background:#7CC4FF;color:#06121F;font:600 14px/1 inherit;font-family:inherit;cursor:pointer}'
    + '.fs-sh .fs-shcp svg{width:17px;height:17px}.fs-sh .fs-shcp .fs-shn{font-size:14px;font-weight:600;opacity:1}'
    + '.fs-shr{display:flex;flex-wrap:wrap;gap:8px}.fs-shr .fs-sho{padding:0}.fs-shr .fs-shc{width:40px;height:40px}.fs-shr .fs-shc svg{width:20px;height:20px}.fs-shr .fs-shc-whatsapp svg{width:23px;height:23px}.fs-shr .fs-shc-x svg{width:17px;height:17px}.fs-shr .fs-shc-email svg{width:19px;height:19px}'
    + '.fs-shr .fs-shc-facebook svg,.fs-shr .fs-shc-telegram svg,.fs-shr .fs-shc-reddit svg{width:100%;height:100%}'
    + '@media (max-width:540px){.fs-shg{grid-auto-flow:row;grid-template-columns:repeat(4,1fr);row-gap:16px}}'
    + '@media (prefers-reduced-motion:reduce){.fs-shc{transition:none}}';
  function copyText(s) { let p; try { p = navigator.clipboard.writeText(s); } catch (e) { p = null; }
    const old = () => { const i = document.createElement('textarea'); i.value = s; i.setAttribute('readonly', ''); i.style.cssText = 'position:fixed;opacity:0;left:0;top:0'; document.body.appendChild(i); i.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (e) {} i.remove(); return ok; };
    return p && p.then ? p.then(() => true, () => old()) : Promise.resolve(old()); }
  const canNative = () => typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  // Show "More" where there is a share sheet; call after every render. Phones (and Safari) have one; most desktop browsers do not.
  function wake(rootEl) { const can = canNative(); (rootEl || document).querySelectorAll('.fs-sho-more').forEach((b) => { b.hidden = !can; }); }
  // One listener for a page or the app: copies, opens the share sheet, and tells onShare(kind, ok, groupEl) what happened.
  function bind(rootEl, onShare) { rootEl.addEventListener('click', (ev) => { const b = ev.target.closest && ev.target.closest('.fs-sh [data-share]'); if (!b || !rootEl.contains(b)) return; const g = b.closest('.fs-sh'); const k = b.dataset.share; const cb = onShare || (() => {});
      if (k === 'copy') { ev.preventDefault(); copyText(g.dataset.url).then((ok) => { const n = b.querySelector('.fs-shn'); if (n) { n.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { n.textContent = 'Copy'; }, 2200); } cb('copy', ok, g); }); return; }
      if (k === 'more') { ev.preventDefault(); const d = { url: g.dataset.url }; if (g.dataset.title) d.title = g.dataset.title; if (g.dataset.text) d.text = g.dataset.text; navigator.share(d).then(() => cb('more', true, g), (e) => { if (e && e.name !== 'AbortError') cb('more', false, g); }); return; }
      cb(k, true, g); }); }
  return { render, sheet, row, href, bind, wake, copyText, canNative, CSS, NAME, ORDER, logo: svg, ico };
});
