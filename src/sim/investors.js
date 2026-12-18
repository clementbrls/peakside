// Peakside — investor offers (GDD §5). When the resort is attractive and guests would still fill new beds, an
// investor OFFERS a lodging (chalet, hotel, palace): a card the player may answer within a few weeks (never blocking).
// Accepting = the player places the building near a village (lodging tool) and picks the contract:
//  - turnkey ('free'): costs nothing, the resort earns the tourist tax of its guests (economy.night);
//  - partnership ('partner'): the resort pays INVESTORS.PARTNER_COST[type] and earns PARTNER_PER_GUEST per guest
//    of that building each week, on top of the tax.
// The guests ski like any visitor; hotel / palace guests start in a better mood, ski-in lodging (next to a lift bottom
// or a piste) adds SKI_IN_MOOD. Investor buildings cannot be demolished. Declining or letting an offer lapse costs
// nothing: the next one comes after a short cooldown.
// State: state.investors = {lastDay, offer: {type, guests, expires, n}|null, cooldownUntil}; buildings
// {owner: 'investor', deal: 'free'|'partner'} (old saves: no deal = turnkey).
// Evaluated by EconomySystem.night() (host) after the reputation update. Defensive: never breaks the night.
import { INVESTORS, BUILDINGS, LODGING, TIME, BUILDING_ACCESS_RADIUS } from '../config/balance.js';
import * as balance from '../config/balance.js';
import { computeDemand } from './demand.js';
import { t, hasKey } from '../core/i18n.js';

const ORDER = ['chalet', 'hotel', 'palace'];
const NAME_COUNT = 4;                       // investor.name.<type>.0..3 in the locales
const ACCESS = BUILDING_ACCESS_RADIUS - 3;  // a lodging must be near a graph node to be connected
export const DEALS = ['free', 'partner'];

function absDay(time) { return ((time.season || 1) - 1) * TIME.SEASON_WEEKS + (time.day || 1); }

export class Investors {
  /** @param {object} game shared runtime context */
  constructor(game) {
    this.game = game;
    this._skiIn = new Map();   // building id -> bool, cleared when lifts / pistes / buildings change
    this._skiInKey = '';
  }

  get _st() {
    const s = this.game.state;
    const inv = s.investors || (s.investors = { lastDay: -999 });
    if (inv.offer === undefined) inv.offer = null;
    if (inv.cooldownUntil == null) inv.cooldownUntil = -999;
    return inv;
  }

  /** the pending offer {type, guests, expires, n} or null */
  get offer() { return this._st.offer || null; }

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

  /** Types investors could offer right now by stars / reputation / caps (demand not checked). */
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
   * Guests a new building of this type would add on a normal week (no holiday, no event), with today's
   * attractiveness: the lodging guests are capped to LODGING.MAX_SHARE of the market, so once the beds are
   * many, new ones stay empty.
   * @returns {{guests:number, full:number}} guests added, and what its beds could hold at that occupancy
   */
  expectedGuests(type) {
    const g = this.game, def = BUILDINGS[type], LG = LODGING;
    if (!def || !def.beds) return { guests: 0, full: 0 };
    let d = null;
    try {
      const inp = g.economy && g.economy._demandInput ? g.economy._demandInput() : null;
      if (inp) d = computeDemand({ ...inp, calendar: 1, eventFactor: 1, lodgingBeds: 0 }, balance, g.map, null);
    } catch (e) { d = null; }
    if (!d) return { guests: 0, full: 0 };
    const occ = Math.min(0.98, LG.OCCUPANCY_BASE + LG.OCCUPANCY_ATTRACT * (d.attract || 0));
    const cap = LG.MAX_SHARE * Math.max(0, d.marketVisitors || 0);
    const beds = g.economy._lodgingBeds ? g.economy._lodgingBeds() : this._lodgingCounts().beds;
    const now = Math.min(beds * occ, cap), after = Math.min((beds + def.beds) * occ, cap);
    return { guests: Math.max(0, Math.round(after - now)), full: Math.round(def.beds * occ) };
  }

