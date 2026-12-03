"""Sale-occasion objects for campaign emails (server/campaigns.js artOf), in the hart.py style. Renders into web/runtime/mail/h/."""
import sys, math, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hart import DEFS, stage, logo, W, H, FONT, FIT_LOGOS, save
from playwright.sync_api import sync_playwright

from hart import OUT  # web/runtime/mail/h (python3 tools/mail/hart_occ_b.py [name ...])


def spark(x, y, s, c='#7CC4FF'):
    return f'<path d="M{x},{y - s} Q{x},{y} {x + s},{y} Q{x},{y} {x},{y + s} Q{x},{y} {x - s},{y} Q{x},{y} {x},{y - s}z" fill="{c}"/>'


def star(x, y, r, fill='#FFFFFF', extra=''):
    pts = []
    for i in range(10):
        a = -math.pi / 2 + i * math.pi / 5
        rr = r if i % 2 == 0 else r * 0.382
        pts.append(f'{x + rr * math.cos(a):.1f},{y + rr * math.sin(a):.1f}')
    return f'<polygon points="{" ".join(pts)}" fill="{fill}" {extra}/>'


# ---------------------------------------------------------------- flag
def flag():
    x0, y0, w, h = 138, 74, 290, 152
    A, ph = 9, 0.4

    def pt(u, v):
        wave = A * (0.25 + 0.75 * u) * math.sin(2 * math.pi * 1.4 * u - ph)
        return x0 + u * w, y0 + v * h + wave

    def band(v0, v1, u0=0, u1=1, n=48):
        top = [pt(u0 + (u1 - u0) * k / n, v0) for k in range(n + 1)]
        bot = [pt(u0 + (u1 - u0) * k / n, v1) for k in range(n, -1, -1)]
        return ' '.join(f'{x:.1f},{y:.1f}' for x, y in top + bot)
    s = '<defs><linearGradient id="flag-pole" x1="0" x2="1"><stop offset="0" stop-color="#8C939D"/><stop offset=".35" stop-color="#FFFFFF"/><stop offset=".7" stop-color="#C3CAD3"/><stop offset="1" stop-color="#7E8691"/></linearGradient></defs>'
    s += '<g filter="url(#drop)">'
    s += f'<polygon points="{band(0, 1)}" fill="#C8283A"/>'
    for i in range(1, 13, 2):
        s += f'<polygon points="{band(i / 13 - 0.0005, (i + 1) / 13 + 0.0005)}" fill="#FFFFFF"/>'
    s += f'<polygon points="{band(0, 7 / 13, 0, 0.4)}" fill="#14468F"/>'
    for r in range(5):
        n = 5 if r % 2 == 0 else 4
        for c in range(n):
            u = 0.4 * ((c + (0.5 if n == 4 else 0)) + 0.5) / 5
            v = 7 / 13 * (r + 0.55) / 5.1
            x, y = pt(u, v)
            s += star(x, y, 4.6)
    # fold shading as one gradient (no seams)
    stops = ''
    for k in range(41):
        u = k / 40
        d = math.cos(2 * math.pi * 1.4 * u - ph)
        col, op = ('#0B2540', 0.16 * d) if d > 0 else ('#FFFFFF', 0.30 * -d)
        stops += f'<stop offset="{u:.3f}" stop-color="{col}" stop-opacity="{op:.3f}"/>'
    s += f'<defs><linearGradient id="flag-fold" x1="{x0}" x2="{x0 + w}" gradientUnits="userSpaceOnUse">{stops}</linearGradient></defs>'
    s += f'<polygon points="{band(0, 1)}" fill="url(#flag-fold)"/>'
    s += '</g>'
    px = 130
    s += ('<g filter="url(#dropS)">'
          f'<rect x="{px - 4}" y="62" width="8" height="238" rx="4" fill="url(#flag-pole)"/>'
          f'<ellipse cx="{px}" cy="298" rx="20" ry="6" fill="url(#silver)" stroke="#9AA2AD" stroke-width=".8"/>'
          f'<circle cx="{px}" cy="54" r="10" fill="url(#silverR)"/><ellipse cx="{px - 3}" cy="50" rx="3" ry="2" fill="#FFF" opacity=".9"/>'
          f'<rect x="{px - 6}" y="60" width="12" height="5" rx="2" fill="url(#silver)" stroke="#9AA2AD" stroke-width=".6"/></g>')
    s += spark(98, 96, 8) + spark(470, 78, 10) + spark(456, 248, 7) + spark(76, 232, 6)
    return stage(s, 150)


