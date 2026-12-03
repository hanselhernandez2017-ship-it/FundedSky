"""Sale-occasion objects for campaign emails (server/campaigns.js artOf), in the hart.py style. Renders into web/runtime/mail/h/."""
import sys, os, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hart import DEFS, stage, logo, W, H, FONT, FIT_LOGOS, save
from playwright.sync_api import sync_playwright

from hart import OUT  # web/runtime/mail/h (python3 tools/mail/hart_occ_a.py [name ...])


def spark(x, y, s, c='#7CC4FF'):
    return f'<path d="M{x},{y - s} Q{x},{y} {x + s},{y} Q{x},{y} {x},{y + s} Q{x},{y} {x - s},{y} Q{x},{y} {x},{y - s}z" fill="{c}"/>'


def flake(x, y, r, c='#7CC4FF', w=1.8):
    ls = ''
    for a in (0, 60, 120):
        dx, dy = r * math.cos(math.radians(a)), r * math.sin(math.radians(a))
        ls += f'<path d="M{x - dx:.1f},{y - dy:.1f} L{x + dx:.1f},{y + dy:.1f}"/>'
    return f'<g stroke="{c}" stroke-width="{w}" stroke-linecap="round" fill="none">{ls}</g>'


def ornament():
    d = ('<defs>'
         '<radialGradient id="ornament-glass" cx=".35" cy=".3" r=".85"><stop offset="0" stop-color="#8FD0FF"/><stop offset=".35" stop-color="#2A93EA"/><stop offset=".8" stop-color="#0F5CA3"/><stop offset="1" stop-color="#0A3F78"/></radialGradient>'
         '<radialGradient id="ornament-rim" cx=".5" cy=".5" r=".5"><stop offset=".8" stop-color="#7CC4FF" stop-opacity="0"/><stop offset="1" stop-color="#9DD4FF" stop-opacity=".55"/></radialGradient>'
         '<linearGradient id="ornament-fir" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1F9A5E"/><stop offset="1" stop-color="#0A6B42"/></linearGradient>'
         '<clipPath id="ornament-c1"><circle cx="276" cy="178" r="84"/></clipPath>'
         '</defs>')
    # fir sprig bottom-left
    fir = '<g filter="url(#dropS)"><path d="M112,268 C150,256 190,240 232,206" stroke="#6B4A2B" stroke-width="4" fill="none" stroke-linecap="round"/>'
    for i in range(9):
        t = i / 8
        x = 112 + 120 * t
        y = 268 - 62 * t
        L = 46 - 22 * t
        for sgn in (-1, 1):
            ang = -62 * sgn - 25 * t
            fir += f'<path d="M0,0 C{L*.3:.0f},{-5} {L*.7:.0f},{-5} {L:.0f},0 C{L*.7:.0f},5 {L*.3:.0f},5 0,0Z" transform="translate({x:.0f} {y:.0f}) rotate({ang + (-25 if sgn<0 else 25) - 28})" fill="{"url(#ornament-fir)" if sgn>0 else "#0E7F4F"}"/>'
    fir += '<path d="M232,206 l16,-14" stroke="#0E7F4F" stroke-width="5" stroke-linecap="round"/></g>'
    b = ('<g filter="url(#drop)"><circle cx="276" cy="178" r="84" fill="url(#ornament-glass)"/>'
         '<circle cx="276" cy="178" r="84" fill="url(#ornament-rim)"/>'
         '<g clip-path="url(#ornament-c1)"><path d="M180,214 C220,260 320,262 372,200 L372,270 L180,270Z" fill="#7CC4FF" opacity=".22"/>'
         '<path d="M190,150 C230,200 300,215 350,170" fill="none" stroke="#fff" stroke-opacity=".14" stroke-width="10"/></g>'
         '<ellipse cx="240" cy="136" rx="30" ry="18" transform="rotate(-38 240 136)" fill="#fff" opacity=".75"/>'
         '<ellipse cx="318" cy="236" rx="14" ry="6" transform="rotate(-38 318 236)" fill="#fff" opacity=".35"/>'
         '<rect x="252" y="82" width="48" height="20" rx="4" fill="url(#chainS)"/>'
         '<rect x="248" y="92" width="56" height="8" rx="4" fill="url(#silver)" stroke="#9AA2AD" stroke-width=".8"/>'
         '<rect x="256" y="84" width="10" height="14" rx="3" fill="#fff" opacity=".6"/>'
         '<circle cx="276" cy="70" r="11" fill="none" stroke="url(#chainS)" stroke-width="4"/></g>')
    p = ('<g filter="url(#drop)"><circle cx="400" cy="236" r="40" fill="url(#plainR)"/>'
         '<circle cx="400" cy="236" r="40" fill="url(#pearl)" opacity=".55"/>'
         '<ellipse cx="386" cy="220" rx="13" ry="8" transform="rotate(-38 386 220)" fill="#fff" opacity=".9"/>'
         '<rect x="387" y="190" width="26" height="12" rx="3" fill="url(#silver)" stroke="#9AA2AD" stroke-width=".8"/>'
         '<circle cx="400" cy="184" r="6" fill="none" stroke="url(#chainS)" stroke-width="2.5"/></g>')
    s = spark(130, 90, 11) + spark(440, 100, 9) + spark(468, 172, 6) + flake(150, 160, 9) + flake(455, 285, 8, '#9AA2AD') + flake(190, 60, 6, '#9AA2AD', 1.5)
    return stage(d + fir + b + p + s, 150)


