"""Month objects for monthly sale campaign emails (server/campaigns.js artOf), in the hart.py style. Renders into web/runtime/mail/h/."""
import sys, os, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hart import DEFS, stage, logo, W, H, FONT, FIT_LOGOS, save
from playwright.sync_api import sync_playwright

from hart import OUT  # web/runtime/mail/h (python3 tools/mail/hart_occ_e.py [name ...])


def spark(x, y, s, c='#7CC4FF'):
    return f'<path d="M{x},{y - s} Q{x},{y} {x + s},{y} Q{x},{y} {x},{y + s} Q{x},{y} {x - s},{y} Q{x},{y} {x},{y - s}z" fill="{c}"/>'


def lg(i, stops, r=False, extra=''):
    s = ''.join(f'<stop offset="{o}" stop-color="{c}"/>' for o, c in stops)
    if r:
        return f'<radialGradient id="{i}" cx=".38" cy=".32" r=".8">{s}</radialGradient>'
    return f'<linearGradient id="{i}" x1="0" y1="0" x2="1" y2="1">{s}</linearGradient>'


def jul():
    d = ('<defs>' + lg('jul-hull', [(0, '#2A93EA'), (1, '#0F5CA3')]) +
         '<linearGradient id="jul-sail" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".6" stop-color="#F1F6FC"/><stop offset="1" stop-color="#C9DDF2"/></linearGradient>'
         '<linearGradient id="jul-jib" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#6DBBFA"/><stop offset=".5" stop-color="#1C84DE"/><stop offset="1" stop-color="#0F5CA3"/></linearGradient>'
         '<linearGradient id="jul-w1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8CCBFF"/><stop offset="1" stop-color="#3B9BEB"/></linearGradient>'
         '<linearGradient id="jul-w2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4FA9F5"/><stop offset="1" stop-color="#1565AD"/></linearGradient>'
         '</defs>')
    boat = (
        '<g filter="url(#drop)">'
        '<path d="M274,230 L274,62" stroke="#8C939D" stroke-width="5" stroke-linecap="round"/>'
        '<path d="M274,64 Q330,120 356,214 Q318,228 274,226 Z" fill="url(#jul-sail)" stroke="#DCE7F3"/>'
        '<path d="M274,176 Q324,176 349,192 L356,214 Q318,228 274,226 Z" fill="url(#jul-jib)" opacity=".0"/>'
        '<path d="M266,92 Q214,150 190,216 Q232,226 266,224 Z" fill="url(#jul-jib)"/>'
        '<path d="M266,92 Q226,140 206,190 Q232,150 266,120 Z" fill="#FFFFFF" opacity=".35"/>'
        '<path d="M274,64 L304,72 L274,80 Z" fill="#1C84DE"/>'
        '<path d="M150,226 H402 Q392,252 368,258 H184 Q160,252 150,226 Z" fill="url(#jul-hull)"/>'
        '<path d="M150,226 H402 L398,236 H154 Z" fill="#FFFFFF"/>'
        '<path d="M150,226 H402 Q392,252 368,258 H184 Q160,252 150,226 Z" fill="url(#gloss)"/>'
        '</g>'
        '<clipPath id="jul-clip"><rect x="100" y="226" width="356" height="68" rx="34"/></clipPath><g clip-path="url(#jul-clip)"><path d="M96,252 C130,236 150,238 176,252 C204,266 232,264 260,250 C290,236 316,238 344,252 C372,266 400,262 458,244 L458,284 C400,296 130,296 96,284 Z" fill="url(#jul-w1)"/>'
        '<path d="M110,268 C140,256 164,260 190,272 C220,284 250,280 280,266 C312,252 340,256 366,268 C396,280 424,276 446,266 L446,292 C380,300 160,300 110,292 Z" fill="url(#jul-w2)"/>'
        '<path d="M120,266 C150,254 172,258 198,270" fill="none" stroke="#FFFFFF" stroke-opacity=".7" stroke-width="3" stroke-linecap="round"/>'
        '<path d="M310,258 C336,250 356,254 376,262" fill="none" stroke="#FFFFFF" stroke-opacity=".7" stroke-width="3" stroke-linecap="round"/></g>')
    return stage(d + boat + spark(104, 90, 10) + spark(450, 70, 8) + spark(430, 180, 6) + spark(120, 170, 6), 150, floor_y=302)


