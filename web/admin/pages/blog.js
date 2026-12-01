function startBoard(root) {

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
  const table = (head, rows, opts = {}) => `<div class="tsc"><table class="t ${opts.cls || ''}"><thead><tr>${head.map((h) => { const [l, c] = Array.isArray(h) ? h : [h, '']; return `<th class="${c}">${l}</th>`; }).join('')}</tr></thead><tbody>${rows.length ? rows.map((row, i) => `<tr ${opts.row ? opts.row(i) : ''}>${row.map((c, j) => { const h = head[j]; const cls = Array.isArray(h) ? h[1] : ''; return `<td class="${cls}${cls.includes('num') ? ' nw' : ''}">${c}</td>`; }).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}"><div class="empty">${opts.empty || 'Nothing here.'}</div></td></tr>`}</tbody></table></div>`;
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
  // ===== Blog ===== /*LIVE*/
  // Articles for fundedsky.com/blog (server/blog.js, API /api/admin/blog). Every staff role can read them; admin and support
  // write, publish and delete. The editor keeps its own text (typing never redraws the board) and shows a live preview made by
  // the same safe renderer the website uses. Deep links: #posts, #edit?id=<id> (#edit alone is a new post), #cats, #activity.
  const F = window.FSG; const BO = F.BO;
  const D = window.__BLOG && !window.__BLOG.error ? window.__BLOG : { posts: [], cats: [], activity: [], canEdit: false, error: (window.__BLOG && window.__BLOG.error) || 'Could not load the blog. Refresh to try again.' };
  const CAN = !!D.canEdit;
  const slugify = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
  const unsplashOk = (u) => { try { const x = new URL(String(u || '').trim()); return x.protocol === 'https:' && x.hostname === 'images.unsplash.com'; } catch (e) { return false; } };
  const thumb = (u) => { try { const x = new URL(u); x.searchParams.set('auto', 'format'); x.searchParams.set('fit', 'crop'); x.searchParams.set('w', '480'); x.searchParams.set('h', '270'); x.searchParams.set('q', '70'); return x.toString(); } catch (e) { return ''; } };
  const SITE = (() => { const h = location.host.replace(/^admin\./, ''); return location.protocol + '//' + h; })();
  const wordsOf = (t) => String(t || '').replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`~|[\]()-]/g, ' ').split(/\s+/).filter(Boolean).length;
  const stB = (p) => (p.status === 'published' ? b('Published', 'live') : b('Draft', 'draft'));
  const RESERVED = ['category', 'page', 'feed', 'rss', 'search', 'tag', 'author', 'new', 'edit', 'admin', 'api'];
  Object.assign(S, { q: '', fst: 'all', fcat: 'all', ed: null, prev: { html: '', read: 0, busy: false, err: '' }, tab: 'write', cats: null, busy: false });

  const blank = () => ({ id: null, title: '', slug: '', slugAuto: true, summary: '', body: '', category: D.cats[0] || '', cover_style: 'brand', cover_url: '', cover_credit: '', author: 'FundedSky Team', featured: false, seo_title: '', seo_description: '', status: 'draft', was: null, dirty: false });
  const fromPost = (p) => Object.assign(blank(), { id: p.id, title: p.title, slug: p.slug, slugAuto: false, summary: p.summary, body: p.body, category: p.category, cover_style: p.cover_style === 'photo' ? 'photo' : 'brand', cover_url: p.cover_url, cover_credit: p.cover_credit, author: p.author, featured: !!p.featured, seo_title: p.seo_title, seo_description: p.seo_description, status: p.status, was: p.updated_at, published_at: p.published_at });
  const postOf = (id) => D.posts.find((p) => String(p.id) === String(id));
  const dirtyEd = () => !!(S.ed && S.ed.dirty);
  // [CONFIRM: …] notes for facts the owner still has to check: the server refuses to publish a post that has any
  const confirmsOf = (e) => ([e.title, e.summary, e.body, e.seo_title, e.seo_description].join('\n').match(/\[CONFIRM/gi) || []).length;
  const confirmNote = (n) => `<div class="ubn warn bgconf" role="note"${n ? '' : ' hidden'}><span><b>${n === 1 ? '1 [CONFIRM] Note' : n + ' [CONFIRM] Notes'} to Resolve.</b> This draft has facts marked for checking. Check each one, edit the text, and take out every [CONFIRM: …] note. Publishing is blocked until none are left.</span></div>`;
  // leaving the page with unsaved changes asks first
  window.addEventListener('beforeunload', (e) => { if (dirtyEd()) { e.preventDefault(); e.returnValue = ''; } });

  // ---------- list ----------
  const filtered = () => { const q = S.q.trim().toLowerCase(); return D.posts.filter((p) => (S.fst === 'all' || p.status === S.fst) && (S.fcat === 'all' || p.category === S.fcat) && (!q || (p.title + ' ' + p.slug + ' ' + p.summary + ' ' + p.category).toLowerCase().includes(q))); };
  const roleNote = () => (CAN ? '' : `<div class="capnote" role="note"><span><b>View only.</b> Only admins and support can write, publish or delete blog posts. Ask one of them for changes.</span></div>`);
  function vPosts() {
    if (D.error) return `${ph('Blog Posts', esc(D.error))}`;
    const L = filtered(); const pub = D.posts.filter((p) => p.status === 'published');
    const acts = `<a class="pill" href="${SITE}/blog" target="_blank" rel="noopener">View the Blog ↗</a>${CAN ? '<button class="pill pri" data-act="newPost">New Post</button>' : ''}`;
    return `${ph('Blog Posts', `Articles on the website at <span class="mono">/blog</span>. Published posts show on the blog, in search results and (the three newest) on the home page. Drafts are only visible here.`, acts)}${roleNote()}
      <div class="card m0"><div class="ch lgf bgf"><input type="search" class="bgq" placeholder="Search Posts" aria-label="Search posts" value="${esc(S.q)}" data-live="q" data-key="bgq">
        ${seg('fst', [['all', 'All ' + D.posts.length], ['published', 'Published ' + pub.length], ['draft', 'Drafts ' + (D.posts.length - pub.length)]])}
        ${sel('fcat', [['all', 'All Categories']].concat(D.cats.map((c) => [c, c])), S.fcat, 'Filter by category', 190)}</div>
      ${table(['Post', 'Category', 'Status', 'Published', ['Read', 'num'], 'Updated', ''], L.map((p) => [
        `<div class="bgpt"><img class="bgth" src="${esc(/^\//.test(p.cover_thumb || '') ? SITE + p.cover_thumb : p.cover_thumb || 'data:,')}" alt="" width="96" height="54" loading="lazy"><div class="bgpx"><button class="lnk bgt" data-act="edit" data-id="${p.id}">${esc(p.title)}</button>${p.featured ? ' ' + b('Featured', 'sched') : ''}${p.confirms ? ' ' + b(p.confirms + ' To Confirm', 'draft') : ''}<div class="hint mono">/blog/${esc(p.slug)}</div></div></div>`,
        esc(p.category), stB(p), `<span class="hint nw">${p.published_at ? F.md(p.published_at) + ', ' + new Date(p.published_at).getFullYear() : '—'}</span>`, `<span class="nw">${p.read_min} min</span>`, `<span class="hint nw">${F.when(p.updated_at)}</span>`,
        `<span class="il nw">${p.status === 'published' ? `<a class="pill sm" href="${SITE}/blog/${encodeURIComponent(p.slug)}" target="_blank" rel="noopener">View ↗</a>` : `<a class="pill sm" href="${SITE}/blog/${encodeURIComponent(p.slug)}" target="_blank" rel="noopener" title="Staff can open drafts on the site">Preview ↗</a>`}<button class="pill sm" data-act="edit" data-id="${p.id}">${CAN ? 'Edit' : 'Open'}</button></span>`]), { empty: D.posts.length ? 'No posts match these filters.' : CAN ? 'No posts yet. Press New Post to write the first one.' : 'No posts yet.' })}</div>`;
  }

  // ---------- editor ----------
  const cnt = (v, n, warn) => { const l = String(v || '').length; return `<span class="hint bgcnt${l > (warn || n) ? ' over' : ''}">${l} / ${warn || n}</span>`; };
  const slugIssue = (e) => { const s = e.slug; if (!s) return 'Needs letters or numbers.'; if (RESERVED.includes(s)) return `"${s}" is reserved for the blog itself.`; const d = D.posts.find((p) => p.slug === s && String(p.id) !== String(e.id)); return d ? `Already used by "${d.title}".` : ''; };
  const coverIssue = (e) => (e.cover_url && !unsplashOk(e.cover_url) ? 'Use an Unsplash image address that starts with https://images.unsplash.com/.' : e.cover_url && !e.cover_credit.trim() ? 'Add the photo credit.' : '');
  // the branded cover, drawn by the server from the title, category and slug (the same drawing the website shows), a moment after typing stops
  let covT = null; let covSeq = 0; S.cov = { key: '', src: '' };
  const covKey = (e) => [e.title, e.category, e.slug].join('\n');
  const refreshCover = (now) => { clearTimeout(covT); const go = () => { const e = S.ed; if (!e || e.cover_style === 'photo') return; const key = covKey(e); if (S.cov.key === key) return; const seq = ++covSeq;
    F.api('/blog/cover-preview?' + new URLSearchParams({ title: e.title, cat: e.category, slug: e.slug })).then((r) => { if (seq !== covSeq) return; S.cov = { key, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.svg) }; root.querySelectorAll('#bpcov,[data-cov]').forEach((im) => { im.src = S.cov.src; im.classList.remove('ld'); }); }).catch(() => {}); };
    if (now) go(); else covT = setTimeout(go, 300); };
  const dlHref = (e) => '/api/admin/blog/cover-download?' + new URLSearchParams({ title: e.title, cat: e.category, slug: e.slug });
  function coverFig(e, cls) {
    if (e.cover_style !== 'photo') { if (S.cov.key !== covKey(e)) refreshCover(); return `<figure class="${cls || 'bpf'}"><img ${cls ? 'data-cov' : 'id="bpcov"'} class="gen${S.cov.src ? '' : ' ld'}" src="${S.cov.src || 'data:,'}" alt="Branded cover for this post" width="1600" height="900"></figure>`; }
    const c = e.cover_url && unsplashOk(e.cover_url) ? thumb(e.cover_url).replace('w=480', 'w=1200').replace('h=270', 'h=630') : '';
    return c ? `<figure class="${cls || 'bpf'}"><img src="${esc(c)}" alt="">${cls ? '' : `<figcaption>${esc(e.cover_credit)}</figcaption>`}</figure>` : `<p class="hint ${cls || 'bpf'}">Add the Unsplash photo address to see the cover.</p>`;
  }
  function preview(e) {
    const mins = Math.max(1, Math.round(wordsOf(e.body) / 225));
    return `<div class="bprev" aria-live="off"><div class="bpm"><span class="bpc">${esc(e.category || 'Category')}</span><span>${e.published_at ? F.md(e.published_at) : 'Today'}</span><span>${mins} min read</span></div>
      <h1 class="bph">${esc(e.title || 'Untitled Post')}</h1>${e.summary ? `<p class="bpl">${esc(e.summary)}</p>` : ''}<p class="bpa">${esc(e.author || 'FundedSky Team')}</p>
      ${coverFig(e)}
      <div class="bpb" id="bpbody">${S.prev.html || (e.body.trim() ? '<p class="hint">Rendering…</p>' : '<p class="hint">Start writing on the left. The preview shows the article as it looks on the website.</p>')}</div>${S.prev.err ? `<p class="drwerr">${esc(S.prev.err)}</p>` : ''}</div>`;
  }
  function vEdit() {
    if (D.error) return ph('Editor', esc(D.error));
    if (!S.ed) S.ed = blank();
    const e = S.ed; const ro = !CAN; const dis = ro || S.busy ? 'disabled' : ''; const si = slugIssue(e); const ci = coverIssue(e); const live = e.status === 'published';
    const head = ph(e.id ? (ro ? 'Read Post' : 'Edit Post') : 'New Post', e.id ? `${live ? 'Live at' : 'Draft for'} <span class="mono">/blog/${esc(e.slug)}</span>${e.dirty ? ' · <b class="warnt">Unsaved changes</b>' : ''}` : 'Write in markdown on the left; the preview on the right is how it looks on the website.',
      `<button class="pill" data-act="backList">← All Posts</button>${e.id ? `<a class="pill" href="${SITE}/blog/${encodeURIComponent(e.slug)}" target="_blank" rel="noopener">${live ? 'View on Site ↗' : 'Preview Draft ↗'}</a>` : ''}`);
    const f = (k, label, inner, hint) => `<div class="fl"><label for="be_${k}">${label}</label>${inner}${hint || ''}</div>`;
    const inp = (k, attrs) => `<input id="be_${k}" data-ed="${k}" value="${esc(e[k])}" ${attrs || ''} ${dis}>`;
    const form = `<div class="bgform fg">
      <div class="fl bgci"><label>Cover Image</label>
        <div class="bgcp">${coverFig(e, 'bgcf')}</div>
        <div class="bgrow"><span class="hint">${e.cover_style === 'photo' ? 'The Unsplash photo is the cover, with its credit.' : 'Made automatically from the title and category, in the FundedSky style. It updates as you type.'}</span></div>
        <div class="il bgcb">${e.cover_style === 'photo' ? '' : `<a class="pill" id="bgdl" href="${esc(dlHref(e))}" download="${esc(e.slug || 'cover')}.png">Download PNG</a>`}<button class="pill" data-act="cover" data-k="${e.cover_style === 'photo' ? 'brand' : 'photo'}" ${dis}>${e.cover_style === 'photo' ? 'Use Branded Cover' : 'Use a Photo Instead'}</button></div></div>
      ${e.cover_style !== 'photo' ? '' : `${f('cover_url', 'Cover Photo (Unsplash Only)', inp('cover_url', 'placeholder="https://images.unsplash.com/photo-…" inputmode="url"'), `<div class="bgrow"><span class="hint ${ci && e.cover_url && !unsplashOk(e.cover_url) ? 'bad' : ''}" id="be_coverh">${e.cover_url && !unsplashOk(e.cover_url) ? esc(ci) : 'Free Unsplash photos only. Copy the image address (images.unsplash.com).'}</span></div>`)}
      ${f('cover_credit', 'Photo Credit', inp('cover_credit', 'maxlength="140" placeholder="Photo by Jane Doe on Unsplash"'), `<div class="bgrow"><span class="hint ${e.cover_url && !e.cover_credit.trim() ? 'bad' : ''}" id="be_credith">${e.cover_url && !e.cover_credit.trim() ? 'Add the photo credit.' : 'Shows under the cover.'}</span></div>`)}`}
      ${f('title', 'Title', inp('title', 'maxlength="140" placeholder="How to Pass a Futures Evaluation"'), `<div class="bgrow">${cnt(e.title, 140, 70)}</div>`)}
      ${f('slug', 'Address (Slug)', `<div class="bgslug"><span class="mono">/blog/</span><input id="be_slug" data-ed="slug" value="${esc(e.slug)}" maxlength="80" class="mono" ${dis}></div>`, `<div class="bgrow"><span class="hint ${si ? 'bad' : ''}" id="be_slugh">${si ? esc(si) : e.slugAuto ? 'Made from the title. Edit it to choose your own.' : live ? 'Changing the address of a live post breaks links to the old one.' : 'Lowercase letters, numbers and dashes.'}</span></div>`)}
      ${f('summary', 'Summary', `<textarea id="be_summary" data-ed="summary" rows="3" maxlength="320" placeholder="One or two sentences for the blog cards and search results." ${dis}>${esc(e.summary)}</textarea>`, `<div class="bgrow"><span class="hint">Shows on the cards and under the title.</span>${cnt(e.summary, 320, 200)}</div>`)}
      <div class="two bgtwo">${f('category', 'Category', `<select id="be_category" data-ed="category" ${dis}>${D.cats.map((c) => `<option ${c === e.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`)}
        ${f('author', 'Author', inp('author', 'maxlength="80"'))}</div>
      <div class="srow bgfeat"><span>Featured<small class="hint" style="display:block;margin-top:2px">The newest featured post leads the blog page.</small></span><button class="sw ${e.featured ? 'on' : ''}" role="switch" aria-checked="${e.featured}" aria-label="Featured" data-act="feat" ${dis}></button></div>
      ${f('body', 'Article (Markdown)', `<textarea id="be_body" data-ed="body" class="bgbody mono" spellcheck="true" placeholder="## A Heading\n\nA paragraph with **bold**, *italic* and a [link](/rules).\n\n- A list item" ${dis}>${esc(e.body)}</textarea>`, `<div class="bgrow"><span class="hint">## heading · **bold** · *italic* · [link](/rules) · - list · 1. list · &gt; quote · | table |. HTML is not allowed.</span><span class="hint" id="be_wc">${wordsOf(e.body).toLocaleString('en-US')} words</span></div>`)}
      <h4 class="sh" style="margin:10px 0 0">Search Results</h4>
      ${f('seo_title', 'SEO Title', inp('seo_title', 'maxlength="70" placeholder="Leave empty to use the title"'), `<div class="bgrow"><span class="hint">Under 60 characters shows whole in Google.</span>${cnt(e.seo_title, 70, 60)}</div>`)}
      ${f('seo_description', 'SEO Description', `<textarea id="be_seo_description" data-ed="seo_description" rows="2" maxlength="170" placeholder="Leave empty to use the summary" ${dis}>${esc(e.seo_description)}</textarea>`, `<div class="bgrow"><span class="hint">Under 160 characters shows whole.</span>${cnt(e.seo_description, 170, 160)}</div>`)}
    </div>`;
    const nc = confirmsOf(e); const blk = nc ? ' disabled title="Resolve the [CONFIRM] notes first"' : '';
    const foot = ro ? '' : `<div class="bgbar"><span class="hint">${e.id ? (live ? 'Published ' + (e.published_at ? F.md(e.published_at) : '') : 'Draft, not on the website') : 'Not saved yet'}</span><span class="il">
      ${e.id ? '<button class="pill dng" data-act="del">Delete</button>' : ''}${live ? `<button class="pill" data-act="unpub">Unpublish</button><button class="pill pri" data-act="saveLive"${blk}>Save Changes</button>` : `<button class="pill" data-act="save">Save Draft</button><button class="pill pri" data-act="pub"${blk}>Publish</button>`}</span></div>`;
    return `${head}${roleNote()}${confirmNote(nc)}<div class="seg bgtabs" role="tablist" aria-label="Editor view"><button role="tab" aria-selected="${S.tab === 'write'}" class="${S.tab === 'write' ? 'on' : ''}" data-act="tab" data-k="write">Write</button><button role="tab" aria-selected="${S.tab === 'preview'}" class="${S.tab === 'preview' ? 'on' : ''}" data-act="tab" data-k="preview">Preview</button></div>
      <div class="bged tab-${S.tab}"><div class="card m0 bgw">${cb(form)}</div><div class="card m0 bgp"><div class="ch"><h3>Preview</h3><span class="lab">As on the website</span></div>${preview(e)}</div></div>${foot}`;
  }
  // the preview body comes from the server's renderer (the same one the website uses), a moment after typing stops
  let prevT = null; let prevSeq = 0;
  const refreshPrev = (now) => { clearTimeout(prevT); const go = () => { const e = S.ed; if (!e) return; if (!e.body.trim()) { S.prev = { html: '', read: 0, err: '' }; const el = root.querySelector('#bpbody'); if (el) el.innerHTML = '<p class="hint">Start writing on the left. The preview shows the article as it looks on the website.</p>'; return; }
    const seq = ++prevSeq; F.api('/blog/preview', { body: e.body }).then((r) => { if (seq !== prevSeq) return; S.prev = { html: r.html, read: r.read, err: '' }; const el = root.querySelector('#bpbody'); if (el) el.innerHTML = r.html; }).catch((x) => { if (seq !== prevSeq) return; S.prev.err = x.message; }); };
    if (now) go(); else prevT = setTimeout(go, 350); };
  // typing in the editor: keep the text, update the small hints in place, never redraw the board (the cursor and scroll stay put)
  root.addEventListener('input', (ev) => { const el = ev.target; const k = el.dataset && el.dataset.ed; if (!k || !S.ed || !CAN) return; const e = S.ed; e[k] = el.value; e.dirty = true;
    if (k === 'title' && e.slugAuto) { e.slug = slugify(e.title); const si = root.querySelector('#be_slug'); if (si) si.value = e.slug; }
    if (k === 'slug') { e.slugAuto = false; }
    const sh = root.querySelector('#be_slugh'); if (sh && (k === 'title' || k === 'slug')) { const iss = slugIssue(e); sh.textContent = iss || (e.slugAuto ? 'Made from the title. Edit it to choose your own.' : 'Lowercase letters, numbers and dashes.'); sh.classList.toggle('bad', !!iss); }
    if (k === 'cover_url' || k === 'cover_credit') { const ch = root.querySelector('#be_coverh'); const bad2 = e.cover_url && !unsplashOk(e.cover_url); if (ch) { ch.textContent = bad2 ? 'Use an Unsplash image address that starts with https://images.unsplash.com/.' : 'Free Unsplash photos only. Copy the image address (images.unsplash.com).'; ch.classList.toggle('bad', !!bad2); } const cr = root.querySelector('#be_credith'); if (cr) { const need = e.cover_url && !e.cover_credit.trim(); cr.textContent = need ? 'Add the photo credit.' : 'Shows under the cover.'; cr.classList.toggle('bad', !!need); } }
    const c = el.closest('.fl') && el.closest('.fl').querySelector('.bgcnt'); if (c) { const mx = +c.textContent.split('/')[1]; c.textContent = el.value.length + ' / ' + mx; c.classList.toggle('over', el.value.length > mx); }
    if (k === 'body') { const wc = root.querySelector('#be_wc'); if (wc) wc.textContent = wordsOf(e.body).toLocaleString('en-US') + ' words'; refreshPrev(); }
    if (['title', 'summary', 'body', 'seo_title', 'seo_description'].includes(k)) { const n = confirmsOf(e); const w = document.createElement('div'); w.innerHTML = confirmNote(n); const cn = root.querySelector('.bgconf'); if (cn) cn.replaceWith(w.firstElementChild);
      root.querySelectorAll('[data-act="pub"],[data-act="saveLive"]').forEach((bt) => { bt.disabled = !!n; if (n) bt.title = 'Resolve the [CONFIRM] notes first'; else bt.removeAttribute('title'); }); }
    if (['title', 'slug', 'category'].includes(k) && e.cover_style !== 'photo') { refreshCover(); const dl = root.querySelector('#bgdl'); if (dl) { dl.href = dlHref(e); dl.setAttribute('download', (e.slug || 'cover') + '.png'); } }
    // the preview header (title, summary, cover) follows on the next redraw; redraw it now only for those fields, keeping the body
    if (['title', 'summary', 'category', 'author', 'cover_url', 'cover_credit'].includes(k)) { const pv = root.querySelector('.bprev'); if (pv) { const w = document.createElement('div'); w.innerHTML = preview(e); pv.replaceWith(w.firstElementChild); } const cp = root.querySelector('.bgcp'); if (cp && e.cover_style === 'photo') cp.innerHTML = coverFig(e, 'bgcf'); }
  });
  root.addEventListener('change', (ev) => { const el = ev.target; if (el.dataset && el.dataset.ed === 'category' && S.ed) { S.ed.category = el.value; S.ed.dirty = true; const bc = root.querySelector('.bpc'); if (bc) bc.textContent = el.value; refreshCover(true); } });
  // Ctrl/Cmd+S saves (a draft as a draft; a live post asks first, like the button)
  document.addEventListener('keydown', (ev) => { if (!root.isConnected || !(ev.metaKey || ev.ctrlKey) || ev.key.toLowerCase() !== 's' || S.view !== 'edit' || !S.ed || !CAN) return; ev.preventDefault(); act(S.ed.status === 'published' ? 'saveLive' : 'save'); });
  // keeps the editor's cursor and scroll when a click redraws the board
  const keepEd = () => { const a = document.activeElement; const ta = root.querySelector('#be_body'); const st = { id: a && a.id, s: a && a.selectionStart, e2: a && a.selectionEnd, top: ta ? ta.scrollTop : 0 };
    Promise.resolve().then(() => { const t2 = root.querySelector('#be_body'); if (t2) t2.scrollTop = st.top; if (st.id && /^be_/.test(st.id)) { const el = root.querySelector('#' + st.id); if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(st.s, st.e2); } catch (x) { /* not text */ } } } }); };

  const payload = (status) => { const e = S.ed; return { title: e.title, slug: e.slug, summary: e.summary, body: e.body, category: e.category, cover_style: e.cover_style, cover_url: e.cover_url.trim(), cover_credit: e.cover_credit, author: e.author, featured: e.featured, seo_title: e.seo_title, seo_description: e.seo_description, status, was: e.was }; };
  // after a save: the board's list follows, the editor keeps the saved post, and the address says which post is open
  const took = (p, msg) => { const i = D.posts.findIndex((x) => x.id === p.id); if (i >= 0) D.posts[i] = p; else D.posts.unshift(p); D.posts.sort((a, c) => String(c.published_at || c.updated_at).localeCompare(String(a.published_at || a.updated_at))); S.ed = fromPost(p); S.busy = false; F.mark('edit?id=' + p.id); reloadActivity(); toast(msg); };
  const failed = (x) => { S.busy = false; toast(x.message); };
  const reloadActivity = () => F.api('/blog').then((r) => { D.activity = r.activity || []; if (S.view === 'activity') render(); }).catch(() => {});
  const send = (status, msg) => { const e = S.ed; S.busy = true; render(); return (e.id ? F.api('/blog/' + e.id, payload(status), 'PUT') : F.api('/blog', payload(status))).then((r) => took(r.post, msg)).catch(failed); };
  function act(a) {
    const e = S.ed; if (!e || !CAN || S.busy) return;
    if (a === 'save') return send('draft', 'Draft saved');
    if ((a === 'pub' || a === 'saveLive') && confirmsOf(e)) { toast('Resolve the [CONFIRM] notes before publishing.'); return; }
    if (a === 'pub') return F.confirm('Publish This Post', `"${e.title || 'Untitled'}" goes live at /blog/${e.slug}, in the sitemap, and on the home page while it is one of the three newest posts.`, 'Publish').then((y) => { if (y) send('published', 'Published. It is live on the blog.'); });
    if (a === 'saveLive') return F.confirm('Update the Live Post', `Your changes to "${e.title}" show on the website right away.`, 'Save Changes').then((y) => { if (y) send('published', 'Changes are live'); });
    if (a === 'unpub') { if (e.dirty) { toast('Save or undo your changes first, then unpublish.'); return; } return F.confirm('Unpublish This Post', `"${e.title}" comes off the blog, the home page and the sitemap. Links to /blog/${e.slug} show "not found" until it is published again.`, 'Unpublish', true).then((y) => { if (!y) return; S.busy = true; render(); F.api('/blog/' + e.id + '/unpublish', {}).then((r) => took(r.post, 'Unpublished. It is a draft again.')).catch(failed); }); }
    if (a === 'del') return F.confirm('Delete This Post', `"${e.title}" is deleted for good${e.status === 'published' ? ' and comes off the website' : ''}. This cannot be undone.`, 'Delete Post', true).then((y) => { if (!y) return; S.busy = true; render(); F.api('/blog/' + e.id, undefined, 'DELETE').then(() => { const id = e.id; D.posts = D.posts.filter((p) => p.id !== id); S.ed = null; S.busy = false; S.view = 'posts'; F.mark('posts'); reloadActivity(); toast('Post deleted'); }).catch(failed); });
  }
  const open = (id) => { const p = id != null ? postOf(id) : null; S.ed = p ? fromPost(p) : blank(); S.prev = { html: '', read: 0, err: '' }; S.tab = 'write'; S.view = 'edit'; F.mark(p ? 'edit?id=' + p.id : 'edit', true); refreshPrev(true); };
  // switching posts or leaving the editor with unsaved changes asks first
  const leave = (then) => { if (!dirtyEd()) { then(); return; } F.confirm('Discard Your Changes', `Your unsaved changes to "${S.ed.title || 'this post'}" are lost.`, 'Discard Changes', true).then((y) => { if (y) { S.ed.dirty = false; then(); render(); } }); };

  // ---------- categories ----------
  function vCats() {
    if (D.error) return ph('Categories', esc(D.error));
    const L = S.cats || D.cats.slice(); const n = (c) => D.posts.filter((p) => p.category === c).length;
    const rows = L.map((c, i) => `<div class="srow bgcat"><span class="il" style="flex:1"><input value="${esc(c)}" data-cat="${i}" maxlength="40" aria-label="Category name" ${CAN ? '' : 'disabled'}><span class="hint nw">${n(c)} ${n(c) === 1 ? 'post' : 'posts'}</span></span>${CAN ? `<span class="il"><button class="pill sm" data-act="catUp" data-k="${i}" ${i ? '' : 'disabled'} aria-label="Move up">↑</button><button class="pill sm" data-act="catDown" data-k="${i}" ${i < L.length - 1 ? '' : 'disabled'} aria-label="Move down">↓</button><button class="pill sm dng" data-act="catDel" data-k="${i}" ${n(c) ? 'disabled title="Move its posts to another category first"' : ''}>Remove</button></span>` : ''}</div>`).join('');
    return `${ph('Categories', 'The fixed list posts are filed under. They show on the blog as "Browse by Category", in this order, once they have a published post. A category in use cannot be removed or renamed until its posts move.')}${roleNote()}
      <div class="card m0">${cb(`<div class="fg">${rows}</div>${CAN ? `<div class="bgcatf"><button class="pill" data-act="catAdd">Add Category</button><span class="il">${S.cats ? '<button class="pill" data-act="catUndo">Undo</button>' : ''}<button class="pill pri" data-act="catSave" ${S.cats ? '' : 'disabled'}>Save Categories</button></span></div>` : ''}`)}</div>`;
  }
  root.addEventListener('input', (ev) => { const el = ev.target; if (el.dataset && el.dataset.cat != null && CAN) { S.cats = S.cats || D.cats.slice(); S.cats[+el.dataset.cat] = el.value; const sv = root.querySelector('[data-act="catSave"]'); if (sv) sv.disabled = false; } });

  // ---------- activity ----------
  const WHAT = { 'blog.create': 'Created', 'blog.update': 'Edited', 'blog.publish': 'Published', 'blog.unpublish': 'Unpublished', 'blog.delete': 'Deleted', 'blog.categories': 'Changed Categories', 'blog.seed': 'Added by the App' };
  function vActivity() {
    return `${ph('Activity', 'Every change to the blog, newest first: who did it and when. The same entries are in the audit log.')}
      <div class="card m0">${table(['When', 'Who', 'What', 'Post', 'Details'], (D.activity || []).map((a) => { const m = a.meta || {}; return [`<span class="hint nw">${F.when(a.at)}</span>`, esc(a.by), b(WHAT[a.action] || a.action, a.action === 'blog.delete' ? 'err' : a.action === 'blog.publish' ? 'live' : 'plain'), a.action === 'blog.categories' ? '<span class="hint">Category list</span>' : `<span class="mono">/blog/${esc(a.target)}</span>`, `<span class="hint">${esc(m.title || m.fix || (m.fields ? 'Changed ' + m.fields.join(', ').replace(/_/g, ' ') : m.now ? m.now.join(', ') : ''))}${m.was ? ' (was /blog/' + esc(m.was) + ')' : ''}</span>`]; }), { empty: 'No blog changes yet.' })}</div>`;
  }

  const APP = { title: 'Blog', stats: () => [['Published', D.posts.filter((p) => p.status === 'published').length], ['Drafts', D.posts.filter((p) => p.status !== 'published').length], ['Featured', D.posts.filter((p) => p.featured && p.status === 'published').length], ['Categories', D.cats.length]],
    areas: [{ h: 'Blog' }, { id: 'po', n: 'Posts', b: () => D.posts.filter((p) => p.status !== 'published').length || null, tabs: [['posts', 'All Posts']] }, { id: 'ed', n: 'Editor', tabs: [['edit', 'Editor']] }, { h: 'Setup' }, { id: 'ca', n: 'Categories', tabs: [['cats', 'Categories']] }, { id: 'ac', n: 'Activity', tabs: [['activity', 'Activity']] }],
    views: { posts: vPosts, edit: vEdit, cats: vCats, activity: vActivity },
    search: (q) => D.posts.filter((p) => (p.title + ' ' + p.slug).toLowerCase().includes(q.toLowerCase())).slice(0, 8).map((p) => [p.title, (p.status === 'published' ? 'Published' : 'Draft') + ' · ' + p.category, 'edit', String(p.id)]), searchPh: 'Find a Post',
    after: () => { const ta = root.querySelector('#be_body'); if (ta && !ta.dataset.sized) { ta.dataset.sized = '1'; } },
    click: (a, el, id, k) => { switch (a) {
      case 'newPost': leave(() => open(null)); return 1;
      case 'edit': S.gq = ''; leave(() => open(id)); return 1;
      case 'backList': leave(() => { S.view = 'posts'; F.mark('posts', true); }); return 1;
      case 'tab': S.tab = k; if (k === 'preview') refreshPrev(true); keepEd(); return 1;
      case 'feat': if (!CAN || !S.ed) return 0; S.ed.featured = !S.ed.featured; S.ed.dirty = true; keepEd(); return 1;
      case 'cover': if (!CAN || !S.ed || S.ed.cover_style === k) return 0; S.ed.cover_style = k === 'photo' ? 'photo' : 'brand'; S.ed.dirty = true; keepEd(); return 1;
      case 'save': case 'pub': case 'saveLive': case 'unpub': case 'del': act(a); return 0;
      case 'catAdd': S.cats = (S.cats || D.cats.slice()).concat(['']); return 1;
      case 'catDel': { const L = S.cats || D.cats.slice(); L.splice(+k, 1); S.cats = L; return 1; }
      case 'catUp': case 'catDown': { const L = S.cats || D.cats.slice(); const i = +k; const j = a === 'catUp' ? i - 1 : i + 1; if (j < 0 || j >= L.length) return 0; [L[i], L[j]] = [L[j], L[i]]; S.cats = L; return 1; }
      case 'catUndo': S.cats = null; return 1;
      case 'catSave': { const L = (S.cats || D.cats).map((x) => x.trim()).filter(Boolean); const gone = D.cats.filter((c) => !L.includes(c)); const added = L.filter((c) => !D.cats.includes(c));
        F.confirm('Save Categories', `${added.length ? 'Adds ' + added.join(', ') + '. ' : ''}${gone.length ? 'Removes ' + gone.join(', ') + '. ' : ''}The blog shows the new list right away.`, 'Save Categories').then((y) => { if (!y) return; F.api('/blog-categories', { cats: L }, 'PUT').then((r) => { D.cats = r.cats; S.cats = null; reloadActivity(); toast('Categories saved'); }).catch((x) => toast(x.message)); }); return 0; }
      default: return 0; } },
    route: (hv, P) => { if (hv === 'edit') { const p = P.id ? postOf(P.id) : null; if (dirtyEd()) { F.mark(S.ed.id ? 'edit?id=' + S.ed.id : 'edit'); return; } if (!S.ed || (p && String(S.ed.id) !== String(p.id)) || (!P.id && S.ed.id)) { S.ed = p ? fromPost(p) : blank(); S.prev = { html: '', read: 0, err: '' }; refreshPrev(true); } } } };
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
    if (APP.after) APP.after();
    if (S.focus) { const el = root.querySelector(`[data-key="${S.focus.k}"]`); if (el) { el.focus(); try { el.setSelectionRange(S.focus.s, S.focus.s); } catch (x) { /* not text */ } } S.focus = null; }
  }
  const setPath = (path, v) => { const ks = path.split('.'); let o = S; ks.slice(0, -1).forEach((k) => { o = o[k] = o[k] || {}; }); o[ks[ks.length - 1]] = v; };
  root.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-stop]')) return;
    const el = ev.target.closest('[data-act]'); if (!el || !root.contains(el)) return;
    if (el.tagName === 'INPUT' && el.type !== 'checkbox') return;
    const a = el.dataset.act, k = el.dataset.k, id = el.dataset.id;
    switch (a) {
      case 'go': F.markFrom(S.view); S.view = el.dataset.v; F.mark(S.view, true); S.drawer = null; S.gq = ''; break;
      case 'area': { const x = AREAS.find((y) => y.id === k); F.markFrom(S.view); S.view = lastTab[x.id] || x.tabs[0][0]; F.mark(S.view === 'edit' && S.ed && S.ed.id ? 'edit?id=' + S.ed.id : S.view, true); S.drawer = null; const m = root.querySelector('.main'); if (m) m.scrollTop = 0; break; }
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
    if (el.id === 'mnavsel') { const x = AREAS.find((y) => 'a:' + y.id === el.value); if (!x) return; F.markFrom(S.view); S.view = lastTab[x.id] || x.tabs[0][0]; F.mark(S.view === 'edit' && S.ed && S.ed.id ? 'edit?id=' + S.ed.id : S.view, true); S.drawer = null; render(); const m = root.querySelector('.main'); if (m) m.scrollTop = 0; return; }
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

