"""Month objects for monthly sale campaign emails (server/campaigns.js artOf), in the hart.py style. Renders into web/runtime/mail/h/."""
import sys, os, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hart import DEFS, stage, logo, W, H, FONT, FIT_LOGOS, save
from playwright.sync_api import sync_playwright

from hart import OUT  # web/runtime/mail/h (python3 tools/mail/hart_occ_d.py [name ...])


def spark(x, y, s, c='#7CC4FF'):
    return f'<path d="M{x},{y - s} Q{x},{y} {x + s},{y} Q{x},{y} {x},{y + s} Q{x},{y} {x - s},{y} Q{x},{y} {x},{y - s}z" fill="{c}"/>'


def jan():
    X = 'd1'
    defs = ('<defs><linearGradient id="jan-ice" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2F8FE6"/><stop offset="1" stop-color="#1565AD"/></linearGradient>'
            '<radialGradient id="jan-core" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".6" stop-color="#BFE2FF"/><stop offset="1" stop-color="#5DAEF0"/></radialGradient></defs>')

    def arm(L):
        # one arm along -y with branches
        p = f'M0,0 L0,-{L}'
        for f, bl in ((0.42, 0.34), (0.68, 0.26)):
            y = -L * f
            d = L * bl
            p += f' M0,{y} L{d * .75},{y - d} M0,{y} L{-d * .75},{y - d}'
        p += f' M0,-{L * .88} L{L*.1},-{L*.99} M0,-{L * .88} L{-L*.1},-{L*.99}'
        return p

    def flake(cx, cy, L, k=1.0):
        a = arm(L)
        arms = lambda w, c, dy=0: ''.join(
            f'<path d="{a}" transform="rotate({r}) translate(0 {dy})" stroke="{c}" stroke-width="{w}" stroke-linecap="round" fill="none"/>' for r in range(0, 360, 60))
        hexp = ' '.join(f'{L*.2*math.cos(math.radians(a_)):.1f},{L*.2*math.sin(math.radians(a_)):.1f}' for a_ in range(0, 360, 60))
        return (f'<g transform="translate({cx} {cy})" filter="url(#drop)">{arms(15*k, "url(#jan-ice)")}{arms(10.5*k, "#8FCBFF")}{arms(5.5*k, "#D7EEFF")}{arms(1.8*k, "#FFFFFF", -1)}'
                f'<polygon points="{hexp}" fill="url(#jan-core)" stroke="#2F8FE6" stroke-width="{2.5*k}" stroke-linejoin="round"/>'
                f'<ellipse cx="{-L*.06}" cy="{-L*.08}" rx="{L*.07}" ry="{L*.045}" fill="#FFFFFF" opacity=".9" transform="rotate(-30)"/></g>')
    body = (defs + flake(270, 150, 112) + f'<g transform="rotate(15 430 225)">{flake(430, 225, 44, .6)}</g>'
            + spark(130, 70, 11) + spark(430, 60, 9) + spark(150, 240, 7) + spark(500, 150, 8) + spark(400, 280, 6, '#B9DDFB') + spark(95, 160, 6, '#B9DDFB'))
    return stage(body, 120)