  /** eligible types whose beds would fill enough (INVESTORS.MIN_FILL) */
  offerableTypes() {
    return this.eligibleTypes().filter((ty) => {
      const e = this.expectedGuests(ty);
      return e.full > 0 && e.guests >= INVESTORS.MIN_FILL * e.full;
    });
  }

  /**
   * Panel info: beds owned by investors and what comes next.
   * @returns {{beds:number, buildings:number, next:{kind:'offer'|'req'|'cap'|'full'|'watching', type?:string, stars?:number, rep?:number}}}
   */
  status() {
    const s = this.game.state, c = this._lodgingCounts();
    if (this.offer) return { beds: c.beds, buildings: c.total, next: { kind: 'offer', type: this.offer.type } };
    let next = { kind: 'watching' };
    let capped = false;
    for (const type of ORDER) {
      const r = INVESTORS.TYPES[type];
      if ((s.stars | 0) < r.stars || (s.reputation || 0) < r.rep) { next = { kind: 'req', type, stars: r.stars, rep: r.rep }; break; }
      if ((c[type] || 0) >= this._cap(type, s.stars)) capped = true;
    }
    if (next.kind === 'watching') {
      const el = this.eligibleTypes();
      if (!el.length && capped) next = { kind: 'cap' };
      else if (el.length && !this.offerableTypes().length) next = { kind: 'full' };
    }
    return { beds: c.beds, buildings: c.total, next };
  }

  // ------------------------------------------------------------------ nightly evaluation
  /**
   * Lapses an old offer, maybe makes a new one. Call once per night (host).
   * @returns {{offer:true, type:string, guests:number}[]} offers made tonight (0 or 1), for the night report
   */
  evaluate() {
    const g = this.game, s = g.state;
    const out = [];
    try {
      if (!s) return out;
      const today = absDay(s.time);
      const inv = this._st;
      if (inv.offer) {
        if (today >= inv.offer.expires) {
          inv.offer = null;
          inv.cooldownUntil = today + INVESTORS.COOLDOWN_DAYS;
          g.events.emit('toast', { text: t('investor.offer.lapsed'), kind: 'info', tier: 'news', important: true });
          g.events.emit('investor:offer', { offer: null });
        }
        return out;
      }
      if (today <= INVESTORS.GRACE_DAYS) return out;
      if (today - inv.lastDay < INVESTORS.MIN_GAP_DAYS || today < inv.cooldownUntil) return out;
      const types = this.offerableTypes();
      if (!types.length) return out;
      const rng = this._rng();
      if (rng() >= INVESTORS.CHANCE) return out;
      const type = this._pick(types, rng);
      const o = this.makeOffer(type);
      if (o) out.push({ offer: true, type, guests: o.guests });
    } catch (e) { /* investors are a bonus: never break the night */ }
    return out;
  }

  _pick(types, rng) {
    let tot = 0;
    for (const ty of types) tot += INVESTORS.TYPES[ty].weight;
    let r = rng() * tot;
    for (const ty of types) { r -= INVESTORS.TYPES[ty].weight; if (r <= 0) return ty; }
    return types[types.length - 1];
  }

  /** opens an offer (also the dev tools) */
  makeOffer(type) {
    const g = this.game, s = g.state, inv = this._st;
    if (!BUILDINGS[type] || !INVESTORS.TYPES[type]) return null;
    const e = this.expectedGuests(type);
    inv.offer = { type, guests: e.guests, expires: absDay(s.time) + INVESTORS.OFFER_DAYS, n: (inv.offers = (inv.offers || 0) + 1) };
    g.events.emit('toast', { text: t('investor.offer.toast', { type: t(`building.name.${type}`).toLowerCase() }), kind: 'good', tier: 'log' });
    g.events.emit('sfx', { name: 'mission' });
    g.events.emit('investor:offer', { offer: inv.offer });
    return inv.offer;
  }

  _rng() {
    const r = this.game.rng;
    return typeof r === 'function' ? r : Math.random;
  }

  // ------------------------------------------------------------------ player answers (host calls in multiplayer)
  /** the partnership share for a type (EUR) */
  partnerCost(type) { return INVESTORS.PARTNER_COST[type] || 0; }

