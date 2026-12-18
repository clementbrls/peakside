// Graphics quality applied to a running game (settings panel, dev panel): no reload.
// Live: pixel ratio, shadows (on/off + map size), tree density, snowfall particles, chimney smoke.
// Next game only: antialiasing (fixed when the WebGL context is made), the skier pool size (maxAgents) and the
// coarser terrain mesh of the low preset (terrainStride).
import { QUALITY_PRESETS } from '../config/balance.js';

/**
 * @param {object} game running game
 * @param {'low'|'medium'|'high'} id preset id
 */
export function applyQuality(game, id) {
  const q = QUALITY_PRESETS[id];
  if (!game || !q) return;
  const prev = game.quality || {};
  // keep the values that cannot change live (they stay those of the game start)
  game.quality = { ...prev, ...q, id, antialias: prev.antialias, maxAgents: prev.maxAgents, terrainStride: prev.terrainStride };
  const r = game.renderer;
  if (r) {
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    r.setSize(window.innerWidth, window.innerHeight);
    const sh = q.shadows > 0;
    if (r.shadowMap.enabled !== sh) {
      r.shadowMap.enabled = sh;
      // materials recompile with / without the shadow code
      game.scene.traverse((o) => { const m = o.material; if (m) (Array.isArray(m) ? m : [m]).forEach((mm) => { mm.needsUpdate = true; }); });
    }
  }
  game.scenery?.applyQuality?.(game.quality);
  if (prev.treeDensity !== q.treeDensity || (prev.shadows > 0) !== (q.shadows > 0)) game.trees?.applyQuality?.();
  game.buildings?.applyQuality?.(game.quality);
}