def feb():
    defs = ('<defs><linearGradient id="feb-mug" x1="0" x2="1"><stop offset="0" stop-color="#DCE9F7"/><stop offset=".3" stop-color="#FFFFFF"/><stop offset=".7" stop-color="#F3F1FF"/><stop offset="1" stop-color="#C9DAEC"/></linearGradient>'
            '<radialGradient id="feb-cocoa" cx=".4" cy=".4" r=".8"><stop offset="0" stop-color="#9A6244"/><stop offset="1" stop-color="#5A3220"/></radialGradient>'
            '<linearGradient id="feb-mm" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#E8E2F0"/></linearGradient>'
            '<clipPath id="feb-clip"><path d="M206,150 L206,222 C206,252 232,266 276,266 C320,266 346,252 346,222 L346,150z"/></clipPath></defs>')
    steam = ''.join(f'<path d="{d}" stroke="{c}" stroke-width="{w}" stroke-linecap="round" fill="none"/>' for d, c, w in (
        ('M246,118 C228,98 262,82 244,58 C236,46 246,34 252,28', '#BFD7EE', 8),
        ('M278,112 C260,90 296,74 278,48 C270,34 282,22 288,16', '#A8CBEB', 9),
        ('M310,118 C294,100 326,84 310,62 C304,52 312,42 318,36', '#BFD7EE', 8)))
    steam += ''.join(f'<path d="{d}" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" fill="none" opacity=".85"/>' for d in (
        'M243,112 C226,96 258,82 241,60', 'M275,106 C258,90 292,74 275,52'))
    handle = '<path d="M342,168 C392,160 396,236 334,236" stroke="url(#feb-mug)" stroke-width="20" fill="none" stroke-linecap="round"/><path d="M342,168 C392,160 396,236 334,236" stroke="#C9DAEC" stroke-width="1.5" fill="none" transform="translate(0 -9)"/>'
    mug = ('<g filter="url(#drop)">'
           '<ellipse cx="276" cy="268" rx="124" ry="17" fill="url(#feb-mug)" stroke="#D3E2F2"/><ellipse cx="276" cy="265" rx="86" ry="10" fill="#E6EEF8"/>'
           f'{handle}'
           '<path d="M206,150 L206,222 C206,252 232,266 276,266 C320,266 346,252 346,222 L346,150z" fill="url(#feb-mug)" stroke="#D3E2F2"/>'
           '<g clip-path="url(#feb-clip)"><rect x="200" y="186" width="152" height="30" fill="url(#ribbon)"/><rect x="200" y="186" width="152" height="7" fill="#FFFFFF" opacity=".25"/>'
           '<rect x="216" y="150" width="12" height="120" rx="6" fill="#FFFFFF" opacity=".7"/></g>'
           '<ellipse cx="276" cy="150" rx="70" ry="17" fill="#F4F8FD" stroke="#D3E2F2"/><ellipse cx="276" cy="152" rx="62" ry="12.5" fill="url(#feb-cocoa)"/>'
           '<ellipse cx="262" cy="149" rx="26" ry="4" fill="#FFFFFF" opacity=".16"/></g>')
    mm = lambda x, y, r: (f'<g transform="rotate({r} {x} {y})"><rect x="{x - 15}" y="{y - 13}" width="30" height="26" rx="9" fill="url(#feb-mm)" stroke="#DDD6E8"/>'
                          f'<path d="M{x - 10},{y - 6} Q{x},{y - 10} {x + 8},{y - 7}" stroke="#FFFFFF" stroke-width="3" fill="none" stroke-linecap="round"/></g>')
    body = defs + steam + mug + mm(256, 146, -12) + mm(293, 150, 10) + spark(130, 120, 11) + spark(430, 90, 9) + spark(120, 235, 6) + spark(460, 250, 7, '#B9DDFB') + spark(190, 50, 6, '#B9DDFB')
    return stage(body, 140)


def bez(p0, p1, p2, p3, t):
    u = 1 - t
    return tuple(u**3*a + 3*u*u*t*b + 3*u*t*t*c + t**3*d for a, b, c, d in zip(p0, p1, p2, p3))


