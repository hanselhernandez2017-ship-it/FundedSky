"""Monthly sale objects (server/campaigns.js artOf): a FundedSky price tag, gift card or trader card in the month's colour, and its stopwatch
(<month>48) for the last 48 hours. Renders into web/runtime/mail/h/."""
import sys, math, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hart import DEFS, stage, logo, W, H, FONT, FIT_LOGOS, save
from playwright.sync_api import sync_playwright
from PIL import Image

from hart import OUT  # web/runtime/mail/h (python3 tools/mail/hart_occ_f.py [name ...])


def mix(c, t, k):
    c = c.lstrip('#'); t = t.lstrip('#')
    a = [int(c[i:i + 2], 16) for i in (0, 2, 4)]; b = [int(t[i:i + 2], 16) for i in (0, 2, 4)]
    return '#%02X%02X%02X' % tuple(round(x + (y - x) * k) for x, y in zip(a, b))


def cw(acc):
    return dict(acc=acc, light=mix(acc, '#FFFFFF', .5), tint=mix(acc, '#FFFFFF', .82), dark=mix(acc, '#000000', .34))


def defs(c, p):
    return (f'<defs><linearGradient id="{p}-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{c["dark"]}"/><stop offset=".5" stop-color="{c["acc"]}"/><stop offset="1" stop-color="{c["light"]}"/></linearGradient>'
            f'<linearGradient id="{p}-rb" x1="0" x2="1"><stop offset="0" stop-color="{c["dark"]}"/><stop offset=".5" stop-color="{c["acc"]}"/><stop offset="1" stop-color="{c["dark"]}"/></linearGradient>'
            f'<linearGradient id="{p}-pearl" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{c["tint"]}"/><stop offset=".5" stop-color="#FFFFFF"/><stop offset="1" stop-color="{mix(c["acc"], "#FFFFFF", .7)}"/></linearGradient></defs>')


def spark(x, y, s, c):
    return f'<path d="M{x},{y - s} Q{x},{y} {x + s},{y} Q{x},{y} {x},{y + s} Q{x},{y} {x - s},{y} Q{x},{y} {x},{y - s}z" fill="{c}"/>'


def sparks(c, pts):
    return ''.join(spark(x, y, s, c['acc']) for x, y, s in pts)


def tag(c):
    tb = f'<defs><linearGradient id="f-tb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{mix(c["acc"], "#FFFFFF", .55)}"/><stop offset=".55" stop-color="{mix(c["acc"], "#FFFFFF", .8)}"/><stop offset="1" stop-color="{mix(c["acc"], "#FFFFFF", .45)}"/></linearGradient></defs>'
    def t(rot, fill, cxx, cyy, with_logo, sc=1):
        p = 'M-130,0 L-84,-56 H116 Q132,-56 132,-40 V40 Q132,56 116,56 H-84 Z'
        inner = (f'<path d="{p}" fill="{fill}" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>'
                 f'<path d="{p}" fill="url(#gloss)" stroke-linejoin="round"/>'
                 '<circle cx="-84" cy="0" r="11" fill="#FFFFFF" stroke="#D5DAE1" stroke-width="2"/>')
        if with_logo:
            inner += logo(0, 6, 15, '#101216', cx=22) + f'<rect x="-30" y="26" width="110" height="7" rx="3.5" fill="{c["acc"]}" opacity=".35"/>'
        return f'<g transform="translate({cxx} {cyy}) rotate({rot}) scale({sc})" filter="url(#drop)">{inner}</g>'
    s = '<path d="M208,188 C110,214 112,66 190,68 C256,70 250,160 208,188" fill="none" stroke="%s" stroke-width="%s" stroke-linecap="round"%s/>'
    body = (defs(c, 'f') + tb + t(18, 'url(#f-g)', 330, 150, False, .8) + s % (c['acc'], 5, '') + s % (c['light'], 2, ' stroke-dasharray="3 6"')
            + t(-14, 'url(#f-tb)', 290, 168, True) + sparks(c, [(100, 90, 11), (470, 80, 8), (480, 240, 11), (96, 240, 6)]))
    return stage(body, 150)


