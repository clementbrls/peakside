// Marketing campaigns block (Station > Visiteurs): one card per kind with its price, the expected effect and why it may
// fall flat (audience saturation, wrong public, lifts already full), the running campaigns and the last result.
// Logic and numbers: src/sim/marketing.js, MARKETING in src/config/balance.js.
import { el, fmtMoney, fmtNumber } from './dom.js';
import { icon } from './icons.js';
import { seg, cached } from './kit.js';
import { t } from '../core/i18n.js';
import { MARKETING } from '../config/balance.js';
import { isHolidayWeek, seasonWeek } from '../sim/marketing.js';
import './sinks.css';

/**
 * @param {object} game
 * @returns {{root: HTMLElement, update: () => void}}
 */
export function marketingView(game) {
  const targets = {};    // kind -> chosen target
  const status = el('div', { class: 'mkt-status' });
  status.hidden = true;
  const cards = MARKETING.ORDER.map((kind) => card(game, kind, targets));
  const root = el('div', { class: 'sec mkt' }, [
    el('div', { class: 'sec-title' }, [el('span', { class: 'mkt-ico', html: icon('megaphone', 16) }), el('span', { text: t('mkt.title') })]),
    el('div', { class: 'hint', text: t('mkt.intro') }),
    status,
    el('div', { class: 'mkt-cards' }, cards.map((c) => c.root)),
  ]);
  let statusSig = '';
  return {
    root,
    update() {
      const mk = game.economy?.marketing;
      if (!mk) { root.hidden = true; return; }
      root.hidden = false;
      // running / starting campaigns, last result
      const d = mk.data, now = mk.now();
      const lines = [];
      for (const c of d.active) {
        const name = t(`mkt.kind.${c.kind}`) + (c.target ? ` (${t(`mkt.target.${c.target}`)})` : '');
        if (now < c.from) lines.push(t('mkt.startsNext', { name }));
        else { const left = c.from + c.weeks - 1 - now; lines.push(t(left > 0 ? 'mkt.running' : 'mkt.runningLast', { name, n: left })); }
      }
      const last = d.done[d.done.length - 1];
      if (last) lines.push(t('mkt.last', { name: t(`mkt.kind.${last.kind}`), n: fmtNumber(last.extra), rev: fmtMoney(last.revenue), cost: fmtMoney(last.cost) }));
      const sig = lines.join('|');
      if (sig !== statusSig) {
        statusSig = sig;
        status.replaceChildren(...lines.map((x, i) => el('div', { class: `mkt-line${i === lines.length - 1 && last ? ' dim' : ''}`, text: x })));
        status.hidden = !lines.length;
      }
      const ref = mk.reference();
      const cap = typeof game.lifts?.comfortCapacity === 'function' ? game.lifts.comfortCapacity() || 0 : 0;
      for (const c of cards) c.update(mk, ref, cap);
    },
  };
}

function card(game, kind, targets) {
  const K = MARKETING.KINDS[kind];
  if (K.targets) targets[kind] = K.targets[0];
  const btn = el('button', { class: 'btn btn-small btn-primary mkt-btn', type: 'button' });
  const setBtn = cached(btn);
  const fx = el('div', { class: 'mkt-fx' });
  const setFx = cached(fx);
  const notes = el('div', { class: 'mkt-notes' });
  let notesSig = '';
  const tHint = K.targets ? el('div', { class: 'hint' }) : null;
  const setTHint = tHint ? cached(tHint) : null;
  let refresh = () => {};
  const tSeg = K.targets ? seg(K.targets.map((id) => ({ id, label: t(`mkt.target.${id}`) })), targets[kind], (id) => { targets[kind] = id; refresh(); }) : null;
  btn.onclick = () => {
    const ok = game.economy?.launchCampaign?.(kind, targets[kind] || null);
    if (ok !== false) refresh();
  };
  const root = el('div', { class: 'mkt-card' }, [
    el('div', { class: 'mkt-head' }, [el('b', { class: 'mkt-name', text: t(`mkt.kind.${kind}`) }), btn]),
    el('div', { class: 'hint', text: t(`mkt.desc.${kind}`) }),
    tSeg ? el('div', { class: 'mkt-target' }, [tSeg, tHint]) : null,
    fx, notes,
  ]);
  let last = null;
  const update = (mk, ref, cap) => {
    last = [mk, ref, cap];
    const q = mk.quote(kind, targets[kind] || null);
    if (!q) return;
    // button: price, or why it cannot run now (money: the button stays live, spend() offers the loan / says why)
    const blocked = q.why && q.why !== 'money';
    setBtn(blocked ? t(`mkt.why.${q.why}`, { n: q.readyIn, stars: q.stars }) : t('mkt.btn', { cost: fmtMoney(q.cost) }));
    btn.disabled = !!blocked;
    btn.classList.toggle('btn-primary', !q.why);
    root.classList.toggle('off', !!blocked);
    if (setTHint) setTHint(t(`mkt.targetHint.${q.target}`));
    // expected effect: visitors over the campaign, their spending (reference weeks); before the first week only the %
    const meanBoost = q.boosts.reduce((a, b) => a + b, 0) / Math.max(1, q.boosts.length);
    setFx(ref.n > 0 && q.extra > 0
      ? t('mkt.effect', { n: fmtNumber(q.extra), weeks: q.weeks, rev: fmtMoney(q.revenue) })
      : t('mkt.effectNoRef', { pct: Math.round(meanBoost * 100), weeks: q.weeks }));
    const ns = [];
    if (K.holidayBoost != null) {
      let n = 0;
      for (let i = 0; i < q.weeks; i++) if (isHolidayWeek(seasonWeek(q.from + i))) n++;
      ns.push({ cls: n ? 'good' : 'warn', text: t('mkt.holiday', { n, weeks: q.weeks }) });
    }
    if (q.fit < 0.95) ns.push({ cls: 'warn', text: t('mkt.fit', { pct: Math.round(q.fit * 100) }) });
    if (q.fatigue >= 0.05) ns.push({ cls: 'warn', text: t('mkt.fatigue', { pct: Math.round(q.fatigue * 100) }) });
    if (cap > 0 && ref.visitors > 0 && ref.visitors * (1 + Math.max(...q.boosts, 0)) > cap) ns.push({ cls: 'warn', text: t('mkt.saturated') });
    const sig = ns.map((x) => x.cls + x.text).join('|');
    if (sig !== notesSig) {
      notesSig = sig;
      notes.replaceChildren(...ns.map((x) => el('div', { class: `mkt-note ${x.cls}`, text: x.text })));
      notes.hidden = !ns.length;
    }
  };
  refresh = () => { if (last) update(...last); };
  return { root, update };
}
