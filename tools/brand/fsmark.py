"""FundedSky crystal (glass) FS mark: favicons, app icons and the dashboard sidebar mark.

The "A Glass" design from the Discord kit, as a square: a frosted-glass rounded square with a white "FS" over the blurred
blue London photo (Unsplash, from the Discord kit). 512, 192 and 180 are full-bleed squares (iOS and Android round them).
Small sizes are drawn simpler so FS stays legible: 48 and the sidebar have rounded corners and a thin photo rim; 32 and 16 are
a single glass tile on the calm (sky) part of the photo with a heavier, larger FS (16 without the glass edge).

Usage: python3 tools/brand/fsmark.py [--kit /home/claude/discord] [--out web/runtime]
Writes: icon-512.png, icon-192.png, apple-touch-icon.png (180), favicon-48/32/16.png, favicon.ico (16, 32, 48),
        favicon.svg (the 512 PNG embedded), fs-mark-64.png and fs-mark-96.png (sidebar, 32 CSS px at 2x and 3x).
"""
import argparse, base64, io, pathlib, struct
from PIL import Image
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--kit', default='/home/claude/discord')
ap.add_argument('--out', default=str(pathlib.Path(__file__).resolve().parents[2] / 'web' / 'runtime'))
ap.add_argument('--preview', default='')
a = ap.parse_args()
KIT, OUT = pathlib.Path(a.kit), pathlib.Path(a.out)
b64 = lambda p: base64.b64encode(pathlib.Path(p).read_bytes()).decode()
MONA = b64(next(KIT.glob('pkg_*mona*/files/mona-sans-latin-standard-normal.woff2')))
PHOTO = 'data:image/jpeg;base64,' + b64(KIT / 'photos' / 'london1.jpg')

# Looks, all sizes as fractions of the icon's side.
#   corner: outer corner radius (0 = full-bleed square, for iOS/Android which mask it themselves)
#   inset: gap between the edge and the glass panel; prad: panel radius (of the panel side)
#   fs/wt/ls: FS font size, weight, letter spacing; dim: photo brightness; edge: panel border alpha
FULL = dict(corner=0, inset=.105, prad=.2, fs=.4, wt=680, ls=-.035, blur=.024, dim=.72, edge=.2, top=.12, bot=.05, shade=.3, drop=.45)
TAB = dict(corner=.22, inset=.08, prad=.2, fs=.44, wt=700, ls=-.03, blur=.03, dim=.75, edge=.3, top=.12, bot=.05, shade=.25, drop=0)
SMALL = dict(corner=.2, inset=.0, prad=.2, fs=.56, wt=760, ls=-.02, blur=.08, dim=.62, edge=.22, top=.1, bot=.03, shade=.4, drop=0, pos='50% 12%')
TINY = dict(SMALL, fs=.66, wt=820, ls=.03, edge=0, shade=.25)


def html(n, L):
    c, i = L['corner'] * n, L['inset'] * n
    p = n - 2 * i
    edge = f"box-shadow:inset 0 0 0 {max(1, n / 256):.2f}px rgba(255,255,255,{L['edge']})" + (f",0 {n * .03:.1f}px {n * .08:.1f}px rgba(0,0,0,{L['drop']})" if L['drop'] else '') + ';' if L['edge'] else ''
    return f"""<!doctype html><html><head><style>
@font-face{{font-family:Mona;src:url(data:font/woff2;base64,{MONA}) format('woff2');font-weight:200 900}}
*{{margin:0;padding:0;box-sizing:border-box}}html,body{{background:transparent}}
#m{{position:relative;width:{n}px;height:{n}px;overflow:hidden;border-radius:{c:.2f}px}}
.ph{{position:absolute;inset:-{n * .08:.1f}px;background:url({PHOTO}) {L.get('pos', 'center')}/cover;filter:blur({L['blur'] * n:.2f}px) brightness({L['dim']}) saturate(1.1)}}
.sh{{position:absolute;inset:0;background:linear-gradient(180deg,rgba(8,8,10,.12),rgba(8,8,10,{L['shade']}))}}
.g{{position:absolute;left:{i:.2f}px;top:{i:.2f}px;width:{p:.2f}px;height:{p:.2f}px;border-radius:{L['prad'] * p if L['inset'] else c:.2f}px;
  background:linear-gradient(180deg,rgba(255,255,255,{L['top']}),rgba(255,255,255,{L['bot']}));{edge}
  display:flex;align-items:center;justify-content:center}}
.g b{{font:{L['wt']} {L['fs'] * n:.2f}px/1 Mona;letter-spacing:{L['ls']}em;color:#F4F2F1;transform:translateY({n * .004:.2f}px)}}
</style></head><body><div id="m"><div class="ph"></div><div class="sh"></div><div class="g"><b>FS</b></div></div></body></html>"""


def shot(pg, n, L, ss):
    """Render at ss times the size, then scale down (smooth photo and edges at every size)."""
    pg.set_viewport_size({'width': n * ss, 'height': n * ss})
    pg.set_content(html(n * ss, L))
    pg.evaluate('document.fonts.ready')
    pg.wait_for_timeout(150)
    im = Image.open(io.BytesIO(pg.locator('#m').screenshot(omit_background=True))).convert('RGBA')
    return im.resize((n, n), Image.LANCZOS) if ss > 1 else im


PLAN = [('icon-512.png', 512, FULL), ('icon-192.png', 192, FULL), ('apple-touch-icon.png', 180, FULL),
        ('favicon-48.png', 48, TAB), ('favicon-32.png', 32, SMALL), ('favicon-16.png', 16, TINY),
        ('fs-mark-64.png', 64, TAB), ('fs-mark-96.png', 96, TAB), ('fs-tab-512.png', 512, TAB)]

with sync_playwright() as pw:
    br = pw.chromium.launch()
    pg = br.new_page()
    ims = {}
    for name, n, L in PLAN:
        # 16 px is drawn at its own size so the browser hints the FS; the rest are drawn large and scaled down
        ims[name] = shot(pg, n, L, 1 if n >= 180 or n == 16 else 8)
    br.close()

out = pathlib.Path(a.preview) if a.preview else OUT
out.mkdir(parents=True, exist_ok=True)
for name, im in ims.items():
    if name == 'fs-tab-512.png':
        continue
    # iOS shows transparency as black: the apple-touch icon is saved flat
    (im.convert('RGB') if name == 'apple-touch-icon.png' else im).save(out / name, optimize=True)
# favicon.ico: the 16, 32 and 48 PNGs as they are (each size keeps its own drawing)
pngs = []
for k in ('favicon-16.png', 'favicon-32.png', 'favicon-48.png'):
    b = io.BytesIO(); ims[k].save(b, 'PNG', optimize=True); pngs.append((ims[k].width, b.getvalue()))
head, body, off = bytearray(struct.pack('<HHH', 0, 1, len(pngs))), b'', 6 + 16 * len(pngs)
for w, d in pngs:
    head += struct.pack('<BBBBHHII', w, w, 0, 0, 1, 32, len(d), off + len(body)); body += d
(out / 'favicon.ico').write_bytes(bytes(head) + body)
# favicon.svg (for anything still linking it): the rounded tab look at 512, embedded
buf = io.BytesIO(); ims['fs-tab-512.png'].save(buf, 'PNG', optimize=True)
(out / 'favicon.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 512 512">'
                                 f'<image width="512" height="512" href="data:image/png;base64,{base64.b64encode(buf.getvalue()).decode()}"/></svg>')
print('wrote', ', '.join(sorted(ims)), 'to', out)
