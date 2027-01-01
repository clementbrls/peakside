// "What shapes their mood" (Visitors tab): one bar per cause, red to the left = it annoys the skiers, green to the
// right = they like it, said in words next to it, and "Show me" where most of the annoyance comes from.
// Display only: the totals come from src/sim/moodCauses.js.
import { el } from './dom.js';
import { section, cached, clamp01, feedbackPlace, showPlace } from './kit.js';
import { moodBreakdown, MOOD_MAIN, MOOD_SCALE_PTS } from '../sim/moodCauses.js';
import { t } from '../core/i18n.js';

const TONE = { great: 'good', good: 'good', mixed: 'mixed', local: 'mixed', bad: 'bad', awful: 'bad', none: '' };

/** the worst place that still exists: {place, name} or null */
function worstPlace(game, ids) {
  for (const id of ids) {
    const place = feedbackPlace(game, { key: `at:${id}` });
    if (!place) continue;
    const s = game.state, o = (place.kind === 'lift' ? s.lifts : place.kind === 'piste' ? s.pistes : s.buildings).find((x) => x.id === id);
    return { place, name: o.name || t(`ui.item.${o.type}`) };
  }
  return null;
}

function causeRow(game, id) {
  const down = el('i', { class: 'down' }), up = el('i', { class: 'up' });
  const says = el('span', { class: 'mc-says' }), where = el('span');
  const setSays = cached(says), setWhere = cached(where);
  let place = null;
  const whereRow = el('div', { class: 'mc-where', hidden: true }, [where,
    el('button', { class: 'btn', type: 'button', text: t('tutorial.showMe'), onclick: () => showPlace(game, place) })]);
  const root = el('div', { class: 'mc-row' }, [
    el('div', { class: 'mc-top' }, [el('span', { class: 'mc-lab', text: t(`mood.cause.${id}`) }), says]),
    el('div', { class: 'mc-bar', 'aria-hidden': 'true' }, [el('span', {}, down), el('span', {}, up)]),
    whereRow,
  ]);
  return {
    root,
    set(e) {
      // what counts too little to be worth a word is not drawn either
      const w = (v) => `${v >= MOOD_SCALE_PTS.MIN ? Math.max(4, Math.round(clamp01(v / MOOD_SCALE_PTS.FULL) * 100)) : 0}%`;
      down.style.width = w(e.down); up.style.width = w(e.up);
      setSays(t(`mood.says.${id}.${e.verdict}`));
      says.className = `mc-says ${TONE[e.verdict]}`;
      const p = worstPlace(game, e.places);
      place = p && p.place;
      whereRow.hidden = !p;
      if (p) setWhere(t('mood.where', { name: p.name }));
    },
  };
}

/** @param {object} game @returns {{root:HTMLElement, update:()=>void}} */
export function moodView(game) {
  const rows = MOOD_MAIN.map((id) => causeRow(game, id));
  const note = el('div', { class: 'hint' }), likes = el('div', { class: 'mc-also good' }), dislikes = el('div', { class: 'mc-also bad' });
  const setNote = cached(note), setLikes = cached(likes), setDislikes = cached(dislikes);
  const body = el('div', {}, [
    el('div', { class: 'mc-axis' }, [el('span', { text: t('mood.axis.bad') }), el('span', { text: t('mood.axis.good') })]),
    el('div', { class: 'mc-rows' }, rows.map((r) => r.root)), likes, dislikes,
  ]);
  const root = section(t('mood.title'), [note, body]);
  root.classList.add('mood-causes');
  return {
    root,
    update() {
      const b = moodBreakdown(game.state);
      body.hidden = !b;
      setNote(t(!b ? 'mood.hint.empty' : b.week === 'last' ? 'mood.hint.last' : 'mood.hint.today'));
      if (!b) return;
      rows.forEach((r, i) => r.set(b.main[i]));
      const names = (list) => list.map((e) => t(`mood.cause.${e.id}`).toLowerCase()).join(', ');
      const plus = b.other.filter((e) => e.verdict === 'good' || e.verdict === 'great');
      const minus = b.other.filter((e) => !plus.includes(e));
      likes.hidden = !plus.length; dislikes.hidden = !minus.length;
      if (plus.length) setLikes(t('mood.also.good', { list: names(plus) }));
      if (minus.length) setDislikes(t('mood.also.bad', { list: names(minus) }));
    },
  };
}
