// Peakside — external investors (GDD §5). They build lodging (chalets, hotels, palaces) on their own
// when the resort is attractive. The player pays nothing and cannot demolish those buildings; the resort
// earns a tourist tax per guest-night (economy.night) and the guests ski like any other visitor.
// Evaluated by EconomySystem.night() after the reputation update. Defensive: every cross-system call is guarded.
import { INVESTORS, BUILDINGS, LODGING, TIME, BUILDING_ACCESS_RADIUS } from '../config/balance.js';
import { t, hasKey } from '../core/i18n.js';

const ORDER = ['chalet', 'hotel', 'palace'];
const NAME_COUNT = 4;                       // investor.name.<type>.0..3 in the locales
const ACCESS = BUILDING_ACCESS_RADIUS - 3;  // a lodging must be near a graph node to be connected

function absDay(time) { return ((time.season || 1) - 1) * TIME.SEASON_WEEKS + (time.day || 1); }

export class Investors {
  /** @param {object} game shared runtime context */
  constructor(game) {
    this.game = game;
  }

  // ------------------------------------------------------------------ rules
  _lodgingCounts() {
    const out = { chalet: 0, hotel: 0, palace: 0, beds: 0, total: 0 };
    const list = (this.game.state && this.game.state.buildings) || [];
    for (const b of list) {
      const def = BUILDINGS[b.type];
      if (!def || !def.beds) continue;
      out[b.type] = (out[b.type] || 0) + 1;
      out.beds += def.beds;
      out.total++;
    }
    return out;
  }

  _cap(type, stars) {
    const caps = INVESTORS.TYPES[type].caps;
    return caps[Math.max(0, Math.min(caps.length - 1, stars | 0))] || 0;
  }

  /** Types investors could build right now (requirements met, cap not reached). */
  eligibleTypes() {
    const s = this.game.state, c = this._lodgingCounts();
    const out = [];
    for (const type of ORDER) {
      const r = INVESTORS.TYPES[type];
      if ((s.stars | 0) < r.stars || (s.reputation || 0) < r.rep) continue;
      if ((c[type] || 0) >= this._cap(type, s.stars)) continue;
      out.push(type);
    }
    return out;
  }

  /**
   * Panel info: beds owned by investors and what the next investment needs.
   * @returns {{beds:number, buildings:number, next:{kind:'req'|'cap'|'watching', type?:string, stars?:number, rep?:number}}}
   */
  status() {
    const s = this.game.state, c = this._lodgingCounts();
    let next = { kind: 'watching' };
    let capped = false;
    for (const type of ORDER) {
      const r = INVESTORS.TYPES[type];
      if ((s.stars | 0) < r.stars || (s.reputation || 0) < r.rep) { next = { kind: 'req', type, stars: r.stars, rep: r.rep }; break; }
      if ((c[type] || 0) >= this._cap(type, s.stars)) capped = true;
    }
    if (next.kind === 'watching' && capped && this.eligibleTypes().length === 0) next = { kind: 'cap' };
    return { beds: c.beds, buildings: c.total, next };
  }

  // ------------------------------------------------------------------ nightly evaluation
  /**
   * Maybe builds one lodging. Call once per night.
   * @returns {{id:number, type:string, name:string, beds:number, guests:number}[]} new investments (0 or 1)
   */
  evaluate() {
    const g = this.game, s = g.state;
    const out = [];
    try {
      if (!s || !g.buildings || typeof g.buildings.create !== 'function') return out;
      const today = absDay(s.time);
      if (today <= INVESTORS.GRACE_DAYS) return out;
      const inv = s.investors || (s.investors = { lastDay: -999 });
      if (today - inv.lastDay < INVESTORS.MIN_GAP_DAYS) return out;
      const types = this.eligibleTypes();
      if (!types.length) return out;

      const c = this._lodgingCounts();
      const d = g.economy && g.economy._demand;
      const occ = d && typeof d.occupancy === 'number' ? d.occupancy : 0;
      const demandHigh = c.total === 0 || occ >= INVESTORS.OCC_HIGH;
      const rng = this._rng();
      if (rng() >= (demandHigh ? INVESTORS.CHANCE : INVESTORS.CHANCE_LOW)) return out;

      // weighted pick among eligible types, then fall back to the others when no spot is found
      const bag = types.slice();
      while (bag.length) {
        let tot = 0;
        for (const ty of bag) tot += INVESTORS.TYPES[ty].weight;
        let r = rng() * tot, k = 0;
        for (; k < bag.length - 1; k++) { r -= INVESTORS.TYPES[bag[k]].weight; if (r <= 0) break; }
        const type = bag.splice(k, 1)[0];
        const spot = this._findSpot(type, rng);
        if (!spot) continue;
        const id = g.buildings.create(type, spot.x, spot.z, spot.rot, { investor: true });
        if (id == null) continue;
        inv.lastDay = today;
        out.push(this._announce(id, type, c, d));
        break;
      }
    } catch (e) { /* investors are a bonus: never break the night */ }
    return out;
  }