def petals(n, r, rx, ry, fill, rot0=0):
    o = ''
    for i in range(n):
        a = rot0 + i * 360 / n
        o += f'<ellipse cx="0" cy="{-r}" rx="{rx}" ry="{ry}" fill="{fill}" transform="rotate({a})"/>'
    return o


def aug():
    d = ('<defs>' + lg('aug-p', [(0, '#FFE66B'), (.6, '#FFC61A'), (1, '#F0A500')], False) +
         '<linearGradient id="aug-p2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFD83A"/><stop offset="1" stop-color="#E89A00"/></linearGradient>'
         '<radialGradient id="aug-c" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#8A5530"/><stop offset=".6" stop-color="#5A3418"/><stop offset="1" stop-color="#2F1A0A"/></radialGradient>'
         '<linearGradient id="aug-g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2E9A4E"/><stop offset="1" stop-color="#0A7449"/></linearGradient>'
         '<linearGradient id="aug-l" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4CC070"/><stop offset="1" stop-color="#0A7449"/></linearGradient>'
         '</defs>')
    seeds = ''
    for k in range(1, 40):
        a = k * 137.5 * math.pi / 180
        rr = 7 * math.sqrt(k)
        if rr < 44:
            seeds += f'<circle cx="{rr * math.cos(a):.1f}" cy="{rr * math.sin(a):.1f}" r="2.2" fill="#2F1A0A" opacity=".55"/><circle cx="{rr * math.cos(a) - .6:.1f}" cy="{rr * math.sin(a) - .8:.1f}" r="1" fill="#B58355" opacity=".7"/>'
    flower = (
        '<g filter="url(#drop)">'
        '<path d="M276,200 C282,230 270,260 280,298" fill="none" stroke="url(#aug-g)" stroke-width="10" stroke-linecap="round"/>'
        '<path d="M278,262 C310,256 340,230 352,206 C326,212 296,226 278,262Z" fill="url(#aug-l)"/>'
        '<path d="M280,258 C310,246 330,228 346,210" fill="none" stroke="#0A7449" stroke-opacity=".5" stroke-width="1.5"/>'
        '<path d="M274,282 C246,276 220,256 210,236 C238,240 262,254 274,282Z" fill="url(#aug-l)"/>'
        '<g transform="translate(276 128)">'
        + petals(16, 78, 17, 36, '#E89A00', 11.25) + petals(16, 76, 17, 36, 'url(#aug-p2)', 0) +
        '<circle r="62" fill="#C97F00" opacity=".55"/>'
        '<circle r="54" fill="url(#aug-c)"/>' + seeds +
        '<circle r="54" fill="none" stroke="#2F1A0A" stroke-opacity=".35" stroke-width="3"/>'
        '<ellipse cx="-18" cy="-24" rx="26" ry="14" fill="#FFFFFF" opacity=".2" transform="rotate(-30 -18 -24)"/>'
        '</g>'
        '<path d="M214,60 C238,46 262,44 282,48" fill="none" stroke="#FFFFFF" stroke-opacity=".6" stroke-width="5" stroke-linecap="round"/>'
        '</g>')
    return stage(d + flower + spark(96, 80, 10) + spark(456, 64, 8) + spark(448, 250, 10) + spark(110, 226, 6), 90, floor_y=302)