def mar():
    defs = ('<defs><linearGradient id="mar-w" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#DCE8F5"/></linearGradient></defs>')
    T, R, B, L_, C = (0, -84), (56, -16), (0, 98), (-56, -16), (0, -16)
    pn = lambda pts, f: f'<polygon points="{" ".join(f"{x},{y}" for x, y in pts)}" fill="{f}" stroke-linejoin="round"/>'
    kite = ('<g transform="translate(300 108) rotate(16) scale(1.12)" filter="url(#drop)">'
            + pn([T, R, C], 'url(#mar-w)') + pn([T, C, L_], 'url(#blueCard)') + pn([C, R, B], 'url(#blueCard)') + pn([C, B, L_], '#9ED2FB')
            + '<polygon points="0,-84 56,-16 0,98 -56,-16" fill="none" stroke="#1565AD" stroke-width="3" stroke-linejoin="round"/>'
            '<path d="M0,-84 L0,98 M-56,-16 L56,-16" stroke="#FFFFFF" stroke-width="2.5" opacity=".9"/>'
            '<path d="M-8,-60 L-40,-20 L-38,-24 L-6,-62z" fill="#FFFFFF" opacity=".5"/>'
            '<circle cx="0" cy="-16" r="4.5" fill="#FFFFFF" stroke="#1565AD" stroke-width="1.5"/></g>')
    # kite bottom in page coords
    a = math.radians(16)
    bx, by = 300 - 98*1.12 * math.sin(a), 108 + 98*1.12 * math.cos(a)
    p0, p1 = (bx, by), (bx + 40, by + 36)
    p0 = (bx, by)
    string = f'<path d="M{bx:.1f},{by:.1f} C{p1[0]:.1f},{p1[1]:.1f} 330,238 262,256 C190,274 160,268 108,292" stroke="#4F739C" stroke-width="3" fill="none" stroke-linecap="round"/>'
    # bows along string (approximate by two cubic segments)
    seg1 = ((bx, by), p1, (330, 238), (262, 256))
    seg2 = ((262, 256), (190, 274), (160, 268), (108, 292))
    bow = lambda x, y, r, c: (f'<g transform="translate({x:.1f} {y:.1f}) rotate({r})"><path d="M0,0 L-16,-10 L-16,10z M0,0 L16,-10 L16,10z" fill="{c}" stroke="#1565AD" stroke-width="1" stroke-linejoin="round"/>'
                              f'<circle r="3.5" fill="#1565AD"/></g>')
    bows = ''
    for (sg, t, c) in ((seg1, .78, '#2A93EA'), (seg2, .2, '#FFFFFF'), (seg2, .52, '#2A93EA'), (seg2, .86, '#FFFFFF')):
        x, y = bez(*sg, t)
        x2, y2 = bez(*sg, min(t + .02, 1))
        ang = math.degrees(math.atan2(y2 - y, x2 - x))
        bows += bow(x, y, ang, c)
    breeze = ''.join(f'<path d="{d}" stroke="#9ED2FB" stroke-width="5" stroke-linecap="round" fill="none"/>' for d in (
        'M430,200 L500,200 C522,200 522,176 504,176', 'M410,232 L470,232 C488,232 488,252 472,252', 'M60,110 L120,110 C138,110 138,90 122,90'))
    body = defs + string + bows + kite + breeze + spark(120, 60, 10) + spark(500, 80, 8) + spark(450, 285, 6, '#B9DDFB') + spark(60, 200, 6, '#B9DDFB')
    return stage(body, 90)


def apr():
    defs = ('<defs><linearGradient id="apr-dome" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6DBBFA"/><stop offset=".45" stop-color="#1C84DE"/><stop offset="1" stop-color="#0F5CA3"/></linearGradient>'
            '<linearGradient id="apr-pan" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#8FCBFF" stop-opacity=".55"/><stop offset="1" stop-color="#8FCBFF" stop-opacity=".1"/></linearGradient>'
            '<radialGradient id="apr-drop" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#C5E5FF"/><stop offset=".5" stop-color="#4FA8F2"/><stop offset="1" stop-color="#1565AD"/></radialGradient></defs>')
    Tx, Ty, Ey = 276, 56, 176
    xs = [146, 211, 276, 341, 406]
    rib = lambda x: f'Q{Tx + (x - Tx) * .98:.1f},{Ty + 14} {x},{Ey}'
    # scalloped edge between ribs
    edge = lambda a, b: f'Q{(a + b) / 2},{Ey + 22} {b},{Ey}'
    dome = (f'M{xs[0]},{Ey} C{xs[0]},{Ey - 82} 205,{Ty} {Tx},{Ty} C347,{Ty} {xs[4]},{Ey - 82} {xs[4]},{Ey} '
            + ''.join(f'Q{(xs[i] + xs[i - 1]) / 2},{Ey + 22} {xs[i - 1]},{Ey} ' for i in range(4, 0, -1)) + 'z')
    pans = ''
    for i in (0, 2):
        a, b = xs[i], xs[i + 1]
        # panel from top to edge a..b
        pans += (f'<path d="M{Tx},{Ty} Q{Tx + (a - Tx) * .98:.1f},{Ty + 14} {a},{Ey} Q{(a + b) / 2},{Ey + 22} {b},{Ey} Q{Tx + (b - Tx) * .98:.1f},{Ty + 14} {Tx},{Ty}z" fill="#FFFFFF" opacity=".22"/>')
    ribs = ''.join(f'<path d="M{Tx},{Ty} {rib(x)}" stroke="#0F5CA3" stroke-width="2" fill="none" opacity=".55"/>' for x in xs)
    um = ('<g filter="url(#drop)">'
          '<path d="M276,170 L276,262 C276,288 238,290 236,262" stroke="url(#silver)" stroke-width="8" fill="none" stroke-linecap="round"/>'
          '<path d="M276,170 L276,262" stroke="#FFFFFF" stroke-width="2" opacity=".8"/>'
          f'<path d="{dome}" fill="url(#apr-dome)"/>{pans}{ribs}'
          f'<path d="{dome}" fill="url(#gloss)"/>'
          '<path d="M176,116 C190,84 220,68 248,62" stroke="#FFFFFF" stroke-width="6" stroke-linecap="round" fill="none" opacity=".7"/>'
          '<rect x="271" y="40" width="10" height="22" rx="4" fill="url(#silver)"/>'
          + ''.join(f'<circle cx="{x}" cy="{Ey}" r="4" fill="#E9EDF2" stroke="#8C939D"/>' for x in xs) + '</g>')
    dr = lambda x, y, s, r=0: (f'<g transform="translate({x} {y}) rotate({r}) scale({s})" filter="url(#dropS)"><path d="M0,-17 C9,-4 12,2 12,8 A12,12 0 0 1 -12,8 C-12,2 -9,-4 0,-17z" fill="url(#apr-drop)"/>'
                               '<path d="M-6,4 C-6,0 -4,-4 -2,-7" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round" fill="none"/></g>')
    body = defs + um + dr(140, 210, 1.2, 8) + dr(110, 150, .9, 8) + dr(420, 205, 1.3, 8) + dr(450, 140, .85, 8) + dr(400, 262, .8, 8) + dr(180, 262, .9, 8) + spark(90, 70, 9) + spark(470, 60, 10) + spark(500, 230, 6, '#B9DDFB')
    return stage(body, 120)


