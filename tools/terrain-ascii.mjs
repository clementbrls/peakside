// Dev helper: ASCII slope map (X = rock-band face mask). node tools/terrain-ascii.mjs [mapIndex]
import { MAPS } from '../src/config/maps.js';
import { generateHeights } from '../src/world/heightgen.js';
const map = MAPS[+(process.argv[2] || 0)];
const { heights, n, cell, rock } = generateHeights(map);
const V = n + 1;
const H = (ix, iz) => heights[Math.min(n, Math.max(0, iz)) * V + Math.min(n, Math.max(0, ix))];
const st = 3;
const chars = ['.', 'b', 'R', 'K', '#'];
for (let iz = 0; iz <= n; iz += st * 2) {
  let row = '';
  for (let ix = 0; ix <= n; ix += st) {
    const gx = (H(ix + 2, iz) - H(ix - 2, iz)) / (4 * cell);
    const gz = (H(ix, iz + 2) - H(ix, iz - 2)) / (4 * cell);
    const s = Math.hypot(gx, gz);
    const hx = Math.abs(ix * cell - map.home.x) < cell * st / 2 && Math.abs(iz * cell - map.home.z) < cell * st;
    const rk = rock[Math.min(n, iz) * V + Math.min(n, ix)] > 0.5;
    row += hx ? 'H' : rk ? 'X' : chars[s <= 0.2 ? 0 : s <= 0.35 ? 1 : s <= 0.55 ? 2 : s <= 1 ? 3 : 4];
  }
  console.log(row);
}
