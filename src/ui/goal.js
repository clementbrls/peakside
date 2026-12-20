// Saving up (docs/GDD.md §7 "Purchase too expensive and savings goal"): what a purchase the player cannot pay lacks and how long
// saving it takes at the recent pace (economy.funding), the loan that would cover it (offered only while the repayments
// stay <= LOANS.SAFE_SHARE of the weekly result), the pinned savings goal (HUD chip, bank section, "reached" toast) and
// the digest of "advance to the goal" (src/sim/fastForward.js).
import { el, fmtMoney, fmtMoneyShort, fmtNumber } from './dom.js';
import { t, hasKey } from '../core/i18n.js';
import { icon } from './icons.js';
import { openModal, whenNoModal } from './kit.js';
import { uiPx } from './uiScale.js';

const TARGET_SVG = '<svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/></svg>';
const LINGER_MS = 1500;   // the build preview card stays this long after the preview is gone (time to reach its buttons)

/** display name of a goal / funding target {tool, type, name} */
export function goalName(g) {
  if (!g) return '';
  if (g.type && hasKey(`ui.item.${g.type}`)) return t(`ui.item.${g.type}`);
  return g.name || t(`ui.tool.${g.tool}`);
}

/** "~6 semaines" style ETA of economy.weeksToAfford() (0 = now, Infinity = no progress, null = no week yet) */
export function etaShort(weeks) {
  if (weeks === 0) return t('goal.ready');
  if (weeks == null) return t('goal.etaNew');
  if (!Number.isFinite(weeks)) return t('goal.etaFlat');
  return t('goal.eta', { n: weeks });
}

/** "Il manque 77 k€ · ~6 semaines au rythme actuel" for an economy.funding() result */
export function gapText(f) {
  const gap = fmtMoneyShort(f.gap);
  if (f.weeks == null) return t('goal.gapNew', { gap });
  if (!Number.isFinite(f.weeks)) return t('goal.gapFlat', { gap });
  return t(f.weeks === 1 ? 'goal.gap1' : 'goal.gap', { gap, n: f.weeks });
}

/**
 * "Repayments: 2.9 k€/wk = 18 % of your result" with its colour band (economy.burdenLevel).
 * @param {object} game
 * @param {number} [extra] principal of a loan being considered
 * @returns {{text:string, level:'ok'|'warn'|'bad'|null, burden:number|null}}
 */
export function burdenInfo(game, extra = 0) {
  const e = game.economy;
  const b = e.loanBurden(extra);
  const pay = fmtMoneyShort(e.loanPayments(extra));
  let text;
  if (b === 0) text = t('econ.borrow.burdenZero');
  else if (b == null) text = t('econ.borrow.burdenNone', { pay });
  else if (!Number.isFinite(b)) text = t('econ.borrow.burdenNeg', { pay });
  else text = t('econ.borrow.burden', { pay, pct: Math.round(b * 100) });
  return { text, level: b === 0 ? 'ok' : e.burdenLevel(b), burden: b };
}

/** a coloured burden line (green <= 25 %, orange <= 40 %, red above) */
export function burdenEl(game, extra = 0) {
  const b = burdenInfo(game, extra);
  return el('div', { class: `burden burden-${b.level || 'none'}`, text: b.text });
}

/** pins `target` {tool, type, name, cost} as the savings goal (feedback toast) */
export function pinGoal(game, target) {
  const g = game.economy?.setGoal?.(target);
  if (!g) return;
  game.events.emit('toast', { text: t('goal.pinned', { name: goalName(g), cost: fmtMoneyShort(g.cost) }), kind: 'info' });
  game.events.emit('sfx', { name: 'click' });
}

/** is `target` the goal already pinned? */
export function isGoal(game, target) {
  const g = game.state.goal;
  return !!(g && target && g.tool === target.tool && (g.type || null) === (target.type || null) && Math.abs(g.cost - target.cost) < 1);
}

/** "Montre-moi": reopens the goal's build tool */
export function showGoalTool(game) {
  const g = game.state.goal;
  if (!g || !game.tools) return;
  game.events.emit('sfx', { name: 'click' });
  game.tools.activate(g.tool, g.type ? { type: g.type } : undefined);
}

// ------------------------------------------------------------------ build preview card
/**
 * Card above the active build tool's bar while its preview costs more than the cash: the gap, the time to save it,
 * "Borrow X (Y/wk)" (only within LOANS.SAFE_SHARE) and "Save for this". Tools expose fundingTarget() ->
 * {tool, type, name, cost} | null (a valid new construction the player cannot pay).
 */