# ---------------------------------------------------------------- juneteenth
def juneteenth():
    cx, cy = 276, 160
    s = '<defs>'
    s += '<linearGradient id="juneteenth-top" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0F5CA3"/><stop offset="1" stop-color="#2A93EA"/></linearGradient>'
    s += '<linearGradient id="juneteenth-bot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E23A4C"/><stop offset="1" stop-color="#A81B2C"/></linearGradient>'
    s += f'<clipPath id="juneteenth-clip"><circle cx="{cx}" cy="{cy}" r="100"/></clipPath></defs>'
    s += f'<g filter="url(#drop)"><circle cx="{cx}" cy="{cy}" r="118" fill="url(#coinEdge)"/>'
    s += f'<circle cx="{cx}" cy="{cy}" r="110" fill="url(#silver)"/><circle cx="{cx}" cy="{cy}" r="103" fill="#8C939D" opacity=".55"/></g>'
    s += f'<g clip-path="url(#juneteenth-clip)"><rect x="{cx - 100}" y="{cy - 100}" width="200" height="200" fill="url(#juneteenth-top)"/>'
    s += f'<path d="M{cx - 110},{cy + 38} Q{cx},{cy - 34} {cx + 110},{cy + 38} L{cx + 110},{cy + 110} L{cx - 110},{cy + 110}z" fill="url(#juneteenth-bot)"/>'
    s += f'<path d="M{cx - 110},{cy + 38} Q{cx},{cy - 34} {cx + 110},{cy + 38}" fill="none" stroke="#FFFFFF" stroke-width="3" stroke-opacity=".9"/></g>'
    pts = []
    for i in range(20):
        a = -math.pi / 2 + i * math.pi / 10
        rr = 70 if i % 2 == 0 else 50
        pts.append(f'{cx + rr * math.cos(a):.1f},{cy - 4 + rr * math.sin(a):.1f}')
    s += f'<polygon points="{" ".join(pts)}" fill="none" stroke="#FFFFFF" stroke-width="3.2" stroke-linejoin="round" stroke-opacity=".95"/>'
    s += star(cx, cy - 2, 34, '#FFFFFF')
    s += f'<circle cx="{cx}" cy="{cy}" r="100" fill="none" stroke="#FFFFFF" stroke-opacity=".7" stroke-width="1.5"/>'
    s += f'<path d="M{cx - 92},{cy - 36} A100,100 0 0 1 {cx - 20},{cy - 96}" fill="none" stroke="#FFFFFF" stroke-opacity=".6" stroke-width="4" stroke-linecap="round"/>'
    s += f'<ellipse cx="{cx - 30}" cy="{cy - 62}" rx="64" ry="30" transform="rotate(-24 {cx - 30} {cy - 62})" fill="url(#gloss)" opacity=".7"/>'
    s += spark(112, 80, 10) + spark(452, 96, 8) + spark(440, 256, 11) + spark(100, 244, 6)
    return stage(s, 140)


# ---------------------------------------------------------------- fireworks
def burst(cx, cy, r, n, c1, c2, rot=0):
    s = f'<circle cx="{cx}" cy="{cy}" r="{r * .34:.0f}" fill="{c2}" opacity=".18"/><circle cx="{cx}" cy="{cy}" r="{r * .12:.0f}" fill="{c1}"/>'
    for i in range(n):
        a = rot + i * 2 * math.pi / n
        ca, sa = math.cos(a), math.sin(a)
        rr = r * (1 if i % 2 == 0 else 0.78)
        s += f'<line x1="{cx + ca * r * .22:.1f}" y1="{cy + sa * r * .22:.1f}" x2="{cx + ca * rr:.1f}" y2="{cy + sa * rr:.1f}" stroke="{c2}" stroke-width="2" stroke-linecap="round" opacity=".55"/>'
        s += f'<line x1="{cx + ca * rr * .62:.1f}" y1="{cy + sa * rr * .62:.1f}" x2="{cx + ca * rr:.1f}" y2="{cy + sa * rr:.1f}" stroke="{c1}" stroke-width="5" stroke-linecap="round"/>'
        # drooping spark tail beyond the tip
        ex, ey = cx + ca * (rr + 14), cy + sa * (rr + 14) + 9
        s += f'<circle cx="{ex:.1f}" cy="{ey:.1f}" r="2.6" fill="{c2}"/>'
    return s


