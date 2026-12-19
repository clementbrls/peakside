// Peakside playtest — balance targets (PASS / FAIL), from the GDD pacing (docs/GDD.md "Repères d'équilibrage" and
// "Rythme d'une journée de ski"). Each target looks at the game records of the run (tools/playtest/game-runner.mjs);
// a target whose games are not in the run is skipped (e.g. --strategies good only: the idle targets do not apply).
//
// evaluateTargets(records, {quick}) -> [{id, title, scope, pass, value, expect, detail}]
//
// Adding a target: push {id, title, quick, check(records, opts) -> [{scope, pass, value, expect, detail?}]} to TARGETS.
// `quick: true` puts it in the CI subset (`--quick`, .github/workflows/deploy.yml): only targets that hold on every
// seed (invariants), never pacing windows that a balance change is expected to move.

/** good player's stars at the end of each season [min, max], per map: the GDD reference (balance-sim scripted
 *  player: PB 2/2/3, VM 2/2.2/3, AB 2/2/2.6, TH 1/2/2, Vallée inconnue / Stations réelles 1/2/2) up to one star more */
export const GOOD_STARS = {
  petitbois: [[2, 3], [2, 3], [3, 4]],
  valmeleze: [[2, 3], [2, 3], [3, 4]],
  aiguille: [[2, 3], [2, 3], [3, 4]],
  troishameaux: [[1, 2], [2, 3], [2, 3]],
  procedural: [[1, 2], [2, 3], [2, 3]],
  stations: [[1, 2], [2, 3], [2, 3]],
};
/** lift rides per skier and per day (GDD: 4 to 6), from season 2 (a network exists), good player */
export const RIDES = [4, 6];

const by = (records, f) => records.filter(f);
const label = (r) => r.key;
const mapOf = (r) => r.map;
const last = (r) => r.seasons[r.seasons.length - 1];

