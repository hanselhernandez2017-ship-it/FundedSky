"""Sale-occasion objects for campaign emails (server/campaigns.js artOf), in the hart.py style. Renders into web/runtime/mail/h/."""
import sys, math, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hart import DEFS, stage, logo, W, H, FONT, FIT_LOGOS, save
from playwright.sync_api import sync_playwright

from hart import OUT  # web/runtime/mail/h (python3 tools/mail/hart_occ_c.py [name ...])
STAR = 'M0,-30 L8.8,-12.1 L28.5,-9.3 L14.3,4.6 L17.6,24.3 L0,15 L-17.6,24.3 L-14.3,4.6 L-28.5,-9.3 L-8.8,-12.1 Z'
spark = lambda x, y, s, c='#7CC4FF': f'<path d="M{x},{y - s} Q{x},{y} {x + s},{y} Q{x},{y} {x},{y + s} Q{x},{y} {x - s},{y} Q{x},{y} {x},{y - s}z" fill="{c}"/>'


def pumpkin_body(cx, cy, k, pre):
    """one pumpkin centred at cx,cy at scale k"""
    lobes = [(-78, 46, 74), (78, 46, 74), (-42, 52, 82), (42, 52, 82), (0, 50, 88)]
    g = ''
    for i, (dx, rx, ry) in enumerate(lobes):
        g += (f'<ellipse cx="{cx + dx * k:.1f}" cy="{cy + (4 if abs(dx) > 70 else 0) * k:.1f}" rx="{rx * k:.1f}" ry="{ry * k:.1f}" fill="url(#{pre}-lobe)" stroke="#B6400A" stroke-opacity=".55" stroke-width="{1.5 * k:.1f}"/>')
    hl = (f'<ellipse cx="{cx - 56 * k:.1f}" cy="{cy - 36 * k:.1f}" rx="{20 * k:.1f}" ry="{34 * k:.1f}" transform="rotate(24 {cx - 56 * k:.1f} {cy - 36 * k:.1f})" fill="#FFFFFF" opacity=".42"/>'
          f'<ellipse cx="{cx - 20 * k:.1f}" cy="{cy - 62 * k:.1f}" rx="{9 * k:.1f}" ry="{5 * k:.1f}" fill="#FFFFFF" opacity=".5"/>')
    dip = f'<path d="M{cx - 20 * k:.1f},{cy - 84 * k:.1f} Q{cx:.1f},{cy - 74 * k:.1f} {cx + 20 * k:.1f},{cy - 84 * k:.1f} Q{cx:.1f},{cy - 90 * k:.1f} {cx - 20 * k:.1f},{cy - 84 * k:.1f}z" fill="#8E3A07" opacity=".5"/>'
    stem = (f'<path d="M{cx - 12 * k:.1f},{cy - 80 * k:.1f} C{cx - 14 * k:.1f},{cy - 106 * k:.1f} {cx - 6 * k:.1f},{cy - 118 * k:.1f} {cx - 2 * k:.1f},{cy - 128 * k:.1f} L{cx + 16 * k:.1f},{cy - 124 * k:.1f} '
            f'C{cx + 12 * k:.1f},{cy - 112 * k:.1f} {cx + 16 * k:.1f},{cy - 96 * k:.1f} {cx + 14 * k:.1f},{cy - 80 * k:.1f}z" fill="url(#{pre}-stem)"/>'
            f'<path d="M{cx - 4 * k:.1f},{cy - 126 * k:.1f} L{cx + 16 * k:.1f},{cy - 122 * k:.1f}" stroke="#5E7A22" stroke-width="{3 * k:.1f}" stroke-linecap="round"/>')
    return g + dip + hl + stem