def flute():
    return ('<g><path d="M-22,-112 L22,-112 C24,-70 20,-40 8,-14 C4,-6 3,4 3,22 L3,82 L-3,82 L-3,22 C-3,4 -4,-6 -8,-14 C-20,-40 -24,-70 -22,-112Z" fill="url(#glass)" stroke="#B5CCE3" stroke-width="1.5"/>'
            '<path d="M-19.5,-72 L19.5,-72 C19,-50 16,-34 7,-14 C4,-8 3,-2 3,8 L-3,8 C-3,-2 -4,-8 -7,-14 C-16,-34 -19,-50 -19.5,-72Z" fill="url(#champagne-liq)"/>'
            '<path d="M-19.5,-72 Q0,-66 19.5,-72" fill="none" stroke="#fff" stroke-opacity=".8" stroke-width="1.5"/>'
            '<ellipse cx="0" cy="-112" rx="22" ry="4.5" fill="#F3F8FD" stroke="#B5CCE3" stroke-width="1.5"/>'
            '<ellipse cx="0" cy="86" rx="32" ry="7" fill="#DCE6F1" stroke="#B5CCE3" stroke-width="1.5"/><ellipse cx="0" cy="83" rx="30" ry="5" fill="#fff" opacity=".8"/>'
            '<path d="M-15,-104 C-17,-72 -14,-48 -7,-26" fill="none" stroke="#fff" stroke-opacity=".95" stroke-width="4" stroke-linecap="round"/>'
            '<g fill="#fff" stroke="#BFD3E8" stroke-width=".8"><circle cx="-4" cy="-30" r="2.4"/><circle cx="4" cy="-44" r="2"/><circle cx="-6" cy="-56" r="2.8"/><circle cx="7" cy="-64" r="1.8"/><circle cx="0" cy="-20" r="1.6"/><circle cx="-2" cy="-68" r="1.6"/></g></g>')


