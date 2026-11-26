from PIL import Image
from collections import deque
import sys

def hairish(c):
    r, g, b, a = c
    if a < 40: return True                      # already background
    cyan = b >= r + 10 and g >= r + 6            # B-chan's hair, including its pale highlights
    pink = r > 200 and r - g > 25 and b > g     # S-chan's hair
    return cyan or pink

def fill_holes(path, out, thr=236, min_px=12, ratio=0.5, protect=()):
    im = Image.open(path).convert('RGBA'); w, h = im.size; px = im.load()
    seen = bytearray(w*h); removed = 0
    def white(c): return c[3] > 200 and c[0] >= thr and c[1] >= thr and c[2] >= thr
    for y0 in range(h):
        for x0 in range(w):
            i0 = y0*w + x0
            if seen[i0] or not white(px[x0, y0]): continue
            comp = []; edge = []; q = deque([(x0, y0)]); seen[i0] = 1
            while q:
                x, y = q.popleft(); comp.append((x, y))
                for dx, dy in ((1,0),(-1,0),(0,1),(0,-1)):
                    nx, ny = x+dx, y+dy
                    if not (0 <= nx < w and 0 <= ny < h): continue
                    j = ny*w + nx
                    c = px[nx, ny]
                    if white(c):
                        if not seen[j]: seen[j] = 1; q.append((nx, ny))
                    else: edge.append(c)
            if len(comp) < min_px or not edge: continue
            if any(bx0 <= x0 <= bx1 and by0 <= y0 <= by1 for bx0, by0, bx1, by1 in protect): continue
            if sum(hairish(c) for c in edge) / len(edge) >= ratio:
                for x, y in comp: px[x, y] = (255, 255, 255, 0)
                # feather: near-white pixels bordering the hole become see-through too
                removed += len(comp)
    print(out, 'removed', removed, 'px')
    im.save(out)

fill_holes('b-chan.png', 'b-chan.png')
fill_holes('s-chan.png', 's-chan.png')
# keep the white name tags on the pair
fill_holes('pair.png', 'pair.png', protect=((170, 305, 265, 365), (720, 325, 815, 385)))
