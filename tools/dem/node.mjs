// Node path of the real-terrain assets: read public/terrain/<id>.bin from disk instead of fetching them
// (tools/terrain-lib.mjs, tools/dem/sheet.mjs, determinism checks). Import once before resolving a real-terrain map.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setDemReader, putDem, hasDem } from '../../src/world/dem.js';

export const TERRAIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/terrain');
const read = (id) => fs.readFileSync(path.join(TERRAIN_DIR, `${id}.bin`));
setDemReader(read);

/** synchronously load an asset into the cache (so resolveMap can run without awaiting preloadDem) */
export function loadDemSync(id) {
  if (!hasDem(id)) putDem(id, read(id));
}
