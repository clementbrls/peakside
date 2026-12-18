// Renders the app icons (installable web app: public/icons/*.png) from the logo mark, with no dependency:
// a tiny supersampled rasteriser for the favicon's shapes + a PNG encoder (node:zlib).
//   node tools/icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../public/icons/', import.meta.url));

// ---------------------------------------------------------------- the mark (64 x 64 units, same as public/favicon.svg)
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const POLYS = [
  { c: hex('#9db5ee'), p: [[8, 54], [32, 12], [36, 54]] },
  { c: hex('#6c84d8'), p: [[32, 12], [36, 54], [58, 54]] },
  { c: hex('#ffffff'), p: [[32, 12], [23.4, 27], [29, 24.5], [33, 30]] },
  { c: hex('#dfe7f3'), p: [[32, 12], [33, 30], [38, 25], [41.6, 28.2]] },
];
// the red piste: M37 34 q8 5 2 11 t8 9 (stroke 4, round caps)
const quad = (a, c, b, n) => Array.from({ length: n + 1 }, (_, i) => {
  const t = i / n, u = 1 - t;
  return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
});
const PISTE = { c: hex('#e05a5a'), w: 2, pts: [...quad([37, 34], [45, 39], [39, 45], 24), ...quad([39, 45], [33, 51], [47, 54], 24).slice(1)] };
const TOP = hex('#a9c9f5'), BOTTOM = hex('#f4f7fb');

function inPoly(x, y, p) {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function nearLine(x, y, pts, w) {
  const w2 = w * w;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    const ex = ax + t * dx - x, ey = ay + t * dy - y;
    if (ex * ex + ey * ey <= w2) return true;
  }
  return false;
}
function inRound(x, y, r) {
  if (x < 0 || y < 0 || x > 64 || y > 64) return false;
  const cx = Math.max(r, Math.min(64 - r, x)), cy = Math.max(r, Math.min(64 - r, y));
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

/** size px; radius: background corner radius in units (0 = full bleed); scale: mark scale around its centre */
function render(size, { radius, scale }) {
  const SS = 4, px = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let qx = 0; qx < size; qx++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = ((qx + (sx + 0.5) / SS) / size) * 64, uy = ((py + (sy + 0.5) / SS) / size) * 64;
          if (!inRound(ux, uy, radius)) continue;
          const t = uy / 64;
          let c = [TOP[0] + (BOTTOM[0] - TOP[0]) * t, TOP[1] + (BOTTOM[1] - TOP[1]) * t, TOP[2] + (BOTTOM[2] - TOP[2]) * t];
          // mark coordinates (scaled around the mark's centre 33, 33)
          const mx = 33 + (ux - 32) / scale, my = 33 + (uy - 32) / scale;
          for (const s of POLYS) if (inPoly(mx, my, s.p)) c = s.c;
          if (nearLine(mx, my, PISTE.pts, PISTE.w)) c = PISTE.c;
          r += c[0]; g += c[1]; b += c[2]; a += 1;
        }
      }
      const o = (py * size + qx) * 4, n = SS * SS;
      if (a > 0) { px[o] = Math.round(r / a); px[o + 1] = Math.round(g / a); px[o + 2] = Math.round(b / a); }
      px[o + 3] = Math.round((a / n) * 255);
    }
  }
  return png(size, size, px);
}

// ---------------------------------------------------------------- PNG (RGBA 8-bit)
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const v of buf) c = CRC[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); // filter 0
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---------------------------------------------------------------- outputs
mkdirSync(OUT, { recursive: true });
const ICONS = [
  ['icon-192.png', 192, { radius: 14, scale: 0.92 }],          // "any": rounded tile, like the favicon
  ['icon-512.png', 512, { radius: 14, scale: 0.92 }],
  ['icon-maskable-512.png', 512, { radius: 0, scale: 0.7 }],   // Android masks: full bleed, mark inside the safe circle
  ['apple-touch-icon.png', 180, { radius: 0, scale: 0.82 }],   // iOS rounds the corners itself
];
for (const [name, size, o] of ICONS) {
  writeFileSync(OUT + name, render(size, o));
  console.log(name, size);
}
