"""Renders every email design to PNGs through the Back Office preview (POST /api/admin/emails/preview, the exact HTML the server
sends, with the board's sample values), at 600 px (desktop) and 375 px (phone) wide, and records which hero object each one shows.
Two campaign previews are added (a news campaign without a promo, and one with a promo), since campaigns use the same render.
Local copy or a lane only. Email is never sent: the preview endpoint only renders.
Usage: python3 -I tools/mail/sheet.py <port> <admin-session-token> <out-dir>
Writes <out-dir>/<key>-600.png, <key>-375.png and <out-dir>/index.json ({key: {hero, subject}})."""
import json
import os
import re
import sys
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
CAMPAIGNS = {
    'campaign-news': {'subject': 'A note from FundedSky', 'body': {'headline': 'Something to Share', 'intro': 'Sample campaign text for the preview.', 'cta': {'label': 'Read More', 'url': '/'}}},
    'campaign-promo': {'subject': 'A sale on evaluations', 'promo': 'BLACKFRIDAY', 'body': {'headline': 'On Every Evaluation', 'intro': 'Sample campaign text for the preview.', 'cta': {'label': 'Shop the Sale', 'url': '/'}}},
}


def main():
    port, tok, out = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(out, exist_ok=True)
    keys = list(json.load(open(os.path.join(ROOT, 'server', 'emaildefs.json'), encoding='utf-8'))['E'].keys())
    host = f'http://admin.fundedsky.localhost:{port}'
    # urllib resolves *.localhost itself on most systems; the Host header is what the server routes on
    def post(path, body):
        req = urllib.request.Request(f'http://127.0.0.1:{port}{path}', data=json.dumps(body).encode(), method='POST',
                                     headers={'content-type': 'application/json', 'cookie': f'fs_sess={tok}', 'host': f'admin.fundedsky.localhost:{port}'})
        return json.load(urllib.request.urlopen(req))
    pages = {}
    for k in keys:
        pages[k] = post('/api/admin/emails/preview', {'key': k})['html']
    for k, d in CAMPAIGNS.items():
        pages[k] = post('/api/admin/campaigns/preview', {'draft': d})['html']
    index = {}
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--host-resolver-rules=MAP *.fundedsky.localhost 127.0.0.1, MAP fundedsky.localhost 127.0.0.1'])
        for w in (600, 375):
            pg = b.new_page(viewport={'width': w, 'height': 800})
            for k, html in pages.items():
                pg.set_content(html, wait_until='load')
                pg.wait_for_timeout(20)
                pg.screenshot(path=os.path.join(out, f'{k}-{w}.png'), full_page=True)
                m = re.search(r'/static/mail/h/([\w-]+)\.jpg', html)
                t = re.search(r'<title>(.*?)</title>', html)
                index[k] = {'hero': m.group(1) if m else '', 'title': t.group(1) if t else ''}
            pg.close()
        b.close()
    json.dump(index, open(os.path.join(out, 'index.json'), 'w'), indent=1)
    print(len(index), 'emails rendered to', out, 'via', host)


if __name__ == '__main__':
    main()
