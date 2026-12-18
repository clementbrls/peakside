// Compass chip (top bar, after the weather): a rose that turns with the camera so the player always knows where north
// is, hence the exposure of a slope (north faces keep their snow, south faces lose it: src/sim/snow.js aspectShift).
// Click = north up (same as the N key). World axes: x east, z south (north = -z, src/config/resortRoads.js).
import { el } from './dom.js';
import { t, onLangChange } from '../core/i18n.js';

const ROSE = `<svg viewBox="-20 -20 40 40" aria-hidden="true">
  <circle r="18.5" class="cp-ring"/>
  <g class="cp-ticks"><path d="M0-17v3M17 0h-3M0 17v-3M-17 0h3"/></g>
  <path d="M0-13L4 0H-4z" class="cp-n"/><path d="M0 13L4 0H-4z" class="cp-s"/>
  <circle r="1.8" class="cp-hub"/>
</svg>`;

/** 8-point direction key (n, ne, e, se, s, sw, w, nw) of a bearing in degrees, clockwise from north */
export function dirKey(deg) {
  return ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/**
 * Exposure of a piste: the direction its slopes face (downhill), averaged along the polyline (flat x,y,z triplets),
 * weighted by segment length and steepness. null when the ground is too flat to have a side.
 * @returns {{deg:number, key:string, side:'north'|'south'|'side'}|null}
 */
export function pisteExposure(terrain, P, r = 25) {
  if (!terrain || !P || P.length < 6) return null;
  let sx = 0, sz = 0, len = 0;
  for (let i = 3; i < P.length; i += 3) {
    const x = (P[i] + P[i - 3]) * 0.5, z = (P[i + 2] + P[i - 1]) * 0.5;
    const seg = Math.hypot(P[i] - P[i - 3], P[i + 2] - P[i - 1]);
    const gx = (terrain.heightAt(x + r, z) - terrain.heightAt(x - r, z)) / (2 * r);
    const gz = (terrain.heightAt(x, z + r) - terrain.heightAt(x, z - r)) / (2 * r);
    sx -= gx * seg; sz -= gz * seg; len += seg; // downhill = -gradient, steeper faces weigh more
  }
  if (!(len > 0) || Math.hypot(sx, sz) / len < 0.06) return null; // under ~3.5 deg on average: no side
  const deg = ((Math.atan2(sx, -sz) * 180) / Math.PI + 360) % 360; // bearing: north = -z, east = +x
  const key = dirKey(deg);
  const side = deg > 292.5 || deg < 67.5 ? 'north' : deg > 112.5 && deg < 247.5 ? 'south' : 'side';
  return { deg, key, side };
}

export class Compass {
  constructor(game, parent) {
    this.game = game;
    this.rose = el('span', { class: 'cp-rose', html: ROSE });
    this.root = el('button', { class: 'chip chip-compass', type: 'button', onclick: () => game.cameraCtl?.northUp?.() }, [this.rose]);
    this._label();
    this._off = onLangChange(() => this._label());
    this._yaw = NaN;
    parent.append(this.root);
  }

  _label() {
    this.root.title = t('ui.hud.compass');
    this.root.setAttribute('aria-label', t('ui.hud.compass'));
  }

  update() {
    const yaw = this.game.cameraCtl?.yaw;
    if (!Number.isFinite(yaw) || Math.abs(yaw - this._yaw) < 0.002) return;
    this._yaw = yaw;
    // north shows on screen at `yaw` clockwise from up (camera.js: screen up on the ground = (-sin yaw, -cos yaw))
    this.rose.style.transform = `rotate(${((yaw * 180) / Math.PI).toFixed(2)}deg)`;
  }

  dispose() { this._off?.(); this.root.remove(); }
}
