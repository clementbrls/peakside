// Why skiers are happy or not, by cause (docs/BACKLOG.md "Mood breakdown"). Pure data, no rendering, Node-safe.
// Every mood change of a skier is also added to the day's total of its cause (SkierSystem._feel). Display only: nothing
// in the simulation reads these totals, so they cannot change the balance.
//   state.stats.today.moodBy = { <cause>: { up, down, at: { <lift | piste | building id>: down } } }
//     up / down = mood points won / lost (both >= 0), summed over the people; at = where the points were lost.
//   state.stats.lastMood = { by: <moodBy of the last finished week>, n: its visitors }
// Both are created lazily: saves made before them load as they are (the panel waits for the first skiers).

/** the causes with a bar of their own, in display order */
export const MOOD_MAIN = ['queue', 'crowd', 'snow', 'food', 'level'];
/** the other causes, told in words: weather, pass price, comfort of the lifts, rental + school, decor + lodging, lost / hurt,
 *  missed the last lift home */
export const MOOD_OTHER = ['weather', 'ticket', 'comfort', 'service', 'welcome', 'rescue', 'return'];

/** mood points per skier: under MIN a cause does not count; STRONG = it makes or spoils the day; FULL = full bar */
export const MOOD_SCALE_PTS = { MIN: 0.25, STRONG: 4, FULL: 10 };
/** minutes of the day from which this week's skiers have lived enough to be judged (before: last week's totals) */
const ENOUGH_FROM_MIN = 12 * 60;

/** adds `delta` mood points (already x the people they stand for) to a cause; placeId: where, kept for losses only */
export function recordMood(state, cause, delta, placeId = 0) {
  if (!delta) return;
  const today = state.stats.today;
  const by = today.moodBy || (today.moodBy = {});
  const c = by[cause] || (by[cause] = { up: 0, down: 0, at: {} });
  if (delta > 0) { c.up += delta; return; }
  c.down -= delta;
  if (placeId) c.at[placeId] = (c.at[placeId] || 0) - delta;
}

/** night: keeps the finished week's totals for the next morning (before stats.today is reset) */
export function closeMoodWeek(state) {
  const today = state.stats.today;
  if (today.moodBy && today.visitors > 0) state.stats.lastMood = { by: today.moodBy, n: today.visitors };
  else delete state.stats.lastMood;
}

/** 'great' | 'good' | 'mixed' | 'bad' | 'awful' | 'none' (moodBreakdown adds 'local': fine overall, a few places are not) */
function verdictOf(up, down) {
  const { MIN, STRONG } = MOOD_SCALE_PTS;
  const isUp = up >= MIN, isDown = down >= MIN;
  if (!isUp && !isDown) return 'none';
  // both count, and neither is at least three times the other
  if (isUp && isDown && Math.max(up, down) < 3 * Math.min(up, down)) return 'mixed';
  if (up > down) return up >= STRONG ? 'great' : 'good';
  return down >= STRONG ? 'awful' : 'bad';
}

/** do this week's skiers, so far, hold this cause against the resort? Same totals and thresholds as the panel. */
export function causeAnnoys(state, cause) {
  const today = state.stats.today, c = today.moodBy && today.moodBy[cause];
  if (!c || !(today.visitors > 0)) return false;
  const v = verdictOf(c.up / today.visitors, c.down / today.visitors);
  return v === 'mixed' || v === 'bad' || v === 'awful';
}

/** causes whose complaints name a place (stats.today.complaints '<prefix><id>') */
const PLACE_COMPLAINTS = { queue: 'queue:', crowd: 'crowded:' };
/** ids of the places complained about this week for a cause, worst first */
function complainedPlaces(today, cause) {
  const pre = PLACE_COMPLAINTS[cause], cmp = today.complaints;
  if (!pre || !cmp) return [];
  return Object.keys(cmp).filter((k) => k.startsWith(pre)).sort((a, b) => cmp[b] - cmp[a]).map((k) => Number(k.slice(pre.length)));
}

/**
 * Totals per skier, ready to display.
 * @param {object} state
 * @returns {null|{week:'today'|'last', main:Array, other:Array}} entries {id, up, down, verdict, places}: points per
 *   skier; places = ids where the points were lost, worst first. null: no skier yet.
 */
export function moodBreakdown(state) {
  const st = state.stats, today = st.today;
  const hasToday = !!today.moodBy && today.visitors > 0, hasLast = !!st.lastMood && st.lastMood.n > 0;
  if (!hasToday && !hasLast) return null;
  const useToday = hasToday && (!hasLast || state.time.minutes >= ENOUGH_FROM_MIN);
  const by = useToday ? today.moodBy : st.lastMood.by, n = useToday ? today.visitors : st.lastMood.n;
  const entry = (id) => {
    const c = by[id] || {}, at = c.at || {};
    const up = (c.up || 0) / n, down = (c.down || 0) / n;
    const places = down >= MOOD_SCALE_PTS.MIN ? Object.keys(at).sort((a, b) => at[b] - at[a]).map(Number) : [];
    const verdict = verdictOf(up, down);
    // too little over the whole resort to count, but some skiers do complain about one place: say so, and where
    const local = useToday && verdict === 'none' ? complainedPlaces(today, id) : [];
    return local.length ? { id, up, down, verdict: 'local', places: local } : { id, up, down, verdict, places };
  };
  return { week: useToday ? 'today' : 'last', main: MOOD_MAIN.map(entry), other: MOOD_OTHER.map(entry).filter((e) => e.verdict !== 'none') };
}
