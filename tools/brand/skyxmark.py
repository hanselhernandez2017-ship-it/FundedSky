"""SkyX Glass X icons: the FundedSky "FS" crystal mark with "X" instead of "FS" (owner, Dec 28 2026).

The glass is not redrawn: every X file is made from the live FS PNG of the same look (web/runtime, drawn by
tools/brand/fsmark.py), so the photo crop, blur, dim, panel, edge, shade and drop are the same pixels. Only the pixels under
the letters "FS" are filled in from their surroundings, then "X" is drawn with fsmark.py's own settings for that look (font,
weight, colour, position), a little larger (GROW) so one letter carries the tile as two do. No photo is needed.

  x-icon-512/192, x-apple-touch-icon   <- icon-512/192, apple-touch-icon   (FULL, full-bleed)
  x-favicon-32 / 16                    <- favicon-32 / 16                  (SMALL / TINY)
  x-favicon-48, x-word-48/72/96, x-mark-56/84, x-favicon.svg
                                       <- the 512 TAB PNG inside favicon.svg (TAB, the FS sidebar mark's look)
  x-favicon.ico                        <- the X 16, 32 and 48

Usage: python3 tools/brand/skyxmark.py [--out web/runtime]   (run again whenever fsmark.py's output changes)
Needs Playwright, Pillow, numpy and scikit-image.
"""
import argparse, ast, base64, io, pathlib, re, struct
import numpy as np
from PIL import Image, ImageFilter
from playwright.sync_api import sync_playwright
from skimage.restoration import inpaint_biharmonic

HERE = pathlib.Path(__file__).resolve().parent
RT = HERE.parents[1] / 'web' / 'runtime'
ap = argparse.ArgumentParser()
ap.add_argument('--out', default=str(RT))
a = ap.parse_args()
MONA = base64.b64encode((HERE / 'mona-sans-latin-standard-normal.woff2').read_bytes()).decode()


def fs_looks():
    """FULL, TAB, SMALL and TINY as fsmark.py defines them (read from its source: importing it would redraw the FS files)."""
    ns = {'dict': dict}
    for node in ast.parse((HERE / 'fsmark.py').read_text()).body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], 'id', '') in ('FULL', 'TAB', 'SMALL', 'TINY'):
            exec(compile(ast.Module([node], []), 'fsmark.py', 'exec'), ns)
    return ns


LOOK = fs_looks()
# the X's size against the FS font size (one letter is narrower than two)
GROW = {'FULL': 1.2, 'TAB': 1.18, 'SMALL': 1.22, 'TINY': 1.14}


def glyph(pg, n, look, text, grow, ss):
    """The letters alone on a clear n px tile, placed and drawn as fsmark.py does (at ss times the size, then scaled down)."""
    L, s = LOOK[look], n * ss
    i = L['inset'] * s
    p = s - 2 * i
    pg.set_viewport_size({'width': s, 'height': s})
    pg.set_content(f"""<!doctype html><html><head><style>
@font-face{{font-family:Mona;src:url(data:font/woff2;base64,{MONA}) format('woff2');font-weight:200 900}}
*{{margin:0;padding:0;box-sizing:border-box}}html,body{{background:transparent}}
#m{{position:relative;width:{s}px;height:{s}px;overflow:hidden}}
.g{{position:absolute;left:{i:.2f}px;top:{i:.2f}px;width:{p:.2f}px;height:{p:.2f}px;display:flex;align-items:center;justify-content:center}}
.g b{{font:{L['wt']} {L['fs'] * grow * s:.2f}px/1 Mona;letter-spacing:{L['ls']}em;color:#F4F2F1;transform:translateY({s * .004:.2f}px)}}
</style></head><body><div id="m"><div class="g"><b>{text}</b></div></div></body></html>""")
    pg.evaluate('document.fonts.ready')
    pg.wait_for_timeout(120)
    im = Image.open(io.BytesIO(pg.locator('#m').screenshot(omit_background=True))).convert('RGBA')
    return im.resize((n, n), Image.LANCZOS) if ss > 1 else im