def gift(c):
    body = (defs(c, 'f') + '<g transform="rotate(-9 276 160)" filter="url(#drop)">'
            '<rect x="126" y="66" width="300" height="190" rx="18" fill="url(#f-pearl)" stroke="#FFFFFF"/>'
            '<rect x="126" y="66" width="300" height="190" rx="18" fill="url(#gloss)"/>'
            f'{logo(146, 100, 13)}'
            f'<rect x="146" y="196" width="120" height="10" rx="5" fill="{c["acc"]}" opacity=".3"/><rect x="146" y="216" width="80" height="10" rx="5" fill="{c["acc"]}" opacity=".16"/>'
            '<rect x="356" y="66" width="22" height="190" fill="url(#f-rb)"/>'
            f'<path d="M367,118 C330,84 318,112 340,124 C350,130 360,124 367,118z" fill="{c["acc"]}" stroke="{c["dark"]}"/>'
            f'<path d="M367,118 C404,84 416,112 394,124 C384,130 374,124 367,118z" fill="{c["light"]}" stroke="{c["dark"]}"/>'
            f'<circle cx="367" cy="119" r="7" fill="{c["dark"]}"/></g>'
            + sparks(c, [(110, 70, 10), (452, 252, 12), (440, 64, 7), (96, 230, 6)]))
    return stage(body, 140)


def card(c):
    cc = '<defs><clipPath id="cc"><rect x="146" y="70" width="280" height="176" rx="18" transform="rotate(-8 286 158)"/></clipPath></defs>'
    x, y, w, h = 146, 70, 280, 176
    back = (f'<g transform="rotate(9 340 140)" filter="url(#drop)"><rect x="200" y="52" width="280" height="176" rx="18" fill="url(#f-pearl)" stroke="#FFFFFF"/>'
            '<rect x="200" y="52" width="280" height="176" rx="18" fill="url(#gloss)"/></g>')
    ring = ''.join(f'<circle cx="{x + w * .95}" cy="{y + h * 1.05}" r="{h * k}" fill="none" stroke="#FFFFFF" stroke-opacity=".18" stroke-width="1.2"/>' for k in (.9, .7, .5))
    front = (f'<g transform="rotate(-8 {x + w / 2} {y + h / 2})" filter="url(#drop)"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="url(#f-g)"/>'
             f'<g clip-path="url(#cc)">{ring}</g><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="url(#gloss)"/>'
             f'{logo(x + 22, y + 38, 15, "#FFFFFF")}'
             f'<rect x="{x + 22}" y="{y + 70}" width="40" height="30" rx="6" fill="url(#silver)"/><path d="M{x + 22},{y + 85} h40 M{x + 42},{y + 70} v30 M{x + 32},{y + 70} v8 M{x + 52},{y + 92} v8" stroke="#8C939D" stroke-width="1"/>'
             f'<rect x="{x + 22}" y="{y + h - 40}" width="130" height="9" rx="4.5" fill="#FFFFFF" opacity=".75"/><rect x="{x + 22}" y="{y + h - 24}" width="80" height="7" rx="3.5" fill="#FFFFFF" opacity=".45"/>'
             f'<circle cx="{x + w - 46}" cy="{y + h - 30}" r="12" fill="#7CC4FF" fill-opacity=".9"/><circle cx="{x + w - 30}" cy="{y + h - 30}" r="12" fill="#FFFFFF" fill-opacity=".7"/></g>')
    return stage(defs(c, 'f') + cc + back + front + sparks(c, [(100, 70, 10), (500, 252, 10), (490, 60, 7)]), 150)