def acorn(x, y, s, rot, uid):
    return (f'<g transform="translate({x} {y}) rotate({rot}) scale({s})">'
            '<path d="M-38,-8 C-40,40 -16,74 0,84 C16,74 40,40 38,-8 Z" fill="url(#sep-nut)"/>'
            '<path d="M-38,-8 C-40,40 -16,74 0,84 C16,74 40,40 38,-8 Z" fill="url(#gloss)"/>'
            '<path d="M-26,8 C-26,38 -14,58 -8,68" fill="none" stroke="#FFFFFF" stroke-opacity=".6" stroke-width="6" stroke-linecap="round"/>'
            '<path d="M-48,-6 C-52,-46 -26,-62 0,-62 C26,-62 52,-46 48,-6 C30,2 -30,2 -48,-6Z" fill="url(#sep-cap)"/>'
            + ''.join(f'<path d="M{-40 + i * 13},-52 L{-46 + i * 13},-4 M{-46 + i * 13},-40 L{-30 + i * 13},-6" stroke="#4A2A12" stroke-opacity=".35" stroke-width="1.5" fill="none"/>' for i in range(0)) +
            '<g stroke="#4A2A12" stroke-opacity=".3" stroke-width="1.4" fill="none"><path d="M-30,-30 L-10,-4 M-10,-52 L10,-4 M10,-52 L30,-8 M-40,-14 L-24,-4 M-30,-44 L-44,-24 M0,-58 L-22,-18 M20,-54 L-2,-8 M38,-34 L24,-6"/></g>'
            '<path d="M-44,-10 C-30,-4 30,-4 44,-10" fill="none" stroke="#4A2A12" stroke-opacity=".45" stroke-width="2"/>'
            '<path d="M-34,-40 C-30,-52 -14,-58 -2,-58" fill="none" stroke="#FFFFFF" stroke-opacity=".45" stroke-width="4" stroke-linecap="round"/>'
            '<path d="M0,-62 C0,-74 4,-80 10,-84" fill="none" stroke="#5A3418" stroke-width="7" stroke-linecap="round"/>'
            '</g>')


def oakleaf(x, y, s, rot):
    p = ('M0,50 C0,30 -2,20 0,8 C-14,12 -26,6 -24,-6 C-36,-6 -40,-18 -30,-26 C-42,-32 -34,-46 -22,-44 C-26,-56 -10,-62 -4,-52 C0,-66 18,-62 18,-50 C28,-58 40,-44 30,-34 C42,-32 40,-18 28,-16 C38,-8 30,6 18,4 C20,14 10,16 0,12')
    return (f'<g transform="translate({x} {y}) rotate({rot}) scale({s})">'
            '<path d="M0,66 C0,56 0,50 0,40" stroke="#5E3F1D" stroke-width="5" stroke-linecap="round" fill="none"/>'
            '<path d="M0,44 C-8,40 -14,34 -16,22 C-34,22 -44,10 -36,0 C-50,-4 -48,-20 -36,-24 C-46,-34 -36,-48 -24,-46 C-28,-62 -8,-68 0,-56 C8,-68 28,-62 24,-46 C36,-48 46,-34 36,-24 C48,-20 50,-4 36,0 C44,10 34,22 16,22 C14,34 8,40 0,44Z" fill="url(#sep-leaf)" stroke="#3F8A2E" stroke-width="1"/>'
            '<path d="M0,44 L0,-50 M0,26 L-24,10 M0,26 L24,10 M0,2 L-30,-14 M0,2 L30,-14 M0,-22 L-20,-36 M0,-22 L20,-36" stroke="#2E6E22" stroke-opacity=".6" stroke-width="1.6" fill="none" stroke-linecap="round"/>'
            '<path d="M-18,-30 C-26,-24 -26,-14 -20,-8" fill="none" stroke="#FFFFFF" stroke-opacity=".4" stroke-width="3" stroke-linecap="round"/>'
            '</g>')


def sep():
    d = ('<defs>'
         '<radialGradient id="sep-nut" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#F2B06B"/><stop offset=".45" stop-color="#D98A3D"/><stop offset="1" stop-color="#9A5A20"/></radialGradient>'
         '<linearGradient id="sep-cap" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#A9703F"/><stop offset=".5" stop-color="#7A4A22"/><stop offset="1" stop-color="#4E2D12"/></linearGradient>'
         '<linearGradient id="sep-leaf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7BD35A"/><stop offset="1" stop-color="#2E8A3A"/></linearGradient>'
         '</defs>')
    body = ('<g transform="translate(0 34)" filter="url(#drop)">' + oakleaf(396, 214, 1.0, 58) + acorn(228, 150, 1.12, -10, 'a') + acorn(332, 172, 0.92, 14, 'b') + '</g>')
    return stage(d + body + spark(96, 70, 10) + spark(456, 66, 8) + spark(110, 250, 6) + spark(440, 120, 6), 140, floor_y=302)