def fireworks():
    s = burst(276, 120, 86, 16, '#A3ABB6', '#D3D8DF', 0.1)
    s += burst(120, 196, 62, 12, '#D62B3F', '#FF6B7B', 0.3)
    s += burst(436, 190, 66, 14, '#1C84DE', '#7CC4FF', 0.0)
    s += spark(276, 120, 10, '#FFFFFF')
    s += spark(120, 196, 8, '#FFFFFF') + spark(436, 190, 8, '#FFFFFF')
    s += spark(190, 40, 8, '#FF6B7B') + spark(380, 36, 7, '#7CC4FF') + spark(276, 252, 10, '#C3CAD3')
    s += spark(40, 110, 6, '#7CC4FF') + spark(512, 100, 7, '#FF6B7B') + spark(520, 260, 6, '#C3CAD3') + spark(30, 270, 5, '#C3CAD3')
    for x, y, c in [(205, 262, '#FF6B7B'), (350, 266, '#7CC4FF'), (250, 280, '#C3CAD3'), (320, 278, '#FF6B7B'), (60, 160, '#C3CAD3'), (500, 150, '#C3CAD3')]:
        s += f'<circle cx="{x}" cy="{y}" r="3" fill="{c}"/>'
    return stage(s, 120)


# ---------------------------------------------------------------- beachball
def beachball():
    cx, cy, r = 238, 160, 104
    s = ('<defs><radialGradient id="beachball-shade" cx=".36" cy=".3" r=".8"><stop offset="0" stop-color="#FFFFFF" stop-opacity=".55"/><stop offset=".4" stop-color="#FFFFFF" stop-opacity="0"/>'
         '<stop offset=".75" stop-color="#0B2540" stop-opacity=".08"/><stop offset="1" stop-color="#0B2540" stop-opacity=".34"/></radialGradient>'
         f'<clipPath id="beachball-clip"><circle cx="0" cy="0" r="{r}"/></clipPath>'
         '<linearGradient id="beachball-lens" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4A6C8C"/><stop offset=".5" stop-color="#16283A"/><stop offset="1" stop-color="#0B141E"/></linearGradient></defs>')
    s += f'<ellipse cx="{cx + 6}" cy="288" rx="92" ry="9" fill="#0B2540" opacity=".16" filter="url(#blur8)"/>'
    bounds = [-90, -67.5, -22.5, 22.5, 67.5, 90]
    cols = ['#7CC4FF', '#FFFFFF', '#1C84DE', '#FF7A66', '#FFFFFF']
    seg = ''
    def bpath(phi):
        x = r * math.sin(math.radians(phi))
        return x
    for i in range(5):
        a, b = bpath(bounds[i]), bpath(bounds[i + 1])
        def arc(x, down):
            rx = abs(x)
            if rx < 0.5:
                return f'L0,{r}' if down else 'L0,-%d' % r
            sw = (1 if x > 0 else 0) if down else (0 if x > 0 else 1)
            return f'A{rx:.1f},{r} 0 0 {sw} 0,{r if down else -r}'
        seg += f'<path d="M0,-{r} {arc(a, True)} {arc(b, False)}z" fill="{cols[i]}" stroke="#FFFFFF" stroke-width="1" stroke-opacity=".6"/>'
    s += (f'<g transform="translate({cx} {cy})" filter="url(#drop)"><g transform="rotate(18)"><g clip-path="url(#beachball-clip)">{seg}'
          f'<circle cx="0" cy="-{r - 3}" r="14" fill="#FFFFFF" stroke="#DDE2E8"/><circle cx="0" cy="{r - 3}" r="14" fill="#FFFFFF" stroke="#DDE2E8"/></g></g>'
          f'<circle r="{r}" fill="url(#beachball-shade)"/>'
          f'<ellipse cx="-34" cy="-58" rx="40" ry="22" transform="rotate(-38 -34 -58)" fill="#FFFFFF" opacity=".55"/></g>')
    # sunglasses
    s += '<defs><filter id="beachball-ds" x="-40%" y="-100%" width="180%" height="300%"><feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#0B2540" flood-opacity=".14"/></filter></defs>'
    g = ('<g transform="translate(404 262) rotate(-8)" filter="url(#beachball-ds)">'
         '<path d="M-52,-8 L-64,-14" stroke="#101216" stroke-width="5" stroke-linecap="round"/><path d="M52,-8 L64,-14" stroke="#101216" stroke-width="5" stroke-linecap="round"/>'
         '<path d="M-14,-6 Q0,-16 14,-6" fill="none" stroke="#101216" stroke-width="5" stroke-linecap="round"/>'
         '<rect x="-56" y="-12" width="44" height="32" rx="14" fill="url(#beachball-lens)" stroke="#2B2E34" stroke-width="4"/>'
         '<rect x="12" y="-12" width="44" height="32" rx="14" fill="url(#beachball-lens)" stroke="#2B2E34" stroke-width="4"/>'
         '<path d="M-48,-2 Q-42,-6 -34,-6" stroke="#FFFFFF" stroke-opacity=".7" stroke-width="3" fill="none" stroke-linecap="round"/>'
         '<path d="M20,-2 Q26,-6 34,-6" stroke="#FFFFFF" stroke-opacity=".7" stroke-width="3" fill="none" stroke-linecap="round"/></g>')
    s += g + spark(96, 84, 10) + spark(380, 70, 8) + spark(80, 232, 6) + spark(450, 150, 7, '#FFC93C')
    return stage(s, 120)


