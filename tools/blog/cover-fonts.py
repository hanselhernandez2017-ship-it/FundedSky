"""Builds the static fonts the blog covers are drawn with (server/blogcover.js) from the Mona Sans variable font.
usage: python3 tools/blog/cover-fonts.py <mona-sans variable .woff2 or .ttf> server/assets/fonts
Writes fs-cover-sans-560.ttf, -650.ttf and -700.ttf (wdth 100, the three weights the cover uses), as plain TTF that opentype.js reads.
Mona Sans is under the SIL Open Font License with the Reserved Font Name "Mona", so these modified versions are renamed
"FS Cover Sans" (server/assets/fonts/OFL.txt, FONTLOG.txt). Needs fontTools (and brotli for a .woff2 source)."""
import sys
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

src, out = sys.argv[1], sys.argv[2]
for w in (560, 650, 700):
    i = instantiateVariableFont(TTFont(src), {'wght': w, 'wdth': 100}, updateFontNames=False)
    if 'STAT' in i:
        del i['STAT']
    n = i['name']
    fam = 'FS Cover Sans %d' % w
    n.names = [r for r in n.names if r.nameID not in (1, 2, 3, 4, 6, 16, 17, 25)]
    for nid, val in ((1, fam), (2, 'Regular'), (3, fam + ' (instance of Mona Sans)'), (4, fam), (6, 'FSCoverSans-%d' % w)):
        n.setName(val, nid, 3, 1, 0x409)
    i.flavor = None
    i.save('%s/fs-cover-sans-%d.ttf' % (out, w))
    print('wrote', w)