export class FundingCard {
  constructor(game, parent) {
    this.game = game;
    this.parent = parent;
    this.root = el('div', { class: 'fund-card' });
    this.root.hidden = true;
    parent.append(this.root);
    this._target = null; this._at = 0; this._tool = null; this._key = '';
    this._timer = setInterval(() => this._tick(), 250);
  }

  _tick() {
    const g = this.game, tools = g.tools;
    if (!this.root.isConnected) { this.dispose(); return; }
    const tool = tools?.activeTool || null;
    let tg = null;
    try { tg = tool?.fundingTarget?.() || null; } catch (e) { tg = null; }
    const now = performance.now();
    if (tool !== this._tool) { this._tool = tool; this._target = null; }
    if (tg) { this._target = tg; this._at = now; }
    else if (this._target && now - this._at > LINGER_MS && !this.root.matches(':hover')) this._target = null;
    const f = this._target && !g.state.sandbox ? g.economy?.funding?.(this._target.cost) : null;
    if (!f) { this._hide(); return; }
    const pinned = isGoal(g, this._target);
    const key = `${this._target.tool}|${this._target.type}|${Math.round(this._target.cost)}|${Math.round(f.gap / 1000)}|${f.weeks}|${f.loan}|${f.safe}|${pinned}|${g.state.goal ? 1 : 0}`;
    if (key !== this._key) { this._key = key; this._render(this._target, f, pinned); }
    this.root.hidden = false;
    this._place();
  }

  _hide() { if (!this.root.hidden) { this.root.hidden = true; this._key = ''; } }

  _render(tg, f, pinned) {
    const g = this.game;
    const btns = [];
    if (f.loan && f.safe) {
      btns.push(el('button', {
        class: 'btn btn-small btn-primary', text: t('goal.borrow', { amount: fmtMoneyShort(f.loan), weekly: fmtMoneyShort(f.loanWeekly) }),
        title: burdenInfo(g, f.loan).text,
        onclick: () => g.events.emit('bank:borrowAsk', { amount: f.loan }),
      }));
    }
    btns.push(el('button', {
      class: 'btn btn-small', text: pinned ? t('goal.aimed') : t(g.state.goal ? 'goal.aimSwap' : 'goal.aim'), disabled: pinned,
      onclick: () => { pinGoal(g, tg); this._key = ''; },
    }));
    this.root.replaceChildren(
      el('div', { class: 'fund-line' }, [el('span', { class: 'fund-ico', html: TARGET_SVG }), el('span', { text: gapText(f) })]),
      el('div', { class: 'fund-btns' }, btns),
    );
  }

  /** just above the tool's own bar (bottom left), wherever it is */
  _place() {
    // the tools mount their bars in #ui (game.uiRoot), hidden ones stay in the DOM
    const bar = [...(this.game.uiRoot || document).querySelectorAll('.lift-bar, .piste-bar, .bt-bar')].find((b) => b.offsetParent !== null && b.getClientRects().length);
    const pr = this.parent.getBoundingClientRect();
    if (bar) {
      const r = bar.getBoundingClientRect();
      this.root.style.left = `${uiPx(r.left - pr.left)}px`;
      this.root.style.bottom = `${uiPx(pr.bottom - r.top) + 6}px`;
    } else { this.root.style.left = ''; this.root.style.bottom = ''; }
  }

  dispose() { clearInterval(this._timer); this.root.remove(); }
}

// ------------------------------------------------------------------ HUD chip
/**
 * Pinned goal in the HUD: a chip next to the cash (name, progress bar, ETA, "advance to the goal", drop) on wide
 * screens, a thin progress bar along the bottom of the cash chip everywhere (phones: the chip is hidden, the bank panel
 * has the goal section). Also announces the goal reached (news toast + sound + "Montre-moi") and clears it once built.
 */
