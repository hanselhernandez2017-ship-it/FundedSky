"""Draws the H (Launch) email hero objects into web/runtime/mail/h/ (served from /static/mail/h/).
Each is a rendered object on white, drawn as SVG and shot in Chromium at 2x: 1200 px wide for the 600 px hero slot, a JPG under 120 KB.
Shapes follow the round 5 H · Launch design the owner picked (drawn for a 552px slot), widened to 600.
No number is drawn into any image: amounts, percents and places are live HTML text in the email (the medals carry a star, the dials
no reading, the gift card no percent). Gold only on the trophy and the 1st place medal.
Usage: python3 tools/mail/hart.py [name ...]   (no names: every object)"""
import io
import math
import os
import sys
from PIL import Image
from playwright.sync_api import sync_playwright

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'web', 'runtime', 'mail', 'h')
FONT = "Inter,'Helvetica Neue',Arial,sans-serif"
W, H = 600, 330          # the hero slot (shown 600 wide)
HS = 240                 # the smaller security slot
CX = 300

DEFS = '''<defs>
<filter id="blur8" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="8"/></filter>
<filter id="drop" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#0B2540" flood-opacity=".16"/></filter>
<filter id="dropS" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#0B2540" flood-opacity=".14"/></filter>
<radialGradient id="halo" cx=".5" cy=".55" r=".5"><stop offset="0" stop-color="#EAF4FE"/><stop offset="1" stop-color="#FFFFFF"/></radialGradient>
<linearGradient id="gold" x1="0" x2="1"><stop offset="0" stop-color="#A86F12"/><stop offset=".22" stop-color="#E6B24A"/><stop offset=".42" stop-color="#FFEBB0"/><stop offset=".58" stop-color="#F0C25C"/><stop offset=".85" stop-color="#C08622"/><stop offset="1" stop-color="#8E5A0C"/></linearGradient>
<radialGradient id="goldR" cx=".38" cy=".32" r=".75"><stop offset="0" stop-color="#FFF1C4"/><stop offset=".45" stop-color="#F0C25C"/><stop offset=".8" stop-color="#C08622"/><stop offset="1" stop-color="#8E5A0C"/></radialGradient>
<linearGradient id="silver" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".35" stop-color="#DDE2E8"/><stop offset=".6" stop-color="#F4F6F9"/><stop offset="1" stop-color="#9AA2AD"/></linearGradient>
<radialGradient id="silverR" cx=".38" cy=".32" r=".75"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".45" stop-color="#D9DEE5"/><stop offset=".8" stop-color="#AEB5BF"/><stop offset="1" stop-color="#8C939D"/></radialGradient>
<radialGradient id="bronzeR" cx=".38" cy=".32" r=".75"><stop offset="0" stop-color="#FBD9BC"/><stop offset=".45" stop-color="#D99A68"/><stop offset=".8" stop-color="#A8683A"/><stop offset="1" stop-color="#7A4824"/></radialGradient>
<radialGradient id="plainR" cx=".38" cy=".32" r=".75"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".45" stop-color="#E3EDF8"/><stop offset=".8" stop-color="#BACDE2"/><stop offset="1" stop-color="#93A9C2"/></radialGradient>
<linearGradient id="blueCard" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F5CA3"/><stop offset=".5" stop-color="#1C84DE"/><stop offset="1" stop-color="#6DBBFA"/></linearGradient>
<linearGradient id="gloss" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF" stop-opacity=".45"/><stop offset=".45" stop-color="#FFFFFF" stop-opacity=".06"/><stop offset=".46" stop-color="#FFFFFF" stop-opacity="0"/></linearGradient>
<linearGradient id="pearl" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#E4F2FF"/><stop offset=".45" stop-color="#F6F2FF"/><stop offset=".7" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D6EBFF"/></linearGradient>
<linearGradient id="paper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EEF1F5"/></linearGradient>
<linearGradient id="ribbon" x1="0" x2="1"><stop offset="0" stop-color="#1565AD"/><stop offset=".5" stop-color="#2A93EA"/><stop offset="1" stop-color="#1565AD"/></linearGradient>
<radialGradient id="face" cx=".5" cy=".4" r=".7"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EEF1F5"/></radialGradient>
<linearGradient id="marble" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#DCE1E8"/></linearGradient>
<linearGradient id="glass" x1="0" x2="1"><stop offset="0" stop-color="#DCEBFA" stop-opacity=".9"/><stop offset=".35" stop-color="#FFFFFF" stop-opacity=".7"/><stop offset="1" stop-color="#C7DDF3" stop-opacity=".9"/></linearGradient>
<linearGradient id="sand" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#A9CBEC"/><stop offset="1" stop-color="#7CB2E6"/></linearGradient>
<linearGradient id="coinEdge" x1="0" x2="1"><stop offset="0" stop-color="#8C939D"/><stop offset=".3" stop-color="#E9EDF2"/><stop offset=".55" stop-color="#C3CAD3"/><stop offset="1" stop-color="#7E8691"/></linearGradient>
<linearGradient id="green" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0A7449"/><stop offset="1" stop-color="#19A56B"/></linearGradient>
<linearGradient id="frame" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2B2E34"/><stop offset=".5" stop-color="#101216"/><stop offset="1" stop-color="#3A3E46"/></linearGradient>
<linearGradient id="screenG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16181D"/><stop offset="1" stop-color="#0B0C0F"/></linearGradient>
<linearGradient id="flap" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F6F8FB"/><stop offset="1" stop-color="#E3E8EF"/></linearGradient>
<linearGradient id="chainS" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F4F6F9"/><stop offset=".5" stop-color="#C3CAD3"/><stop offset="1" stop-color="#8C939D"/></linearGradient>
<linearGradient id="starB" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7CC4FF"/><stop offset="1" stop-color="#1C84DE"/></linearGradient>
</defs>'''


def stage(body, floor_rx=130, h=H, floor_y=None):
    fy = floor_y if floor_y is not None else h - 30
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{h}" viewBox="0 0 {W} {h}">{DEFS}'
            f'<rect width="{W}" height="{h}" fill="#FFFFFF"/><ellipse cx="{CX}" cy="{h * .53:.0f}" rx="270" ry="{h * .45:.0f}" fill="url(#halo)"/>'
            f'<ellipse cx="{CX}" cy="{fy}" rx="{floor_rx}" ry="11" fill="#0B2540" opacity=".16" filter="url(#blur8)"/>'
            f'<g transform="translate(24 0)">{body}</g></svg>')