def champagne():
    d = ('<defs><linearGradient id="champagne-liq" x1="0" x2="1"><stop offset="0" stop-color="#E9F1E6"/><stop offset=".5" stop-color="#F6F6E4"/><stop offset="1" stop-color="#DDE9EC"/></linearGradient></defs>')
    f = (f'<g filter="url(#drop)"><g transform="translate(220 196) rotate(15)">{flute()}</g>'
         f'<g transform="translate(332 196) rotate(-15)">{flute()}</g></g>')
    # impact burst
    burst = ''.join(f'<path d="M276,86 l{14 * math.cos(math.radians(a)):.1f},{14 * math.sin(math.radians(a)):.1f}" stroke="#7CC4FF" stroke-width="2.5" stroke-linecap="round"/>' for a in (-90, -55, -125, -20, -160))
    burst = burst.replace('M276,86 l', 'M276,64 l')
    bub = ''.join(f'<circle cx="{x}" cy="{y}" r="{r}" fill="#fff" stroke="#BFD3E8" stroke-width="1"/>' for x, y, r in ((250, 52, 4), (300, 40, 3), (330, 58, 5), (232, 34, 2.5), (282, 24, 3.5)))
    conf = ''
    cols = ['#1C84DE', '#7CC4FF', '#C3CAD3', '#0F5CA3', '#E9EDF2']
    pts = [(120, 90, 30), (150, 140, 70), (100, 190, 110), (170, 60, 10), (430, 80, 40), (470, 130, 80), (420, 40, 120), (500, 200, 20), (110, 250, 60), (490, 260, 100), (390, 150, 150), (440, 220, 55), (80, 130, 85), (520, 90, 5)]
    for i, (x, y, a) in enumerate(pts):
        c = cols[i % 5]
        if i % 3 == 0:
            conf += f'<circle cx="{x}" cy="{y}" r="4.5" fill="{c}"/>'
        else:
            conf += f'<rect x="{x - 7}" y="{y - 3}" width="14" height="6" rx="1.5" transform="rotate({a} {x} {y})" fill="{c}" stroke="#9AA2AD" stroke-width=".4"/>'
    st = ('<path d="M96,60 C130,40 150,100 120,120 C100,134 140,170 170,150" fill="none" stroke="#1C84DE" stroke-width="5" stroke-linecap="round"/>'
          '<path d="M510,50 C470,40 450,90 480,110 C505,130 460,160 430,150" fill="none" stroke="#C3CAD3" stroke-width="5" stroke-linecap="round"/>'
          '<path d="M440,26 C415,50 430,70 405,92" fill="none" stroke="#7CC4FF" stroke-width="4" stroke-linecap="round"/>')
    return stage(d + st + conf + f + burst + bub + spark(200, 80, 8), 140)


def dove():
    d = ('<defs>'
         '<linearGradient id="dove-body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".6" stop-color="#F2F5F9"/><stop offset="1" stop-color="#D5DEE9"/></linearGradient>'
         '<linearGradient id="dove-wing" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#DCE5F0"/></linearGradient>'
         '<linearGradient id="dove-leaf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7FB069"/><stop offset="1" stop-color="#3E7D4A"/></linearGradient>'
         '</defs>')
    # far wing (behind)
    farwing = ('<path d="M290,160 C270,110 250,70 215,38 C245,40 290,62 320,110 C330,130 330,150 318,168Z" fill="#E4EBF3" stroke="#CBD6E3" stroke-width="1"/>'
               '<path d="M262,96 C275,98 292,112 300,130 M246,76 C262,76 282,92 292,112" fill="none" stroke="#C9D5E3" stroke-width="1.5"/>')
    tail = ('<path d="M214,214 C180,222 140,236 112,262 C150,262 175,262 190,254 C176,266 160,278 140,288 C190,284 230,270 258,240Z" fill="url(#dove-wing)" stroke="#D3DCE8" stroke-width="1"/>'
            '<path d="M200,236 C170,248 150,262 130,276 M210,232 C190,246 175,258 158,272" fill="none" stroke="#D3DCE8" stroke-width="1.5"/>')
    body = ('<path d="M214,210 C216,176 262,158 312,168 C338,172 354,160 372,140 C384,126 402,128 406,142 C410,156 400,166 392,174 C384,182 372,198 352,214 C320,236 268,246 236,236 C222,232 214,222 214,210Z" fill="url(#dove-body)" stroke="#D3DCE8" stroke-width="1"/>'
            '<path d="M240,224 C270,236 316,228 344,208" fill="none" stroke="#D0DAE6" stroke-width="2" stroke-linecap="round" opacity=".8"/>')
    beak = '<path d="M404,138 L424,146 L404,152Z" fill="#C9D3E0"/>'
    eye = '<circle cx="392" cy="140" r="3" fill="#2B3440"/><circle cx="393" cy="139" r="1" fill="#fff"/>'
    # near wing raised
    nw = ('<path d="M286,178 C262,120 262,66 292,22 C292,36 304,40 312,34 C312,48 326,50 334,42 C332,58 346,60 354,54 C350,78 362,86 370,84 C368,120 350,150 336,176 C320,190 300,190 286,178Z" fill="url(#dove-wing)" stroke="#D3DCE8" stroke-width="1"/>'
          '<path d="M304,172 C294,130 296,80 308,44 M322,176 C318,140 322,100 334,66 M340,170 C344,140 350,112 358,90" fill="none" stroke="#D3DCE8" stroke-width="1.8" stroke-linecap="round"/>'
          '<path d="M290,170 C274,120 276,76 296,40" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".9"/>')
    # olive sprig held in beak
    ol = '<path d="M408,150 C430,162 448,190 470,206 C490,220 510,224 528,216" fill="none" stroke="#6B7D4A" stroke-width="3" stroke-linecap="round"/>'
    for x, y, a in ((442, 178, -50), (462, 200, 40), (486, 214, -45), (506, 222, 40), (524, 215, -10)):
        ol += f'<path d="M0,0 C8,-10 24,-10 32,0 C24,9 8,9 0,0Z" transform="translate({x} {y}) rotate({a})" fill="url(#dove-leaf)" stroke="#2F6A3C" stroke-width=".8"/>'
    g = f'<g filter="url(#drop)">{farwing}{tail}{body}{nw}{beak}{eye}</g>' + f'<g filter="url(#dropS)">{ol}</g>'
    return stage(d + f'<g transform="translate(-45 8) scale(.9)">{g}</g>' + spark(110, 90, 9) + spark(470, 80, 7, '#7CC4FF') + spark(120, 250, 5), 120)