def pumpkin():
    d = '''<defs>
<linearGradient id="pumpkin-lobe" x1="0" x2="1"><stop offset="0" stop-color="#C2470C"/><stop offset=".3" stop-color="#F97316"/><stop offset=".55" stop-color="#FDA34F"/><stop offset=".8" stop-color="#EA600F"/><stop offset="1" stop-color="#B83C08"/></linearGradient>
<linearGradient id="pumpkin-s2-lobe" x1="0" x2="1"><stop offset="0" stop-color="#C2470C"/><stop offset=".3" stop-color="#F97316"/><stop offset=".55" stop-color="#FDA34F"/><stop offset=".8" stop-color="#EA600F"/><stop offset="1" stop-color="#B83C08"/></linearGradient>
<linearGradient id="pumpkin-s2-stem" x1="0" x2="1"><stop offset="0" stop-color="#4C6B1C"/><stop offset=".5" stop-color="#7FA337"/><stop offset="1" stop-color="#456114"/></linearGradient>
<linearGradient id="pumpkin-stem" x1="0" x2="1"><stop offset="0" stop-color="#4C6B1C"/><stop offset=".5" stop-color="#7FA337"/><stop offset="1" stop-color="#456114"/></linearGradient>
<linearGradient id="pumpkin-leaf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9BC24A"/><stop offset="1" stop-color="#4E7D1E"/></linearGradient>
</defs>'''
    vine = ('<path d="M270,86 C300,70 330,60 350,76 C366,90 346,108 334,96 C326,88 338,80 344,86" fill="none" stroke="#5E8A26" stroke-width="5" stroke-linecap="round"/>'
            '<path d="M296,76 C300,56 322,48 336,52 C334,68 316,80 296,76z" fill="url(#pumpkin-leaf)" stroke="#43681A" stroke-width="1.5"/>'
            '<path d="M300,74 C312,66 322,60 332,54" stroke="#43681A" stroke-width="1.5" fill="none"/>')
    body = (d + '<g filter="url(#dropS)">' + pumpkin_body(430, 238, .38, 'pumpkin-s2') + '</g>'
            + '<g filter="url(#drop)">' + pumpkin_body(260, 186, 1, 'pumpkin') + '</g>' + vine
            + spark(92, 96, 11) + spark(482, 120, 8) + spark(120, 250, 6) + spark(470, 56, 6))
    return stage(body, 150)


def flagfold():
    cells = ''
    rows = [(150, 1), (172, 2), (194, 3), (216, 4), (238, 5)]
    for y, n in rows:
        for i in range(n):
            x = 276 + (i - (n - 1) / 2) * 34
            cells += f'<path transform="translate({x:.1f} {y}) scale(.27)" d="{STAR}" fill="#FFFFFF"/>'
    tri = 'M276,122 L416,262 L136,262z'
    layers = ''.join(f'<rect x="130" y="{248 + i * 3.5}" width="292" height="1.2" fill="#0B2A5E" opacity=".35"/>' for i in range(4))
    body = ('<defs><linearGradient id="flagfold-blue" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1B4C94"/><stop offset=".5" stop-color="#2160B8"/><stop offset="1" stop-color="#12306A"/></linearGradient>'
            '<clipPath id="flagfold-clip"><path d="' + tri + '"/></clipPath>'
            '<linearGradient id="flagfold-edge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3F78CC"/><stop offset="1" stop-color="#17407E"/></linearGradient>'
            '<linearGradient id="flagfold-shade" x1="0" x2="1"><stop offset="0" stop-color="#FFFFFF" stop-opacity=".2"/><stop offset=".5" stop-color="#FFFFFF" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity=".22"/></linearGradient></defs>'
            '<g filter="url(#drop)"><rect x="112" y="262" width="328" height="26" rx="13" fill="url(#pearl)" stroke="#FFFFFF"/><rect x="112" y="262" width="328" height="26" rx="13" fill="url(#gloss)"/>'
            f'<g clip-path="url(#flagfold-clip)"><path d="{tri}" fill="url(#flagfold-blue)"/>{cells}'
            f'<path d="{tri}" fill="url(#flagfold-shade)"/>'
            f'<rect x="130" y="246" width="292" height="16" fill="url(#flagfold-edge)"/>{layers}'
            '<rect x="130" y="246" width="292" height="1.5" fill="#FFFFFF" opacity=".5"/></g>'
            f'<path d="{tri}" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linejoin="round"/>'
            '</g>' + spark(110, 100, 10) + spark(470, 120, 9) + spark(490, 232, 6) + spark(96, 220, 6))
    return stage(body, 150)