def maple(x, y, s, rot, g, vein='#7A1E08'):
    r = [(0, -52), (9, -32), (20, -40), (18, -16), (40, -26), (34, -6), (50, 2), (26, 18), (32, 32), (8, 24), (4, 44)]
    pts = r + [(-px, py) for px, py in reversed(r)]
    path = 'M' + ' L'.join(f'{a},{b}' for a, b in pts) + 'Z'
    return (f'<g transform="translate({x} {y}) rotate({rot}) scale({s})">'
            f'<path d="M0,40 C0,56 -2,64 -6,72" stroke="{vein}" stroke-width="4" stroke-linecap="round" fill="none"/>'
            f'<path d="{path}" fill="url(#{g})" stroke="url(#{g})" stroke-width="7" stroke-linejoin="round"/>'
            f'<path d="M0,44 L0,-44 M0,20 L-38,-2 M0,20 L38,-2 M0,-2 L-28,-24 M0,-2 L28,-24 M0,26 L-24,30 M0,26 L24,30" stroke="{vein}" stroke-opacity=".55" stroke-width="1.8" fill="none" stroke-linecap="round"/>'
            f'<path d="M-6,-40 C-24,-30 -34,-14 -38,-4" stroke="#FFFFFF" stroke-opacity=".45" stroke-width="4" fill="none" stroke-linecap="round"/>'
            '</g>')


def oct():
    d = ('<defs>'
         '<linearGradient id="oct-o" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFB347"/><stop offset=".5" stop-color="#F2711C"/><stop offset="1" stop-color="#C74A0A"/></linearGradient>'
         '<linearGradient id="oct-r" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F0564A"/><stop offset=".5" stop-color="#D32F2F"/><stop offset="1" stop-color="#8E1B1B"/></linearGradient>'
         '<linearGradient id="oct-a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFD966"/><stop offset=".5" stop-color="#F0A020"/><stop offset="1" stop-color="#C77510"/></linearGradient>'
         '</defs>')
    body = ('<g transform="translate(0 30)" filter="url(#drop)">' + maple(396, 120, 0.8, 38, 'oct-a', '#8A4A06') + maple(172, 150, 0.95, -32, 'oct-r') + maple(284, 170, 1.45, 8, 'oct-o', '#8A2E06') + '</g>')
    drift = ('<g fill="none" stroke="#7CC4FF" stroke-width="2.5" stroke-linecap="round" stroke-opacity=".7">'
             '<path d="M400,230 C420,228 436,236 452,232"/><path d="M96,92 C110,88 124,94 138,90"/></g>')
    return stage(d + body + drift + spark(104, 250, 8) + spark(460, 62, 9) + spark(120, 56, 6) + spark(450, 200, 6), 140, floor_y=302)


