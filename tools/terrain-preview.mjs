// Dev helper: renders PNG previews of the maps into tools/previews/.
//   node tools/terrain-preview.mjs            all maps
//   node tools/terrain-preview.mjs aiguille   one map
// <id>-top.png : top-down hillshade, slope classes (green/blue/red/black/grey >100 %), rock (dark violet-grey,
//                Terrain.isRock: rock bands / cliffs), 20 m / 100 m contours,
//                100 m grid, firs (dark dots), home (orange) + village flat radius.
// <id>-relief.png: hypsometric tint + hillshade + contours (landforms only, no trees).
// <id>-3d.png  : oblique view from behind the village, looking north (up-map).
// --side / --north: extra oblique views from the east edge / from the north edge (<id>-3d-east.png, <id>-3d-north.png).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS } from '../src/config/maps.js';
import { buildWorld, terrainStats, printStats, renderTop, renderOblique } from './terrain-lib.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'previews');
fs.mkdirSync(dir, { recursive: true });
const only = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
for (const map0 of MAPS) {
  if (only && map0.id !== only) continue;
  const { terrain, trees, map } = buildWorld(map0); // real-terrain maps: resolved (default seed / resort)
  const st = terrainStats(map, terrain, trees);
  console.log(printStats(st));
  fs.writeFileSync(path.join(dir, `${map.id}-top.png`), renderTop(map, terrain, trees, st));
  fs.writeFileSync(path.join(dir, `${map.id}-relief.png`), renderTop(map, terrain, { count: 0 }, st, 900, true));
  fs.writeFileSync(path.join(dir, `${map.id}-3d.png`), renderOblique(map, terrain, trees));
  if (process.argv.includes('--side')) {
    fs.writeFileSync(path.join(dir, `${map.id}-3d-east.png`), renderOblique(map, terrain, trees, { yaw: -Math.PI / 2, cx: map.size * 1.0, cz: map.size / 2, back: map.size * 0.25 }));
  }
  if (process.argv.includes('--north')) {
    fs.writeFileSync(path.join(dir, `${map.id}-3d-north.png`), renderOblique(map, terrain, trees, { yaw: Math.PI, cx: map.size / 2, cz: 0, back: map.size * 0.25 }));
  }
}
console.log(`\npreviews written to ${dir}`);
