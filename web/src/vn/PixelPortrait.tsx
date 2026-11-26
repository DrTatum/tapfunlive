import { useEffect, useRef } from "react";

/**
 * Renders a mascot bust the way a 1990s PC-98 visual novel would: drawn small, reduced to a 16-colour
 * palette with 4×4 ordered (Bayer) dithering, then scaled up with hard pixels.
 */
/** PC-98 games picked a custom 16-colour palette per picture; median cut does the same here. */
function medianCut(px: Uint8ClampedArray, colors = 16): number[][] {
  let boxes: number[][][] = [[]];
  for (let i = 0; i < px.length; i += 4) boxes[0].push([px[i], px[i + 1], px[i + 2]]);
  while (boxes.length < colors) {
    let bi = 0, bestRange = -1, bestCh = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let ch = 0; ch < 3; ch++) {
        let lo = 255, hi = 0;
        for (const c of b) { if (c[ch] < lo) lo = c[ch]; if (c[ch] > hi) hi = c[ch]; }
        if (hi - lo > bestRange) { bestRange = hi - lo; bi = i; bestCh = ch; }
      }
    });
    if (bestRange <= 0) break;
    const b = boxes[bi].sort((x, y) => x[bestCh] - y[bestCh]);
    const mid = b.length >> 1;
    boxes.splice(bi, 1, b.slice(0, mid), b.slice(mid));
  }
  return boxes.filter((b) => b.length).map((b) => {
    const s = [0, 0, 0];
    for (const c of b) { s[0] += c[0]; s[1] += c[1]; s[2] += c[2]; }
    return s.map((v) => Math.round(v / b.length));
  });
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v / 16 - 0.5) * 26);

const cache = new Map<string, HTMLCanvasElement>();

async function draw(variant: "b" | "s", w: number, h: number) {
  const key = `${variant}${w}`;
  if (cache.has(key)) return cache.get(key)!;
  const img = new Image();
  img.src = `/mascots/${variant}-bust.webp`;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  // portrait background: the classic lavender gradient
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#e8dcf2");
  g.addColorStop(1, "#7a6890");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // head-and-shoulders crop of the character art
  ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 0, 0, w, h);

  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  const PALETTE = medianCut(px, 16);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = BAYER[(y & 3) * 4 + (x & 3)];
      const r = px[i] + t, gg = px[i + 1] + t, b = px[i + 2] + t;
      let best = 0, bd = Infinity;
      for (let k = 0; k < PALETTE.length; k++) {
        const p = PALETTE[k];
        const d = (r - p[0]) ** 2 * 0.3 + (gg - p[1]) ** 2 * 0.59 + (b - p[2]) ** 2 * 0.11;
        if (d < bd) { bd = d; best = k; }
      }
      px[i] = PALETTE[best][0];
      px[i + 1] = PALETTE[best][1];
      px[i + 2] = PALETTE[best][2];
      px[i + 3] = 255;
    }
  }
  ctx.putImageData(data, 0, 0);
  cache.set(key, c);
  return c;
}

export function PixelPortrait({ variant, className }: { variant: "b" | "s"; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    draw(variant, 112, 136).then((src) => {
      const c = ref.current;
      if (!live || !c) return;
      c.width = src.width;
      c.height = src.height;
      c.getContext("2d")!.drawImage(src, 0, 0);
    }).catch(() => {});
    return () => { live = false; };
  }, [variant]);
  return <canvas ref={ref} className={className} width={112} height={136} />;
}
