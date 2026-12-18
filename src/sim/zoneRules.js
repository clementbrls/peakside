// Land rules (pure, Node-compatible: also used by tools/balance-sim.mjs). See src/sim/zones.js.
// Numbers: `zones` block of the map in src/config/maps.js.

/** start tiles (indices) of a map with zones around its start village (map.startHome, else map.home) */
export function startTiles(map) {
  const Z = map.zones, g = Z.grid, tile = map.size / g;
  const st = Z.start || { left: 1, right: 1, up: 1, down: 1 };
  const h0 = map.startHome || map.home;
  const col = Math.min(g - 1, Math.max(0, Math.floor(h0.x / tile)));
  const row = Math.min(g - 1, Math.max(0, Math.floor(h0.z / tile)));
  const out = [];
  for (let r = row - (st.up | 0); r <= row + (st.down | 0); r++) {
    for (let c = col - (st.left | 0); c <= col + (st.right | 0); c++) {
      if (r >= 0 && c >= 0 && r < g && c < g) out.push(r * g + c);
    }
  }
  return out;
}

/** Chebyshev distance (tiles) from tile i to the nearest start tile */
export function ringDistance(g, start, i) {
  const c = i % g, r = (i / g) | 0;
  let best = Infinity;
  for (const s of start) best = Math.min(best, Math.max(Math.abs((s % g) - c), Math.abs(((s / g) | 0) - r)));
  return best;
}

/** stars needed to buy a tile at ring distance `ring` (glacier: at least Z.glacierStars) */
export function tileStars(Z, ring, glacier = false) {
  const gate = Z.starGate || [0];
  const s = gate[Math.min(Math.max(0, ring), gate.length - 1)] | 0;
  return glacier ? Math.max(s, Z.glacierStars | 0) : s;
}

/**
 * Named star sector of a tile (what the build previews say when the land is locked): 'glacier' when the tile is mostly
 * ice and that gate is the binding one, else by the stars of its ring ('near' 1, 'far' 2, 'remote' 3+); null if free.
 * @returns {{key:string, stars:number}|null}
 */
export function tileSector(Z, ring, glacier = false) {
  const stars = tileStars(Z, ring, glacier);
  if (stars <= 0) return null;
  if (glacier && stars > tileStars(Z, ring, false)) return { key: 'glacier', stars };
  return { key: stars === 1 ? 'near' : stars === 2 ? 'far' : 'remote', stars };
}

/**
 * "Skiable" vertical drop of a tile from its lowest / highest ground (m): on maps with a low valley (map.snowDatum),
 * only the part above snowDatum - zones.snowMargin counts (the low valley and the bottom of the step are cheap land).
 */
export function skiableVert(map, lo, hi) {
  const Z = map.zones || {};
  const floor = map.snowDatum != null ? map.snowDatum - (Z.snowMargin ?? 120) : -Infinity;
  return Math.max(0, hi - Math.max(lo, floor));
}

const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/**
 * Snow reliability 0..1 of a patch of ground from its start-of-season natural depth (cm, exposure included): ~0
 * where it almost never snows (~1000 m, low south faces), ~0.85 at 1500 m, 1 from ~1650 m (real-terrain climate).
 */
export function snowReliability(depthCm) {
  return smooth(10, 60, depthCm);
}

/** price factor of a tile from its mean snow reliability: land that never gets snow is almost free */
export function snowPriceFactor(Z, rel) {
  const min = Z.snowPriceMin ?? 0.08;
  return min + (1 - min) * Math.pow(Math.min(1, Math.max(0, rel)), 1.3);
}

/** interest factor of a tile from its vertical drop (m) */
export function tileInterest(Z, vert) {
  return Math.min(Z.interestMax ?? 1.9, Math.max(Z.interestMin ?? 0.6, (Z.interestMin ?? 0.6) + vert / (Z.vertRef || 260)));
}

/**
 * Price of a tile (euros, rounded to 1 k, at least 1 k). Depends only on the place (skiable drop, snow), never on
 * how much land the player already owns: a big domain pays its land at the same rate as a small one.
 * @param {object} Z map.zones
 * @param {number} vert vertical drop available in the tile (m)
 * @param {number} [snow] mean snow reliability of the tile 0..1 (1 = reliable snow: full price)
 */
export function tilePrice(Z, vert, snow = 1) {
  const p = Z.basePrice * tileInterest(Z, vert) * snowPriceFactor(Z, snow);
  return Math.max(1000, Math.round(p / 1000) * 1000);
}

/** initial `state.zones` for a new game (null when the map has no zones or in sandbox: all land owned) */
export function initialZones(map, sandbox = false) {
  if (!map || !map.zones || sandbox) return null;
  return { grid: map.zones.grid, owned: startTiles(map) };
}