def nov():
    d = ('<defs>'
         '<linearGradient id="nov-fill" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F6A53A"/><stop offset=".55" stop-color="#E07A1B"/><stop offset="1" stop-color="#C2590F"/></linearGradient>'
         '<linearGradient id="nov-fillS" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E88C26"/><stop offset="1" stop-color="#B8530E"/></linearGradient>'
         '<linearGradient id="nov-crust" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E0A25C"/><stop offset=".5" stop-color="#C47F3A"/><stop offset="1" stop-color="#8F5420"/></linearGradient>'
         '<linearGradient id="nov-crustR" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#C98A46"/><stop offset="1" stop-color="#7A4518"/></linearGradient>'
         '<radialGradient id="nov-cream" cx=".4" cy=".3" r=".8"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".7" stop-color="#FBF3E6"/><stop offset="1" stop-color="#E6D8C3"/></radialGradient>'
         '</defs>')
    flutes = ''.join(f'<ellipse cx="{196 + i * 14.5:.1f}" cy="{176 - 22 * math.sin(math.pi * i / 11) + 0:.1f}" rx="9" ry="12" fill="url(#nov-crust)" stroke="#8F5420" stroke-opacity=".5" transform="rotate({-40 + i * 8} {196 + i * 14.5:.1f} {176 - 22 * math.sin(math.pi * i / 11):.1f})"/>' for i in range(12))
    plate = ('<g filter="url(#drop)"><ellipse cx="276" cy="256" rx="168" ry="44" fill="url(#pearl)" stroke="#FFFFFF"/></g>'
             '<ellipse cx="276" cy="252" rx="132" ry="31" fill="#E8EEF6" stroke="#D5DEEA"/>'
             '<ellipse cx="276" cy="253" rx="118" ry="26" fill="#F7FAFD"/>'
             '<path d="M130,244 C150,232 170,226 190,224" fill="none" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round"/>')
    pie = ('<g filter="url(#dropS)">'
           # back crust rim
           '<path d="M188,184 C186,150 226,140 276,140 C326,140 366,150 364,184 L364,206 L188,206Z" fill="url(#nov-crustR)"/>'
           # left face
           '<path d="M276,244 L188,194 L188,226 L276,276Z" fill="url(#nov-fillS)"/>'
           '<path d="M276,244 L188,194 L188,204 L276,254Z" fill="#F4B85C" opacity=".55"/>'
           '<path d="M188,222 L276,272 L276,278 L188,230Z" fill="url(#nov-crust)"/>'
           # right face
           '<path d="M276,244 L364,194 L364,226 L276,276Z" fill="#B9520F"/>'
           '<path d="M276,244 L364,194 L364,204 L276,254Z" fill="#D9781F" opacity=".7"/>'
           '<path d="M364,222 L276,272 L276,278 L364,230Z" fill="#8F5420"/>'
           # top
           '<path d="M276,244 L188,194 C186,170 226,158 276,158 C326,158 366,170 364,194Z" fill="url(#nov-fill)"/>'
           '<path d="M276,244 L188,194 C186,170 226,158 276,158 C326,158 366,170 364,194Z" fill="url(#gloss)" opacity=".7"/>'
           '</g>'
           # top crust fluting along the back
           '<g>' + ''.join(f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="10" ry="8" fill="url(#nov-crust)" stroke="#8F5420" stroke-opacity=".45"/>' for x, y in
                          [(188 + (364 - 188) * t / 12, 190 - 36 * math.sin(math.pi * t / 12) ** .6 + 0) for t in range(13)]) + '</g>'
           '<path d="M222,176 C240,168 262,164 284,164" fill="none" stroke="#FFFFFF" stroke-opacity=".5" stroke-width="5" stroke-linecap="round"/>')
    cream = ('<g filter="url(#dropS)"><ellipse cx="292" cy="212" rx="34" ry="12" fill="url(#nov-cream)"/>'
             '<ellipse cx="292" cy="202" rx="26" ry="10" fill="url(#nov-cream)"/>'
             '<ellipse cx="292" cy="193" rx="17" ry="8" fill="url(#nov-cream)"/>'
             '</g>'
             '<path d="M274,200 C282,196 290,196 298,198" stroke="#D9C7AB" stroke-opacity=".6" stroke-width="1.5" fill="none"/>'
             '<ellipse cx="282" cy="190" rx="6" ry="2.5" fill="#FFFFFF"/>')
    return stage(d + '<g transform="translate(276 262) scale(1.15) translate(-276 -262)">' + plate + pie + cream + '</g>' + spark(100, 90, 10) + spark(456, 76, 9) + spark(462, 214, 6) + spark(108, 214, 6), 160, floor_y=300)