def may():
    defs = ('<defs><linearGradient id="may-pink" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF9BBE"/><stop offset="1" stop-color="#E23C7C"/></linearGradient>'
            '<linearGradient id="may-pinkL" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFC4D8"/><stop offset="1" stop-color="#F2639A"/></linearGradient>'
            '<linearGradient id="may-cor" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFA98F"/><stop offset="1" stop-color="#EC4E35"/></linearGradient>'
            '<linearGradient id="may-corL" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFCDBB"/><stop offset="1" stop-color="#F7775A"/></linearGradient>'
            '<linearGradient id="may-wh" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D5DFEC"/></linearGradient>'
            '<linearGradient id="may-whL" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EDF2F9"/></linearGradient>'
            '<linearGradient id="may-leaf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#47B866"/><stop offset="1" stop-color="#14854A"/></linearGradient>'
            '<linearGradient id="may-pot" x1="0" x2="1"><stop offset="0" stop-color="#D3E2F2"/><stop offset=".3" stop-color="#FFFFFF"/><stop offset=".7" stop-color="#F3F1FF"/><stop offset="1" stop-color="#C3D5E9"/></linearGradient></defs>')

    def tulip(x, y, s, r, g, gl):
        return (f'<g transform="translate({x} {y}) rotate({r}) scale({s})">'
                f'<path d="M-27,-40 L-13,-22 L0,-46 L13,-22 L27,-40 C34,0 20,36 0,38 C-20,36 -34,0 -27,-40z" fill="url(#{g})"/>'
                f'<path d="M-13,-22 L0,-46 L13,-22 C18,0 11,32 0,38 C-11,32 -18,0 -13,-22z" fill="url(#{gl})"/>'
                '<path d="M-20,-12 C-23,6 -17,22 -8,30" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" fill="none" opacity=".6"/>'
                '<path d="M-10,-20 C-12,-6 -9,8 -5,18" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" fill="none" opacity=".35"/>'
                '<path d="M-27,-40 L-13,-22 L0,-46 L13,-22 L27,-40 C34,0 20,36 0,38 C-20,36 -34,0 -27,-40z" fill="none" stroke="#8FA6C0" stroke-width="1" opacity=".55"/></g>')
    stems = ''.join(f'<path d="{d}" stroke="#2E9A55" stroke-width="7" stroke-linecap="round" fill="none"/>' for d in (
        'M276,246 C276,200 276,150 276,118', 'M270,246 C260,206 236,176 216,146', 'M282,246 C292,206 316,176 336,142'))
    leaf = lambda d: f'<path d="{d}" fill="url(#may-leaf)" stroke="#12763F" stroke-width="1"/>'
    leaves = (leaf('M268,252 C230,236 190,190 176,120 C220,140 262,190 272,250z') + leaf('M284,252 C324,236 366,196 384,130 C338,146 294,190 280,250z')
              + '<path d="M262,242 C238,210 210,170 190,132" stroke="#FFFFFF" stroke-width="1.8" opacity=".4" fill="none"/>')
    pot = ('<g filter="url(#drop)"><path d="M232,236 L320,236 L312,292 C311,298 306,300 300,300 L252,300 C246,300 241,298 240,292z" fill="url(#may-pot)" stroke="#D3E2F2"/>'
           '<rect x="226" y="226" width="100" height="20" rx="9" fill="url(#may-pot)" stroke="#D3E2F2"/>'
           '<rect x="236" y="262" width="80" height="12" fill="url(#ribbon)" opacity=".0"/>'
           '<rect x="238" y="251" width="76" height="9" rx="4" fill="url(#ribbon)"/>'
           '<path d="M246,262 L250,292" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" opacity=".7"/></g>')
    tul = tulip(214, 112, 1.1, -14, 'may-pink', 'may-pinkL') + tulip(338, 108, 1.1, 14, 'may-cor', 'may-corL') + tulip(276, 80, 1.3, 0, 'may-wh', 'may-whL')
    # white tulip needs an outline
    body = (defs + stems + leaves + '<g filter="url(#dropS)">' + tul + '</g>' + pot + spark(120, 90, 10, '#FF9BBE') + spark(440, 60, 9) + spark(450, 200, 7, '#FF9BBE')
            + spark(110, 220, 6) + spark(160, 40, 6, '#B9DDFB'))
    return stage(body, 110, floor_y=302)