def clean(src, mask):
    """src (the FS PNG) with the pixels under mask filled in from the glass around them; every other pixel is untouched."""
    arr = np.asarray(src.convert('RGBA')).copy()
    hole = np.asarray(mask) > 0
    fill = inpaint_biharmonic(arr[..., :3] / 255.0, hole, channel_axis=-1)
    arr[..., :3][hole] = np.clip(fill[hole] * 255 + .5, 0, 255).astype(np.uint8)
    return Image.fromarray(arr, 'RGBA')


def draw(pg, src, n, look, text='X', grow=None):
    ss = 1 if n >= 180 or n == 16 else 8
    # the hole: where FS is, grown by the anti-aliased rim of the letters
    fs = glyph(pg, src.width, look, 'FS', 1, 1 if src.width >= 180 or src.width == 16 else 8).getchannel('A')
    hole = fs.point(lambda v: 255 if v > 0 else 0).filter(ImageFilter.MaxFilter(5 if src.width >= 180 else 3))
    bg = clean(src, hole)
    if bg.width != n:
        bg = bg.resize((n, n), Image.LANCZOS)
    over = glyph(pg, n, look, text, grow or GROW[look], ss)
    alpha = bg.getchannel('A')
    bg.alpha_composite(over)
    bg.putalpha(alpha)
    return bg


def sources():
    im = lambda name: Image.open(RT / name).convert('RGBA')
    tab = re.search(r'base64,([A-Za-z0-9+/=]+)', (RT / 'favicon.svg').read_text()).group(1)
    return im, Image.open(io.BytesIO(base64.b64decode(tab))).convert('RGBA')


# (X file, FS file or None for the 512 TAB look, size, look)
PLAN = [('x-icon-512.png', 'icon-512.png', 512, 'FULL'), ('x-icon-192.png', 'icon-192.png', 192, 'FULL'),
        ('x-apple-touch-icon.png', 'apple-touch-icon.png', 180, 'FULL'),
        ('x-favicon-48.png', None, 48, 'TAB'), ('x-favicon-32.png', 'favicon-32.png', 32, 'SMALL'),
        ('x-favicon-16.png', 'favicon-16.png', 16, 'TINY'),
        ('x-word-48.png', None, 48, 'TAB'), ('x-word-72.png', None, 72, 'TAB'), ('x-word-96.png', None, 96, 'TAB'),
        ('x-mark-56.png', None, 56, 'TAB'), ('x-mark-84.png', None, 84, 'TAB'), ('x-tab-512.png', None, 512, 'TAB')]


def main():
    im, tab = sources()
    with sync_playwright() as pw:
        br = pw.chromium.launch()
        pg = br.new_page()
        ims = {name: draw(pg, im(src) if src else tab, n, look) for name, src, n, look in PLAN}
        br.close()
    out = pathlib.Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    for name, pic in ims.items():
        if name == 'x-tab-512.png':
            continue
        # iOS shows transparency as black: the apple-touch icon is saved flat
        (pic.convert('RGB') if name == 'x-apple-touch-icon.png' else pic).save(out / name, optimize=True)
    # x-favicon.ico: the 16, 32 and 48 PNGs as they are (each size keeps its own drawing)
    pngs = []
    for k in ('x-favicon-16.png', 'x-favicon-32.png', 'x-favicon-48.png'):
        b = io.BytesIO(); ims[k].save(b, 'PNG', optimize=True); pngs.append((ims[k].width, b.getvalue()))
    head, body, off = bytearray(struct.pack('<HHH', 0, 1, len(pngs))), b'', 6 + 16 * len(pngs)
    for w, d in pngs:
        head += struct.pack('<BBBBHHII', w, w, 0, 0, 1, 32, len(d), off + len(body)); body += d
    (out / 'x-favicon.ico').write_bytes(bytes(head) + body)
    # x-favicon.svg (for anything that links it): the rounded tab look at 512, embedded
    buf = io.BytesIO(); ims['x-tab-512.png'].save(buf, 'PNG', optimize=True)
    (out / 'x-favicon.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
                                       f'<image width="512" height="512" href="data:image/png;base64,{base64.b64encode(buf.getvalue()).decode()}"/></svg>')
    print('wrote', len(ims) + 1, 'files to', out)


if __name__ == '__main__':
    main()
