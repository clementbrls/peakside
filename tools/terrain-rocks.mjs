// Dev helper: rock bands of the maps (traced band polylines, rock share, distance to villages).
//   node tools/terrain-rocks.mjs [mapId]
import { MAPS, getHomes } from '../src/config/maps.js';
import { rockDebug } from '../src/world/heightgen.js';
import { buildWorld } from './terrain-lib.mjs';

const only = process.argv[2];
for (const map of MAPS) {
  if (only && map.id !== only) continue;
  const t0 = Date.now();
  const { terrain } = buildWorld(map);
  const ms = Date.now() - t0;
  console.log(`== ${map.id}: rock ${(terrain.rockFraction() * 100).toFixed(2)} % of the map (terrain + trees ${ms} ms)`);
  rockDebug.paths.forEach((p, k) => {
    const n = p.x.length;
    const len = p.s[n - 1] - p.s[0];
    const f = (i) => `(${p.x[i].toFixed(0)},${p.z[i].toFixed(0)})`;
    console.log(`   band ${k}: ${n} pts, ${len.toFixed(0)} m  ${f(0)} -> ${f(n - 1)}`);
  });
  for (const hm of getHomes(map)) {
    let near = 0;
    for (let a = 0; a < 360; a += 5) for (let r = 0; r <= 250; r += 5) {
      if (terrain.isRock(hm.x + r * Math.cos((a * Math.PI) / 180), hm.z + r * Math.sin((a * Math.PI) / 180))) near++;
    }
    console.log(`   village (${hm.x},${hm.z}): rock samples within 250 m: ${near}`);
  }
}

// optional crop render: node tools/terrain-rocks.mjs <mapId> <x0> <z0> <span>  -> tools/previews/<id>-crop.png
if (only && process.argv[5]) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { renderTop } = await import('./terrain-lib.mjs');
  const map = MAPS.find((m) => m.id === only);
  const { terrain, trees } = buildWorld(map);
  const view = { x0: +process.argv[3], z0: +process.argv[4], span: +process.argv[5] };
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'previews', `${map.id}-crop.png`);
  fs.writeFileSync(file, renderTop(map, terrain, trees, null, 700, false, view));
  console.log(`crop written to ${file}`);
}
