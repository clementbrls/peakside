// Peakside — "how does a skier's day go" check (browser, dev server, tab in front). Plays the real game with the
// autoplay bot (tools/autoplay.js) and reports, per season: lift rides and pistes skied per skier and per day, the
// share of the skiers' day spent skiing / on lifts / in lines / walking / in buildings, the waits, the stars and the
// cash. Used to tune the time model (docs/GDD.md "Rythme d'une journée de ski").
//
// Usage (console of a running game on `npm run dev`, a game started):
//   const lc = await import('/tools/laps-check.js');
//   lc.start({ weeks: 40 });        // not awaited: progress in window.__laps.week, result in window.__laps.out
//   await lc.run({ weeks: 20 })     // same, awaited
import { autoplay, summary } from '/tools/autoplay.js';

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

export async function run(opts = {}) {
  const g = window.__peakside;
  if (!g) throw new Error('start a game first');
  const o = { weeks: 20, verbose: false, ...opts };
  const st = (window.__laps = { week: 0, out: null, err: null, map: g.map.id });
  const off = g.events.on('day:end', () => { st.week++; });
  try {
    const log = await autoplay(o);
    const seasons = summary(log);
    const by = {};
    for (const r of log) (by[r.season] ||= []).push(r);
    for (const s of seasons) {
      const rows = by[s.season].filter((r) => r.flow && r.flow.agents > 0);
      // weighted by the skiers of each week
      let n = 0, laps = 0, runs = 0, pres = 0;
      const sh = { ski: 0, ride: 0, queue: 0, walk: 0, inside: 0, other: 0 };
      let balks = 0, abandons = 0, tired = 0;
      for (const r of rows) {
        const f = r.flow, w = f.agents;
        n += w; laps += f.laps * w; runs += (f.runs || 0) * w; balks += f.balks; abandons += f.abandons; tired += (f.tired || 0) * w;
        if (f.share) { pres += f.share.present * w; for (const k in sh) sh[k] += f.share[k] * w; }
      }
      s.rides = n ? r2(laps / n) : 0;
      s.runs = n ? r2(runs / n) : 0;
      s.present = n ? Math.round(pres / n) : 0;
      s.share = n ? Object.fromEntries(Object.entries(sh).map(([k, v]) => [k, Math.round(v / n)])) : null;
      s.turnedPerSkier = n ? r2((balks + abandons) / n) : 0;
      s.tiredPct = n ? Math.round(tired / n) : 0;
      s.rep = by[s.season][by[s.season].length - 1].rep;
      s.starWeeks = {};
      for (const r of by[s.season]) if (!(r.stars in s.starWeeks)) s.starWeeks[r.stars] = r.week;
    }
    st.out = { map: g.map.id, seasons, log: o.keepLog ? log : undefined, last: log[log.length - 1] };
    return st.out;
  } catch (e) {
    st.err = String(e && e.stack || e);
    throw e;
  } finally { if (typeof off === 'function') off(); }
}

export function start(opts = {}) { run(opts).catch((e) => console.warn('[laps-check]', e)); return 'started'; }

/** compact text of a result (one line per season) */
export function text(out) {
  return (out.seasons || []).map((s) => `${out.map} S${s.season}: rides ${s.rides} runs ${s.runs} present ${s.present}s share ${JSON.stringify(s.share)} wait ${r1(s.wait)} tired ${s.tiredPct}% turned/skier ${s.turnedPerSkier} mood ${s.mood} vis ${s.visitors} stars ${s.stars} (first week by star ${JSON.stringify(s.starWeeks)}) rep ${s.rep} lifts ${s.lifts} km ${s.km} money ${s.endMoney} net/wk ${s.netPerWeek} buys ${s.buys} longestNoBuy ${s.longestNoBuy}`).join('\n');
}

/** from the title screen: start a new game on a map (dev helper; `await lc.newGame('valmeleze')`) */
export async function newGame(mapId) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nb = [...document.querySelectorAll('.menu-btn')].find((b) => /New game|Nouvelle partie/.test(b.textContent));
  if (!nb) return 'no new-game button (reload the page first)';
  nb.click(); await sleep(400);
  const card = document.querySelector(`.map-card[data-map="${mapId}"]`);
  if (!card) return 'no card: ' + [...document.querySelectorAll('.map-card')].map((c) => c.dataset.map + ' ' + c.className).join(', ');
  card.click(); await sleep(300);
  const ob = [...document.querySelectorAll('.menu-card button')].find((b) => /Open the resort|Ouvrir la station/.test(b.textContent));
  if (!ob) return 'no open button: ' + [...document.querySelectorAll('.menu-card button')].map((b) => b.textContent).join('|');
  ob.click();
  for (let i = 0; i < 200; i++) {
    await sleep(300);
    const g = window.__peakside;
    if (g && g.map && g.map.id === mapId && g.skiers && g.graph && g.state && g.state.time) return 'ok';
  }
  return 'timeout';
}
