"""SkyX Glass X icons: the trading platform's favicons, app icons and phone header mark (served on the trade host only).

Option C "Glass X" (owner, Dec 28 2026): a frosted-glass tile with a white X over the blurred blue London photo, the same family
as the FS crystal mark (tools/brand/fsmark.py), which stays the icon everywhere else. Drawn like the design board
(/tmp/team/skyx-brand/work/icons.py, option C):
  - 512, 192, 180: full-bleed squares (iOS and Android round them), glass panel inset 10.5%.
  - 48 and the phone header mark (x-mark-56/84, 28 CSS px at 2x and 3x): rounded 22.5%, glass panel inset 8%.
  - x-word-48/72/96: the tile in the "sky" wordmark (1em, so 15 to 46 px): a brighter one-tile glass with a clear light edge and
    a white X about 60% of the tile.
  - 32 and 16: drawn simpler so the X reads: one glass tile on the calm (sky) top of the photo, a larger, heavier X
    (16 without the glass edge).
The X is set in Mona Sans 700 (server/assets/fonts/fs-cover-sans-700.ttf, OFL); the heavier small sizes add a stroke.

Usage: python3 tools/brand/skyxmark.py [--photo /home/claude/discord/photos/london1.jpg] [--out web/runtime] [--preview DIR]
  --photo: the London photo from the Discord kit (any format Chromium reads). The live files were drawn from the board's copy,
           /tmp/team/skyx-brand/work/city.webp (1600x600).
Writes: x-icon-512.png, x-icon-192.png, x-apple-touch-icon.png (180, flat), x-favicon-48/32/16.png, x-favicon.ico (16, 32, 48),
        x-favicon.svg (the rounded 48 look at 512, embedded), x-mark-56.png and x-mark-84.png.
"""
import argparse, base64, io, mimetypes, pathlib, struct
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
ap = argparse.ArgumentParser()
ap.add_argument('--photo', default='/home/claude/discord/photos/london1.jpg')
ap.add_argument('--out', default=str(ROOT / 'web' / 'runtime'))
ap.add_argument('--preview', default='')
ap.add_argument('--only', default='', help='write only the files whose name starts with this, e.g. x-word')
a = ap.parse_args()
photo = pathlib.Path(a.photo)
if not photo.is_file():
    raise SystemExit(f'photo not found: {photo} (pass --photo)')
b64 = lambda p: base64.b64encode(pathlib.Path(p).read_bytes()).decode()
PHOTO = f"data:{mimetypes.guess_type(str(photo))[0] or 'image/jpeg'};base64,{b64(photo)}"
FONT = f"@font-face{{font-family:SkyXMark;src:url(data:font/ttf;base64,{b64(ROOT / 'server/assets/fonts/fs-cover-sans-700.ttf')}) format('truetype');font-weight:700}}"


def html(n, look):
    """One icon at n px. look: 'glass' (photo, glass panel, X; full-bleed from 180 up), 'tab' (the same, always rounded with the
    48 px proportions) or 'small' (32, 16)."""
    base = f"""<!doctype html><html><head><style>{FONT}*{{margin:0;padding:0;box-sizing:border-box}}html,body{{background:transparent}}
#m{{position:relative;width:{n}px;height:{n}px;overflow:hidden;border-radius:{n * .225:.2f}px}}
b{{font-family:SkyXMark;font-weight:700;line-height:1;color:#F4F2F1}}</style></head><body>"""
    if look in ('glass', 'tab'):
        full = look == 'glass' and n >= 180
        i = n * (.105 if full else .08)
        p = n - 2 * i
        body = f"""<div id="m" style="{'border-radius:0' if full else ''}"><div style="position:absolute;inset:-{n * .08:.1f}px;background:url({PHOTO}) 50% 40%/auto 100%;filter:blur({n * .024:.2f}px) brightness(.74) saturate(1.1)"></div>
<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(8,8,10,.12),rgba(8,8,10,.28))"></div>
<div style="position:absolute;left:{i:.2f}px;top:{i:.2f}px;width:{p:.2f}px;height:{p:.2f}px;border-radius:{p * .2:.2f}px;background:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,.05));box-shadow:inset 0 0 0 {max(1, n / 256):.2f}px rgba(255,255,255,.24);display:grid;place-items:center">
<b style="font-size:{n * .46:.2f}px;transform:translateY({n * .006:.2f}px)">X</b></div></div>"""
    elif look == 'word':
        body = f"""<div id="m"><div style="position:absolute;inset:-{n * .2:.1f}px;background:url({PHOTO}) 50% 8%/auto 260%;filter:blur({n * .08:.2f}px) brightness(.95) saturate(1.2)"></div>
<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(124,196,255,.3),rgba(124,196,255,.1));box-shadow:inset 0 0 0 {n / 22:.2f}px rgba(255,255,255,.42);border-radius:{n * .225:.2f}px;display:grid;place-items:center">
<b style="font-size:{.82 * n:.2f}px;-webkit-text-stroke:{.012 * n:.3f}px #FFFFFF;color:#FFFFFF">X</b></div></div>"""
    else:
        tiny = n <= 16
        fs, stroke = (.86, .028) if tiny else (.7, .014)
        body = f"""<div id="m"><div style="position:absolute;inset:-{n * .2:.1f}px;background:url({PHOTO}) 50% 8%/auto 260%;filter:blur({n * .08:.2f}px) brightness(.66) saturate(1.1)"></div>
<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,.03));{'' if tiny else 'box-shadow:inset 0 0 0 1px rgba(255,255,255,.22);'}border-radius:{n * .225:.2f}px;display:grid;place-items:center">
<b style="font-size:{fs * n:.2f}px;-webkit-text-stroke:{stroke * fs * n:.3f}px #F4F2F1">X</b></div></div>"""
    return base + body + '</body></html>'


