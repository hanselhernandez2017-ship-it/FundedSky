# Link crawler: visits every page reachable by links as guest, trader and admin on the local subdomain stack
# (start it with tools/dev/up.sh), and lists pages that 404, throw JS errors, fail an API call or show error text.
# Usage: python3 tools/qa/crawl.py      -> summary on screen, full result in /tmp/crawl/result.json
# Known harmless: /api/cart/price 400 for a trader who already used a promo.
import asyncio, json, sys, re
from urllib.parse import urljoin, urlparse, urldefrag
from playwright.async_api import async_playwright
BASE='fundedsky.localhost'
# session tokens for the local database: FS_TRADER_TOKEN / FS_ADMIN_TOKEN, or see tools/dev/test-sessions.local.md
import os
ROLES={'guest':None,'trader':os.environ.get('FS_TRADER_TOKEN',''),'admin':os.environ.get('FS_ADMIN_TOKEN','')}
if not ROLES['trader'] or not ROLES['admin']: sys.exit('Set FS_TRADER_TOKEN and FS_ADMIN_TOKEN (see tools/dev/test-sessions.local.md)')
START={'guest':['http://fundedsky.localhost/','http://app.fundedsky.localhost/login','http://app.fundedsky.localhost/signup','http://checkout.fundedsky.localhost/'],
       'trader':['http://app.fundedsky.localhost/','http://checkout.fundedsky.localhost/','http://fundedsky.localhost/'],
       'admin':['http://admin.fundedsky.localhost/']}
SKIP=re.compile(r'logout|/api/|\.(pdf|csv|zip|png|jpg|svg|ico)(\?|$)|/static/')
def ours(u): h=urlparse(u).hostname or ''; return h==BASE or h.endswith('.'+BASE)
async def run(role, out):
    async with async_playwright() as p:
        b=await p.chromium.launch(args=['--host-resolver-rules=MAP *.fundedsky.localhost 127.0.0.1, MAP fundedsky.localhost 127.0.0.1'])
        c=await b.new_context(viewport={'width':1366,'height':900})
        if ROLES[role]: await c.add_cookies([{'name':'fs_sess','value':ROLES[role],'domain':'.'+BASE,'path':'/'}])
        await c.add_init_script("window.FSWELCOME_PREVIEW=1")
        seen={}; q=[(u,'(start)') for u in START[role]]; ext=set(); prodlinks=[]
        while q and len(seen)<400:
            u,src=q.pop(0); u=urldefrag(u)[0]
            if u in seen or SKIP.search(u): continue
            pg=await c.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)[:160]))
            bad=[]; pg.on('response',lambda r: bad.append(f'{r.status} {r.url}') if r.status>=400 and ours(r.url) and '/api/' in r.url else None)
            try:
                r=await pg.goto(u,wait_until='domcontentloaded',timeout=20000); await pg.wait_for_timeout(1800)
                st=r.status if r else 0; fin=pg.url
                txt=(await pg.evaluate("document.body?document.body.innerText.slice(0,4000):''"))
                nf=bool(re.search(r"\b(Page Not Found|Not Found|Cannot GET|Something went wrong|Could not load)\b",txt))
                links=await pg.evaluate("[...document.querySelectorAll('a[href]')].map(a=>[a.href,(a.innerText||a.getAttribute('aria-label')||'').trim().slice(0,50)])")
            except Exception as e:
                st=-1; fin=u; nf=False; links=[]; errs.append('LOAD '+str(e)[:120])
            seen[u]={'src':src,'status':st,'final':fin,'notfound':nf,'errors':errs[:3],'api_fail':bad[:5]}
            for h,t in links:
                h=urldefrag(h)[0]
                if h.startswith('http') and not ours(h):
                    if re.search(r'fundedsky\.com',h): prodlinks.append([u,h,t])
                    else: ext.add(h)
                    continue
                if h.startswith('http') and h not in seen: q.append((h,f'{u} [{t}]'))
            await pg.close()
        await b.close()
        out[role]={'pages':seen,'external':sorted(ext),'hardcoded_live':prodlinks}
async def main():
    out={}; await asyncio.gather(*[run(r,out) for r in ROLES]); import os; os.makedirs('/tmp/crawl',exist_ok=True); json.dump(out,open('/tmp/crawl/result.json','w'),indent=1)
    for r,v in out.items():
        P=v['pages']; print(f'== {r}: {len(P)} pages')
        for u,x in P.items():
            if x['status']>=400 or x['status']<=0 or x['notfound'] or x['errors'] or x['api_fail']: print(' BAD',x['status'],u,'->',x['final'] if x['final']!=u else '', 'NF' if x['notfound'] else '', x['errors'][:1], x['api_fail'][:2], '\n     from', x['src'][:140])
        print(' hardcoded live links:',len(v['hardcoded_live']))
asyncio.run(main())
