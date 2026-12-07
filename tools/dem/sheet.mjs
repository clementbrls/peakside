// Contact sheets of the real-terrain maps as the GAME places them (headless Terrain + Trees, tools/terrain-lib.mjs):
// slope classes + hillshade, 100 m REAL contours, glaciers, rock, firs, the valley + access roads, the bases (start =
// orange, others = red). Altitudes / lengths printed in real metres (src/world/altitude.js).
//   node tools/dem/sheet.mjs <out dir> [zones|resorts|all] [--orient k]
// Writes <out>/dem-zones.png and / or <out>/dem-resorts.png and prints one line per map (real altitudes, bases, road,
// trees, placement time).
import fs from 'node:fs';
import path from 'node:path';
import { getMap } from '../../src/config/maps.js';
import { DEM_ZONES, DEM_RESORTS } from '../../src/config/demZones.js';
import { buildWorld, encodePNG } from '../terrain-lib.mjs';
import { getHomes } from '../../src/config/maps.js';
import { realAlt, dispLen } from '../../src/world/altitude.js';

const out = process.argv[2];
const which = process.argv[3] || 'all';
const oi = process.argv.indexOf('--orient');
const orient = oi > 0 ? +process.argv[oi + 1] : 0;
if (!out) { console.error('usage: node tools/dem/sheet.mjs <out dir> [zones|resorts|all] [--orient k]'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });

const PX = 320;
function render(map, terrain, trees) {
  const S = map.size, k = S / PX, rgb = new Uint8Array(PX * PX * 3);
  for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
    const wx = (x + 0.5) * k, wz = (y + 0.5) * k, e = 6;
    const gx = (terrain.heightAt(wx + e, wz) - terrain.heightAt(wx - e, wz)) / (2 * e);
    const gz = (terrain.heightAt(wx, wz + e) - terrain.heightAt(wx, wz - e)) / (2 * e);
    const s = Math.hypot(gx, gz), nl = Math.max(0, (gx * 0.5 + 0.707 + gz * 0.5) / Math.sqrt(1 + s * s));
    let c = s <= 0.25 ? [140, 200, 130] : s <= 0.4 ? [120, 160, 225] : s <= 0.6 ? [225, 120, 120] : s <= 1 ? [95, 95, 110] : [150, 145, 165];
    if (terrain.rockAt(wx, wz) > 0.5) c = [120, 110, 140];
    const gl = terrain.glacierAt(wx, wz);
    if (gl > 0.2) c = [215, 235, 250];
    const h = realAlt(terrain.heightAt(wx, wz)), sh = 0.55 + 0.6 * nl;
    let [r, g, b] = c.map((v) => v * sh);
    const h2 = realAlt(terrain.heightAt(wx + k, wz)), h3 = realAlt(terrain.heightAt(wx, wz + k));
    if (Math.floor(h / 100) !== Math.floor(h2 / 100) || Math.floor(h / 100) !== Math.floor(h3 / 100)) { r *= 0.55; g *= 0.55; b *= 0.6; }
    if (terrain.onRoad(wx, wz)) { r = 60; g = 55; b = 50; }
    const o = (y * PX + x) * 3; rgb[o] = Math.min(255, r); rgb[o + 1] = Math.min(255, g); rgb[o + 2] = Math.min(255, b);
  }
  for (let i = 0; i < trees.count; i++) {
    const x = Math.floor(trees.x[i] / k), y = Math.floor(trees.z[i] / k), o = (y * PX + x) * 3;
    if (x >= 0 && y >= 0 && x < PX && y < PX) { rgb[o] = rgb[o] * 0.4 + 25; rgb[o + 1] = rgb[o + 1] * 0.4 + 70; rgb[o + 2] = rgb[o + 2] * 0.4 + 45; }
  }
  getHomes(map).forEach((hm, j) => {
    const cx = hm.x / k, cy = hm.z / k;
    for (let y = Math.floor(cy - 5); y <= cy + 5; y++) for (let x = Math.floor(cx - 5); x <= cx + 5; x++) {
      if (x < 0 || y < 0 || x >= PX || y >= PX || Math.hypot(x - cx, y - cy) > 5) continue;
      const o = (y * PX + x) * 3; rgb[o] = 255; rgb[o + 1] = j === 0 ? 150 : 40; rgb[o + 2] = j === 0 ? 0 : 40;
    }
  });
  return rgb;
}
function sheet(imgs, cols, file) {
  const rows = Math.ceil(imgs.length / cols), W = cols * (PX + 6), H = rows * (PX + 6), big = new Uint8Array(W * H * 3).fill(255);
  imgs.forEach((t, k) => { const ox = (k % cols) * (PX + 6), oy = Math.floor(k / cols) * (PX + 6); for (let y = 0; y < PX; y++) big.set(t.subarray(y * PX * 3, (y + 1) * PX * 3), ((oy + y) * W + ox) * 3); });
  fs.writeFileSync(file, encodePNG(W, H, big));
}
function one(base, sel, label) {
  const t0 = Date.now();
  const { terrain, trees, map } = buildWorld(base, sel);
  const ms = Date.now() - t0;
  const hs = getHomes(map).map((h) => Math.round(realAlt(terrain.heightAt(h.x, h.z))));
  let ice = 0; for (const v of terrain.glacier || []) if (v > 0.2) ice++;
  const r = terrain.road;
  console.log(`${label.padEnd(16)} ${Math.round(realAlt(0))}-${Math.round(realAlt(terrain.maxHeight))} m | bases ${hs.join(' / ')} m | road ${r ? Math.round(dispLen(r.valley.length * 8)) : 0} m${map.proc.deadEnd ? ' (dead end)' : ''}, access ${r && r.access ? Math.round(dispLen(r.access.length * 8)) : 0} m, ${r ? r.hairpins : 0} hairpins | ice ${((100 * ice) / terrain.heights.length).toFixed(1)}% | trees ${trees.count} (treeline ${map.treeline.toFixed(2)}) | ${ms} ms`);
  return render(map, terrain, trees);
}
if (which === 'zones' || which === 'all') {
  const base = getMap('procedural'), imgs = [];
  for (const z of DEM_ZONES) imgs.push(one(base, { zone: z.id, orient }, `${z.id} o${orient}`));
  sheet(imgs, 8, path.join(out, 'dem-zones.png'));
}
if (which === 'resorts' || which === 'all') {
  const base = getMap('stations'), imgs = [];
  for (const r of DEM_RESORTS) imgs.push(one(base, { site: r.id }, r.id));
  sheet(imgs, 5, path.join(out, 'dem-resorts.png'));
}
