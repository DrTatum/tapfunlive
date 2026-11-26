"""Clear near-white background left in small gaps between hair, face and neck on the pair art.
Each gap is flood-filled from a seed box, following only neutral near-white pixels, so it takes the gap's own
shape and stops at skin, outlines and hair. Limits keep it off the collars, shirts and S-chan's bow."""
from PIL import Image
from collections import deque
# (seed box, limit box) in pair.png coordinates
GAPS = [
    ((338, 190, 368, 212), (300, 160, 400, 216)),  # B-chan: between chin, right twin tail and collar
    ((590, 200, 606, 232), (588, 190, 625, 240)),  # S-chan: left of neck, clear of the V-sign hand
    ((752, 155, 796, 232), (730, 150, 840, 240)),  # S-chan: between hair and ear, right side
    ((802, 155, 834, 236), (730, 150, 840, 240)),  # S-chan: outer right hair edge, below the bow tail
    ((558, 132, 574, 186), (548, 118, 588, 200)),  # S-chan: strip at the left edge of her hair
]
def neutral_white(c):
    r, g, b, a = c
    return a > 0 and min(r, g, b) >= 224 and max(r, g, b) - min(r, g, b) <= 20
im = Image.open('pair.png').convert('RGBA'); px = im.load(); n = 0
for (sx0, sy0, sx1, sy1), (lx0, ly0, lx1, ly1) in GAPS:
    q = deque((x, y) for y in range(sy0, sy1) for x in range(sx0, sx1) if neutral_white(px[x, y]))
    seen = set(q)
    while q:
        x, y = q.popleft()
        if not neutral_white(px[x, y]): continue
        r, g, b, _ = px[x, y]; px[x, y] = (r, g, b, 0); n += 1
        for dx, dy in ((1,0),(-1,0),(0,1),(0,-1)):
            nx, ny = x+dx, y+dy
            if lx0 <= nx < lx1 and ly0 <= ny < ly1 and (nx, ny) not in seen and neutral_white(px[nx, ny]):
                seen.add((nx, ny)); q.append((nx, ny))
im.save('pair.png'); print('cleared', n, 'px')