export class GoalChip {
  /** @param {object} game @param {HTMLElement} moneyChip the HUD's cash chip */
  constructor(game, moneyChip) {
    this.game = game;
    this.money = moneyChip;
    this.root = el('div', { class: 'chip chip-goal chip-btn', role: 'button', tabIndex: 0 });
    this.root.hidden = true;
    this.ico = el('span', { class: 'chip-ico', html: TARGET_SVG });
    this.name = el('span', { class: 'goal-name' });
    this.fill = el('i');
    this.barEl = el('span', { class: 'goal-bar' }, this.fill);
    this.eta = el('span', { class: 'goal-eta' });
    this.ffBtn = el('button', { class: 'icon-btn goal-ff', html: icon('toEnd', 16), onclick: (e) => { e.stopPropagation(); this._ff(); } });
    this.xBtn = el('button', { class: 'icon-btn goal-x', html: '&times;', onclick: (e) => { e.stopPropagation(); game.economy?.clearGoal?.(); game.events.emit('sfx', { name: 'click' }); } });
    this.root.append(this.ico, el('span', { class: 'stack goal-stack' }, [el('span', { class: 'goal-top' }, [this.name, this.eta]), this.barEl]), this.ffBtn, this.xBtn);
    const go = () => showGoalTool(game);
    this.root.addEventListener('click', go);
    this.root.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    // thin bar along the bottom of the cash chip (all screens)
    this.mFill = el('i');
    this.mBar = el('span', { class: 'money-goal' }, this.mFill);
    this.mBar.hidden = true;
    moneyChip.append(this.mBar);
    this._offs = [
      game.events.on('goal:changed', () => { this._key = ''; this.refresh(); }),
      game.events.on('goal:show', () => showGoalTool(game)),
      game.events.on('fastforward:changed', () => { this._key = ''; this.refresh(); }),
      game.events.on('game:loaded', () => { this._key = ''; this.refresh(); }),
    ];
    this._key = '';
  }

  _ff() {
    const ff = this.game.fastForward;
    if (!ff) return;
    this.game.events.emit('sfx', { name: 'click' });
    if (ff.active) ff.stop(); else ff.startGoal();
  }

  /** text for the cash chip's tooltip (phones have no goal chip) */
  tipLine() {
    const g = this.game.state.goal;
    if (!g) return '';
    return t('goal.tipLine', { name: goalName(g), cost: fmtMoneyShort(g.cost), eta: etaShort(this.game.economy.weeksToAfford(g.cost)) });
  }

  refresh() {
    const game = this.game, s = game.state, g = s.goal, e = game.economy;
    if (!g || !e) {
      if (!this.root.hidden) { this.root.hidden = true; this.mBar.hidden = true; }
      return;
    }
    // built: one more thing of that kind than when it was pinned
    if (e.goalCount(g.tool, g.type) > (g.base || 0)) {
      game.events.emit('toast', { text: t('goal.done', { name: goalName(g) }), kind: 'good' });
      e.clearGoal();
      return;
    }
    const ok = e.canAfford(g.cost);
    if (ok && !g.notified) {
      g.notified = true;
      game.events.emit('toast', {
        text: t('goal.reached', { name: goalName(g), cost: fmtMoneyShort(g.cost) }), kind: 'good', tier: 'news', important: true, ttl: 12000,
        action: { label: t('tutorial.showMe'), event: 'goal:show' },
      });
      game.events.emit('sfx', { name: 'mission' });
    } else if (!ok && g.notified && s.money < g.cost * 0.9) g.notified = false;   // spent elsewhere: announce again later
    const frac = Math.max(0, Math.min(1, s.money / g.cost));
    const weeks = e.weeksToAfford(g.cost);
    const ff = game.fastForward;
    const ffOn = !!(ff && ff.active && ff.mode === 'goal');
    const ffOk = !!(ff && (ffOn || ff.availableGoal()));
    const key = `${goalName(g)}|${Math.round(frac * 100)}|${weeks}|${ok}|${ffOn}|${ffOk}`;
    if (key === this._key) return;
    this._key = key;
    this.root.hidden = false; this.mBar.hidden = false;
    this.name.textContent = goalName(g);
    this.eta.textContent = etaShort(weeks);
    const w = `${Math.round(frac * 1000) / 10}%`;
    this.fill.style.width = w; this.mFill.style.width = w;
    this.root.classList.toggle('ready', ok); this.mBar.classList.toggle('ready', ok);
    this.root.title = `${t('goal.chipTip', { name: goalName(g), cost: fmtMoney(g.cost), money: fmtMoney(Math.round(s.money)) })}\n${etaShort(weeks)}`;
    this.ffBtn.hidden = !ffOk || ok;
    this.ffBtn.classList.toggle('active', ffOn);
    this.ffBtn.title = t(ffOn ? 'goal.ffStop' : 'goal.ffTip');
    this.xBtn.title = t('goal.clear');
  }

  dispose() { for (const off of this._offs) off(); this.mBar.remove(); this.root.remove(); }
}

