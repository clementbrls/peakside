// Peakside playtest — balance targets (PASS / FAIL), from the GDD pacing (docs/GDD.md "Balance benchmarks" and
// "Rhythm of a ski day"). Each target looks at the game records of the run (tools/playtest/game-runner.mjs);
// a target whose games are not in the run is skipped (e.g. --strategies good only: the idle targets do not apply).
//
// evaluateTargets(records, {quick}) -> [{id, title, scope, pass, value, expect, detail}]
//
// Adding a target: push {id, title, quick, check(records, opts) -> [{scope, pass, value, expect, detail?}]} to TARGETS.
// `quick: true` puts it in the CI subset (`--quick`, .github/workflows/deploy.yml): only targets that hold on every
// seed (invariants), never pacing windows that a balance change is expected to move.

/** good player's stars at the end of each season [min, max], per map (balance package "balance2": stars 2-3 / 3-4 / 3-4,
 *  a bit lower on the procedural and real-station maps whose layout the player does not choose) */
export const GOOD_STARS = {
  petitbois: [[2, 3], [3, 4], [3, 4]],
  valmeleze: [[2, 3], [3, 4], [3, 4]],
  aiguille: [[2, 3], [3, 4], [3, 4]],
  troishameaux: [[2, 3], [3, 4], [3, 4]],
  procedural: [[1, 3], [2, 3], [2, 4]],
  stations: [[1, 3], [2, 3], [2, 4]],
};
/** lift rides per skier and per day (GDD: about 4 to 6), from season 2 (a network exists), good player */
export const RIDES = [3.8, 6.8]; // upper bound 6.3 -> 6.8 (Dec. 2026): skiers no longer loop "walk up 25 m, ski 26 m", that walking time became lift laps
/** good player, from season 2: season mean share of the skiing time on crowded piste sections, at most (%) */
export const CROWD_MAX = 20;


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
    id: 'good.missions-vs-passes', title: 'good player: season 1 mission rewards ≤ 1.1 × season 1 pass revenue', quick: false,
    check(records) {
      return by(records, (x) => x.strategy === 'good' && x.seasons[0]).map((r) => {
        const inc = r.seasons[0].income || {};
        const ratio = inc.passes > 0 ? inc.missions / inc.passes : Infinity;
        return { scope: label(r), pass: ratio <= 1.1, value: `${Math.round(inc.missions / 1000)}k / ${Math.round(inc.passes / 1000)}k = ${ratio.toFixed(2)}`, expect: '≤ 1.10' };
      });
    },
  },
  {
    // a wide resort lives: on the real-terrain maps a good player opens sectors behind a link from the 4th season on,
    // and skiers go there (metrics.mjs farRides: lifts whose nearest station is > 2 km real from the start village).
    // Long games only (--seasons 6). The bot is the limit here (measured 14-25 %); a hand-built linked sector draws 25-30 %.
    id: 'good.far-rides', title: 'good player, real-terrain maps, season 5 on: ≥ 10 % of the lift rides beyond 2 km of the start village', quick: false,
    check(records) {
      return by(records, (x) => x.strategy === 'good' && (x.map === 'stations' || x.map === 'procedural') && x.seasons.length >= 5).map((r) => {
        const v = last(r).farRides || 0;
        return { scope: label(r), pass: v >= 10, value: `${v} %`, expect: '≥ 10 %' };
      });
    },
  },
  {
    id: 'good.big-lifts', title: 'good player, season 3, maps other than petitbois: ≥ 20 % of the lifts are chair4 or better', quick: false,
    check(records) {
      const big = new Set(['chair4', 'chair6', 'gondola']);
      return by(records, (x) => x.strategy === 'good' && x.map !== 'petitbois' && x.seasons.length >= 3).map((r) => {
        const lifts = (r.assets || []).filter((a) => a.kind === 'lift');
        const n = lifts.filter((a) => big.has(a.type)).length;
        const share = lifts.length ? n / lifts.length : 0;
        return { scope: label(r), pass: share >= 0.2, value: `${n}/${lifts.length} = ${Math.round(share * 100)} %`, expect: '≥ 20 %' };
      });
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
    id: 'good.rides', title: 'lift rides per skier and per day 3.8–6.3 (good player, from season 2)', quick: false,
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
    // piste crowding (CROWD, docs/GDD.md "Crowded pistes"): a player who widens the crowded pistes keeps most of the
    // skiing off crowded sections once the network exists (season mean of the week metric `crowd`)
    id: 'good.crowding', title: `good player, from season 2: ≤ ${CROWD_MAX} % of the skiing time on crowded piste sections`, quick: false,
    check(records) {
      const out = [];
      for (const r of by(records, (x) => x.strategy === 'good')) {
        for (const s of r.seasons.filter((x) => x.season >= 2 && x.crowd != null)) {
          out.push({ scope: `${label(r)} S${s.season}`, pass: s.crowd <= CROWD_MAX, value: `${s.crowd} %`, expect: `≤ ${CROWD_MAX} %` });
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
    id: 'good.cafe-with-restaurant', title: 'good player: next to a restaurant, the cafés of the resort earn >= 1.5 x their upkeep over the season (a café has a role of its own: hot drinks)', quick: false,
    check(records) {
      const out = [];
      for (const r of by(records, (x) => x.strategy === 'good')) {
        const rest = (r.assets || []).filter((a) => a.kind === 'building' && a.type === 'restaurant' && !a.investor);
        const cafes = (r.assets || []).filter((a) => a.kind === 'building' && a.type === 'cafe' && !a.investor);
        const seasons = new Set(cafes.flatMap((c) => Object.keys(c.seasons)));
        for (const sn of seasons) {
          // full seasons only (>= 15 weeks open), with a restaurant open too; all cafés together (one badly placed café
          // is the player's mistake, not a dead building)
          if (!rest.some((a) => (a.seasons[sn]?.weeks || 0) >= 15)) continue;
          let revenue = 0, upkeep = 0;
          for (const c of cafes) { const se = c.seasons[sn]; if (se && se.weeks >= 15) { revenue += se.revenue; upkeep += se.upkeep; } }
          if (!upkeep) continue;
          const ratio = revenue / upkeep;
          out.push({ scope: `${label(r)} S${sn}`, pass: ratio >= 1.5, value: `cafés ${revenue} / upkeep ${upkeep} = ${ratio.toFixed(1)} x`, expect: '>= 1.5 x' });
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