def logo(x, y, s, ink='#101216', cx=None):
    """The wordmark and the "perps" badge at the same size. The badge's place and width are set in the page by FIT_LOGOS, from the
    measured text: 0.2 of the size after the wordmark, the text plus .28em padding each side (as mailLogo in server/mail.js).
    cx: centre the whole logo on this x instead of starting it at x."""
    return (f'<g class="lg" data-s="{s}"{f" data-cx=\"{cx}\"" if cx is not None else ""}><text class="wm" x="{x}" y="{y}" font-family="{FONT}" font-size="{s}" font-weight="700" letter-spacing="{-0.045 * s}" fill="{ink}">fundedsky</text>'
            f'<rect class="bd" x="{x}" y="{y - s * 0.86}" width="0" height="{s * 1.14}" rx="{s * 0.26}" fill="#7CC4FF"/>'
            f'<text class="bt" x="{x}" y="{y}" font-family="{FONT}" font-size="{s}" font-weight="650" letter-spacing="{-0.03 * s}" fill="#08080A">perps</text></g>')


# run in the page once fonts are loaded: places each badge from the rendered text widths (any font the stack lands on)
FIT_LOGOS = """() => { for (const g of document.querySelectorAll('g.lg')) {
  const s = +g.dataset.s; const wm = g.querySelector('.wm'), bd = g.querySelector('.bd'), bt = g.querySelector('.bt');
  const wb = wm.getBBox(); const bx = wb.x + wb.width + 0.2 * s;
  // measured at 10x so the canvas's whole-pixel rounding stays under a tenth of a pixel
  const K = 10, cv = document.createElement('canvas').getContext('2d');
  cv.font = `700 ${s * K}px ${getComputedStyle(wm).fontFamily}`; cv.letterSpacing = `${-0.045 * s * K}px`; const mw = cv.measureText('fundedsky');
  cv.font = `650 ${s * K}px ${getComputedStyle(bt).fontFamily}`; cv.letterSpacing = `${-0.03 * s * K}px`; const m = cv.measureText('perps');
  const tw = (m.actualBoundingBoxLeft + m.actualBoundingBoxRight) / K, pa = m.actualBoundingBoxAscent / K, pd = m.actualBoundingBoxDescent / K;
  // the badge box is centred on the ink of "fundedsky" (top of f/d/k to the bottom of y), and the ink of "perps" is centred in the box (as on the site)
  const base = +wm.getAttribute('y'), mid = base + (mw.actualBoundingBoxDescent - mw.actualBoundingBoxAscent) / 2 / K;
  const h = 1.22 * s, top = mid - h / 2, pad = (h - pa - pd) / 2;
  const hp = 0.26 * s; bd.setAttribute('x', bx); bd.setAttribute('y', top); bd.setAttribute('height', h); bd.setAttribute('width', tw + 2 * hp);
  bt.setAttribute('x', bx + hp + m.actualBoundingBoxLeft / K); bt.setAttribute('y', top + pad + pa);
  if (g.dataset.cx) { const x0 = +wm.getAttribute('x'); const w = bx + tw + 2 * hp - x0; g.setAttribute('transform', `translate(${+g.dataset.cx - x0 - w / 2} 0)`); } } }"""


def seal(x, y, fill, icon):
    return (f'<g transform="translate({x} {y})"><circle r="26" fill="{fill}"/><circle r="26" fill="url(#gloss)"/>'
            f'<circle r="20" fill="none" stroke="#FFFFFF" stroke-opacity=".5" stroke-width="1.5" stroke-dasharray="2 3"/>{icon}</g>')


CHECK = '<path d="M-9,0 l6,6 l12,-13" fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>'
ARROW = '<path d="M-8,7 L8,-9 M-3,-9 H8 V2" fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>'


def receipt(done=True):
    zig = ''.join(f'L{206 + i * 10 + 5},{282 if i % 2 == 0 else 290} ' for i in range(14))
    rows = ''.join(f'<rect x="226" y="{120 + i * 24}" width="{[60, 46, 54, 40][i]}" height="7" rx="3.5" fill="#D5DAE1"/>'
                   f'<rect x="{326 - [34, 44, 30, 38][i]}" y="{120 + i * 24}" width="{[34, 44, 30, 38][i]}" height="7" rx="3.5" fill="#C3C9D2"/>' for i in range(4))
    slip = (f'<g transform="rotate(-5 276 160)" filter="url(#drop)">'
            f'<path d="M206,28 H346 V286 L341,290 {zig} L206,286 Z" fill="url(#paper)"/>'
            f'{logo(224, 62, 11)}'
            f'<rect x="224" y="82" width="104" height="1.5" fill="#E1E4E9"/>{rows}'
            f'<rect x="224" y="218" width="104" height="2" fill="#101216"/>'
            f'<rect x="224" y="232" width="40" height="9" rx="4.5" fill="#101216"/><rect x="276" y="230" width="52" height="13" rx="4" fill="#101216"/>'
            f'{seal(330, 248, "#1C84DE", CHECK) if done else ""}</g>')
    back = '<g transform="rotate(7 300 160)" opacity=".9"><rect x="236" y="40" width="130" height="236" rx="4" fill="#F1F4F8"/></g>'
    return stage(back + slip, 110)


def card(x, y, w, h, rot, fill='url(#blueCard)', front=True, chip=''):
    out = f'<g transform="rotate({rot} {x + w / 2} {y + h / 2})" filter="url(#drop)"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="{fill}"/>'
    if front:
        out += (f'<g clip-path="url(#cc)"><circle cx="{x + w * 0.95}" cy="{y + h * 1.05}" r="{h * 0.9}" fill="none" stroke="#FFFFFF" stroke-opacity=".16" stroke-width="1.2"/>'
                f'<circle cx="{x + w * 0.95}" cy="{y + h * 1.05}" r="{h * 0.7}" fill="none" stroke="#FFFFFF" stroke-opacity=".16" stroke-width="1.2"/>'
                f'<circle cx="{x + w * 0.95}" cy="{y + h * 1.05}" r="{h * 0.5}" fill="none" stroke="#FFFFFF" stroke-opacity=".16" stroke-width="1.2"/></g>'
                f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="url(#gloss)"/>'
                f'{logo(x + 22, y + 38, 15, "#FFFFFF")}'
                f'<rect x="{x + 22}" y="{y + 70}" width="40" height="30" rx="6" fill="url(#silver)"/><path d="M{x + 22},{y + 85} h40 M{x + 42},{y + 70} v30 M{x + 32},{y + 70} v8 M{x + 52},{y + 92} v8" stroke="#8C939D" stroke-width="1"/>'
                f'<text x="{x + 22}" y="{y + h - 42}" font-family="{FONT}" font-size="11" font-weight="500" fill="#FFFFFF" fill-opacity=".8">Trader Account</text>'
                f'<text x="{x + 22}" y="{y + h - 22}" font-family="DejaVu Sans Mono,ui-monospace,monospace" font-size="15" font-weight="600" letter-spacing="2" fill="#FFFFFF">FS &#8226;&#8226;&#8226;&#8226; &#8226;&#8226;&#8226;&#8226;</text>'
                f'<circle cx="{x + w - 46}" cy="{y + h - 30}" r="12" fill="#7CC4FF" fill-opacity=".9"/><circle cx="{x + w - 30}" cy="{y + h - 30}" r="12" fill="#FFFFFF" fill-opacity=".7"/>')
        if chip:
            out += (f'<rect x="{x + w - 98}" y="{y + 20}" width="78" height="28" rx="14" fill="#FFFFFF"/>'
                    f'<circle cx="{x + w - 82}" cy="{y + 34}" r="6" fill="#0A7449"/><path d="M{x + w - 85},{y + 34} l2,2.4 l4.2,-4.6" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'
                    f'<text x="{x + w - 71}" y="{y + 39}" font-family="{FONT}" font-size="13" font-weight="700" letter-spacing="-0.3" fill="#0A7449">{chip}</text>')
    return out + '</g>'


