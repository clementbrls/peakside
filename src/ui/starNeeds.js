// What the next star still needs, in words (objective card). One sentence per missing criterion, nothing for the ones
// already met. Values come from objectives.starGauges().
import { t } from '../core/i18n.js';
import { localDec } from '../core/numfmt.js';
import { fmtNumber } from './dom.js';
import { dispLen } from '../world/altitude.js';

const km = (v) => localDec(Math.round(v * 10) / 10);

/**
 * @param {object} game
 * @returns {{title:string, mini:string, items:string[]}|null} null when the resort has every star
 */
export function starNeeds(game) {
  const sg = game.objectives?.starGauges?.();
  if (!sg?.next) return null;
  const star = t(`tutorial.star.nth${sg.stars + 1}`);
  const missing = sg.gauges.filter((g) => !g.ok);
  if (!missing.length) { const s = t('tutorial.star.ready', { star }); return { title: s, mini: s, items: [] }; }
  const items = missing.map((g) => {
    if (g.id === 'patrol') return t('tutorial.star.patrol');
    // a value just under its target must not read as reached once rounded
    if (g.id === 'km') {
      const target = Math.round(dispLen(g.target) * 10) / 10;
      return t('tutorial.star.km', { value: km(Math.min(dispLen(g.value), target - 0.1)), target: km(target) });
    }
    const value = Math.min(Math.round(g.value), g.target - 1);
    return t(`tutorial.star.${g.id}`, { value: fmtNumber(value), target: fmtNumber(g.target) });
  });
  return {
    title: t('tutorial.star.title', { star }),
    mini: t('tutorial.star.mini', { star, list: missing.map((g) => t(`tutorial.star.${g.id}.short`)).join(', ') }),
    items,
  };
}
