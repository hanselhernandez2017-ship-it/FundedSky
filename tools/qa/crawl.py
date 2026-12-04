# Link crawler: visits every page reachable by links as guest, trader and admin on the local subdomain stack
# (start it with tools/dev/up.sh), and lists pages that 404, throw JS errors, fail an API call or show error text.
# Usage: python3 tools/qa/crawl.py      -> summary on screen, full result in /tmp/crawl/result.json
# In a lane (docs/lanes.md): FS_PORT=<lane port> python3 tools/qa/crawl.py   (result in /tmp/crawl-<port>/)
# Known harmless: /api/cart/price 400 for a trader who already used a promo.
import asyncio, json, sys, re
from urllib.parse import urljoin, urlparse, urldefrag
from playwright.async_api import async_playwright
BASE='fundedsky.localhost'
# session tokens for the local database: FS_TRADER_TOKEN / FS_ADMIN_TOKEN, or see tools/dev/test-sessions.local.md
import os
FSP=os.environ.get('FS_PORT','').strip()
if FSP and not (FSP.isdigit() and 1<=int(FSP)<=65535): sys.exit('FS_PORT must be a port number, for example 8101')
PORT=(':'+FSP) if FSP and FSP!='80' else ''
ROLES={'guest':None,'trader':os.environ.get('FS_TRADER_TOKEN',''),'admin':os.environ.get('FS_ADMIN_TOKEN','')}
if not ROLES['trader'] or not ROLES['admin']: sys.exit('Set FS_TRADER_TOKEN and FS_ADMIN_TOKEN (see tools/dev/test-sessions.local.md)')
# trade. (FundedSky Trade) is reached by address only, so it is a start page for guests and traders
START={'guest':['http://fundedsky.localhost/','http://app.fundedsky.localhost/login','http://app.fundedsky.localhost/signup','http://checkout.fundedsky.localhost/','http://trade.fundedsky.localhost/','http://trade.fundedsky.localhost/XYZ-GOLD-PERP'],
       'trader':['http://app.fundedsky.localhost/','http://checkout.fundedsky.localhost/','http://fundedsky.localhost/','http://trade.fundedsky.localhost/','http://trade.fundedsky.localhost/ETH-PERP'],
       'admin':['http://admin.fundedsky.localhost/']}
if PORT: START={r:[u.replace('.localhost/','.localhost'+PORT+'/') for u in v] for r,v in START.items()}
OUT='/tmp/crawl'+('-'+PORT[1:] if PORT else '')
SKIP=re.compile(r'logout|/api/|\.(pdf|csv|zip|png|jpg|svg|ico)(\?|$)|/static/')
# our host on the port being crawled (a lane crawl stays on its lane, not the main server on :80)
def ours(u):
    x=urlparse(u); h=x.hostname or ''
    try: pt=x.port or 80
    except ValueError: return False
    return (h==BASE or h.endswith('.'+BASE)) and pt==(int(PORT[1:]) if PORT else 80)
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
    out={}; await asyncio.gather(*[run(r,out) for r in ROLES]); import os; os.makedirs(OUT,exist_ok=True); json.dump(out,open(OUT+'/result.json','w'),indent=1)
    for r,v in out.items():
        P=v['pages']; print(f'== {r}: {len(P)} pages')
        for u,x in P.items():
            if x['status']>=400 or x['status']<=0 or x['notfound'] or x['errors'] or x['api_fail']: print(' BAD',x['status'],u,'->',x['final'] if x['final']!=u else '', 'NF' if x['notfound'] else '', x['errors'][:1], x['api_fail'][:2], '\n     from', x['src'][:140])
        print(' hardcoded live links:',len(v['hardcoded_live']))
asyncio.run(main())