def cards(chip=''):
    cc = '<defs><clipPath id="cc"><rect x="146" y="70" width="280" height="176" rx="18" transform="rotate(-8 286 158)"/></clipPath></defs>'
    return stage(cc + card(200, 52, 280, 176, 9, '#DCEBFA', False) + card(146, 70, 280, 176, -8, chip=chip), 150)


def trophy():
    star = '<path d="M276,104 l7,14 15,2 -11,10 3,15 -14,-7 -14,7 3,-15 -11,-10 15,-2z" fill="#FFF4D2" fill-opacity=".85"/>'
    return stage(
        '<g filter="url(#drop)">'
        '<rect x="214" y="246" width="124" height="44" rx="8" fill="url(#marble)" stroke="#E1E4E9"/>'
        '<rect x="246" y="262" width="60" height="14" rx="3" fill="#E9EDF2" stroke="#D5DAE1"/>'
        '<path d="M232,240 h88 l6,8 h-100z" fill="url(#gold)"/>'
        '<path d="M266,192 h20 l6,48 h-32z" fill="url(#gold)"/>'
        '<path d="M214,66 C186,66 176,86 182,108 C188,130 206,140 226,142" fill="none" stroke="url(#gold)" stroke-width="11" stroke-linecap="round"/>'
        '<path d="M338,66 C366,66 376,86 370,108 C364,130 346,140 326,142" fill="none" stroke="url(#gold)" stroke-width="11" stroke-linecap="round"/>'
        '<path d="M206,56 H346 V96 C346,150 316,192 276,192 C236,192 206,150 206,96 Z" fill="url(#gold)"/>'
        '<ellipse cx="276" cy="56" rx="70" ry="10" fill="#FFE29A"/><ellipse cx="276" cy="57" rx="62" ry="7" fill="#A86F12"/>'
        f'{star}<path d="M224,70 C222,120 236,160 258,180" fill="none" stroke="#FFFFFF" stroke-opacity=".55" stroke-width="6" stroke-linecap="round"/>'
        '</g>', 120)


def dial(kind):
    """The gauge, with no reading on it. warn: green, amber and red zones, the needle in the amber zone; info: blue zones, the needle
    in the middle."""
    cx, cy, r = 276, 168, 112

    def arc(a0, a1, rr):
        p0 = (cx + rr * math.cos(math.radians(a0)), cy + rr * math.sin(math.radians(a0)))
        p1 = (cx + rr * math.cos(math.radians(a1)), cy + rr * math.sin(math.radians(a1)))
        return f'M{p0[0]:.1f},{p0[1]:.1f} A{rr},{rr} 0 {1 if a1 - a0 > 180 else 0} 1 {p1[0]:.1f},{p1[1]:.1f}'
    a = lambda pct: 135 + pct * 270
    ticks = ''.join(f'<line x1="{cx + 70 * math.cos(math.radians(a(i / 10))):.1f}" y1="{cy + 70 * math.sin(math.radians(a(i / 10))):.1f}" '
                    f'x2="{cx + 78 * math.cos(math.radians(a(i / 10))):.1f}" y2="{cy + 78 * math.sin(math.radians(a(i / 10))):.1f}" stroke="#9AA2AD" stroke-width="2" stroke-linecap="round"/>' for i in range(11))
    if kind == 'warn':
        zones = (f'<path d="{arc(a(0), a(0.6), 88)}" fill="none" stroke="#9FDDBD" stroke-width="12" stroke-linecap="round"/>'
                 f'<path d="{arc(a(0.62), a(0.8), 88)}" fill="none" stroke="#F2C46D" stroke-width="12"/>'
                 f'<path d="{arc(a(0.82), a(1), 88)}" fill="none" stroke="#F4A3AA" stroke-width="12" stroke-linecap="round"/>')
        at, cap = 0.74, '#F2C46D'
    else:
        zones = (f'<path d="{arc(a(0), a(0.5), 88)}" fill="none" stroke="#BFE0FB" stroke-width="12" stroke-linecap="round"/>'
                 f'<path d="{arc(a(0.52), a(1), 88)}" fill="none" stroke="#7CC4FF" stroke-width="12" stroke-linecap="round"/>')
        at, cap = 0.5, '#1C84DE'
    na = math.radians(a(at))
    return stage(
        f'<g filter="url(#drop)"><circle cx="{cx}" cy="{cy}" r="{r + 10}" fill="url(#silver)"/><circle cx="{cx}" cy="{cy}" r="{r}" fill="url(#face)"/></g>'
        f'{zones}{ticks}'
        f'<line x1="{cx}" y1="{cy}" x2="{cx + 84 * math.cos(na):.1f}" y2="{cy + 84 * math.sin(na):.1f}" stroke="#101216" stroke-width="5" stroke-linecap="round"/>'
        f'<circle cx="{cx}" cy="{cy}" r="11" fill="#101216"/><circle cx="{cx}" cy="{cy}" r="4" fill="{cap}"/>'
        f'{logo(cx, cy + 60, 9, cx=cx)}'
        f'<path d="{arc(200, 250, r + 4)}" fill="none" stroke="#FFFFFF" stroke-opacity=".9" stroke-width="3" stroke-linecap="round"/>', 120)


def hourglass():
    """A calm glass hourglass on a white stand: an account decision, not an alarm."""
    return stage(
        '<g filter="url(#drop)">'
        '<rect x="196" y="34" width="160" height="20" rx="8" fill="url(#marble)" stroke="#D5DAE1"/>'
        '<rect x="196" y="262" width="160" height="20" rx="8" fill="url(#marble)" stroke="#D5DAE1"/>'
        '<rect x="208" y="54" width="9" height="208" rx="4" fill="url(#silver)"/><rect x="335" y="54" width="9" height="208" rx="4" fill="url(#silver)"/>'
        '<path d="M230,56 H322 C322,110 290,140 280,158 C290,176 322,206 322,260 H230 C230,206 262,176 272,158 C262,140 230,110 230,56 Z" fill="url(#glass)" stroke="#B7CBE0" stroke-width="2"/>'
        '<path d="M250,96 H302 C296,118 284,134 276,148 C268,134 256,118 250,96 Z" fill="url(#sand)"/>'
        '<path d="M275,158 V246" stroke="#7CB2E6" stroke-width="2.4"/>'
        '<path d="M240,258 C246,232 262,222 276,222 C290,222 306,232 312,258 Z" fill="url(#sand)"/>'
        '<path d="M240,66 C242,104 256,126 266,142" fill="none" stroke="#FFFFFF" stroke-opacity=".85" stroke-width="5" stroke-linecap="round"/>'
        '</g>', 120)