def jun():
    defs = ('<defs><radialGradient id="jun-sun" cx=".38" cy=".32" r=".8"><stop offset="0" stop-color="#FFE27A"/><stop offset=".55" stop-color="#FFC94A"/><stop offset="1" stop-color="#FF9F43"/></radialGradient>'
            '<radialGradient id="jun-glow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#FFE9A8" stop-opacity=".75"/><stop offset="1" stop-color="#FFE9A8" stop-opacity="0"/></radialGradient></defs>')
    cx, cy = 270, 150
    rays = ''
    for i in range(12):
        a = math.radians(i * 30 - 90)
        r0, r1 = 84, (126 if i % 2 == 0 else 108)
        c = '#FFB84A' if i % 2 == 0 else '#FFD36E'
        rays += f'<line x1="{cx + r0 * math.cos(a):.1f}" y1="{cy + r0 * math.sin(a):.1f}" x2="{cx + r1 * math.cos(a):.1f}" y2="{cy + r1 * math.sin(a):.1f}" stroke="{c}" stroke-width="{14 if i % 2 == 0 else 11}" stroke-linecap="round"/>'
    sun = (f'<circle cx="{cx}" cy="{cy}" r="140" fill="url(#jun-glow)"/><g filter="url(#drop)">{rays}'
           f'<circle cx="{cx}" cy="{cy}" r="62" fill="url(#jun-sun)"/><circle cx="{cx}" cy="{cy}" r="62" fill="url(#gloss)"/>'
           f'<path d="M{cx - 40},{cy - 18} C{cx - 34},{cy - 38} {cx - 18},{cy - 50} {cx},{cy - 52}" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round" fill="none" opacity=".6"/></g>')
    cloud = ('<g filter="url(#drop)"><path d="M352,262 C330,262 326,236 346,230 C346,208 378,200 392,218 C400,200 436,204 438,230 C456,230 462,262 440,262z" fill="url(#pearl)" stroke="#D6E6F5"/>'
             '<path d="M360,244 C366,236 376,234 384,238" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" fill="none" opacity=".9"/></g>')
    body = defs + sun + cloud + spark(100, 70, 10, '#FFC94A') + spark(470, 80, 9, '#FFC94A') + spark(110, 240, 7, '#7CC4FF') + spark(480, 170, 7) + spark(150, 290, 5, '#FFC94A')
    return stage(body, 110)


ART = {'jan': jan, 'feb': feb, 'mar': mar, 'apr': apr, 'may': may, 'jun': jun}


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