def heart():
    d = ('<defs><radialGradient id="heart-red" cx=".35" cy=".28" r=".95"><stop offset="0" stop-color="#FF6B7A"/><stop offset=".35" stop-color="#E02847"/><stop offset=".8" stop-color="#A8102F"/><stop offset="1" stop-color="#7C0A22"/></radialGradient>'
         '<radialGradient id="heart-pink" cx=".35" cy=".28" r=".95"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".45" stop-color="#FFE4EA"/><stop offset="1" stop-color="#F2B7C6"/></radialGradient></defs>')
    H0 = 'M0,70 C-20,50 -90,10 -90,-35 C-90,-75 -40,-90 0,-50 C40,-90 90,-75 90,-35 C90,10 20,50 0,70Z'
    pink = f'<g transform="translate(410 200) rotate(14) scale(.52)" filter="url(#drop)"><path d="{H0}" fill="url(#heart-pink)" stroke="#fff"/><path d="M-62,-34 C-66,-56 -46,-66 -28,-58" stroke="#fff" stroke-width="9" fill="none" stroke-linecap="round"/></g>'
    red = (f'<g transform="translate(264 170) rotate(-6) scale(1.3)" filter="url(#drop)"><path d="{H0}" fill="url(#heart-red)"/>'
                      '<path d="M-68,-30 C-72,-58 -50,-68 -30,-56" stroke="#fff" stroke-opacity=".8" stroke-width="10" fill="none" stroke-linecap="round"/>'
           '<circle cx="-72" cy="-6" r="4" fill="#fff" opacity=".6"/>'
           '</g>')
    return stage(d + pink + red + spark(130, 80, 11, '#FF8D9A') + spark(450, 80, 9, '#FF8D9A') + spark(446, 270, 6, '#F2B7C6') + spark(110, 230, 6, '#F2B7C6'), 130)