# ---------------------------------------------------------------- apple
def book(x, y, w, h, cover, dark, pages=True):
    s = f'<g><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="{cover}"/>'
    s += f'<rect x="{x + 12}" y="{y + h * .22}" width="{w - 16}" height="{h * .56}" rx="2" fill="url(#paper)"/>'
    for k in range(1, 4):
        s += f'<line x1="{x + 14}" y1="{y + h * .22 + k * h * .14:.1f}" x2="{x + w - 6}" y2="{y + h * .22 + k * h * .14:.1f}" stroke="#D5DBE3" stroke-width="1"/>'
    s += f'<rect x="{x}" y="{y}" width="14" height="{h}" rx="6" fill="{dark}"/>'
    s += f'<rect x="{x}" y="{y}" width="{w}" height="{h * .16}" rx="5" fill="#FFFFFF" opacity=".22"/></g>'
    return s


def apple():
    cx = 276
    s = ('<defs><radialGradient id="apple-skin" cx=".35" cy=".3" r=".85"><stop offset="0" stop-color="#FF7B7B"/><stop offset=".35" stop-color="#E02B36"/><stop offset=".8" stop-color="#B01223"/><stop offset="1" stop-color="#7E0B18"/></radialGradient>'
         '<linearGradient id="apple-leaf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5BD08C"/><stop offset="1" stop-color="#14894E"/></linearGradient>'
         '<linearGradient id="apple-pearl" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F8F4FF"/><stop offset=".5" stop-color="#E6EFFA"/><stop offset="1" stop-color="#C9D9EC"/></linearGradient></defs>')
    s += '<g filter="url(#drop)">'
    s += book(cx - 124, 252, 248, 42, 'url(#blueCard)', '#0F4F8C')
    s += book(cx - 112, 214, 226, 40, 'url(#apple-pearl)', '#7F9CC0')
    s += book(cx - 100, 178, 206, 38, 'url(#ribbon)', '#0F4F8C')
    s += '</g>'
    ay = 118
    ap = (f'M{cx},{ay - 38} C{cx + 14},{ay - 56} {cx + 62},{ay - 50} {cx + 60},{ay + 8} C{cx + 58},{ay + 52} {cx + 30},{ay + 66} {cx + 14},{ay + 60} '
          f'C{cx + 6},{ay + 57} {cx - 6},{ay + 57} {cx - 14},{ay + 60} C{cx - 30},{ay + 66} {cx - 58},{ay + 52} {cx - 60},{ay + 8} C{cx - 62},{ay - 50} {cx - 14},{ay - 56} {cx},{ay - 38}z')
    s += f'<path d="{ap}" fill="url(#apple-skin)" filter="url(#drop)"/>'
    s += f'<path d="M{cx - 44},{ay - 18} C{cx - 52},{ay - 4} {cx - 50},{ay + 16} {cx - 42},{ay + 28}" fill="none" stroke="#FFFFFF" stroke-opacity=".6" stroke-width="7" stroke-linecap="round"/>'
    s += f'<path d="M{cx},{ay - 38} C{cx + 2},{ay - 52} {cx + 6},{ay - 62} {cx + 10},{ay - 70}" fill="none" stroke="#6B3F1D" stroke-width="6" stroke-linecap="round"/>'
    s += f'<path d="M{cx + 10},{ay - 62} C{cx + 20},{ay - 86} {cx + 52},{ay - 88} {cx + 66},{ay - 78} C{cx + 56},{ay - 58} {cx + 28},{ay - 52} {cx + 10},{ay - 62}z" fill="url(#apple-leaf)" stroke="#0E7040" stroke-width="1"/>'
    s += f'<path d="M{cx + 14},{ay - 63} C{cx + 30},{ay - 70} {cx + 46},{ay - 76} {cx + 60},{ay - 78}" fill="none" stroke="#0E7040" stroke-opacity=".6" stroke-width="1.5"/>'
    # pencil resting at the right of the stack
    s += ('<g transform="translate(468 278) rotate(-95)" filter="url(#dropS)"><rect x="-6" y="-70" width="12" height="104" fill="#FFC93C"/><rect x="-6" y="-70" width="4" height="104" fill="#FFFFFF" opacity=".35"/>'
          '<path d="M-6,34 L0,52 L6,34z" fill="#F3D9B8"/><path d="M-2.5,45 L0,52 L2.5,45z" fill="#2B2E34"/>'
          '<rect x="-6" y="-84" width="12" height="14" rx="3" fill="#E85D6C"/><rect x="-6" y="-74" width="12" height="5" fill="url(#silver)"/></g>')
    s += spark(100, 90, 10) + spark(450, 80, 8) + spark(104, 238, 6) + spark(430, 180, 6)
    return stage(s, 140)