export const TARGETS = [
  {
    id: 'no-exceptions', title: 'no exception, no game error', quick: true,
    check(records) {
      const bad = records.filter((r) => !r.ok || r.error || (r.exceptions || []).length);
      return [{ scope: `${records.length} games`, pass: !bad.length, value: `${bad.length} with errors`, expect: '0',
        detail: bad.slice(0, 5).map((r) => `${label(r)}: ${r.error || r.exceptions[0]?.msg?.split('\n')[0]}`).join(' | ') }];
    },
  },
  {
    id: 'good.stars', title: 'good player: stars per season (GDD reference .. +1)', quick: false,
    check(records) {
      const out = [];
      for (const r of by(records, (x) => x.strategy === 'good' && GOOD_STARS[mapOf(x)])) {
        r.seasons.forEach((s, i) => {
          const w = GOOD_STARS[mapOf(r)][i];
          if (!w) return;
          out.push({ scope: `${label(r)} S${s.season}`, pass: s.stars >= w[0] && s.stars <= w[1], value: `★${s.stars}`, expect: `★${w[0]}–${w[1]}` });
        });
      }
      return out;
    },
  },
  {
    id: 'good.solvent', title: 'good player never goes bankrupt (≤ 2 overdraft weeks, cash ≥ 0 at every season end)', quick: true,
    check(records) {
      return by(records, (x) => x.strategy === 'good').map((r) => {
        const od = r.seasons.reduce((a, s) => a + s.overdraftWeeks, 0);
        const neg = r.seasons.filter((s) => s.money < 0).length;
        return { scope: label(r), pass: od <= 2 && !neg, value: `${od} overdraft wk, ${neg} season(s) < 0`, expect: '≤ 2 wk, 0' };
      });
    },
  },
  {
    id: 'good.rides', title: 'lift rides per skier and per day 4–6 (good player, from season 2)', quick: false,
    check(records) {
      const out = [];
      for (const r of by(records, (x) => x.strategy === 'good')) {
        for (const s of r.seasons.filter((x) => x.season >= 2)) {
          out.push({ scope: `${label(r)} S${s.season}`, pass: s.rides >= RIDES[0] && s.rides <= RIDES[1], value: s.rides.toFixed(2), expect: `${RIDES[0]}–${RIDES[1]}` });
        }
      }
      return out;
    },
  },
  {
    id: 'idle.not-thriving', title: 'idle player does not thrive (≤ ★1, < 40 % of the good player\'s visitors)', quick: true,
    check(records) {
      const out = [];
      for (const r of by(records, (x) => x.strategy === 'idle')) {
        const good = records.find((x) => x.strategy === 'good' && x.map === r.map && x.seed === r.seed && x.mapSeed === r.mapSeed && x.site === r.site);
        const s = last(r);
        if (!s) continue;
        const gv = good && last(good) ? last(good).avgVisitors : null;
        const ratio = gv ? s.avgVisitors / gv : 0;
        out.push({ scope: label(r), pass: s.stars <= 1 && ratio < 0.4, value: `★${s.stars}, ${Math.round(ratio * 100)} % of good's visitors`, expect: '≤ ★1, < 40 %' });
      }
      return out;
    },
  },
  {
    id: 'greedy.not-dominant', title: 'greedy is not strictly better than good (stars, visitors and cash all ≥)', quick: true,
    check(records) {
      const out = [];
      for (const r of by(records, (x) => x.strategy === 'greedy')) {
        const good = records.find((x) => x.strategy === 'good' && x.map === r.map && x.seed === r.seed && x.mapSeed === r.mapSeed && x.site === r.site);
        if (!good) continue;
        const a = last(r), b = last(good);
        if (!a || !b) continue;
        const wealth = (s) => s.money - (s.debt || 0);
        const dom = a.stars >= b.stars && a.avgVisitors >= b.avgVisitors && wealth(a) >= wealth(b);
        out.push({ scope: label(r), pass: !dom, value: `★${a.stars} vs ★${b.stars}, ${a.avgVisitors} vs ${b.avgVisitors} vis/wk, ${Math.round(wealth(a) / 1000)}k vs ${Math.round(wealth(b) / 1000)}k`, expect: 'not all ≥' });
      }
      return out;
    },
  },
  {
    id: 'good.beats-average', title: 'good ends with at least the stars of average', quick: false,
    check(records) {
      const out = [];
      for (const r of by(records, (x) => x.strategy === 'average')) {
        const good = records.find((x) => x.strategy === 'good' && x.map === r.map && x.seed === r.seed && x.mapSeed === r.mapSeed && x.site === r.site);
        if (!good || !last(good) || !last(r)) continue;
        out.push({ scope: label(r), pass: last(good).stars >= last(r).stars, value: `★${last(good).stars} vs ★${last(r).stars}`, expect: 'good ≥ average' });
      }
      return out;
    },
  },
  {
    id: 'good.cafe-with-restaurant', title: 'good player: a café next to a restaurant earns >= 3 x its upkeep over the season', quick: false,
    check(records) {
      const out = [];
      for (const r of by(records, (x) => x.strategy === 'good')) {
        const rest = (r.assets || []).filter((a) => a.kind === 'building' && a.type === 'restaurant' && !a.investor);
        for (const c of (r.assets || []).filter((a) => a.kind === 'building' && a.type === 'cafe' && !a.investor)) {
          for (const [sn, se] of Object.entries(c.seasons)) {
            // full seasons only (>= 15 weeks open) and with a restaurant open too
            if (se.weeks < 15 || !rest.some((a) => (a.seasons[sn]?.weeks || 0) >= 15)) continue;
            const ratio = se.upkeep > 0 ? se.revenue / se.upkeep : Infinity;
            out.push({ scope: `${label(r)} S${sn} ${c.key}`, pass: ratio >= 3, value: `sales ${se.revenue} / upkeep ${se.upkeep} = ${isFinite(ratio) ? ratio.toFixed(1) : 'inf'} x`, expect: '>= 3 x' });
          }
        }
      }
      return out;
    },
  },
];

export function evaluateTargets(records, opts = {}) {
  const out = [];
  for (const t of TARGETS) {
    if (opts.quick && !t.quick) continue;
    try { for (const r of t.check(records, opts) || []) out.push({ id: t.id, title: t.title, ...r }); } catch (e) {
      out.push({ id: t.id, title: t.title, scope: 'all', pass: false, value: 'error', expect: '', detail: e.message });
    }
  }
  return out;
}
