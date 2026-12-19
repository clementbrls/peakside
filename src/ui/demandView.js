// Demand made visible (display only: src/sim/demand.js stays the model, nothing here changes the simulation).
// - demand by skier level: four SimCity-like gauges (green / blue / red / black = beginners .. experts), height = what
//   that level still lacks (1 - its piste offer, demand.levelOffers);
// - "why N visitors?": the week's attendance split into its factors (offer, reputation, services, price, snow,
//   weather, calendar, renown, event), each as a share of the best it can be, and one sentence on the weakest lever;
// - the two hidden thresholds: renown past DEMAND.SIZE_REF_M of connected pistes, lift upkeep economies of scale past
//   LIFT_FLEET.FREE_UPTO lifts.
import { localDec } from '../core/numfmt.js';
import { el, fmtMoney } from './dom.js';
import * as balance from '../config/balance.js';
import { computeDemand, levelOffers, sizeFactor } from '../sim/demand.js';
import { t } from '../core/i18n.js';

const { DEMAND, LEVEL_MIX, CALENDAR, LIFT_FLEET, liftFleetFactor } = balance;
export const LEVEL_COLORS = ['#5cb85c', '#4a86e8', '#e05a5a', '#2b2b33'];
export const LEVEL_IDS = ['beginner', 'intermediate', 'advanced', 'expert'];

/** connected piste meters [green, blue, red, black] of the live network */
export function connectedLen(game) {
  const c = game.graph?.connectedPisteLength?.();
  return c && c.length >= 4 ? c : [0, 0, 0, 0];
}

/** what each level still lacks (0 = well served .. 1 = nothing for them): 1 - demand.levelOffers */
export function levelNeeds(game) {
  return levelOffers(connectedLen(game), game.map, balance).map((o) => Math.max(0, Math.min(1, 1 - o)));
}

/** "Débutants : il manque des pistes (offre 35 %)" lines of the four gauges (tooltips) */
export function levelNeedText(i, need) {
  const k = need > 0.6 ? 'high' : need > 0.3 ? 'mid' : 'low';
  return t(`insight.level.${k}`, { level: t(`insight.levels.${LEVEL_IDS[i]}`), pct: Math.round((1 - need) * 100) });
}

/**
 * Compact demand gauge: four vertical bars in the level colours (HUD chip and the Visitors tab).
 * @param {{big?:boolean}} [o] big: labelled version for the panel
 * @returns {{root:HTMLElement, set:(needs:number[])=>void}}
 */
export function levelGauge(o = {}) {
  const bars = LEVEL_COLORS.map((c, i) => {
    const fill = el('b', { style: { background: c } });
    const track = el('span', { class: 'lg-track' }, fill);
    const val = o.big ? el('small', { class: 'lg-val' }) : null;
    const col = o.big
      ? el('span', { class: 'lg-col' }, [track, el('span', { class: 'lg-lab', text: t(`insight.levelsShort.${LEVEL_IDS[i]}`) }), val])
      : track;
    return { col, fill, val, last: -1 };
  });
  const root = el('span', { class: `lvl-gauge${o.big ? ' big' : ''}`, 'aria-hidden': o.big ? undefined : 'true' }, bars.map((b) => b.col));
  return {
    root,
    set(needs) {
      needs.forEach((n, i) => {
        const b = bars[i], h = Math.round(Math.max(0, Math.min(1, n)) * 100);
        if (h === b.last) return;
        b.last = h;
        b.fill.style.height = `${Math.max(6, h)}%`;
        b.fill.style.opacity = h < 15 ? '0.45' : '1';
        if (b.val) b.val.textContent = t(h > 60 ? 'insight.need.high' : h > 30 ? 'insight.need.mid' : 'insight.need.low');
        b.col.title = levelNeedText(i, n);
      });
    },
  };
}

const sumArr = (a) => a.reduce((s, v) => s + (v || 0), 0);

/**
 * Live breakdown of the week's attendance with the resort as it is now (same inputs as economy.computeDayDemand,
 * and the morning's noise draw when there is one, so it matches the week's number until the player changes something).
 * @returns {null|{visitors:number, live:number, market:number, factors:Array, weakest:object|null, levels:number[], total:number}}
 */