# ---------------------------------------------------------------- hardhat
def hardhat():
    cx = 232
    s = ('<defs><radialGradient id="hardhat-dome" cx=".36" cy=".28" r=".9"><stop offset="0" stop-color="#6DBBFA"/><stop offset=".4" stop-color="#1C84DE"/><stop offset="1" stop-color="#0F4F8C"/></radialGradient>'
         '<linearGradient id="hardhat-brim" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#2A93EA"/><stop offset="1" stop-color="#0F4F8C"/></linearGradient>'
         '<linearGradient id="hardhat-ridge" x1="0" x2="1"><stop offset="0" stop-color="#2A93EA"/><stop offset=".4" stop-color="#8FD0FF"/><stop offset="1" stop-color="#1C84DE"/></linearGradient>'
         f'<clipPath id="hardhat-clip"><path d="M{cx - 110},236 C{cx - 112},146 {cx - 62},92 {cx},92 C{cx + 62},92 {cx + 112},146 {cx + 110},236z"/></clipPath>'
         '<mask id="hardhat-m"><rect x="-60" y="-60" width="120" height="120" fill="#FFF"/><rect x="-44" y="-9" width="34" height="18" fill="#000"/></mask></defs>')
    s += '<g filter="url(#drop)">'
    s += f'<path d="M{cx - 110},236 C{cx - 112},146 {cx - 62},92 {cx},92 C{cx + 62},92 {cx + 112},146 {cx + 110},236z" fill="url(#hardhat-dome)"/>'
    s += f'<g clip-path="url(#hardhat-clip)"><path d="M{cx - 26},80 L{cx + 26},80 L{cx + 34},240 L{cx - 34},240z" fill="url(#hardhat-ridge)"/>'
    for dx in (-26, 26):
        s += f'<path d="M{cx + dx},60 L{cx + dx * 1.3},240" stroke="#0F4F8C" stroke-opacity=".35" stroke-width="2"/>'
    s += f'<path d="M{cx - 110},210 L{cx + 110},210" stroke="#0F4F8C" stroke-opacity=".0"/></g>'
    s += '</g>'
    s += f'<path d="M{cx - 90},170 C{cx - 86},130 {cx - 66},108 {cx - 44},96" fill="none" stroke="#FFFFFF" stroke-opacity=".65" stroke-width="8" stroke-linecap="round"/>'
    s += f'<path d="M{cx - 98},206 C{cx - 97},196 {cx - 95},188 {cx - 93},182" fill="none" stroke="#FFFFFF" stroke-opacity=".5" stroke-width="5" stroke-linecap="round"/>'
    s += f'<rect x="{cx - 138}" y="226" width="276" height="32" rx="16" fill="url(#hardhat-brim)"/><rect x="{cx - 130}" y="230" width="260" height="8" rx="4" fill="#FFFFFF" opacity=".28"/>'
    s += ('<g transform="translate(380 272) rotate(-18)" filter="url(#dropS)">'
          '<rect x="0" y="-12" width="116" height="24" rx="12" fill="url(#chainS)" stroke="#8C939D" stroke-width="1"/>'
          '<rect x="8" y="-8" width="102" height="5" rx="2.5" fill="#FFFFFF" opacity=".8"/>'
          '<circle cx="112" cy="0" r="13" fill="url(#silverR)" stroke="#8C939D"/><circle cx="112" cy="0" r="5" fill="#E8EDF3" stroke="#8C939D"/>'
          '<g mask="url(#hardhat-m)"><circle cx="0" cy="0" r="30" fill="url(#silverR)" stroke="#8C939D" stroke-width="1"/></g></g>')
    s += spark(84, 96, 10) + spark(430, 82, 8) + spark(90, 242, 6) + spark(466, 212, 7)
    return stage(s, 150)


