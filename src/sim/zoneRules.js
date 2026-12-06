// Land-purchase rules (pure, Node-compatible: also used by tools/balance-sim.mjs). See src/sim/zones.js.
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

/** stars needed to buy a tile at ring distance `ring` */
export function tileStars(Z, ring) {
  const gate = Z.starGate || [0];
  return gate[Math.min(Math.max(0, ring), gate.length - 1)] | 0;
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

/** interest factor of a tile from its vertical drop (m) */
export function tileInterest(Z, vert) {
  return Math.min(Z.interestMax ?? 1.9, Math.max(Z.interestMin ?? 0.6, (Z.interestMin ?? 0.6) + vert / (Z.vertRef || 260)));
}

/**
 * Price of a tile (euros, rounded to 1 k).
 * @param {object} Z map.zones
 * @param {number} bought tiles already bought (owned minus start tiles)
 * @param {number} vert vertical drop available in the tile (m)
 */
export function tilePrice(Z, bought, vert) {
  return Math.round((Z.basePrice * (1 + Z.growth * Math.max(0, bought)) * tileInterest(Z, vert)) / 1000) * 1000;
}

/** initial `state.zones` for a new game (null when the map has no zones or in sandbox: all land owned) */
export function initialZones(map, sandbox = false) {
  if (!map || !map.zones || sandbox) return null;
  return { grid: map.zones.grid, owned: startTiles(map) };
}