def bag():
    handle = lambda: ('<path d="M236,134 C230,56 322,56 316,134" fill="none" stroke="#C3CAD3" stroke-width="7" stroke-linecap="round"/>'
                      '<path d="M236,134 C230,56 322,56 316,134" fill="none" stroke="#8C939D" stroke-width="7" stroke-linecap="round" stroke-dasharray="2 5" opacity=".7"/>')
    body = ('<defs><linearGradient id="bag-front" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34373E"/><stop offset=".45" stop-color="#1B1D22"/><stop offset="1" stop-color="#0E0F12"/></linearGradient>'
            '<linearGradient id="bag-side" x1="0" x2="1"><stop offset="0" stop-color="#15161A"/><stop offset="1" stop-color="#26282E"/></linearGradient></defs>'
            + '<g filter="url(#drop)">'
            + '<path d="M236,134 C230,60 322,60 316,134" fill="none" stroke="#9AA2AD" stroke-width="8" stroke-linecap="round" opacity=".6" transform="translate(14 -10)"/>'
            + '<path d="M370,118 L400,100 L400,274 L370,292z" fill="url(#bag-side)"/>'
            + '<path d="M180,118 L370,118 L370,292 L180,292z" fill="url(#bag-front)"/>'
            + '<path d="M180,118 L370,118 L400,100 L210,100z" fill="#2E3138"/>'
            + '<rect x="180" y="118" width="190" height="16" fill="#000000" opacity=".28"/>'
            + '<path d="M184,122 L366,122" stroke="#FFFFFF" stroke-opacity=".18" stroke-width="2"/>'
            + '<path d="M180,118 L370,118 L370,292 L180,292z" fill="url(#gloss)" opacity=".35"/>'
            + '</g>'
            + handle()
            + '<circle cx="236" cy="134" r="5" fill="#C3CAD3"/><circle cx="316" cy="134" r="5" fill="#C3CAD3"/>'
            + logo(0, 252, 13, '#FFFFFF', cx=275)
            + '<g><path d="M316,134 C330,146 336,160 334,176" fill="none" stroke="#7CC4FF" stroke-width="2.5" stroke-linecap="round"/>'
            + '<g transform="rotate(8 334 196) translate(116 0)" filter="url(#dropS)"><path d="M204,200 L232,200 L232,252 L204,252z" fill="none"/>'
            + '<rect x="203" y="176" width="30" height="46" rx="6" fill="url(#pearl)" stroke="#FFFFFF"/><circle cx="218" cy="186" r="3.5" fill="#C9DDF2"/><rect x="209" y="200" width="18" height="5" rx="2.5" fill="#1C84DE"/></g></g>'
            + spark(116, 110, 11) + spark(450, 190, 9) + spark(130, 250, 6) + spark(440, 70, 7))
    return stage(body, 140)