def padlock():
    """The security object, smaller, in its own shorter slot."""
    body = ('<g transform="translate(0 -6)" filter="url(#drop)">'
            '<path d="M236,112 V82 C236,52 256,36 276,36 C296,36 316,52 316,82 V112" fill="none" stroke="url(#silver)" stroke-width="16" stroke-linecap="round"/>'
            '<path d="M236,112 V82 C236,52 256,36 276,36 C296,36 316,52 316,82 V112" fill="none" stroke="#8C939D" stroke-opacity=".35" stroke-width="2"/>'
            '<rect x="214" y="104" width="124" height="104" rx="18" fill="url(#blueCard)"/><rect x="214" y="104" width="124" height="104" rx="18" fill="url(#gloss)"/>'
            '<circle cx="276" cy="146" r="12" fill="#FFFFFF"/><path d="M270,150 h12 l-3,26 h-6z" fill="#FFFFFF"/>'
            '</g>')
    return stage(body, 90, HS, 214)


def gift():
    """A pearl gift card with a blue ribbon: no percent or amount on it (those are text in the email)."""
    spark = lambda x, y, s: f'<path d="M{x},{y - s} Q{x},{y} {x + s},{y} Q{x},{y} {x},{y + s} Q{x},{y} {x - s},{y} Q{x},{y} {x},{y - s}z" fill="#7CC4FF"/>'
    c = ('<g transform="rotate(-9 276 160)" filter="url(#drop)">'
         '<rect x="126" y="66" width="300" height="190" rx="18" fill="url(#pearl)" stroke="#FFFFFF"/>'
         '<rect x="126" y="66" width="300" height="190" rx="18" fill="url(#gloss)"/>'
         f'{logo(146, 100, 13)}'
         '<rect x="146" y="196" width="120" height="10" rx="5" fill="#C9DDF2"/><rect x="146" y="216" width="80" height="10" rx="5" fill="#DCE7F3"/>'
         '<rect x="356" y="66" width="22" height="190" fill="url(#ribbon)"/>'
         '<path d="M367,118 C330,84 318,112 340,124 C350,130 360,124 367,118z" fill="#1C84DE" stroke="#1565AD"/>'
         '<path d="M367,118 C404,84 416,112 394,124 C384,130 374,124 367,118z" fill="#2A93EA" stroke="#1565AD"/>'
         '<circle cx="367" cy="119" r="7" fill="#1565AD"/></g>')
    return stage(c + spark(110, 70, 10) + spark(452, 252, 12) + spark(440, 64, 7) + spark(96, 230, 6), 140)


STAR = 'M0,-30 L8.8,-12.1 L28.5,-9.3 L14.3,4.6 L17.6,24.3 L0,15 L-17.6,24.3 L-14.3,4.6 L-28.5,-9.3 L-8.8,-12.1 Z'


def medal(metal):
    """A medal on a blue ribbon with a star (no place number): gold for 1st only, silver 2nd, bronze 3rd, plain otherwise."""
    disc, ink = {'gold': ('goldR', '#A86F12'), 'silver': ('silverR', '#7A818C'), 'bronze': ('bronzeR', '#7A4824'), 'plain': ('plainR', '#6F87A3')}[metal]
    rib = ('<path d="M222,20 h38 l40,120 h-38z" fill="#1C84DE"/><path d="M234,20 h10 l40,120 h-10z" fill="#7CC4FF"/>'
           '<path d="M330,20 h-38 l-40,120 h38z" fill="#1565AD"/><path d="M318,20 h-10 l-40,120 h10z" fill="#7CC4FF"/>')
    return stage(
        f'<g filter="url(#drop)">{rib}<circle cx="276" cy="196" r="84" fill="url(#{disc})"/>'
        '<circle cx="276" cy="196" r="66" fill="none" stroke="#FFFFFF" stroke-opacity=".8" stroke-width="2"/>'
        f'<circle cx="276" cy="196" r="62" fill="none" stroke="{ink}" stroke-opacity=".55" stroke-width="1.5"/>'
        f'<g transform="translate(276 198) scale(1.25)"><path d="{STAR}" fill="{ink}" fill-opacity=".75"/></g>'
        f'<g transform="translate(278.5 200.5) scale(1.25)"><path d="{STAR}" fill="#FFFFFF" fill-opacity=".3"/></g>'
        '<path d="M222,150 A72,72 0 0 1 300,124" fill="none" stroke="#FFFFFF" stroke-opacity=".9" stroke-width="4" stroke-linecap="round"/></g>', 100)


def payslip():
    """A payout slip (a landscape cheque-like slip) with a green sent seal: payout sent, payout certificate."""
    c = ('<g transform="rotate(-6 276 160)" filter="url(#drop)">'
         '<rect x="118" y="78" width="316" height="160" rx="10" fill="url(#paper)" stroke="#E1E4E9"/>'
         f'{logo(140, 110, 12)}'
         '<rect x="140" y="126" width="272" height="1.5" fill="#E1E4E9"/>'
         '<rect x="140" y="146" width="70" height="7" rx="3.5" fill="#D5DAE1"/><rect x="140" y="166" width="150" height="16" rx="5" fill="#101216"/>'
         '<rect x="140" y="200" width="96" height="7" rx="3.5" fill="#C3C9D2"/><rect x="140" y="216" width="64" height="7" rx="3.5" fill="#D5DAE1"/>'
         '<path d="M300,214 c10,-14 18,-14 20,-4 c2,10 10,8 16,-4 c6,-12 14,-10 14,2 c0,8 8,8 16,0" fill="none" stroke="#5E636C" stroke-width="2" stroke-linecap="round"/>'
         f'{seal(396, 160, "url(#green)", ARROW)}</g>')
    back = '<g transform="rotate(4 290 160)" opacity=".9"><rect x="134" y="90" width="310" height="156" rx="10" fill="#F1F4F8"/></g>'
    return stage(back + c, 150)


def coins():
    """Three stacks of silver coins with a blue edge stripe (no gold: gold is for trophies and medals)."""
    def stack(x, base, n):
        out = ''
        for i in range(n):
            y = base - i * 14
            out += (f'<ellipse cx="{x}" cy="{y + 7}" rx="46" ry="14" fill="url(#coinEdge)"/><rect x="{x - 46}" y="{y}" width="92" height="7" fill="url(#coinEdge)"/>'
                    f'<rect x="{x - 46}" y="{y + 2.5}" width="92" height="2" fill="#7CC4FF" fill-opacity=".8"/>')
        y = base - (n - 1) * 14
        out += (f'<ellipse cx="{x}" cy="{y}" rx="46" ry="14" fill="url(#silverR)"/><ellipse cx="{x}" cy="{y}" rx="34" ry="10" fill="none" stroke="#FFFFFF" stroke-opacity=".8" stroke-width="1.5"/>'
                f'<ellipse cx="{x}" cy="{y}" rx="30" ry="8.5" fill="none" stroke="#8C939D" stroke-opacity=".5" stroke-width="1"/>')
        return out
    return stage('<g filter="url(#drop)">' + stack(196, 262, 7) + stack(356, 262, 10) + stack(276, 280, 13) + '</g>', 160)


