"""The thin line icons of the trader emails (design E, Minimal): one per family, per key email, per alert level and per medal.
Drawn as SVG on a 48 grid (1.6 stroke, round caps, design-system icon style), rendered in Chromium at 2x (96x96 PNG, shown at
48px) into web/runtime/mail/e/. The build copies them to /static/mail/e/, and server/mail.js (ICONS) links them.
Run from anywhere:  python3 -I tools/mail/icons.py   (needs Python Playwright and Pillow). Each file must stay under 10 KB."""
import io, os
from PIL import Image
from playwright.sync_api import sync_playwright

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'web', 'runtime', 'mail', 'e')
os.makedirs(OUT, exist_ok=True)

BLUE, GREEN, AMBER, RED, GREY = '#1C84DE', '#0A7449', '#8F5E00', '#BF2A3B', '#6E7580'
# competition medals: the trophy metals of the trader app (disc fill, line). Gold is only ever the 1st place medal.
METAL = {'gold': ('#F5C04E', '#8A5A0B'), 'silver': ('#CDD3DE', '#4F5766'), 'bronze': ('#D99560', '#6E3A18')}
DOT = lambda col, y: f'<circle cx="24" cy="{y}" r="1.3" fill="{col}" stroke="none"/>'
MEDAL = '<path d="M17 6l4 12M31 6l-4 12M17 6h14"/><circle cx="24" cy="30" r="12"{fill}/><circle cx="24" cy="30" r="8.5" stroke-width="1.2"/>'
NUM = {1: '<path d="M22 26.6l2.6-2v11" stroke-width="1.6"/>',
       2: '<path d="M21.6 27.6c.4-1.3 1.4-2 2.6-2 1.5 0 2.5 1 2.5 2.3 0 2.4-5 3.6-5 6.3h5" stroke-width="1.5"/>',
       3: '<path d="M21.6 26.8c.6-1 1.5-1.4 2.6-1.4 1.5 0 2.5.9 2.5 2.1 0 1.3-1.1 2.1-2.7 2.1 1.8 0 3 .9 3 2.4s-1.2 2.5-2.9 2.5c-1.3 0-2.3-.5-2.8-1.5" stroke-width="1.5"/>'}

ICONS = {
    # families
    'receipt': (BLUE, '<path d="M13 6h22v36l-3.7-2.6-3.6 2.6-3.7-2.6-3.7 2.6-3.6-2.6L13 42z"/><path d="M18 15h12M18 21h12M18 27h7"/><path d="M27 31.5l2.2 2.2 4.3-4.6"/>'),
    'update': (BLUE, '<path d="M14 34h20l-2.6-3.6V22a7.4 7.4 0 0 0-14.8 0v8.4z"/><path d="M21 38.5a3 3 0 0 0 6 0"/><path d="M24 11.6v3"/>'),
    'milestone': (GREEN, '<circle cx="24" cy="24" r="17"/><path d="M16.5 24.5l5 5 10-11"/>'),
    'security': (BLUE, '<path d="M24 6l14 5v11c0 9.5-6 16.5-14 20-8-3.5-14-10.5-14-20V11z"/><circle cx="24" cy="21" r="3"/><path d="M24 24v6"/>'),
    'offer': (BLUE, '<path d="M7 25.5V9a2 2 0 0 1 2-2h16.5L42 23.5 25.5 40z"/><circle cx="15" cy="15" r="2.6"/><path d="M21 31l10-10M22.5 23.5h.01M29.5 29h.01"/>'),
    'competition': (BLUE, '<path d="M12 42V7"/><path d="M12 8h23l-4.5 7 4.5 7H12"/>'),
    # alerts: the same calm circle, tinted by level (heads-up blue with an i, warning amber, account decision red)
    'alert-info': (BLUE, '<circle cx="24" cy="24" r="17"/><path d="M24 22v10"/>' + DOT(BLUE, 16.6)),
    'alert-warn': (AMBER, '<circle cx="24" cy="24" r="17"/><path d="M24 15v11"/>' + DOT(AMBER, 31.6)),
    'alert-closed': (RED, '<circle cx="24" cy="24" r="17"/><path d="M24 15v11"/>' + DOT(RED, 31.6)),
    # key emails
    'welcome': (BLUE, '<path d="M6 34h36"/><path d="M14 34a10 10 0 0 1 20 0"/><path d="M24 14v5M11.5 19.5l3.4 3.4M36.5 19.5l-3.4 3.4M6.5 28h4M37.5 28h4"/><path d="M17 40h14"/>'),
    'limit': (AMBER, '<path d="M8 32a16 16 0 0 1 32 0"/><path d="M24 32l9-9"/><circle cx="24" cy="32" r="2"/><path d="M12.4 22.7l2 1.2M24 16v2.4M35.6 22.7l-2 1.2"/><path d="M8 38h32"/>'),
    'payout': (GREEN, '<rect x="6" y="14" width="36" height="20" rx="3"/><circle cx="24" cy="24" r="4.6"/><path d="M11.5 19.5h.01M36.5 28.5h.01"/>'),
    'certificate': (GREEN, '<circle cx="24" cy="19" r="11"/><circle cx="24" cy="19" r="7" stroke-width="1.2"/><path d="M17.5 27.8L15 42l9-4.2 9 4.2-2.5-14.2"/>'),
    'support': (BLUE, '<path d="M8 12a4 4 0 0 1 4-4h24a4 4 0 0 1 4 4v16a4 4 0 0 1-4 4H20l-8 7v-7a4 4 0 0 1-4-4z"/><path d="M15 17h18M15 23h12"/>'),
    'medal': (GREY, MEDAL.format(fill='')),
}
for n, m in ((1, 'gold'), (2, 'silver'), (3, 'bronze')):
    fill, line = METAL[m]
    ICONS['medal-' + m] = (line, MEDAL.format(fill=f' fill="{fill}"') + NUM[n])


def svg(col, body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 48 48" fill="none" stroke="{col}" '
            f'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">{body}</svg>')


if __name__ == '__main__':
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_page(viewport={'width': 96, 'height': 96})
        for k, (col, body) in ICONS.items():
            pg.set_content(f'<html><body style="margin:0;background:transparent">{svg(col, body)}</body></html>')
            png = pg.screenshot(omit_background=True, clip={'x': 0, 'y': 0, 'width': 96, 'height': 96})
            path = os.path.join(OUT, k + '.png')
            Image.open(io.BytesIO(png)).save(path, 'PNG', optimize=True)
            kb = os.path.getsize(path) / 1024
            assert kb < 10, (k, kb)
            print(f'{k:14s} {kb:4.1f} KB')
        b.close()