  /**
   * Placement check of the offered lodging (lodging tool + accept): the usual building rules, in reach of a village.
   * @returns {{valid:boolean, reason:string|null, cost:number, h:number, affordable:boolean, skiIn:boolean, village:boolean}}
   */
  placeCheck(type, x, z, rot, deal = 'free') {
    const g = this.game;
    const pv = g.buildings.preview(type, x, z, rot, { investor: true });
    const cost = deal === 'partner' ? this.partnerCost(type) : 0;
    const res = { ...pv, cost, affordable: cost === 0 || g.state.sandbox || g.state.money >= cost, skiIn: false, village: false };
    res.village = this._nearVillage(x, z);
    if (res.valid && !res.village) { res.valid = false; res.reason = 'village'; }
    res.skiIn = this.skiInAt(type, x, z);
    return res;
  }

  _nearVillage(x, z) {
    const g = this.game;
    for (const h of g.state.buildings) {
      if (h.type !== 'home') continue;
      const door = g.buildings.doorPosition ? g.buildings.doorPosition(h.id, {}) : null;
      const p = door || h;
      if (Math.hypot(p.x - x, p.z - z) <= INVESTORS.PLACE_RADIUS) return true;
    }
    return false;
  }

  /**
   * Accepts the pending offer: places the building at (x, z, rot) with the chosen contract.
   * @param {'free'|'partner'} deal
   * @returns {number|null} building id
   */
  accept(deal, x, z, rot = 0) {
    const g = this.game, s = g.state, inv = this._st, o = inv.offer;
    if (!o || !DEALS.includes(deal)) return null;
    const type = o.type;
    const chk = this.placeCheck(type, x, z, rot, deal);
    if (!chk.valid) {
      g.events.emit('toast', { text: t(`building.invalid.${chk.reason}`, { alt: '' }), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return null;
    }
    if (deal === 'partner' && !g.economy.spend(chk.cost, 'build')) {
      g.events.emit('toast', { text: t('investor.offer.noMoney'), kind: 'bad' });
      return null;
    }
    const counts = this._lodgingCounts();
    const id = g.buildings.create(type, x, z, rot, { investor: true });
    if (id == null) { if (deal === 'partner') g.economy.earn(chk.cost, 'refund'); return null; }
    const b = s.buildings.find((q) => q.id === id);
    if (b) b.deal = deal;
    inv.offer = null;
    inv.lastDay = absDay(s.time);
    this._skiInKey = '';
    this._announce(id, type, counts, o.guests, deal);
    g.events.emit('investor:offer', { offer: null });
    return id;
  }

  /** declines the pending offer (no penalty; the next one comes after the cooldown) */
  decline() {
    const g = this.game, inv = this._st;
    if (!inv.offer) return false;
    inv.offer = null;
    inv.cooldownUntil = absDay(g.state.time) + INVESTORS.COOLDOWN_DAYS;
    g.events.emit('investor:offer', { offer: null });
    return true;
  }

  _announce(id, type, counts, guests, deal) {
    const g = this.game, def = BUILDINGS[type];
    const idx = (counts[type] || 0) % NAME_COUNT;
    const key = `investor.name.${type}.${idx}`;
    const name = hasKey(key) ? t(key) : t(`building.name.${type}`);
    if (g.buildings.update) g.buildings.update(id, { name });
    const ev = g.events;
    ev.emit('toast', { text: t('investor.built', { name, beds: def.beds, guests: Math.max(0, guests | 0) }), kind: 'good' });
    ev.emit('sfx', { name: 'fanfare' });
    const b = g.state.buildings.find((q) => q.id === id);
    if (b) g.lifts?.celebrations?.inaugurate?.(b.x, b.z, Math.sin(b.rot || 0), Math.cos(b.rot || 0));
    ev.emit('investor:built', { id, type, name, beds: def.beds, guests, deal });
    return { id, type, name, beds: def.beds, guests };
  }

  // ------------------------------------------------------------------ ski-in ski-out
  /** true when a building of this type at (x, z) is within SKI_IN_RADIUS of a lift bottom or a piste */
  skiInAt(type, x, z) {
    const g = this.game, s = g.state, def = BUILDINGS[type];
    const r = INVESTORS.SKI_IN_RADIUS + (def ? Math.max(def.w, def.d) / 2 : 0);
    for (const l of s.lifts || []) if (l.a && Math.hypot(l.a.x - x, l.a.z - z) <= r) return true;
    for (const p of s.pistes || []) {
      const pts = p.points || [], rr = r + (p.width || 0) / 2;
      for (let i = 1; i < pts.length; i++) if (segDist(x, z, pts[i - 1], pts[i]) <= rr) return true;
    }
    return false;
  }

  /** ski-in state of a placed lodging (cached until lifts / pistes / buildings change) */
  isSkiIn(b) {
    if (!b || !BUILDINGS[b.type] || !BUILDINGS[b.type].beds) return false;
    const s = this.game.state;
    const key = `${(s.lifts || []).length}:${(s.pistes || []).length}:${s.nextId || 0}`;
    if (key !== this._skiInKey) { this._skiInKey = key; this._skiIn.clear(); }
    let v = this._skiIn.get(b.id);
    if (v === undefined) { v = this.skiInAt(b.type, b.x, b.z); this._skiIn.set(b.id, v); }
    return v;
  }

  /** mood bonus of the guests waking up in this building */
  guestMood(b) {
    const def = b && BUILDINGS[b.type];
    if (!def) return 0;
    return (def.guestMood || 0) + (this.isSkiIn(b) ? INVESTORS.SKI_IN_MOOD : 0);
  }

  /**
   * Partnership income of the night: the guests are spread over the open lodging by beds.
   * @param {number} guests lodging guests of the day
   * @returns {number} EUR before WEEK_MONEY
   */
  partnerIncome(guests) {
    const s = this.game.state, list = this.game.buildings?.lodgingBuildings?.() || [];
    let beds = 0, partner = 0;
    for (const l of list) {
      beds += l.beds;
      const b = s.buildings.find((q) => q.id === l.id);
      if (b && b.deal === 'partner') partner += l.beds;
    }
    if (!beds || !partner || !(guests > 0)) return 0;
    return guests * (partner / beds) * INVESTORS.PARTNER_PER_GUEST;
  }

  // ------------------------------------------------------------------ placement suggestion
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
   * A good connected spot around the busiest village (the lodging tool starts its ghost there; dev tools, autoplay).
   * @returns {{x:number, z:number, rot:number}|null}
   */
  _findSpot(type, rng = this._rng()) {
    const g = this.game, s = g.state;
    const homes = s.buildings.filter((b) => b.type === 'home');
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
    for (let r = rMin; r <= Math.min(INVESTORS.RING_MAX, INVESTORS.PLACE_RADIUS - 10); r += INVESTORS.RING_STEP) {
      for (let i = 0; i < INVESTORS.ANGLES; i++) {
        const a = phase + (i / INVESTORS.ANGLES) * Math.PI * 2;
        const x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r;
        let near = Infinity;
        for (const n of nodes) { const dd = Math.hypot(n.x - x, n.z - z); if (dd < near) near = dd; }
        if (near > ACCESS) continue;
        const rot = Math.atan2(home.x - x, home.z - z); // door (local +z) faces the village centre
        const pv = this.placeCheck(type, x, z, rot);
        if (!pv || !pv.valid) continue;
        let score = r + rng() * 10 - (pv.skiIn ? 30 : 0);
        for (const l of lodges) if (Math.hypot(l.x - x, l.z - z) < def.w + 40) { score -= 12; break; }
        if (!best || score < best.score) best = { x, z, rot, score };
        found++;
      }
      if (found >= 4 && best && best.score < r - 6) break; // good enough: closer rings already won
    }
    return best;
  }
}

function segDist(x, z, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, L = dx * dx + dz * dz;
  let u = L > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / L : 0;
  u = Math.max(0, Math.min(1, u));
  return Math.hypot(a.x + dx * u - x, a.z + dz * u - z);
}
