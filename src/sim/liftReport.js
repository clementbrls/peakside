// Peakside — lift model telemetry (docs/LIFT_MODEL.md §5 step 9). Console only:
//   __peakside.liftReport()  one row per lift: role, importance, vSki, traps, rides by level, waits, balks, switches,
//                            rides down (ridesDown / downWait, '-' for lifts nobody may ride down)...
//   __peakside.flowReport()  laps per visitor, explorers seeing >= 2 sectors, share of the day spent in lines, hourly waits
// Both print a console.table and return the rows (plain objects) so they can be copied / compared between runs.
import { QUEUE, TRAVEL } from '../config/balance.js';
import { dayLiftStats } from '../core/state.js';

const r1 = (v) => Math.round(v * 10) / 10;

/** @param {any} game @param {{quiet?:boolean}} [opts] */
export function liftReport(game, opts = {}) {
  const gr = game.graph, lifts = game.lifts;
  const rows = [];
  for (const rec of game.state.lifts) {
    const rt = lifts.getRuntime(rec.id);
    if (!rt) continue;
    const v = gr.liftValue(rec.id);
    const avg = rt.waitCount ? rt.waitSum / rt.waitCount : 0;
    let maxH = 0;
    for (let h = 0; h < 9; h++) if (rt.hourWait[h] > maxH) maxH = rt.hourWait[h];
    rows.push({
      id: rec.id, name: rec.name, type: rec.type,
      role: v ? v.role + (v.roleTarget != null ? '→' + (v.role === 'return' ? gr.homeName(v.returnHome) : gr.sectorName(v.roleTarget)) : '') : '-',
      importance: v ? Math.round(v.unlockShare * 100) + '%' : '-',
      unlockKm: v ? r1(v.unlockLen / 1000) : 0,
      vSki: v ? v.vSki.join('/') : '-',
      trap: v ? v.trap.map((x) => (x ? 'x' : '.')).join('') : '-',
      nVar: v ? v.nVar.join('/') : '-',
      alts: v ? v.alts.length : 0,
      rides: rt.ridesToday,
      byLevel: Array.from(rt.ridesByLevel).join('/'),
      avgWait: r1(avg), maxHourWait: r1(maxH), waitEma: r1(rt.waitEma), peakQueue: rt.peakQueue,
      balks: rt.balks, switches: rt.switches, abandons: rt.abandons, missedReturns: rt.missedReturns,
      // riding down (LIFTS[type].download): rides down today, average wait of the top line ('-': no download)
      ridesDown: rt.def && rt.def.download ? (rt.ridesDown || 0) : '-',
      downWait: rt.def && rt.def.download ? r1(rt.ridesDown ? rt.downWaitSum / rt.ridesDown : 0) : '-',
    });
  }
  if (!opts.quiet) console.table(rows);
  return rows;
}

/** @param {any} game @param {{quiet?:boolean}} [opts] */
export function flowReport(game, opts = {}) {
  const sk = game.skiers, f = sk.flow, st = game.state;
  const day = dayLiftStats(st);
  // live agents count too (report during the day)
  let gone = f.gone, rides = f.rides, seen2 = f.seen2, ex = f.explorers, exSeen2 = f.explorersSeen2;
  for (const a of sk.agents) {
    if (!a.active) continue;
    let v = a.visited, c = 0;
    while (v) { v &= v - 1; c++; }
    gone++; rides += a.rides;
    if (c >= 2) seen2++;
    if (a.explore > 0.5) { ex++; if (c >= 2) exSeen2++; }
  }
  const hours = [];
  for (let h = 0; h < 9; h++) {
    let s = 0, n = 0;
    for (const rec of st.lifts) {
      const rt = game.lifts.getRuntime(rec.id);
      if (!rt) continue;
      s += rt.hourWait[h] * rt.hourN[h]; n += rt.hourN[h];
    }
    hours.push({ hour: `${8 + h}:00`, avgWait: n ? r1(s / n) : 0, minutes: n ? Math.round(s / n * QUEUE.DISPLAY_MIN_PER_S) : 0, boardings: n });
  }
  const out = {
    agents: gone,
    lapsPerVisitor: gone ? r1(rides / gone) : 0,
    seen2Sectors: gone ? Math.round(100 * seen2 / gone) + '%' : '-',
    explorersSeen2: ex ? Math.round(100 * exSeen2 / ex) + '%' : '-',
    avgWait: day.rides ? r1(day.waitSum / day.rides) : 0,
    queueShare: day.presenceSum ? Math.round(1000 * day.waitSum / day.presenceSum) / 10 + '%' : '-',
    balks: day.balks || 0, switches: f.switches, abandons: f.abandons, homeRush: f.homeRush,
    missedReturns: day.missedReturns || 0, shuttles: f.shuttle, downloads: day.downloads || 0,
    comfortCapacity: game.lifts.comfortCapacity(), visitors: st.stats.today.visitors,
    travel: `${TRAVEL.LIFT_SPEED_SCALE}/${TRAVEL.SKI_SPEED_SCALE}/${TRAVEL.WALK_SPEED_SCALE}`, // lift/ski/walk scale
    hours,
  };
  if (!opts.quiet) {
    const { hours: hh, ...rest } = out;
    console.table(rest);
    console.table(hh);
  }
  return out;
}
