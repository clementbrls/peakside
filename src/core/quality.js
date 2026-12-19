// Graphics quality applied to a running game (settings panel, dev panel): no reload.
// Live: pixel ratio, shadows (on/off + map size), tree density, snowfall particles, chimney smoke, skiers drawn
// (maxDrawn: display only, the simulated skiers are the same at every quality — SKIER.SIM_AGENTS).
// Next game only: antialiasing (fixed when the WebGL context is made) and the coarser terrain mesh of the low
// preset (terrainStride).
import { QUALITY_PRESETS } from '../config/balance.js';
import { pixelRatioCap } from './power.js';

/** renderer pixel ratio = device pixel ratio capped by the preset and the battery saver (src/core/power.js) */
export function applyPixelRatio(game) {
  const r = game?.renderer;
  if (!r) return;
  const pr = Math.min(window.devicePixelRatio || 1, pixelRatioCap((game.quality || {}).pixelRatio || 1));
  if (r.getPixelRatio() === pr) return;
  r.setPixelRatio(pr);
  r.setSize(window.innerWidth, window.innerHeight);
}

/**
 * @param {object} game running game
 * @param {'low'|'medium'|'high'} id preset id
 */
export function applyQuality(game, id) {
  const q = QUALITY_PRESETS[id];
  if (!game || !q) return;
  const prev = game.quality || {};
  // keep the values that cannot change live (they stay those of the game start)
  game.quality = { ...prev, ...q, id, antialias: prev.antialias, terrainStride: prev.terrainStride };
  const r = game.renderer;
  if (r) {
    applyPixelRatio(game);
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
