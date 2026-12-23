#!/usr/bin/env python3
"""Risk › Alerts: Close Accounts sets the alert's state from the server's answers, not from the screen's twoClose switch.

Against a lane server (FS_PORT 8101-8199) with its own database (FS_DB, e.g. fs_review_notes), as the risk session qarisktok.
The breach calls and the alert save are answered in the browser (route), so no account is closed and nothing is saved:
  - twoClose off on the screen, server answers { second: true }  -> alert saved as 'second' (waiting for a second person)
  - twoClose on on the screen, server closes the accounts         -> alert saved as 'confirmed'
  FS_PORT=8101 FS_DB=fs_review_notes python3 tools/qa/risk_close_state.py
"""
import asyncio, json, os, re, subprocess, sys
from playwright.async_api import async_playwright

PORT = int(os.environ.get('FS_PORT', '0')); DB = os.environ.get('FS_DB', '')
if not (8101 <= PORT <= 8199) or not re.fullmatch(r'fs_[a-z0-9_]+', DB):
    sys.exit('Set FS_PORT (8101-8199) and FS_DB (fs_<lane>).')
SHOTS = os.environ.get('SHOTS', '')

def psql(sql):
    return subprocess.run(['psql', '-h', '/tmp', '-p', '5433', '-U', 'postgres', DB, '-Atc', sql], capture_output=True, text=True, check=True).stdout.strip()

def open_alert():
    rows = psql("SELECT e->>'id' FROM kv, jsonb_array_elements(v) e WHERE k='store.risk.alerts' AND NOT COALESCE((e->>'gone')::boolean, false) AND e->>'st' IN ('new','investigating') AND jsonb_array_length(COALESCE(e->'accts','[]'::jsonb)) > 0 LIMIT 1")
    if not rows: sys.exit('No open alert with accounts in ' + DB)
    return rows

async def scenario(br, alert, two_close, answer, want):
    psql("DELETE FROM kv WHERE k='store.risk.settings'") if two_close is None else psql("INSERT INTO kv(k,v) VALUES('store.risk.settings', '%s') ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v" % json.dumps({'twoClose': two_close}))
    ctx = await br.new_context(viewport={'width': 1440, 'height': 900})
    await ctx.add_cookies([{'name': 'fs_sess', 'value': 'qarisktok', 'domain': '.fundedsky.localhost', 'path': '/'}])
    saved = []; breaches = []
    async def on_breach(route):
        breaches.append(route.request.url); await route.fulfill(status=200, content_type='application/json', body=json.dumps(answer))
    async def on_save(route):
        if route.request.method == 'PUT': saved.append(json.loads(route.request.post_data or '{}')); await route.fulfill(status=200, content_type='application/json', body='{"ok":true}')
        else: await route.continue_()
    async def on_audit(route): await route.fulfill(status=200, content_type='application/json', body='{"ok":true}')
    await ctx.route(re.compile(r'.*/api/admin/accounts/[^/]+/breach$'), on_breach)
    await ctx.route(re.compile(r'.*/api/admin/store/risk\.alerts$'), on_save)
    await ctx.route(re.compile(r'.*/api/admin/audit$'), on_audit)
    pg = await ctx.new_page()
    await pg.goto(f'http://admin.fundedsky.localhost:{PORT}/risk#alerts?alert={alert}')
    await pg.wait_for_selector(f'[data-act="alertDo"][data-k="close"][data-id="{alert}"]', timeout=20000)
    await pg.click(f'[data-act="alertDo"][data-k="close"][data-id="{alert}"]')
    await pg.click('.fsask [data-ask="ok"]')
    for _ in range(50):
        if saved: break
        await pg.wait_for_timeout(100)
    if SHOTS: await pg.screenshot(path=os.path.join(SHOTS, f'risk-close-{want}.png'))
    await ctx.close()
    assert breaches, 'the breach call was made'
    assert saved, 'the alerts were saved'
    st = next((x.get('st') for x in saved[-1]['value'] if x.get('id') == alert), None)
    assert st == want, f'twoClose={two_close} answer={answer}: saved {st}, want {want}'
    print(f'ok - twoClose {two_close}, server {"queued" if answer.get("second") else "closed"}: alert saved as {st}')

async def main():
    alert = open_alert(); before = psql("SELECT v FROM kv WHERE k='store.risk.settings'")
    try:
        async with async_playwright() as p:
            br = await p.chromium.launch(args=['--host-resolver-rules=MAP *.fundedsky.localhost 127.0.0.1, MAP fundedsky.localhost 127.0.0.1'])
            await scenario(br, alert, False, {'second': True, 'msg': 'Sent for a second approval. Another person can approve it in Team > Approvals.'}, 'second')
            await scenario(br, alert, None, {'ok': True}, 'confirmed')
            await br.close()
    finally:
        if before: psql("INSERT INTO kv(k,v) VALUES('store.risk.settings', '%s') ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v" % before.replace("'", "''"))
        else: psql("DELETE FROM kv WHERE k='store.risk.settings'")

asyncio.run(main())
