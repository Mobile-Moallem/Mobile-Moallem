# Builds a tileable SVG of scattered Coptic capitals using the outlines in coptic.ttf.
import random, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
src, out = sys.argv[1], sys.argv[2]
font = TTFont(src); gs = font.getGlyphSet(); cmap = font.getBestCmap(); upm = font['head'].unitsPerEm
letters = "ABGDEZHQIKLMNXOPRCTUFYVWSJ"  # Coptic capitals in this font's Latin keyboard layout
W = H = 1200
rnd = random.Random(7)
spots = [(90,140),(470,90),(860,170),(1120,420),(300,420),(680,380),(110,690),(520,700),(900,640),(260,1000),(700,1030),(1080,960),(1150,80),(40,1150)]
paths = []
for i, (x, y) in enumerate(spots):
    ch = letters[(i * 7) % len(letters)]
    name = cmap.get(ord(ch))
    if not name: continue
    size = rnd.choice([150, 190, 230, 280])
    s = size / upm; angle = rnd.uniform(-12, 12)
    pen = SVGPathPen(gs)
    gs[name].draw(TransformPen(pen, (s, 0, 0, -s, 0, 0)))
    d = pen.getCommands()
    if not d: continue
    adv = gs[name].width * s
    # Draw each letter plus wrapped copies so the tile repeats seamlessly.
    for dx in (0, -W, W):
        for dy in (0, -H, H):
            cx, cy = x + dx, y + dy
            if not (-size < cx < W + size and -size < cy < H + size): continue
            paths.append(f'<path transform="translate({x+dx-adv/2:.0f} {y+dy+size*0.35:.0f}) rotate({angle:.1f})" d="{d}"/>')
svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><g fill="#000">{"".join(paths)}</g></svg>\n'
open(out, 'w').write(svg)
print(len(paths), 'paths', len(svg), 'bytes')