def dec():
    d = ('<defs>'
         '<radialGradient id="dec-dome" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".55" stop-color="#E8F3FE"/><stop offset="1" stop-color="#BFDBF5"/></radialGradient>'
         '<linearGradient id="dec-base" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0F5CA3"/><stop offset=".35" stop-color="#2A93EA"/><stop offset=".6" stop-color="#1C84DE"/><stop offset="1" stop-color="#0B4A86"/></linearGradient>'
         '<linearGradient id="dec-fir" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2E9A4E"/><stop offset="1" stop-color="#0A6E45"/></linearGradient>'
         '<clipPath id="dec-clip"><circle cx="276" cy="128" r="94"/></clipPath>'
         '</defs>')
    snow = ''.join(f'<circle cx="{x}" cy="{y}" r="{r + 1.2}" fill="#FFFFFF" stroke="#BFDBF5" stroke-width=".8"/>' for x, y, r in
                   [(218, 74, 3), (250, 58, 2.5), (306, 70, 3.2), (338, 92, 2.5), (206, 118, 2.5), (340, 130, 3), (232, 96, 2), (322, 52, 2), (290, 98, 2.2), (252, 124, 2), (234, 150, 2.5), (322, 156, 2.2), (196, 146, 2), (352, 112, 2)])
    inside = ('<g clip-path="url(#dec-clip)"><circle cx="276" cy="128" r="94" fill="url(#dec-dome)"/>'
              '<ellipse cx="276" cy="232" rx="130" ry="58" fill="#FFFFFF"/><ellipse cx="276" cy="222" rx="118" ry="46" fill="#F4F9FF"/>'
              '<path d="M154,214 C200,190 350,190 398,214 L398,260 L154,260Z" fill="#FFFFFF"/>'
              '<path d="M154,214 C200,190 350,190 398,214" fill="none" stroke="#C9DDF2" stroke-width="2"/>'
              '<rect x="272" y="188" width="8" height="12" fill="#6B4423"/>'
              '<path d="M276,76 L246,122 H260 L236,158 H254 L226,196 H326 L298,158 H316 L292,122 H306 Z" fill="url(#dec-fir)"/>'
              '<path d="M276,76 L262,98 Q276,104 290,98Z M262,128 Q276,136 290,128 L298,140 Q276,148 254,140Z M244,166 Q276,176 308,166 L318,184 Q276,194 234,184Z" fill="#FFFFFF" opacity=".92"/>'
              '<path d="M276,66 l3,7 7,1 -5,5 1,7 -6,-3 -6,3 1,-7 -5,-5 7,-1z" fill="#7CC4FF"/>'
              + snow + '</g>')
    glass = ('<circle cx="276" cy="128" r="94" fill="none" stroke="#9CC4EA" stroke-width="3"/>'
             '<path d="M208,66 C226,46 252,38 276,38" fill="none" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round" opacity=".85"/>'
             '<path d="M198,90 C196,98 196,104 198,112" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" opacity=".7"/>'
             '<ellipse cx="338" cy="196" rx="16" ry="6" fill="#FFFFFF" opacity=".55" transform="rotate(-30 338 196)"/>')
    base = ('<g filter="url(#drop)"><path d="M176,218 C176,232 196,240 276,240 C356,240 376,232 376,218 L376,224 L396,284 C396,292 380,298 276,298 C172,298 156,292 156,284 L176,224Z" fill="url(#dec-base)"/>'
            '<path d="M168,212 C168,196 384,196 384,212 C384,236 372,246 276,246 C180,246 168,236 168,212Z" fill="url(#silver)"/>'
            '<path d="M176,222 C190,214 362,214 376,222" fill="none" stroke="#8C939D" stroke-opacity=".5" stroke-width="2"/>'
            '<path d="M176,250 L160,284 C170,292 190,294 210,294 L206,256Z" fill="#FFFFFF" opacity=".18"/>'
            '<rect x="220" y="262" width="112" height="6" rx="3" fill="#FFFFFF" opacity=".4"/>'
            '</g>')
    return stage(d + '<g filter="url(#drop)"><circle cx="276" cy="128" r="94" fill="#EAF4FE"/></g>' + inside + glass + base + spark(88, 76, 10) + spark(462, 70, 8) + spark(468, 220, 7) + spark(92, 214, 6), 130, floor_y=302)


ART = {'jul': jul, 'aug': aug, 'sep': sep, 'oct': oct, 'nov': nov, 'dec': dec}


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
