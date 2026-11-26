import sys
from PIL import Image, ImageFilter
from collections import deque
U='/mnt/user-data/uploads/'
def cutout(src, box, out, thr=238):
    im = Image.open(U+src).convert('RGBA').crop(box)
    w, h = im.size
    px = im.load()
    def bg(c): return c[0] >= thr and c[1] >= thr and c[2] >= thr
    # flood fill white from all edges so whites inside the art (shirts, socks) survive
    seen = bytearray(w*h); q = deque()
    for x in range(w):
        for y in (0, h-1): q.append((x, y))
    for y in range(h):
        for x in (0, w-1): q.append((x, y))
    while q:
        x, y = q.popleft()
        i = y*w + x
        if seen[i]: continue
        seen[i] = 1
        if not bg(px[x, y]): continue
        px[x, y] = (255, 255, 255, 0)
        for dx, dy in ((1,0),(-1,0),(0,1),(0,-1)):
            nx, ny = x+dx, y+dy
            if 0 <= nx < w and 0 <= ny < h and not seen[ny*w+nx]: q.append((nx, ny))
    # soften the fringe: semi-transparent for near-white pixels touching transparency
    a = im.split()[3]
    edge = a.filter(ImageFilter.MinFilter(3))
    for y in range(h):
        for x in range(w):
            r, g, b, al = px[x, y]
            if al and edge.getpixel((x, y)) == 0:
                lum = (r+g+b)/3
                if lum > 215: px[x, y] = (r, g, b, int(255*(255-lum)/40))
    bbox = im.getbbox(); im = im.crop(bbox)
    im.save(out, optimize=True)
    print(out, im.size)
cutout('735d5a58-image.png', (84, 118, 1228, 884), 'pair.png')
cutout('9727f432-image.png', (60, 110, 640, 845), 's-chan.png')
cutout('482606c5-image.png', (60, 105, 640, 842), 'b-chan.png')