export function demandBreakdown(game) {
  const eco = game.economy;
  if (!eco || typeof eco._demandInput !== 'function') return null;
  const inp = eco._demandInput();
  const morning = game.simulation?.demand || null;
  const N = DEMAND.NOISE;
  const u = morning && morning.noise > 0 ? Math.max(0, Math.min(1, (morning.noise - N[0]) / (N[1] - N[0]))) : 0.5;
  const d = computeDemand(inp, balance, game.map, () => u);
  const levels = levelOffers(inp.connected, game.map, balance);
  const total = sumArr(inp.connected);
  const R = inp.reputation == null ? 40 : inp.reputation;

  const W = DEMAND.WEATHER;
  const wMax = Math.max(W.sunny, W.cloudy, W.snow, W.storm) * W.powderDayBonus;
  const calMax = Math.max(...CALENDAR.weekFactor);
  const snowMax = DEMAND.SNOW_FACTOR[DEMAND.SNOW_FACTOR.length - 1][1];
  const repF = DEMAND.REP_BASE + DEMAND.REP_WEIGHT * R / 100;
  const servF = DEMAND.SERVICES_BASE + DEMAND.SERVICES_WEIGHT * d.services;
  const offerF = Math.pow(d.offer, DEMAND.OFFER_EXP);
  const factors = [
    { id: 'offer', v: offerF, ratio: offerF, lever: true },
    { id: 'reputation', v: repF, ratio: repF, lever: true },
    { id: 'services', v: servF, ratio: servF, lever: true },
    { id: 'price', v: d.priceFactor, ratio: d.priceFactor / DEMAND.PRICE_FACTOR_MAX, lever: true },
    { id: 'snow', v: d.snowFactor, ratio: d.snowFactor / snowMax, lever: true },
    { id: 'weather', v: d.weatherFactor, ratio: d.weatherFactor / wMax },
    { id: 'calendar', v: d.calendar, ratio: d.calendar / calMax },
  ];
  // renown: only where it matters (a big domain, or on the way to one); its bar is the way to the threshold, then the bonus
  const ref = DEMAND.SIZE_REF_M || 0;
  if (ref > 0 && (d.size > 1 || total >= ref * 0.3)) {
    const on = d.size > 1;
    factors.push({ id: 'renown', v: d.size, ratio: on ? Math.min(1, (d.size - 1) / ((DEMAND.SIZE_MAX || 2) - 1)) : total / ref, bonus: true, on });
  }
  // linked domain (maps with sectorBonus): sectors beyond the start village's, each with pistes and lifts of its own
  if (game.map.sectorBonus && total > 0) {
    const n = Math.max(1, inp.linkedSectors || 0), on = n > 1;
    factors.push({ id: 'sectors', v: d.sectorF || 1, ratio: Math.min(1, ((d.sectorF || 1) - 1) / (DEMAND.SECTOR_BONUS_MAX || 0.3)), bonus: true, on, n, pct: Math.round(((d.sectorF || 1) - 1) * 100) });
  }
  const ef = eco.eventMult ? eco.eventMult('demand') : 1;
  if (ef > 0 && Math.abs(ef - 1) > 0.005) factors.push({ id: 'event', v: ef, ratio: Math.min(1, ef), bonus: ef > 1 });
  // marketing campaigns running this week (src/sim/marketing.js; already inside eventFactor, shown apart)
  const mf = eco.marketing ? eco.marketing.factor() : 1;
  if (mf > 1.005) factors.push({ id: 'marketing', v: mf, ratio: Math.min(1, (mf - 1) / 0.4), bonus: true, on: true });

  // weakest lever = the lowest share of its best: raising it to the best would multiply the visitors by 1 / ratio
  let weakest = null;
  if (total > 0) for (const f of factors) if (f.lever && (!weakest || f.ratio < weakest.ratio)) weakest = f;
  if (weakest && weakest.ratio >= 0.9) weakest = null; // nothing really holds the resort back
  if (weakest) weakest.text = weakestText(game, weakest, { levels, inp, total });
  return {
    visitors: morning ? (morning.visitors || 0) : d.visitors, live: d.visitors, hasMorning: !!morning,
    market: game.map.market || 0, factors, weakest, levels, total,
  };
}

/** level that weighs most in what is missing (share of the visitors x what it lacks) */
function worstLevel(levels) {
  let best = 0, bi = 0;
  levels.forEach((o, i) => { const w = LEVEL_MIX[i] * (1 - o); if (w > best) { best = w; bi = i; } });
  return bi;
}

function weakestText(game, f, { levels, inp }) {
  switch (f.id) {
    case 'offer': {
      const i = worstLevel(levels);
      return t('insight.weak.offer', { level: t(`insight.levels.${LEVEL_IDS[i]}`), color: t(`insight.color.${i}`) });
    }
    case 'reputation': return t('insight.weak.reputation', { rep: Math.round(inp.reputation || 0) });
    case 'services': {
      const s = inp.services && typeof inp.services === 'object' ? inp.services : {};
      const miss = [];
      if (!(s.food > 0)) miss.push(t('insight.svc.food'));
      if (!(s.rental > 0)) miss.push(t('insight.svc.rental'));
      if (!(s.school > 0)) miss.push(t('insight.svc.school'));
      return miss.length ? t('insight.weak.services', { list: miss.join(', ') }) : t('insight.weak.servicesFar');
    }
    case 'price': {
      const adv = game.economy?.advisedTicketPrice?.();
      return t('insight.weak.price', { price: adv ? fmtMoney(adv) : '—' });
    }
    case 'snow': return t('insight.weak.snow');
    default: return '';
  }
}

/** x1,25 */
export function fmtMult(v) { return `×${localDec((Math.round(v * 100) / 100).toFixed(2))}`; }

// ------------------------------------------------------------------ thresholds
/** renown (big domain) progress: {total, ref, on, ratio, priceK, marketK} (connected piste meters, game units) */
export function renownState(game) {
  const total = sumArr(connectedLen(game));
  const ref = DEMAND.SIZE_REF_M || 0;
  return {
    total, ref, on: ref > 0 && total > ref, ratio: ref > 0 ? Math.min(1, total / ref) : 0,
    marketK: sizeFactor(total, game.map, balance), priceK: sizeFactor(total, game.map, balance, DEMAND.SIZE_PRICE_K),
  };
}

/** lift fleet economies of scale: {n, from, on, factor} (factor < 1 past the threshold) */
export function fleetState(game) {
  const n = (game.state.lifts || []).length;
  return { n, from: LIFT_FLEET.FREE_UPTO, on: n > LIFT_FLEET.FREE_UPTO, factor: liftFleetFactor(n) };
}