def rosette():
    d = ('<defs>'
         '<linearGradient id="rosette-red" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F0475E"/><stop offset="1" stop-color="#A8102F"/></linearGradient>'
         '<linearGradient id="rosette-redT" x1="0" x2="1"><stop offset="0" stop-color="#A8102F"/><stop offset=".5" stop-color="#E02847"/><stop offset="1" stop-color="#A8102F"/></linearGradient>'
         '<linearGradient id="rosette-blueT" x1="0" x2="1"><stop offset="0" stop-color="#0F4C8C"/><stop offset=".5" stop-color="#2A7CD4"/><stop offset="1" stop-color="#0F4C8C"/></linearGradient>'
         '<radialGradient id="rosette-navy" cx=".4" cy=".3" r=".85"><stop offset="0" stop-color="#3D8FE6"/><stop offset=".6" stop-color="#1C5FB0"/><stop offset="1" stop-color="#0F3F7C"/></radialGradient>'
         '</defs>')
    tails = ('<g filter="url(#drop)"><path d="M236,236 L214,296 L236,288 L254,300 L282,242Z" fill="url(#rosette-redT)"/>'
             '<path d="M316,236 L338,296 L316,288 L298,300 L270,242Z" fill="url(#rosette-blueT)"/>'
             '<path d="M246,246 L228,292 M306,246 L324,292" stroke="#fff" stroke-width="3" opacity=".8" stroke-linecap="round"/></g>')
    pl = ''
    n = 30
    for ring, (r, cols) in enumerate(((100, ('#F0475E', '#C21A3A')), (80, ('#FFFFFF', '#DCE3EC')))):
        for i in range(n):
            a = 360 / n * i + (6 if ring else 0)
            c = cols[i % 2]
            w = r * math.tan(math.radians(180 / n)) * 1.05
            pl += f'<path d="M0,0 L{-w:.1f},{-r * .9:.1f} Q0,{-r * 1.12:.1f} {w:.1f},{-r * .9:.1f}Z" transform="rotate({a:.1f})" fill="{c}" stroke="{"#9E0F2D" if ring == 0 else "#C6D0DD"}" stroke-width=".7"/>'
    st = f'<g transform="translate(0 4) scale(1)"><path d="M0,-30 L8.8,-12.1 L28.5,-9.3 L14.3,4.6 L17.6,24.3 L0,15 L-17.6,24.3 L-14.3,4.6 L-28.5,-9.3 L-8.8,-12.1 Z" transform="scale(.95)" fill="#fff"/></g>'
    rose = (f'<g transform="translate(276 148)" filter="url(#drop)">{pl}<circle r="44" fill="url(#rosette-navy)" stroke="#fff" stroke-width="3"/>'
            f'<circle r="44" fill="url(#gloss)"/>{st}</g>')
    return stage(d + tails + rose + spark(110, 80, 10) + spark(450, 70, 8) + spark(466, 250, 6) + spark(100, 220, 6), 130)


def clover():
    d = ('<defs><linearGradient id="clover-leaf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7BD36A"/><stop offset=".5" stop-color="#2FA550"/><stop offset="1" stop-color="#0E6E3A"/></linearGradient>'
         '<linearGradient id="clover-stem" x1="0" x2="1"><stop offset="0" stop-color="#1B7A45"/><stop offset="1" stop-color="#3FAE5E"/></linearGradient></defs>')
    leaf = ('<g><path d="M0,0 C-26,-14 -62,-30 -56,-70 C-50,-100 -14,-100 0,-72 C14,-100 50,-100 56,-70 C62,-30 26,-14 0,0Z" fill="url(#clover-leaf)"/>'
            '<path d="M0,-6 L0,-66" stroke="#0E6E3A" stroke-opacity=".5" stroke-width="2.5" stroke-linecap="round"/>'
            '<path d="M-40,-66 C-42,-82 -30,-88 -18,-82" stroke="#fff" stroke-opacity=".6" stroke-width="5" fill="none" stroke-linecap="round"/></g>')
    stem = '<path d="M276,150 C282,200 262,240 290,282" fill="none" stroke="url(#clover-stem)" stroke-width="9" stroke-linecap="round"/>'
    ls = ''.join(f'<g transform="translate(276 142) rotate({a}) translate(0 -4)">{leaf}</g>' for a in (45, 135, 225, 315))
    # four leaves rotate around the centre; each leaf points outward from the origin
    ctr = '<circle cx="276" cy="142" r="7" fill="#1B7A45"/>'
    return stage(d + f'<g filter="url(#drop)">{stem}{ls}{ctr}</g>' + spark(120, 80, 10, '#7BD36A') + spark(450, 76, 9, '#7CC4FF') + spark(462, 250, 6, '#7BD36A') + spark(110, 220, 6, '#7CC4FF'), 110)


ART = {'ornament': ornament, 'champagne': champagne, 'dove': dove, 'heart': heart, 'rosette': rosette, 'clover': clover}


def main(names):
    os.makedirs(OUT, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(device_scale_factor=2)
        for name, fn in ART.items():
            if names and name not in names:
                continue
            svg = fn()
            pg.set_viewport_size({'width': W, 'height': H})
            pg.set_content(f'<html><body style="margin:0;background:#FFFFFF">{svg}</body></html>')
            pg.evaluate('document.fonts.ready')
            pg.evaluate(FIT_LOGOS)
            pg.wait_for_timeout(30)
            path = os.path.join(OUT, name + '.jpg')
            size = save(pg.screenshot(clip={'x': 0, 'y': 0, 'width': W, 'height': H}), path)
            print(f'{name}.jpg {size[0]}x{size[1]} {os.path.getsize(path) / 1024:.1f} KB')
        b.close()


if __name__ == '__main__':
    main(sys.argv[1:])
