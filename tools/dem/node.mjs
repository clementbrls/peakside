// Node path of the real-terrain assets: read public/terrain/<id>.bin from disk (gunzip with zlib) instead of fetching
// them (tools/terrain-lib.mjs, tools/dem/sheet.mjs, determinism checks). Import once before resolving a real-terrain map.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setDemReader, putDem, hasDem } from '../../src/world/dem.js';

export const TERRAIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/terrain');
const read = (id) => {
  const f = fs.readFileSync(path.join(TERRAIN_DIR, `${id}.bin`));
  const body = f.subarray(16);
  return body[0] === 0x1f && body[1] === 0x8b ? Buffer.concat([f.subarray(0, 16), zlib.gunzipSync(body)]) : f;
};
setDemReader(read);

/** synchronously load an asset into the cache (so resolveMap can run without awaiting preloadDem) */
export function loadDemSync(id) {
  if (!hasDem(id)) putDem(id, read(id));
}