def shot(pg, n, look):
    """Drawn at ss times the size by CSS zoom, then scaled down (smooth photo, edges and X at every size)."""
    ss = 4 if n <= 96 else 2 if n <= 192 else 1
    pg.set_viewport_size({'width': n * ss, 'height': n * ss})
    pg.set_content(html(n, look).replace('#m{', f'#m{{zoom:{ss};'))
    pg.evaluate('document.fonts.ready')
    pg.wait_for_timeout(200)
    im = Image.open(io.BytesIO(pg.locator('#m').screenshot(omit_background=True))).convert('RGBA')
    return im.resize((n, n), Image.LANCZOS) if im.size[0] != n else im


PLAN = [('x-icon-512.png', 512, 'glass'), ('x-icon-192.png', 192, 'glass'), ('x-apple-touch-icon.png', 180, 'glass'),
        ('x-favicon-48.png', 48, 'glass'), ('x-favicon-32.png', 32, 'small'), ('x-favicon-16.png', 16, 'small'),
        ('x-mark-56.png', 56, 'glass'), ('x-mark-84.png', 84, 'glass'),
        ('x-word-48.png', 48, 'word'), ('x-word-72.png', 72, 'word'), ('x-word-96.png', 96, 'word')]
PLAN = [p for p in PLAN if p[0].startswith(a.only)]

with sync_playwright() as pw:
    br = pw.chromium.launch()
    pg = br.new_page()
    ims = {name: shot(pg, n, look) for name, n, look in PLAN}
    svg512 = None if a.only else shot(pg, 512, 'tab')
    br.close()

out = pathlib.Path(a.preview) if a.preview else pathlib.Path(a.out)
out.mkdir(parents=True, exist_ok=True)
for name, im in ims.items():
    # iOS shows transparency as black: the apple-touch icon is saved flat
    (im.convert('RGB') if name == 'x-apple-touch-icon.png' else im).save(out / name, optimize=True)
if a.only:
    print('wrote', ', '.join(sorted(ims)), 'to', out)
    raise SystemExit
# x-favicon.ico: the 16, 32 and 48 PNGs as they are (each size keeps its own drawing)
pngs = []
for k in ('x-favicon-16.png', 'x-favicon-32.png', 'x-favicon-48.png'):
    b = io.BytesIO(); ims[k].save(b, 'PNG', optimize=True); pngs.append((ims[k].width, b.getvalue()))
head, body, off = bytearray(struct.pack('<HHH', 0, 1, len(pngs))), b'', 6 + 16 * len(pngs)
for w, d in pngs:
    head += struct.pack('<BBBBHHII', w, w, 0, 0, 1, 32, len(d), off + len(body)); body += d
(out / 'x-favicon.ico').write_bytes(bytes(head) + body)
# x-favicon.svg (for anything that links it): the rounded tab look at 512, embedded
buf = io.BytesIO(); svg512.save(buf, 'PNG', optimize=True)
(out / 'x-favicon.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
                                   f'<image width="512" height="512" href="data:image/png;base64,{base64.b64encode(buf.getvalue()).decode()}"/></svg>')
print('wrote', ', '.join(sorted(ims)) + ', x-favicon.ico, x-favicon.svg', 'to', out)