def laptop():
    cart = ('<g transform="translate(276 142)" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">'
            '<path d="M-38,-28 L-22,-28 L-12,14 L28,14 L36,-14 L-18,-14"/></g>'
            '<g transform="translate(276 142)" fill="#FFFFFF"><circle cx="-8" cy="32" r="6.5"/><circle cx="22" cy="32" r="6.5"/></g>')
    body = ('<defs><linearGradient id="laptop-scr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F5CA3"/><stop offset=".55" stop-color="#1C84DE"/><stop offset="1" stop-color="#7CC4FF"/></linearGradient>'
            '<linearGradient id="laptop-base" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F4F6F9"/><stop offset=".6" stop-color="#C9CFD7"/><stop offset="1" stop-color="#9AA2AD"/></linearGradient></defs>'
            '<g filter="url(#drop)">'
            '<rect x="158" y="52" width="236" height="166" rx="14" fill="url(#silver)"/>'
            '<rect x="167" y="61" width="218" height="148" rx="7" fill="#101216"/>'
            '<rect x="170" y="64" width="212" height="142" rx="5" fill="url(#laptop-scr)"/>'
            '<path d="M170,64 H300 L240,206 H170z" fill="#FFFFFF" opacity=".10"/>'
            + cart +
            '<path d="M120,226 H432 L448,258 Q450,266 440,266 H112 Q102,266 104,258z" fill="url(#laptop-base)"/>'
            '<path d="M244,226 H308 Q306,236 296,236 H256 Q246,236 244,226z" fill="#9AA2AD"/>'
            '<path d="M104,258 Q102,266 112,266 H440 Q450,266 448,258z" fill="#8C939D"/>'
            '</g>'
            '<g transform="translate(330 150) rotate(-12)" filter="url(#dropS)"><path d="M0,0 L0,40 L10,31 L17,46 L25,42 L18,28 L31,28z" fill="#FFFFFF" stroke="#101216" stroke-width="3" stroke-linejoin="round"/></g>'
            + spark(100, 90, 11) + spark(460, 100, 9) + spark(86, 210, 6) + spark(480, 220, 7))
    return stage(body, 170)


def tag():
    def t(rot, fill, cxx, cyy, with_logo, sc=1):
        p = 'M-130,0 L-84,-56 H116 Q132,-56 132,-40 V40 Q132,56 116,56 H-84 Z'
        inner = (f'<path d="{p}" fill="{fill}" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>'
                 f'<path d="{p}" fill="url(#gloss)" stroke-linejoin="round"/>'
                 '<circle cx="-84" cy="0" r="11" fill="#FFFFFF" stroke="#C9DDF2" stroke-width="2"/>'
                 '<circle cx="-84" cy="0" r="11" fill="none" stroke="#B5CBE4" stroke-width="2" opacity=".6"/>')
        if with_logo:
            inner += logo(0, 6, 15, '#101216', cx=22)
            inner += '<rect x="-30" y="26" width="110" height="7" rx="3.5" fill="#C9DDF2"/>'
        return f'<g transform="translate({cxx} {cyy}) rotate({rot}) scale({sc})" filter="url(#drop)">{inner}</g>'
    body = ('<defs><linearGradient id="tag-blue" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F5CA3"/><stop offset=".5" stop-color="#1C84DE"/><stop offset="1" stop-color="#6DBBFA"/></linearGradient></defs>'
            + t(18, 'url(#tag-blue)', 330, 150, False, .8)
            + '<path d="M208,188 C110,214 112,66 190,68 C256,70 250,160 208,188" fill="none" stroke="#1C84DE" stroke-width="5" stroke-linecap="round"/>'
            + '<path d="M208,188 C110,214 112,66 190,68 C256,70 250,160 208,188" fill="none" stroke="#7CC4FF" stroke-width="2" stroke-linecap="round" stroke-dasharray="3 6"/>'
            + t(-14, 'url(#pearl)', 290, 168, True)
            + spark(100, 90, 11) + spark(470, 80, 8) + spark(480, 240, 11) + spark(96, 240, 6))
    return stage(body, 150)