def certificate():
    """A framed certificate: a near-black frame, a white mat, the paper with the logo and a blue rosette (no gold)."""
    lines = ''.join(f'<rect x="{276 - w / 2}" y="{y}" width="{w}" height="{h}" rx="{h / 2}" fill="{c}"/>'
                    for w, y, h, c in [(150, 140, 14, '#101216'), (110, 166, 7, '#C3C9D2'), (170, 182, 7, '#D5DAE1'), (130, 198, 7, '#D5DAE1')])
    ros = ('<g transform="translate(340 226)"><path d="M-10,8 l-8,28 l10,-6 l6,10 l6,-26z M10,8 l8,28 l-10,-6 l-6,10 l-6,-26z" fill="#1565AD"/>'
           + ''.join(f'<circle cx="{18 * math.cos(math.radians(k * 30)):.1f}" cy="{18 * math.sin(math.radians(k * 30)):.1f}" r="7" fill="#1C84DE"/>' for k in range(12))
           + '<circle r="17" fill="#1C84DE"/><circle r="17" fill="url(#gloss)"/><circle r="12" fill="none" stroke="#FFFFFF" stroke-opacity=".6" stroke-width="1.5"/></g>')
    return stage(
        '<g transform="rotate(-3 276 160)" filter="url(#drop)">'
        '<rect x="146" y="44" width="260" height="236" rx="6" fill="url(#frame)"/>'
        '<rect x="160" y="58" width="232" height="208" rx="2" fill="#FFFFFF"/>'
        '<rect x="176" y="74" width="200" height="176" fill="url(#paper)" stroke="#E1E4E9"/>'
        '<rect x="184" y="82" width="184" height="160" fill="none" stroke="#BFE0FB" stroke-width="1.5"/>'
        f'{logo(276, 114, 10, cx=276)}{lines}{ros}'
        '<path d="M150,48 L210,48 L150,108 Z" fill="#FFFFFF" fill-opacity=".08"/></g>', 140)


def calendar():
    """A desk calendar page with one day picked out in blue (no dates on it): market hours."""
    cells = ''.join(f'<rect x="{196 + c * 24}" y="{136 + r * 24}" width="18" height="16" rx="4" fill="{"#1C84DE" if (r, c) == (2, 3) else "#E6EAF0"}"/>'
                    for r in range(5) for c in range(7))
    return stage(
        '<g transform="rotate(-4 276 160)" filter="url(#drop)">'
        '<rect x="180" y="56" width="192" height="236" rx="16" fill="url(#paper)" stroke="#E1E4E9"/>'
        '<path d="M180,72 a16,16 0 0 1 16,-16 h160 a16,16 0 0 1 16,16 v48 h-192z" fill="url(#blueCard)"/>'
        '<path d="M180,72 a16,16 0 0 1 16,-16 h160 a16,16 0 0 1 16,16 v48 h-192z" fill="url(#gloss)"/>'
        f'{logo(198, 100, 12, "#FFFFFF")}'
        '<rect x="214" y="40" width="10" height="30" rx="5" fill="url(#silver)"/><rect x="328" y="40" width="10" height="30" rx="5" fill="url(#silver)"/>'
        f'{cells}</g>', 120)


def clock():
    """A silver desk clock with no reading that matters (hands at ten past ten): planned maintenance."""
    cx, cy, r = 276, 160, 104
    ticks = ''.join(f'<line x1="{cx + (r - 16) * math.cos(math.radians(k * 30)):.1f}" y1="{cy + (r - 16) * math.sin(math.radians(k * 30)):.1f}" '
                    f'x2="{cx + (r - 6) * math.cos(math.radians(k * 30)):.1f}" y2="{cy + (r - 6) * math.sin(math.radians(k * 30)):.1f}" stroke="{"#101216" if k % 3 == 0 else "#9AA2AD"}" stroke-width="{4 if k % 3 == 0 else 2}" stroke-linecap="round"/>' for k in range(12))
    hand = lambda deg, ln, w, col: f'<line x1="{cx}" y1="{cy}" x2="{cx + ln * math.cos(math.radians(deg)):.1f}" y2="{cy + ln * math.sin(math.radians(deg)):.1f}" stroke="{col}" stroke-width="{w}" stroke-linecap="round"/>'
    return stage(
        f'<path d="M226,{cy + r - 8} L206,292 M326,{cy + r - 8} L346,292" stroke="#AEB5BF" stroke-width="10" stroke-linecap="round"/>'
        f'<g filter="url(#drop)"><circle cx="{cx}" cy="{cy}" r="{r + 12}" fill="url(#silver)"/><circle cx="{cx}" cy="{cy}" r="{r}" fill="url(#face)"/></g>'
        f'{ticks}{logo(cx, cy + 46, 8, cx=cx)}{hand(-150, 52, 7, "#101216")}{hand(-30, 76, 5, "#101216")}{hand(160, 84, 2, "#1C84DE")}'
        f'<circle cx="{cx}" cy="{cy}" r="9" fill="#101216"/><circle cx="{cx}" cy="{cy}" r="3.5" fill="#1C84DE"/>'
        f'<path d="M{cx - 80},{cy - 60} A{r - 4},{r - 4} 0 0 1 {cx - 10},{cy - r + 5}" fill="none" stroke="#FFFFFF" stroke-opacity=".9" stroke-width="3" stroke-linecap="round"/>', 120)


LINES = lambda x, y, ws, gap=16, h=7, c='#D5DAE1': ''.join(f'<rect x="{x}" y="{y + i * gap}" width="{w}" height="{h}" rx="{h / 2}" fill="{c}"/>' for i, w in enumerate(ws))


def chat():
    """Support: two speech bubbles, the team's white one (with the logo and its reply as grey lines) and the trader's blue one
    (typing dots). Tickets opened, replied to and closed."""
    back = ('<g filter="url(#drop)" transform="rotate(-3 240 120)">'
            '<path d="M150,52 H330 a24,24 0 0 1 24,24 V150 a24,24 0 0 1 -24,24 H196 L164,202 L170,174 H150 a24,24 0 0 1 -24,-24 V76 a24,24 0 0 1 24,-24 Z" fill="url(#paper)" stroke="#E1E4E9"/>'
            f'{logo(150, 88, 12)}{LINES(150, 108, [170, 140, 96], 18)}</g>')
    front = ('<g filter="url(#drop)" transform="rotate(4 330 210)">'
             '<path d="M268,150 H410 a24,24 0 0 1 24,24 V236 a24,24 0 0 1 -24,24 H404 L410,286 L378,260 H268 a24,24 0 0 1 -24,-24 V174 a24,24 0 0 1 24,-24 Z" fill="url(#blueCard)"/>'
             '<path d="M268,150 H410 a24,24 0 0 1 24,24 V236 a24,24 0 0 1 -24,24 H404 L410,286 L378,260 H268 a24,24 0 0 1 -24,-24 V174 a24,24 0 0 1 24,-24 Z" fill="url(#gloss)"/>'
             '<circle cx="306" cy="205" r="9" fill="#FFFFFF"/><circle cx="339" cy="205" r="9" fill="#FFFFFF" fill-opacity=".8"/><circle cx="372" cy="205" r="9" fill="#FFFFFF" fill-opacity=".6"/></g>')
    return stage(back + front, 150)