# ---------------------------------------------------------------- compass
def compass():
    cx, cy, r = 276, 172, 104
    s = ('<defs><radialGradient id="compass-face" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#E6EEF8"/></radialGradient>'
         '<linearGradient id="compass-ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6DBBFA"/><stop offset=".5" stop-color="#1C84DE"/><stop offset="1" stop-color="#0F4F8C"/></linearGradient></defs>')
    s += f'<g filter="url(#drop)"><rect x="{cx - 11}" y="{cy - r - 22}" width="22" height="26" rx="5" fill="url(#silver)" stroke="#9AA2AD"/>'
    s += f'<circle cx="{cx}" cy="{cy - r - 28}" r="14" fill="none" stroke="url(#chainS)" stroke-width="6"/>'
    s += f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="url(#coinEdge)"/><circle cx="{cx}" cy="{cy}" r="{r - 7}" fill="url(#silver)"/></g>'
    s += f'<circle cx="{cx}" cy="{cy}" r="{r - 14}" fill="url(#compass-ring)"/><circle cx="{cx}" cy="{cy}" r="{r - 24}" fill="url(#compass-face)" stroke="#FFFFFF" stroke-width="2"/>'
    for i in range(48):
        a = math.radians(i * 7.5)
        big = i % 4 == 0
        r1, r2 = (r - 28, r - 42) if big else (r - 28, r - 36)
        s += f'<line x1="{cx + r1 * math.sin(a):.1f}" y1="{cy - r1 * math.cos(a):.1f}" x2="{cx + r2 * math.sin(a):.1f}" y2="{cy - r2 * math.cos(a):.1f}" stroke="{"#1C84DE" if big else "#9DB4CE"}" stroke-width="{2.4 if big else 1.4}" stroke-linecap="round"/>'
    # compass rose points
    for k in range(4):
        s += f'<path d="M{cx},{cy - 52} L{cx + 8},{cy} L{cx},{cy + 52} L{cx - 8},{cy}z" fill="#C9DDF2" opacity=".6" transform="rotate({k * 90 + 0} {cx} {cy}) scale(1)"/>' if k < 2 else ''
    s += f'<g transform="rotate(45 {cx} {cy})" filter="url(#dropS)">'
    s += f'<path d="M{cx},{cy - 64} L{cx + 11},{cy} L{cx - 11},{cy}z" fill="#1C84DE"/><path d="M{cx},{cy - 64} L{cx},{cy} L{cx - 11},{cy}z" fill="#0F5CA3"/>'
    s += f'<path d="M{cx},{cy + 64} L{cx + 11},{cy} L{cx - 11},{cy}z" fill="#E4E9EF" stroke="#B5BDC8" stroke-width="1"/><path d="M{cx},{cy + 64} L{cx},{cy} L{cx - 11},{cy}z" fill="#B5BDC8"/></g>'
    s += f'<circle cx="{cx}" cy="{cy}" r="8" fill="url(#silverR)" stroke="#8C939D"/><circle cx="{cx}" cy="{cy}" r="2.5" fill="#1C84DE"/>'
    s += f'<ellipse cx="{cx - 30}" cy="{cy - 52}" rx="52" ry="24" transform="rotate(-30 {cx - 30} {cy - 52})" fill="#FFFFFF" opacity=".5"/>'
    s += f'<path d="M{cx - 74},{cy - 22} A78,78 0 0 1 {cx - 20},{cy - 76}" fill="none" stroke="#FFFFFF" stroke-opacity=".8" stroke-width="3" stroke-linecap="round"/>'
    s += spark(104, 92, 10) + spark(456, 100, 8) + spark(450, 252, 11) + spark(96, 236, 6)
    return stage(s, 130)


ART = {'flag': flag, 'juneteenth': juneteenth, 'fireworks': fireworks, 'beachball': beachball, 'apple': apple, 'hardhat': hardhat, 'compass': compass}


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