def stopwatch():
    cx, cy, r = 276, 182, 92
    ticks = ''
    for k in range(60):
        a = math.radians(k * 6 - 90)
        major = k % 5 == 0
        r1, r2 = (r - 22, r - 10) if major else (r - 16, r - 10)
        ticks += (f'<line x1="{cx + r1 * math.cos(a):.1f}" y1="{cy + r1 * math.sin(a):.1f}" x2="{cx + r2 * math.cos(a):.1f}" y2="{cy + r2 * math.sin(a):.1f}" '
                  f'stroke="{"#101216" if major else "#9AA2AD"}" stroke-width="{3.4 if major else 1.6}" stroke-linecap="round"/>')
    a1, a2 = math.radians(-100), math.radians(-12)
    sweep = (f'<path d="M{cx},{cy} L{cx + (r - 24) * math.cos(a1):.1f},{cy + (r - 24) * math.sin(a1):.1f} A{r - 24},{r - 24} 0 0 1 {cx + (r - 24) * math.cos(a2):.1f},{cy + (r - 24) * math.sin(a2):.1f}z" fill="#1C84DE" opacity=".14"/>')
    body = ('<defs><linearGradient id="stopwatch-ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F5CA3"/><stop offset=".5" stop-color="#2A93EA"/><stop offset="1" stop-color="#7CC4FF"/></linearGradient></defs>'
            # crown
            f'<rect x="{cx - 16}" y="52" width="32" height="26" rx="6" fill="url(#silver)" stroke="#AEB5BF"/>'
            f'<rect x="{cx - 8}" y="76" width="16" height="16" fill="url(#coinEdge)"/>'
            # side button
            f'<g transform="rotate(42 {cx} {cy})"><rect x="{cx - 10}" y="{cy - r - 24}" width="20" height="18" rx="5" fill="url(#silver)" stroke="#AEB5BF"/><rect x="{cx - 6}" y="{cy - r - 10}" width="12" height="12" fill="url(#coinEdge)"/></g>'
            f'<g filter="url(#drop)"><circle cx="{cx}" cy="{cy}" r="{r + 14}" fill="url(#coinEdge)"/><circle cx="{cx}" cy="{cy}" r="{r + 10}" fill="url(#silver)"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r + 2}" fill="url(#stopwatch-ring)"/><circle cx="{cx}" cy="{cy}" r="{r - 5}" fill="url(#face)"/></g>'
            + ticks +
            f'<line x1="{cx}" y1="{cy}" x2="{cx + 62 * math.cos(a1):.1f}" y2="{cy + 62 * math.sin(a1):.1f}" stroke="#101216" stroke-width="6" stroke-linecap="round"/>'
            f'<line x1="{cx - 14 * math.cos(a2):.1f}" y1="{cy - 14 * math.sin(a2):.1f}" x2="{cx + 70 * math.cos(a2):.1f}" y2="{cy + 70 * math.sin(a2):.1f}" stroke="#1C84DE" stroke-width="3" stroke-linecap="round"/>'
            f'<circle cx="{cx}" cy="{cy}" r="9" fill="#101216"/><circle cx="{cx}" cy="{cy}" r="3.5" fill="#7CC4FF"/>'
            f'<path d="M{cx - 70},{cy - 40} A{r - 4},{r - 4} 0 0 1 {cx - 20},{cy - r + 8}" fill="none" stroke="#FFFFFF" stroke-opacity=".9" stroke-width="3.5" stroke-linecap="round"/>'
            # motion lines + sparkles
            '<g stroke="#7CC4FF" stroke-width="4" stroke-linecap="round"><path d="M122,150 H88"/><path d="M118,182 H70"/><path d="M122,214 H96"/></g>'
            + spark(450, 130, 12) + spark(486, 196, 8) + spark(440, 250, 6) + spark(100, 100, 7))
    return stage(body, 140)


ART = {'pumpkin': pumpkin, 'flagfold': flagfold, 'bag': bag, 'laptop': laptop, 'tag': tag, 'stopwatch': stopwatch}


def main(names):
    os.makedirs(OUT, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(device_scale_factor=2)
        for name, fn in ART.items():
            if names and name not in names:
                continue
            pg.set_viewport_size({'width': W, 'height': H})
            pg.set_content(f'<html><body style="margin:0;background:#FFFFFF">{fn()}</body></html>')
            pg.evaluate('document.fonts.ready')
            pg.evaluate(FIT_LOGOS)
            pg.wait_for_timeout(30)
            path = os.path.join(OUT, name + '.jpg')
            size = save(pg.screenshot(clip={'x': 0, 'y': 0, 'width': W, 'height': H}), path)
            print(f'{name}.jpg {size[0]}x{size[1]} {os.path.getsize(path) / 1024:.1f} KB')
        b.close()


if __name__ == '__main__':
    main(sys.argv[1:])