def envelope():
    """A sealed envelope with a blue seal: a message from the team, and the topic-neutral object for any email without its own."""
    fs = '<text x="0" y="6" text-anchor="middle" font-family="' + FONT + '" font-size="17" font-weight="800" letter-spacing="-0.5" fill="#FFFFFF">FS</text>'
    return stage(
        '<g transform="rotate(-5 276 168)" filter="url(#drop)">'
        '<rect x="136" y="80" width="280" height="176" rx="14" fill="url(#paper)" stroke="#E1E4E9"/>'
        '<path d="M140,250 L262,170 M412,250 L290,170" stroke="#DCE1E8" stroke-width="2" stroke-linecap="round"/>'
        '<path d="M138,90 a12,12 0 0 1 10,-10 H404 a12,12 0 0 1 10,10 L292,182 a24,24 0 0 1 -32,0 Z" fill="url(#flap)" stroke="#D5DAE1"/>'
        f'{logo(156, 236, 11, "#5E636C")}'
        f'{seal(276, 172, "#1C84DE", fs)}</g>', 140)


def idcard(ok=False):
    """An identity card: a photo panel with a plain silhouette (no real person), grey lines for the details, no numbers.
    ok: a blue check seal once the identity is verified."""
    x, y, w, h = 136, 78, 300, 190
    face = (f'<rect x="{x + 22}" y="{y + 62}" width="84" height="100" rx="10" fill="#DCEBFA"/>'
            f'<circle cx="{x + 64}" cy="{y + 100}" r="19" fill="#7CC4FF"/>'
            f'<path d="M{x + 30},{y + 162} C{x + 32},{y + 132} {x + 46},{y + 124} {x + 64},{y + 124} C{x + 82},{y + 124} {x + 96},{y + 132} {x + 98},{y + 162} Z" fill="#7CC4FF"/>')
    front = (f'<g transform="rotate(-6 286 173)" filter="url(#drop)">'
             f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="url(#pearl)" stroke="#FFFFFF"/>'
             f'<path d="M{x},{y + 18} a18,18 0 0 1 18,-18 H{x + w - 18} a18,18 0 0 1 18,18 V{y + 44} H{x} Z" fill="url(#blueCard)"/>'
             f'{logo(x + 22, y + 29, 12, "#FFFFFF")}'
             f'{face}<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="url(#gloss)"/>'
             f'{LINES(x + 124, y + 74, [120, 90, 136, 70], 20, 8, "#C9D5E3")}'
             f'<rect x="{x + 124}" y="{y + 156}" width="150" height="6" rx="3" fill="#DCE5EF"/>'
             f'{seal(x + w - 18, y + h - 14, "#1C84DE", CHECK) if ok else ""}</g>')
    back = '<g transform="rotate(5 300 170)" opacity=".95"><rect x="160" y="76" width="300" height="190" rx="18" fill="#DCEBFA"/></g>'
    return stage(back + front, 150)


def clipboard():
    """Paperwork: a clipboard with a checklist (two rows ticked), a signature line and a pen. Agreements, forms, the rules to read."""
    row = lambda i, done: (f'<rect x="220" y="{122 + i * 34}" width="18" height="18" rx="5" fill="{"#1C84DE" if done else "#FFFFFF"}" stroke="{"#1C84DE" if done else "#B7C2CF"}" stroke-width="2"/>'
                           + (f'<path d="M224,{131 + i * 34} l4,4 l7,-8" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' if done else '')
                           + f'<rect x="248" y="{127 + i * 34}" width="{[86, 70, 94][i]}" height="8" rx="4" fill="#D5DAE1"/>')
    board = ('<g transform="rotate(-4 276 170)" filter="url(#drop)">'
             '<rect x="196" y="40" width="168" height="250" rx="14" fill="url(#blueCard)"/><rect x="196" y="40" width="168" height="250" rx="14" fill="url(#gloss)"/>'
             '<rect x="208" y="62" width="144" height="216" rx="4" fill="url(#paper)"/>'
             f'{logo(220, 102, 10)}'
             + row(0, True) + row(1, True) + row(2, False) +
             '<path d="M222,256 c8,-12 14,-12 16,-4 c2,8 8,6 13,-3 c5,-9 11,-8 11,1 c0,6 6,6 12,0" fill="none" stroke="#5E636C" stroke-width="2" stroke-linecap="round"/>'
             '<rect x="220" y="264" width="120" height="1.5" fill="#C3C9D2"/>'
             '<rect x="246" y="28" width="68" height="28" rx="8" fill="url(#silver)" stroke="#9AA2AD"/><circle cx="280" cy="36" r="5" fill="#FFFFFF" stroke="#9AA2AD"/></g>')
    pen = ('<g transform="rotate(32 392 196)" filter="url(#dropS)">'
           '<rect x="382" y="96" width="18" height="170" rx="9" fill="url(#frame)"/><rect x="382" y="96" width="18" height="34" rx="9" fill="url(#silver)"/>'
           '<path d="M382,262 h18 l-9,26 z" fill="url(#silver)"/><path d="M389,280 h4 l-2,8 z" fill="#101216"/>'
           '<rect x="397" y="104" width="4" height="56" rx="2" fill="#C3CAD3"/></g>')
    return stage(board + pen, 130)


