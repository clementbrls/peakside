// Dev helper: prints terrain statistics of the maps (uses the real Terrain/Trees code headless).
//   node tools/terrain-stats.mjs [mapId]
// Slope classes use 10 m windows like the piste tool (thresholds from PISTE.DIFFICULTY_THRESHOLDS; K <=100 %, rock >100 %).
// "skiable-to-village" = area from which a skier can reach a village never climbing > 3 % nor exceeding 100 %.
import { MAPS } from '../src/config/maps.js';
import { buildWorld, terrainStats, printStats } from './terrain-lib.mjs';

const only = process.argv[2];
for (const map0 of MAPS) {
  if (only && map0.id !== only) continue;
  const t0 = Date.now();
  const { terrain, trees, map } = buildWorld(map0); // real-terrain maps: resolved (default seed / resort)
  const ms = Date.now() - t0;
  console.log(printStats(terrainStats(map, terrain, trees)));
  console.log(`   (terrain + trees generated in ${ms} ms)\n`);
}