/** goal section of the bank panel (phones reach the goal here): progress, ETA, Montre-moi, advance, drop */
export function goalSection(game) {
  const box = el('div', { class: 'goal-sec' });
  let key = '';
  const render = () => {
    const s = game.state, g = s.goal, e = game.economy;
    if (!g) {
      if (key !== 'none') { key = 'none'; box.replaceChildren(el('div', { class: 'dim', text: t('goal.none') })); }
      return;
    }
    const weeks = e.weeksToAfford(g.cost);
    const ff = game.fastForward;
    const ffOn = !!(ff && ff.active && ff.mode === 'goal');
    const ffOk = !!(ff && (ffOn || ff.availableGoal()));
    const k = `${goalName(g)}|${g.cost}|${Math.round(s.money / 1000)}|${weeks}|${ffOn}|${ffOk}`;
    if (k === key) return;
    key = k;
    const frac = Math.max(0, Math.min(1, s.money / g.cost));
    const fill = el('i', { style: `width:${Math.round(frac * 1000) / 10}%` });
    box.replaceChildren(
      el('div', { class: 'goal-sec-top' }, [el('b', { text: goalName(g) }), el('span', { text: `${fmtMoneyShort(Math.max(0, s.money))} / ${fmtMoneyShort(g.cost)}` })]),
      el('span', { class: `goal-bar wide${weeks === 0 ? ' ready' : ''}` }, fill),
      el('div', { class: 'hint', text: weeks === 0 ? t('goal.readyLong') : gapText(e.funding(g.cost) || { gap: 0, weeks }) }),
      el('div', { class: 'row-end goal-sec-btns' }, [
        el('button', { class: 'btn btn-small', text: t('goal.clear'), onclick: () => { e.clearGoal(); game.events.emit('sfx', { name: 'click' }); } }),
        ffOk && weeks !== 0 ? el('button', { class: `btn btn-small${ffOn ? ' active' : ''}`, text: t(ffOn ? 'goal.ffStop' : 'goal.ff'), title: t('goal.ffTip'),
          onclick: () => { if (ffOn) ff.stop(); else ff.startGoal(); key = ''; render(); } }) : null,
        el('button', { class: 'btn btn-small btn-primary', text: t('tutorial.showMe'), onclick: () => showGoalTool(game) }),
      ]),
    );
  };
  render();
  return { root: box, update: render };
}

// ------------------------------------------------------------------ "advance to the goal" digest
/**
 * One modal after "advance to the goal" (src/sim/fastForward.js): why it stopped, one line per week played (result,
 * visitors, top complaint). Opens when no other modal is up (whenNoModal); "Continuer" starts the next week when the
 * advance stopped at night (the night card was skipped while advancing).
 * @param {object} game
 * @param {HTMLElement} parent
 * @param {{reason:string, params?:object, weeks:{season:number, day:number, net:number, visitors:number, complaint:string}[], last?:object}} d
 */
export function openDigest(game, parent, d) {
  whenNoModal(() => {
    if (!parent.isConnected) return;
    const goal = game.state.goal;
    const m = openModal(parent, { game, className: 'modal-sm ff-digest', title: t(!d.weeks.length ? 'ff.digest.title0' : d.weeks.length === 1 ? 'ff.digest.title1' : 'ff.digest.title', { n: d.weeks.length }), onClose: () => cont() });
    let went = false;
    const cont = () => { if (went) return; went = true; if (game.state.time.phase === 'night' && !game.net?.isGuest) game.simulation?.startNextDay?.(); };
    const rows = d.weeks.map((w) => el('div', { class: 'ff-row' }, [
      el('span', { class: 'ff-wk', text: t('ff.digest.week', { week: w.day }) }),
      el('b', { class: w.net >= 0 ? 'pos' : 'neg', text: fmtMoney(Math.round(w.net), { sign: true }) }),
      el('span', { class: 'dim', text: t('ff.digest.visitors', { n: fmtNumber(w.visitors) }) }),
      el('span', { class: 'ff-why', text: w.complaint || t('ff.digest.noComplaint') }),
    ]));
    const reached = d.reason === 'goal' && goal;
    m.body.append(...[
      el('div', { class: `ff-reason ff-${d.reason}`, text: t(`ff.stop.${d.reason}`, { ...(d.params || {}), name: d.params?.name || goalName(goal) }) }),
      rows.length ? el('div', { class: 'ff-rows' }, rows) : null,
      el('div', { class: 'hint', text: t('ff.digest.cash', { money: fmtMoney(Math.round(game.state.money)) }) }),
      el('div', { class: 'row-end' }, [
        d.last ? el('button', { class: 'btn', text: t('ff.digest.report'), onclick: () => {
          // the full report of the last week instead: closing it starts the next week (reportModal)
          if (game.state.time.phase === 'night') went = true;
          m.close();
          game.ui?.report?._enqueue?.({ type: 'night', data: d.last });
        } }) : null,
        reached ? el('button', { class: 'btn', text: t('tutorial.showMe'), onclick: () => { m.close(); showGoalTool(game); } }) : null,
        el('button', { class: 'btn btn-primary', text: t('ff.digest.continue'), onclick: () => m.close() }),
      ]),
    ].filter(Boolean));
  });
}
