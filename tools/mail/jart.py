"""Draws the J (Sport) email images into web/runtime/mail/j/ (served from /static/mail/j/), at 2x:
streak-<field>.png  1200x1040, the hero field's diagonal streaks (shown as a background, 600px wide, right top)
cut-<top>-<bottom>.png  1200x96, the diagonal cut between two colour fields (shown 600x48)
Same shapes as the round 5 J design (/tmp/team/email-design5/tools/graphics5.py). The blue streaks are a shade darker than
the brand blue (the design's were lighter), so the white headline over them stays above 3:1 (large text) everywhere.
Each image only decorates a cell that already has the same flat colour, so emails read the same with images blocked.
Usage: python3 tools/mail/jart.py"""
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'web', 'runtime', 'mail', 'j')
SS = 4  # drawn at 4x the 2x size, then scaled down for smooth edges
# field: base colour and three streak colours (the third at 80% opacity)
FIELDS = {
    'blue': ('#1C84DE', ['#167AD0', '#1373C8', '#1F7FD6']),
    'amber': ('#FFE1A1', ['#FFD98C', '#FFD27A', '#FFE9B8']),
    'decision': ('#FFCBA6', ['#FFC197', '#FDB88B', '#FFD6B8']),
}
COL = {'blue': '#1C84DE', 'sky': '#7CC4FF', 'white': '#FFFFFF', 'amber': '#FFE1A1', 'decision': '#FFCBA6'}
CUTS = [('blue', 'sky'), ('amber', 'sky'), ('decision', 'sky'), ('sky', 'white'), ('blue', 'white'), ('amber', 'white'), ('decision', 'white')]


def rgb(h, a=255):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5)) + (a,)


def streak(kind):
    base, cs = FIELDS[kind]
    s = 2 * SS
    im = Image.new('RGBA', (600 * s, 520 * s), rgb(base))
    lay = Image.new('RGBA', im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    P = lambda pts: [(x * s, y * s) for x, y in pts]
    d.polygon(P([(330, 0), (450, 0), (190, 520), (70, 520)]), fill=rgb(cs[0]))
    d.polygon(P([(470, 0), (530, 0), (270, 520), (210, 520)]), fill=rgb(cs[1]))
    ImageDraw.Draw(lay).polygon(P([(560, 0), (600, 0), (600, 80), (380, 520), (340, 520)]), fill=rgb(cs[2], 204))
    im = Image.alpha_composite(im, lay).convert('RGB')
    return im.resize((1200, 1040), Image.LANCZOS)


def cut(top, bot):
    s = 2 * SS
    im = Image.new('RGB', (600 * s, 48 * s), rgb(COL[bot])[:3])
    ImageDraw.Draw(im).polygon([(0, 0), (600 * s, 0), (600 * s, 0), (0, 48 * s)], fill=rgb(COL[top])[:3])
    return im.resize((1200, 96), Image.LANCZOS)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for k in FIELDS:
        streak(k).save(os.path.join(OUT, f'streak-{k}.png'), optimize=True)
    for t, b in CUTS:
        cut(t, b).save(os.path.join(OUT, f'cut-{t}-{b}.png'), optimize=True)
    for n in sorted(os.listdir(OUT)):
        print(n, os.path.getsize(os.path.join(OUT, n)))
