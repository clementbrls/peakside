// Real ski areas of the "Real Resorts" (public/domains/<site>.json, built offline by tools/dem/domains.mjs from
// OpenStreetMap, ODbL): the lifts and pistes of the actual resort, already fitted to the game terrain. A sandbox game can
// start with them built. Node-compatible except the default reader (fetch).
import { BUILDINGS } from '../config/balance.js';

let reader = async (site) => {
  const base = (import.meta.env && import.meta.env.BASE_URL) || './';
  const res = await fetch(`${base}domains/${site}.json`);
  if (!res.ok) throw new Error(`domain ${site}: HTTP ${res.status}`);
  return res.json();
};
/** tools: read from disk instead */
export function setDomainReader(fn) { reader = fn; }

/** @returns {Promise<object>} the ski area of a resort (site = DEM_RESORTS id) */
export async function loadDomain(site) { return reader(site); }

const PAD = 1; // ground levelled around a building, as when the player builds it (src/entities/buildings.js FLATTEN_PAD)
/** ground levelled under a building of the ski area (state.terrainEdits entry) */
export const levelled = (type, x, z, rot, h) => ({ x, z, w: BUILDINGS[type].w + PAD * 2, d: BUILDINGS[type].d + PAD * 2, rot, h });

/**
 * Writes a ski area into a NEW state (before createGame, which then builds it like a loaded game: opts.built).
 * Buildings [type, x, z, rot, h] ('home' = a welcome centre besides the map's villages), lifts [type, ax, az, bx, bz, name] (a = bottom), pistes [width, name, x0, z0, x1, z1, ...] (top first), game metres.
 * Names may be empty: the systems give them one (src/core/game.js).
 */
export function applyDomain(state, d) {
  const depth = state.weather?.villageDepthCm ?? 45;
  for (const [type, x, z, rot, h] of d.buildings) {
    state.buildings.push({ id: state.nextId++, type, x, z, rot, open: true });
    state.terrainEdits.push(levelled(type, x, z, rot, h));
  }
  for (const [type, ax, az, bx, bz, name] of d.lifts) {
    state.lifts.push({ id: state.nextId++, name: name || '', type, a: { x: ax, z: az }, b: { x: bx, z: bz }, open: true });
  }
  for (const [width, name, ...xz] of d.pistes) {
    const points = [];
    for (let i = 0; i < xz.length; i += 2) points.push({ x: xz[i], z: xz[i + 1] });
    state.pistes.push({
      id: state.nextId++, name: name || '', points, width, groom: true, snowmaking: false, open: true, autoClosed: false,
      quality: 1, snowDepth: depth, snowExtra: 0,
    });
  }
  return state;
}