  _rng() {
    const r = this.game.rng;
    return typeof r === 'function' ? r : Math.random;
  }

  _announce(id, type, counts, d) {
    const g = this.game, def = BUILDINGS[type];
    const idx = (counts[type] || 0) % NAME_COUNT;
    const key = `investor.name.${type}.${idx}`;
    const name = hasKey(key) ? t(key) : t(`building.name.${type}`);
    if (g.buildings.update) g.buildings.update(id, { name });
    const occ = d && d.occupancy > 0 ? d.occupancy : LODGING.OCCUPANCY_BASE + LODGING.OCCUPANCY_ATTRACT * (d && d.attract > 0 ? d.attract : 0.4);
    const guests = Math.max(1, Math.round(def.beds * Math.min(0.98, occ)));
    const ev = g.events;
    ev.emit('toast', { text: t('investor.built', { name, beds: def.beds, guests }), kind: 'good' });
    ev.emit('sfx', { name: 'mission' });
    ev.emit('investor:built', { id, type, name, beds: def.beds, guests });
    return { id, type, name, beds: def.beds, guests };
  }

  // ------------------------------------------------------------------ placement
  /** Nodes a lodging can connect to: home door, lift ends, piste ends. */
  _accessNodes() {
    const g = this.game, s = g.state;
    const nodes = [];
    for (const home of s.buildings.filter((b) => b.type === 'home')) {
      const door = g.buildings.doorPosition ? g.buildings.doorPosition(home.id, {}) : null;
      nodes.push(door ? { x: door.x, z: door.z } : { x: home.x, z: home.z });
    }
    const gn = g.graph && g.graph.nodes;
    if (Array.isArray(gn)) for (const n of gn) if (n && !n.dead && n.kind !== 'building') nodes.push({ x: n.x, z: n.z });
    for (const l of s.lifts || []) { if (l.a) nodes.push({ x: l.a.x, z: l.a.z }); if (l.b) nodes.push({ x: l.b.x, z: l.b.z }); }
    for (const p of s.pistes || []) {
      const pts = p.points;
      if (pts && pts.length) { nodes.push({ x: pts[0].x, z: pts[0].z }); const e = pts[pts.length - 1]; nodes.push({ x: e.x, z: e.z }); }
    }
    return nodes;
  }

  /**
   * Ring search around the village. Prefers spots close to the home and to existing lodging.
   * @returns {{x:number, z:number, rot:number}|null}
   */
  _findSpot(type, rng) {
    const g = this.game, s = g.state;
    const homes = s.buildings.filter((b) => b.type === 'home');
    // prefer the busiest connected village (most served piste length), then the others
    const w = new Map();
    const hw = g.graph && g.graph.homeWeights ? g.graph.homeWeights() : [];
    for (const h of hw) { const n = g.graph.nodes[h.node]; if (n) w.set(n.ref, h.w); }
    homes.sort((a, b) => (w.get(b.id) || 0) - (w.get(a.id) || 0));
    for (const home of homes) {
      const spot = this._findSpotAround(type, rng, home);
      if (spot) return spot;
    }
    return null;
  }

  _findSpotAround(type, rng, home) {
    const g = this.game, s = g.state;
    if (!home || typeof g.buildings.preview !== 'function') return null;
    const def = BUILDINGS[type];
    const nodes = this._accessNodes();
    const lodges = s.buildings.filter((b) => BUILDINGS[b.type] && BUILDINGS[b.type].beds);
    const rMin = INVESTORS.RING_MIN;
    const phase = rng() * Math.PI * 2;
    let best = null, found = 0;
    for (let r = rMin; r <= INVESTORS.RING_MAX; r += INVESTORS.RING_STEP) {
      for (let i = 0; i < INVESTORS.ANGLES; i++) {
        const a = phase + (i / INVESTORS.ANGLES) * Math.PI * 2;
        const x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r;
        let near = Infinity;
        for (const n of nodes) { const dd = Math.hypot(n.x - x, n.z - z); if (dd < near) near = dd; }
        if (near > ACCESS) continue;
        const rot = Math.atan2(home.x - x, home.z - z); // door (local +z) faces the village centre
        const pv = g.buildings.preview(type, x, z, rot, { investor: true });
        if (!pv || !pv.valid) continue;
        let score = r + rng() * 10;
        for (const l of lodges) if (Math.hypot(l.x - x, l.z - z) < def.w + 40) { score -= 12; break; }
        if (!best || score < best.score) best = { x, z, rot, score };
        found++;
      }
      if (found >= 4 && best && best.score < r - 6) break; // good enough: closer rings already won
    }
    return best;
  }
}
