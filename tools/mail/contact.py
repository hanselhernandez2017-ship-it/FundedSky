"""Builds the email art contact sheets from two runs of tools/mail/sheet.py (before and after a change).
Usage: python3 -I tools/mail/contact.py <before-dir> <after-dir> <out-dir>
Writes into <out-dir>:
  changed-N.png  each email whose object changed: before (600) | after (600) | after (375 phone), the whole email, at half size
  all-N.png      every email after the change: desktop (600) and phone (375), the whole email, at a third of the size
  index.html     the same, linking the full-size screenshots in <after-dir> and <before-dir>"""
import html
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

FONT = None
for f in ('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf'):
    if os.path.exists(f):
        FONT = ImageFont.truetype(f, 22)
FONT = FONT or ImageFont.load_default()


def shot(d, k, w):
    return Image.open(os.path.join(d, f'{k}-{w}.png')).convert('RGB')


def scaled(im, s):
    return im.resize((max(1, int(im.width * s)), max(1, int(im.height * s))), Image.LANCZOS)


def row(cells, label, gap=24, pad=16):
    h = max(c.height for c in cells) + 44 + pad
    w = sum(c.width for c in cells) + gap * (len(cells) - 1) + pad * 2
    out = Image.new('RGB', (w, h), '#F4F5F7'); dr = ImageDraw.Draw(out)
    dr.text((pad, 10), label, fill='#101216', font=FONT)
    x = pad
    for c in cells:
        out.paste(c, (x, 44)); dr.rectangle([x - 1, 43, x + c.width, 44 + c.height], outline='#C3C9D2'); x += c.width + gap
    return out


def pages(rows, name, out, per):
    n = 0
    for i in range(0, len(rows), per):
        group = rows[i:i + per]; cols = 2 if group[0].width < 1400 else 1
        lines = [group[j:j + cols] for j in range(0, len(group), cols)]
        W = max(sum(r.width for r in ln) for ln in lines); H = sum(max(r.height for r in ln) for ln in lines)
        sheet = Image.new('RGB', (W, H), '#FFFFFF'); y = 0
        for ln in lines:
            x = 0
            for r in ln:
                sheet.paste(r, (x, y)); x += r.width
            y += max(r.height for r in ln)
        n += 1; sheet.save(os.path.join(out, f'{name}-{n}.png'), optimize=True)
    return n


def main():
    bd, ad, out = sys.argv[1:4]
    os.makedirs(out, exist_ok=True)
    b = json.load(open(os.path.join(bd, 'index.json'))); a = json.load(open(os.path.join(ad, 'index.json')))
    changed = [k for k in a if b.get(k, {}).get('hero') != a[k]['hero']]
    rows = [row([scaled(shot(bd, k, 600), .5), scaled(shot(ad, k, 600), .5), scaled(shot(ad, k, 375), .5)], f'{k}: {b[k]["hero"] or "none"} -> {a[k]["hero"] or "none"}') for k in changed]
    nc = pages(rows, 'changed', out, 6)
    rows = [row([scaled(shot(ad, k, 600), 1 / 3), scaled(shot(ad, k, 375), 1 / 3)], f'{k}: {a[k]["hero"] or "none"}' + ('' if k in changed else ' (unchanged)')) for k in a]
    na = pages(rows, 'all', out, 12)
    cell = lambda d, k, w: f'<a href="file://{html.escape(os.path.abspath(d))}/{k}-{w}.png"><img src="file://{html.escape(os.path.abspath(d))}/{k}-{w}.png" width="{w // 2}" loading="lazy"></a>'
    trs = ''.join(f'<tr><th>{html.escape(k)}<br><small>{html.escape(a[k]["title"])}</small><br>{html.escape(b.get(k, {}).get("hero") or "none")} &rarr; <b>{html.escape(a[k]["hero"] or "none")}</b>{" (changed)" if k in changed else ""}</th>'
                  f'<td>{cell(bd, k, 600) if k in changed else ""}</td><td>{cell(ad, k, 600)}</td><td>{cell(ad, k, 375)}</td></tr>' for k in a)
    sheets = ''.join(f'<p><a href="changed-{i}.png">changed-{i}.png</a></p>' for i in range(1, nc + 1)) + ''.join(f'<p><a href="all-{i}.png">all-{i}.png</a></p>' for i in range(1, na + 1))
    open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(
        '<!doctype html><meta charset="utf-8"><title>Email Art: Before and After</title><style>body{font:14px system-ui;margin:24px;background:#F4F5F7}'
        'table{border-collapse:collapse}th{text-align:left;vertical-align:top;padding:12px;width:220px}td{vertical-align:top;padding:12px}img{border:1px solid #C3C9D2;background:#fff}</style>'
        f'<h1>Email Art: Before and After</h1><p>{len(a)} emails ({len(changed)} with a new object). Columns: before (600, only when changed), after (600), after (375 phone). '
        f'Full-size screenshots: {html.escape(os.path.abspath(ad))} and {html.escape(os.path.abspath(bd))}.</p>{sheets}<table>{trs}</table>')
    print(f'{len(changed)} changed, {nc} changed sheets, {na} sheets of all, in {out}')


if __name__ == '__main__':
    main()