def stopwatch(c):
    cx, cy, r = 276, 182, 92
    ticks = ''
    for k in range(60):
        a = math.radians(k * 6 - 90); major = k % 5 == 0
        r1, r2 = (r - 22, r - 10) if major else (r - 16, r - 10)
        ticks += (f'<line x1="{cx + r1 * math.cos(a):.1f}" y1="{cy + r1 * math.sin(a):.1f}" x2="{cx + r2 * math.cos(a):.1f}" y2="{cy + r2 * math.sin(a):.1f}" '
                  f'stroke="{"#101216" if major else "#9AA2AD"}" stroke-width="{3.4 if major else 1.6}" stroke-linecap="round"/>')
    a1, a2 = math.radians(-100), math.radians(-12)
    body = (defs(c, 'f') + f'<rect x="{cx - 16}" y="52" width="32" height="26" rx="6" fill="url(#silver)" stroke="#AEB5BF"/><rect x="{cx - 8}" y="76" width="16" height="16" fill="url(#coinEdge)"/>'
            f'<g transform="rotate(42 {cx} {cy})"><rect x="{cx - 10}" y="{cy - r - 24}" width="20" height="18" rx="5" fill="url(#silver)" stroke="#AEB5BF"/><rect x="{cx - 6}" y="{cy - r - 10}" width="12" height="12" fill="url(#coinEdge)"/></g>'
            f'<g filter="url(#drop)"><circle cx="{cx}" cy="{cy}" r="{r + 14}" fill="url(#coinEdge)"/><circle cx="{cx}" cy="{cy}" r="{r + 10}" fill="url(#silver)"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r + 2}" fill="url(#f-g)"/><circle cx="{cx}" cy="{cy}" r="{r - 5}" fill="url(#face)"/></g>' + ticks +
            f'<line x1="{cx}" y1="{cy}" x2="{cx + 62 * math.cos(a1):.1f}" y2="{cy + 62 * math.sin(a1):.1f}" stroke="#101216" stroke-width="6" stroke-linecap="round"/>'
            f'<line x1="{cx - 14 * math.cos(a2):.1f}" y1="{cy - 14 * math.sin(a2):.1f}" x2="{cx + 70 * math.cos(a2):.1f}" y2="{cy + 70 * math.sin(a2):.1f}" stroke="{c["acc"]}" stroke-width="3" stroke-linecap="round"/>'
            f'<circle cx="{cx}" cy="{cy}" r="9" fill="#101216"/><circle cx="{cx}" cy="{cy}" r="3.5" fill="{c["light"]}"/>'
            f'<path d="M{cx - 70},{cy - 40} A{r - 4},{r - 4} 0 0 1 {cx - 20},{cy - r + 8}" fill="none" stroke="#FFFFFF" stroke-opacity=".9" stroke-width="3.5" stroke-linecap="round"/>'
            f'<g stroke="{c["light"]}" stroke-width="4" stroke-linecap="round"><path d="M122,150 H88"/><path d="M118,182 H70"/><path d="M122,214 H96"/></g>'
            + sparks(c, [(450, 130, 12), (486, 196, 8), (440, 250, 6), (100, 100, 7)]))
    return stage(body, 140)


MONTHS = [('jan', tag, '#8FA3B8', 'silver'), ('feb', gift, '#E0577A', 'rose-pink'), ('mar', card, '#23A66A', 'fresh green'),
          ('apr', tag, '#8DBF3A', 'spring-green'), ('may', gift, '#8E6FDB', 'lilac'), ('jun', card, '#FF7A59', 'coral'),
          ('jul', tag, '#1C84DE', 'brand-blue'), ('aug', gift, '#13A89A', 'teal'), ('sep', card, '#C9643F', 'terracotta'),
          ('oct', tag, '#EE7424', 'orange'), ('nov', gift, '#9E3346', 'burgundy'), ('dec', card, '#1E3F7A', 'deep navy')]
NOUN = {tag: 'price tag with a small tag behind it', gift: 'gift card with a bow', card: 'trader card on a pearl card'}
ART = {}
ALT = {}
for k, fn, acc, nm in MONTHS:
    ART[k] = (lambda fn=fn, acc=acc: fn(cw(acc)))
    ART[k + '48'] = (lambda acc=acc: stopwatch(cw(acc)))
    art = 'an' if nm[0] in 'aeiou' else 'a'
    ALT[k] = f'{art.capitalize()} {nm} FundedSky {NOUN[fn]}'
    ALT[k + '48'] = f'A silver stopwatch with a {nm} ring and motion lines'


def main():
    os.makedirs(OUT, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_page(device_scale_factor=2)
        for name, fn in ART.items():
            pg.set_viewport_size({'width': W, 'height': H})
            pg.set_content(f'<html><body style="margin:0;background:#FFFFFF">{fn()}</body></html>')
            pg.evaluate('document.fonts.ready'); pg.evaluate(FIT_LOGOS); pg.wait_for_timeout(30)
            path = os.path.join(OUT, name + '.jpg')
            save(pg.screenshot(clip={'x': 0, 'y': 0, 'width': W, 'height': H}), path)
            print(name, round(os.path.getsize(path) / 1024), 'KB')
        b.close()
    tw, th = 400, 220
    sheet = Image.new('RGB', (tw * 4, th * 6), 'white')
    for i, (k, *_r) in enumerate(MONTHS):
        sheet.paste(Image.open(f'{OUT}/{k}.jpg').resize((tw, th)), ((i % 4) * tw, (i // 4) * th))
        sheet.paste(Image.open(f'{OUT}/{k}48.jpg').resize((tw, th)), ((i % 4) * tw, (3 + i // 4) * th))
    # the preview sheet goes to /tmp, never into the served folder
    sheet.save('/tmp/hart_occ_f_sheet.jpg', quality=88)


if __name__ == '__main__':
    main()