def target():
    """A target with a dart in the middle: the profit target, and another shot at it."""
    cx, cy = 266, 166
    rings = ''.join(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{c}"/>' for r, c in [(118, 'url(#silver)'), (108, '#FFFFFF'), (90, '#1C84DE'), (72, '#FFFFFF'), (54, '#7CC4FF'), (36, '#FFFFFF'), (18, '#1565AD')])
    dart = ('<g filter="url(#dropS)">'
            f'<line x1="{cx + 4}" y1="{cy - 4}" x2="{cx + 112}" y2="{cy - 112}" stroke="#101216" stroke-width="7" stroke-linecap="round"/>'
            f'<path d="M{cx + 100},{cy - 100} l30,-6 l-12,18 z M{cx + 100},{cy - 100} l6,-30 l12,18 z" fill="#7CC4FF" stroke="#1C84DE" stroke-width="1.5" stroke-linejoin="round"/>'
            f'<path d="M{cx + 112},{cy - 112} l24,-4 l-10,14 z M{cx + 112},{cy - 112} l4,-24 l10,14 z" fill="#1C84DE"/>'
            f'<circle cx="{cx + 4}" cy="{cy - 4}" r="5" fill="url(#silver)"/></g>')
    return stage(f'<g filter="url(#drop)">{rings}</g>'
                 f'<path d="M{cx - 92},{cy - 50} A106,106 0 0 1 {cx - 30},{cy - 104}" fill="none" stroke="#FFFFFF" stroke-opacity=".9" stroke-width="3" stroke-linecap="round"/>' + dart, 130)


def screen():
    """A trading screen on a stand, with a candle chart and no numbers: the trading platforms (a move, an incident)."""
    candles = ''; mids = []
    for i, (o, c, hi, lo) in enumerate([(70, 58, 52, 76), (58, 64, 50, 70), (64, 48, 44, 68), (48, 40, 34, 52), (40, 50, 36, 56), (50, 34, 28, 54), (34, 26, 20, 38), (26, 32, 22, 40), (32, 18, 14, 36)]):
        x = 164 + i * 27; up = c < o; col = '#5FD39B' if up else '#F2777F'; y0 = 112
        candles += (f'<line x1="{x + 6}" y1="{y0 + hi * 1.4:.0f}" x2="{x + 6}" y2="{y0 + lo * 1.4:.0f}" stroke="{col}" stroke-width="2"/>'
                    f'<rect x="{x}" y="{y0 + min(o, c) * 1.4:.0f}" width="12" height="{max(3, abs(o - c) * 1.4):.0f}" rx="2" fill="{col}"/>')
        mids.append((x + 6, y0 + (o + c) / 2 * 1.4 + 22))
    line = 'M' + ' L'.join(f'{x},{y:.0f}' for x, y in mids)
    return stage(
        '<path d="M262,252 h28 l8,30 h-44 z" fill="url(#silver)"/><rect x="216" y="278" width="120" height="12" rx="6" fill="url(#marble)" stroke="#D5DAE1"/>'
        '<g filter="url(#drop)"><rect x="126" y="48" width="300" height="208" rx="16" fill="url(#frame)"/>'
        '<rect x="138" y="60" width="276" height="184" rx="6" fill="url(#screenG)"/>'
        '<rect x="138" y="60" width="276" height="22" rx="6" fill="#1C1E24"/><circle cx="152" cy="71" r="3.5" fill="#3A3E46"/><circle cx="164" cy="71" r="3.5" fill="#3A3E46"/><circle cx="176" cy="71" r="3.5" fill="#3A3E46"/>'
        f'{logo(388, 75, 8, "#D4CFCD", cx=376)}'
        + ''.join(f'<line x1="150" y1="{112 + k * 34}" x2="402" y2="{112 + k * 34}" stroke="#26262A" stroke-width="1"/>' for k in range(4)) +
        f'<path d="{line}" fill="none" stroke="#7CC4FF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" stroke-opacity=".9"/>{candles}'
        '<rect x="126" y="48" width="300" height="208" rx="16" fill="url(#gloss)" opacity=".5"/></g>', 120)


def link():
    """Two linked chain links, one blue and one silver: the affiliate link that ties a partner's audience to FundedSky."""
    # each link is a stadium 170 x 84; the blue one's right end runs through the silver one's left end, the two ends crossing at
    # (0, -30) and (0, 30). Both are drawn, then the blue one again only around the upper crossing, so it passes over the silver
    # link there and under it at the lower crossing.
    a = '<rect x="-158" y="-42" width="170" height="84" rx="42" fill="none" stroke-width="17"/>'
    b = '<rect x="-12" y="-42" width="170" height="84" rx="42" fill="none" stroke-width="17"/>'
    hi = lambda x0, x1: f'<path d="M{x0},-42 H{x1}" fill="none" stroke="#FFFFFF" stroke-opacity=".7" stroke-width="4" stroke-linecap="round"/>'
    return stage(
        '<defs><clipPath id="xover"><circle cx="0" cy="-31" r="15"/></clipPath>'
        '<filter id="dropL" x="-40%" y="-120%" width="180%" height="340%"><feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#0B2540" flood-opacity=".16"/></filter></defs>'
        '<g transform="translate(276 160) rotate(-22)" filter="url(#dropL)">'
        f'<g stroke="url(#blueCard)">{a}</g>{hi(-110, -40)}<g stroke="url(#chainS)">{b}</g>{hi(40, 110)}'
        f'<g clip-path="url(#xover)" stroke="url(#blueCard)">{a}</g></g>', 150)


def newspaper():
    """A folded newspaper with the logo on the masthead, a headline bar, columns and a small chart: briefs, news and product updates."""
    col = lambda x, y, n: LINES(x, y, [92 - (i % 3) * 10 for i in range(n)], 13, 6, '#D5DAE1')
    front = ('<g transform="rotate(-6 276 166)" filter="url(#drop)">'
             '<rect x="146" y="48" width="236" height="246" rx="6" fill="url(#paper)" stroke="#E1E4E9"/>'
             f'{logo(264, 86, 14, cx=264)}'
             '<rect x="164" y="98" width="200" height="2" fill="#101216"/><rect x="164" y="104" width="200" height="1" fill="#101216"/>'
             '<rect x="164" y="118" width="176" height="14" rx="4" fill="#101216"/><rect x="164" y="140" width="124" height="14" rx="4" fill="#101216"/>'
             '<rect x="164" y="166" width="96" height="62" rx="4" fill="#DCEBFA"/>'
             '<path d="M170,216 L190,200 L206,208 L226,184 L254,176" fill="none" stroke="#1C84DE" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'
             f'{col(272, 168, 5)}{col(164, 240, 3)}{col(272, 240, 3)}</g>')
    back = '<g transform="rotate(4 300 170)"><rect x="176" y="56" width="236" height="240" rx="6" fill="#EEF1F5" stroke="#E1E4E9"/></g>'
    return stage(back + front, 140)


def key():
    """A key with a blue bow on a ring, with a FundedSky tag: you're in (a new account, an account unlocked)."""
    teeth = 'M346,158 h86 v12 h-10 v14 h-10 v-14 h-8 v20 h-10 v-20 h-8 v10 h-10 v-10 h-30 z'
    tag = ('<g transform="rotate(10 190 236)" filter="url(#dropS)">'
           '<path d="M132,212 h128 a10,10 0 0 1 10,10 v32 a10,10 0 0 1 -10,10 h-128 l-18,-26 z" fill="url(#paper)" stroke="#D5DAE1"/>'
           '<circle cx="132" cy="238" r="5" fill="#FFFFFF" stroke="#B7C2CF" stroke-width="2"/>'
           f'{logo(204, 243, 10, cx=204)}</g>')
    return stage(
        '<path d="M214,136 C188,116 156,124 146,150 C138,172 136,210 132,236" fill="none" stroke="url(#silver)" stroke-width="6" stroke-linecap="round"/>'
        + tag +
        '<g transform="rotate(-16 300 160)" filter="url(#drop)">'
        '<rect x="300" y="150" width="140" height="20" rx="6" fill="url(#silver)" stroke="#9AA2AD"/>'
        f'<path d="{teeth}" fill="url(#silver)" stroke="#9AA2AD"/>'
        '<rect x="306" y="157" width="128" height="4" rx="2" fill="#AEB5BF"/>'
        '<circle cx="262" cy="160" r="58" fill="url(#blueCard)"/><circle cx="262" cy="160" r="58" fill="url(#gloss)"/>'
        '<circle cx="262" cy="160" r="42" fill="none" stroke="#FFFFFF" stroke-opacity=".3" stroke-width="2"/>'
        '<circle cx="262" cy="160" r="28" fill="none" stroke="#FFFFFF" stroke-opacity=".2" stroke-width="2"/>'
        '<circle cx="230" cy="150" r="13" fill="#FFFFFF"/></g>'
        '<path d="M214,136 C222,142 226,150 224,158" fill="none" stroke="url(#silver)" stroke-width="6" stroke-linecap="round"/>', 150)


def magnifier():
    """A magnifying glass over a page of trades: something is being looked at more closely (trades under review, a payout on hold)."""
    page = ('<g transform="rotate(-5 250 168)" filter="url(#drop)">'
            '<rect x="150" y="44" width="200" height="248" rx="8" fill="url(#paper)" stroke="#E1E4E9"/>'
            f'{logo(170, 78, 10)}<rect x="170" y="92" width="160" height="1.5" fill="#E1E4E9"/>'
            + ''.join(f'<rect x="170" y="{108 + i * 20}" width="{[56, 44, 60, 50, 40, 58, 46, 52][i]}" height="7" rx="3.5" fill="#D5DAE1"/>'
                      f'<rect x="{330 - [30, 38, 26, 34, 40, 28, 36, 30][i]}" y="{108 + i * 20}" width="{[30, 38, 26, 34, 40, 28, 36, 30][i]}" height="7" rx="3.5" fill="#C3C9D2"/>' for i in range(8))
            + '</g>')
    cx, cy, r = 318, 150, 64
    glass = ('<g filter="url(#drop)">'
             f'<line x1="{cx + 46}" y1="{cy + 46}" x2="{cx + 108}" y2="{cy + 108}" stroke="url(#frame)" stroke-width="22" stroke-linecap="round"/>'
             f'<line x1="{cx + 40}" y1="{cy + 40}" x2="{cx + 58}" y2="{cy + 58}" stroke="url(#silver)" stroke-width="16"/>'
             f'<circle cx="{cx}" cy="{cy}" r="{r + 10}" fill="url(#silver)"/><circle cx="{cx}" cy="{cy}" r="{r}" fill="#F4F9FF"/>'
             f'<rect x="{cx - 44}" y="{cy - 18}" width="70" height="12" rx="6" fill="#C3C9D2"/><rect x="{cx - 44}" y="{cy + 8}" width="88" height="12" rx="6" fill="#1C84DE" fill-opacity=".85"/>'
             f'<rect x="{cx - 44}" y="{cy + 34}" width="56" height="12" rx="6" fill="#D5DAE1"/>'
             f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="url(#glass)" opacity=".45"/>'
             f'<path d="M{cx - 44},{cy - 30} A{r - 10},{r - 10} 0 0 1 {cx - 4},{cy - 52}" fill="none" stroke="#FFFFFF" stroke-opacity=".95" stroke-width="5" stroke-linecap="round"/></g>')
    return stage(page + glass, 140)


def rating():
    """A review card with five blue stars and no score: asking a trader for a review (never a rating we made up)."""
    star = lambda x, s: f'<g transform="translate({x} 176) scale({s})"><path d="{STAR}" fill="url(#starB)" stroke="#1565AD" stroke-width="1.2" stroke-linejoin="round"/></g>'
    return stage(
        '<g transform="rotate(-5 276 166)" filter="url(#drop)">'
        '<path d="M144,74 H408 a20,20 0 0 1 20,20 V226 a20,20 0 0 1 -20,20 H232 L196,278 L202,246 H144 a20,20 0 0 1 -20,-20 V94 a20,20 0 0 1 20,-20 Z" fill="url(#pearl)" stroke="#FFFFFF"/>'
        '<path d="M144,74 H408 a20,20 0 0 1 20,20 V226 a20,20 0 0 1 -20,20 H232 L196,278 L202,246 H144 a20,20 0 0 1 -20,-20 V94 a20,20 0 0 1 20,-20 Z" fill="url(#gloss)"/>'
        f'{logo(148, 110, 12)}'
        + ''.join(star(170 + i * 53, 0.78) for i in range(5)) +
        f'{LINES(148, 214, [150, 100], 14, 7, "#C9DDF2")}</g>', 150)


ART = {
    'receipt': lambda: receipt(True), 'receipt-plain': lambda: receipt(False),
    'card': cards, 'card-funded': lambda: cards('Funded'), 'calendar': calendar, 'clock': clock,
    'trophy': trophy, 'payslip': payslip, 'coins': coins, 'certificate': certificate,
    'dial-amber': lambda: dial('warn'), 'dial-blue': lambda: dial('info'), 'hourglass': hourglass,
    'padlock': padlock, 'gift': gift,
    'medal-gold': lambda: medal('gold'), 'medal-silver': lambda: medal('silver'), 'medal-bronze': lambda: medal('bronze'), 'medal': lambda: medal('plain'),
    'chat': chat, 'envelope': envelope, 'idcard': idcard, 'idcard-ok': lambda: idcard(True), 'clipboard': clipboard, 'target': target,
    'screen': screen, 'link': link, 'newspaper': newspaper, 'key': key, 'magnifier': magnifier, 'rating': rating,
}


def save(png, path):
    im = Image.open(io.BytesIO(png)).convert('RGB')
    for q in (86, 82, 78, 72, 66):
        im.save(path, 'JPEG', quality=q, optimize=True, progressive=True)
        if os.path.getsize(path) < 120_000:
            break
    assert os.path.getsize(path) < 120_000, path
    return im.size


def main(names):
    """names: only these objects (python3 tools/mail/hart.py chat envelope), else all of them"""
    bad = [n for n in names if n not in ART]
    assert not bad, f'unknown object: {bad}'
    os.makedirs(OUT, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(device_scale_factor=2)
        for name, fn in ART.items():
            if names and name not in names:
                continue
            svg = fn()
            h = HS if name == 'padlock' else H
            pg.set_viewport_size({'width': W, 'height': h})
            pg.set_content(f'<html><body style="margin:0;background:#FFFFFF">{svg}</body></html>')
            pg.evaluate('document.fonts.ready')
            pg.evaluate(FIT_LOGOS)
            pg.wait_for_timeout(30)
            path = os.path.join(OUT, name + '.jpg')
            size = save(pg.screenshot(clip={'x': 0, 'y': 0, 'width': W, 'height': h}), path)
            print(f'{name}.jpg {size[0]}x{size[1]} {os.path.getsize(path) / 1024:.1f} KB')
        b.close()


if __name__ == '__main__':
    main(sys.argv[1:])
