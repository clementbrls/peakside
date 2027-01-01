// Objective card (F1): always-visible current goal, top-left under the HUD. Compact: the next mission to act on
// (objectives.currentMission), what the next star still needs in words (starNeeds.js; one line on phones, tap to open), its progress and reward, the contextual tip, the hint buttons ("Montre-moi"... world
// hints from src/entities/hints.js) and an "All objectives" button that opens the resort's Objectives tab (description,
// next star, every mission: ui/stationPanel.js, which offers the same buttons through actionState() / act()).
// Celebrates completed missions (check mark, reward count-up) then slides to the next one. New games: welcome toast, camera on the village, clock paused, card pulse
// (once per save: state.tutorial.seen). Collapsible (remembered in localStorage).
//
// Mounted by UISystem's constructor (`new ObjectiveCard(game, this)`): it mounts itself once ui.init() has built the
// overlay root and runs its own requestAnimationFrame loop (stops by itself when the overlay is removed).
import { el, fmtMoney } from './dom.js';
import { bar } from './kit.js';
import { icon } from './icons.js';
import { t, onLangChange } from '../core/i18n.js';
import { HintSystem, hintSpec } from '../entities/hints.js';
import { isCompact } from './layout.js';
import { starNeeds } from './starNeeds.js';

const COLLAPSE_KEY = 'peakside.objCard.collapsed';
const REFRESH = 0.25;            // s between data refreshes
const CELEBRATE_MS = 2600;       // check mark + reward count-up
const COUNT_MS = 900;
const SLIDE_MS = 320;
const WELCOME_MS = 30000;
// tutorial steps: when "Montre-moi" was used for one of these, the next step's hint shows up by itself
const CHAIN = new Set(['firstLift', 'firstPiste', 'firstSkiers', 'firstFood']);
const FLAG_SVG = '<svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/></svg>';

function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }

export class ObjectiveCard {
  /**
   * @param {object} game shared runtime context
   * @param {object} ui the UISystem (its `root` exists after ui.init())
   */
  constructor(game, ui) {
    this.game = game;
    this.ui = ui;
    this.root = null;
    this._loaded = false;
    this._queue = [];
    this._celebrating = false;
    this._chainNext = false;
    this._acc = REFRESH;
    this._last = 0;
    this._sig = '';
    this._btnSig = '';
    this._tries = 0;
    this._timers = [];
    this._disposed = false;
    this._offs = [
      game.events.on('game:loaded', () => { this._loaded = true; }),
      game.events.on('mission:done', (p) => this._onDone(p)),
    ];
    this._loop = (now) => this._frame(now);
    game.objectiveCard = this;   // the Objectives tab shares the hint buttons (actionState / act)
    // createGame() runs ui.init() synchronously right after the constructors: mount once it is done
    queueMicrotask(() => this._mount());
  }

  // ------------------------------------------------------------------ mount / DOM
  _mount() {
    if (this._disposed) return;
    const host = this.ui.root;
    if (!host) {
      if (++this._tries < 60) requestAnimationFrame(() => this._mount());
      return;
    }
    const g = this.game;
    this.hints = g.hints || (g.hints = new HintSystem(g));
    this._buildDom();
    (host.querySelector('.left-stack') || host).prepend(this.root);
    this._setCollapsed(lsGet(COLLAPSE_KEY) === '1', false);
    this._offs.push(onLangChange(() => { this._sig = ''; this._starSig = ''; this._btnSig = ''; this._texts(); this._refresh(); }));
    // phones: the open card covers a good part of the screen, so it folds to its title line while a build tool is
    // in use and opens again when the player goes back to "Select" (not saved: the player's own choice stays)
    this._offs.push(g.events.on('tool:changed', ({ id }) => {
      if (id !== 'select') {
        if (isCompact() && !this.collapsed) { this._autoFolded = true; this._setCollapsed(true, false); }
      } else if (this._autoFolded) { this._autoFolded = false; this._setCollapsed(false, false); }
    }));
    this._offs.push(g.events.on('ui:needRoom', () => { if (isCompact() && !this.collapsed) { this._autoFolded = true; this._setCollapsed(true, false); } })); // a toast needs the room
    // phones: the objective card and the feed never are open together (they would overlap)
    this._offs.push(g.events.on('ui:feedOpened', () => { if (isCompact() && !this.collapsed) { this._autoFolded = true; this._setCollapsed(true, false); } }));
    this._texts();
    this._refresh();
    this._firstRun();
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._loop);
  }

  _buildDom() {
    this.stepEl = el('span', { class: 'obj-step' });
    this.miniEl = el('span', { class: 'obj-mini' });
    this.toggleBtn = el('button', { class: 'icon-btn obj-toggle', onclick: (e) => { e.stopPropagation(); this._setCollapsed(!this.collapsed, true); }, html: icon('chevron', 18) });
    this.head = el('div', { class: 'obj-head', onclick: () => { if (this.collapsed) this._setCollapsed(false, true); } }, [
      el('span', { class: 'obj-flag', html: FLAG_SVG }), this.stepEl, this.miniEl, this.toggleBtn,
    ]);

    this.titleEl = el('div', { class: 'obj-title' });
    this.bar = bar({ className: 'obj-bar' });
    this.rewardEl = el('span', { class: 'obj-reward' });
    this.tipEl = el('div', { class: 'obj-tip' });
    this.btnShow = el('button', { class: 'btn btn-small btn-primary obj-show', onclick: () => this._showMe() });
    this.btnBuild = el('button', { class: 'btn btn-small btn-primary obj-build', onclick: () => this._build() });
    this.btnSelf = el('button', { class: 'btn btn-small obj-self', onclick: () => this._manual() });
    this.btnPlay = el('button', { class: 'btn btn-small btn-primary obj-play', onclick: () => this._play() });
    this.btnHide = el('button', { class: 'btn btn-small obj-hide', onclick: () => this._hideHint() });
    this.actions = el('div', { class: 'obj-actions' }, [this.btnPlay, this.btnShow, this.btnBuild, this.btnSelf, this.btnHide]);
    this.btnMore = el('button', { class: 'obj-more', type: 'button', onclick: () => {
      this.game.events.emit('ui:open', { panel: 'station', tab: 'objectives' });
      this.game.events.emit('sfx', { name: 'click' });
    } });
    // what the next star still needs, in words: the whole list on wide screens, one line that opens on phones
    this.starTitle = el('div', { class: 'obj-star-title' });
    this.starMini = el('button', { class: 'obj-star-mini', type: 'button', 'aria-expanded': 'false', onclick: () => {
      const open = this.starEl.classList.toggle('open');
      this.starMini.setAttribute('aria-expanded', String(open));
      this.game.events.emit('sfx', { name: 'click' });
    } });
    this.starList = el('ul', { class: 'obj-star-list' });
    this.starEl = el('div', { class: 'obj-star' }, [this.starTitle, this.starMini, this.starList]);
    this.starEl.hidden = true;
    this.slide = el('div', { class: 'obj-slide' }, [
      this.titleEl,
      el('div', { class: 'obj-prog' }, [this.bar.root, this.rewardEl]),
      this.tipEl, this.actions,
    ]);

    this.celeLabel = el('div', { class: 'obj-cele-label' });
    this.celeReward = el('div', { class: 'obj-cele-reward' });
    this.celeTitle = el('div', { class: 'obj-cele-title' });
    this.cele = el('div', { class: 'obj-cele' }, [
      el('div', { class: 'obj-cele-check', html: icon('check', 30) }),
      el('div', { class: 'obj-cele-text' }, [this.celeTitle, this.celeLabel]),
      this.celeReward,
    ]);
    this.welcomeEl = el('div', { class: 'obj-welcome' });
    this.welcomeEl.hidden = true;

    this.body = el('div', { class: 'obj-body' }, [el('div', { class: 'obj-main' }, [this.slide, this.cele]), this.starEl, this.btnMore, this.welcomeEl]);
    this.root = el('div', { class: 'panel obj-card' }, [this.head, this.body]);
    this.root.addEventListener('animationend', (e) => { if (e.animationName === 'objPulse') this.root.classList.remove('obj-pulse'); });
  }

  _texts() {
    this.btnShow.textContent = t('tutorial.showMe');
    this.btnHide.textContent = t('tutorial.hide');
    this.btnPlay.textContent = t('tutorial.play');
    this.btnMore.textContent = t('tutorial.card.more');
    this.celeTitle.textContent = t('tutorial.card.done');
    this.toggleBtn.title = t(this.collapsed ? 'tutorial.card.expand' : 'tutorial.card.collapse');
    this.toggleBtn.setAttribute('aria-label', this.toggleBtn.title);
    if (!this.welcomeEl.hidden) this.welcomeEl.textContent = t('tutorial.welcomeCard');
  }

  /** folds the card to its title line (the left column is full: ui.js _fitLeft), once (the player may open it again);
   *  false when there is nothing to fold */
  fold() {
    if (this._disposed || this._fitFolded || this.collapsed || !this.root?.isConnected) return false;
    this._fitFolded = true;
    this._setCollapsed(true, false);
    return true;
  }

  _setCollapsed(on, save) {
    this.collapsed = !!on;
    this.root.classList.toggle('collapsed', this.collapsed);
    this.toggleBtn.title = t(this.collapsed ? 'tutorial.card.expand' : 'tutorial.card.collapse');
    this.toggleBtn.setAttribute('aria-label', this.toggleBtn.title);
    if (!on && save && isCompact()) this.game.events.emit('ui:objOpened');
    if (save) {
      this._autoFolded = false; // the player decided: no automatic re-open
      lsSet(COLLAPSE_KEY, this.collapsed ? '1' : '0');
      this.game.events.emit('sfx', { name: 'click' });
    }
  }

  // ------------------------------------------------------------------ first run (new game)
  _firstRun() {
    const g = this.game, s = g.state;
    if (s.tutorial && s.tutorial.seen) return;
    const fresh = !this._loaded && s.time.season === 1 && s.time.day === 1 && !(s.lifts || []).length && !(s.pistes || []).length;
    s.tutorial = Object.assign({}, s.tutorial, { seen: true });
    if (!fresh) return;
    // calm start: the clock waits until the player has built something (mission "first skiers" starts it)
    g.clock?.setSpeed?.(0);
    const home = (s.buildings || []).find((b) => b.type === 'home') || g.map.home;
    if (home && g.cameraCtl?.focus) g.cameraCtl.focus(home.x, home.z - 40, 300);
    this.root.classList.add('obj-pulse');
    this.welcomeEl.hidden = false;
    this.welcomeEl.textContent = t('tutorial.welcomeCard');
    this._later(() => { this.welcomeEl.hidden = true; }, WELCOME_MS);
  }

  // ------------------------------------------------------------------ loop
  _frame(now) {
    if (this._disposed) return;
    if (!this.root.isConnected) { this.dispose(); return; }
    this._raf = requestAnimationFrame(this._loop);
    const dt = Math.min(0.1, Math.max(0, (now - this._last) / 1000));
    this._last = now;
    try {
      this.hints?.update(dt);
      if (this._count) this._tickCount(now);
      this._acc += dt;
      if (this._acc >= REFRESH) { this._acc = 0; this._refresh(); }
    } catch (e) {
      if (!this._err) { this._err = true; console.error('[objectiveCard]', e); }
    }
  }

  _current() {
    return this.game.objectives?.currentMission?.() || null;
  }

  _refresh() {
    const cur = this._current();
    // hints belong to one mission: drop them when it is no longer the current one
    if (this.hints?.active && (!cur || this.hints.missionId !== cur.mission.id) && !this._celebrating) this.hints.clear();
    if (!this._celebrating) this._renderMission(cur);
    this._renderButtons(cur);
    this._renderStar();
  }

  /** the next star in words; not during the very first steps (nothing can be read into it before the first skiers) */
  _renderStar() {
    const n = this.game.state.missions.firstSkiers ? starNeeds(this.game) : null;
    const sig = n ? [n.title, n.mini, ...n.items].join('|') : '';
    if (sig === this._starSig) return;
    this._starSig = sig;
    this.starEl.hidden = !n;
    if (!n) return;
    this.starTitle.textContent = n.title;
    this.starMini.textContent = n.mini;
    this.starMini.disabled = !n.items.length;
    this.starList.replaceChildren(...n.items.map((text) => el('li', { text })));
  }

  _renderMission(cur) {
    if (!cur) {
      const sig = 'all';
      if (this._sig === sig) return;
      this._sig = sig;
      this.stepEl.textContent = t('mission.title');
      this.miniEl.textContent = t('tutorial.card.allDone');
      this.titleEl.textContent = t('tutorial.card.allDone');
      this.bar.set(1, 'var(--good)');
      this.rewardEl.textContent = '';
      this.rewardEl.hidden = true;
      return;
    }
    const m = cur.mission;
    const pct = Math.round(m.progress * 100);
    const sig = `${m.id}|${pct}|${m.reward}|${cur.step}`;
    if (this._sig === sig) return;
    this._sig = sig;
    const label = t(m.labelKey, m.labelParams);
    this.stepEl.textContent = t('tutorial.card.step', { n: cur.step, total: cur.total });
    this.miniEl.textContent = label;
    this.titleEl.textContent = label;
    this.bar.set(Math.max(0.03, m.progress), m.progress >= 1 ? 'var(--good)' : 'var(--accent)');
    this.rewardEl.hidden = !(m.reward > 0);
    this.rewardEl.textContent = m.reward > 0 ? `+${fmtMoney(m.reward)}` : '';
  }

  /** contextual tip: the active suggestion's note, or the clock / network state for the "first skiers" step */
  _tip(cur) {
    const h = this.hints?.active;
    if (h && h.tipKey) return t(h.tipKey, h.tipParams || undefined);
    if (!cur) return '';
    const g = this.game, id = cur.mission.id;
    if (id === 'firstPiste' && cur.mission.progress > 0 && cur.mission.progress < 1) return t('tutorial.tip.half');
    if (id === 'firstSkiers') {
      const conn = g.graph?.connectedPisteLength?.() || [0, 0, 0, 0];
      if (!(conn[0] + conn[1] + conn[2] + conn[3] > 0)) return t('tutorial.tip.noNetwork');
      if (g.clock?.paused && g.state.time.speed === 0) return t('tutorial.tip.paused');
      if (g.state.time.minutes >= 12 * 60 + 20 && !(g.state.stats.today.visitors > 0)) return t('tutorial.tip.afternoon');
      if (g.skiers?.presentCount?.() > 0 || g.state.stats.today.visitors > 0) return t('tutorial.tip.waiting');
    }
    if (h && h.howKey) return t(h.howKey, h.howParams || undefined);
    return '';
  }

  /**
   * Tip and hint buttons for the current mission (this card and the Objectives tab).
   * @returns {{cur:object|null, tip:string, hint:boolean, sig:string, actions:{id:string, label:string, primary?:boolean, disabled?:boolean}[]}}
   */
  actionState() {
    const g = this.game, h = this.hints?.active;
    const cur = this._current();
    const id = cur?.mission.id || '';
    const spec = cur ? hintSpec(id) : null;
    const paused = g.state.time.speed === 0;
    const showPlay = id === 'firstSkiers' && paused && g.state.time.phase === 'day';
    const tip = this._celebrating ? '' : this._tip(cur);
    const buildable = !!(h && (h.kind === 'lift' || h.kind === 'upgrade' || h.kind === 'piste' || h.kind === 'building') && h.ok);
    const actions = [];
    if (showPlay) actions.push({ id: 'play', label: t('tutorial.play'), primary: true });
    // "Montre-moi" when no hint is shown (kept for the time step only when the clock already runs)
    if (cur && !h && !(spec?.kind === 'time' && showPlay)) actions.push({ id: 'show', label: spec?.kind === 'panel' ? t('tutorial.openPanel') : t('tutorial.showMe'), primary: true, panel: spec?.kind === 'panel' });
    if (buildable) actions.push({ id: 'build', label: t(h.kind === 'upgrade' ? 'tutorial.upgradeHere' : 'tutorial.buildHere', { cost: fmtMoney(h.cost || 0) }), primary: true, disabled: !h.canBuild });
    if (h && h.canManual) actions.push({ id: 'manual', label: t(h.kind === 'building' ? 'tutorial.placeMyself' : h.kind === 'upgrade' ? 'tutorial.newInstead' : 'tutorial.doItMyself') });
    if (h && h.kind !== 'panel') actions.push({ id: 'hide', label: t('tutorial.hide') });
    const sig = [id, !!h, h?.canBuild, h?.cost, h?.canManual, h?.kind, showPlay, tip, this._celebrating, spec?.kind].join('|');
    return { cur, tip, hint: !!h, sig, actions };
  }

  /** runs one of the actionState() buttons ('play' | 'show' | 'build' | 'manual' | 'hide') */
  act(id) {
    const fn = { play: () => this._play(), show: () => this._showMe(), build: () => this._build(), manual: () => this._manual(), hide: () => this._hideHint() }[id];
    fn?.();
  }

  _renderButtons() {
    const st = this.actionState();
    if (st.sig === this._btnSig) return;
    this._btnSig = st.sig;
    this.tipEl.textContent = st.tip;
    this.tipEl.hidden = !st.tip;
    this.root.classList.toggle('hint-on', st.hint);
    const by = Object.fromEntries(st.actions.map((a) => [a.id, a]));
    const put = (btn, a) => { btn.hidden = !a; if (a) { btn.textContent = a.label; btn.disabled = !!a.disabled; } };
    put(this.btnPlay, by.play); put(this.btnShow, by.show); put(this.btnBuild, by.build); put(this.btnSelf, by.manual); put(this.btnHide, by.hide);
  }

  // ------------------------------------------------------------------ actions
  _showMe() {
    const cur = this._current();
    if (!cur) return;
    this.game.events.emit('sfx', { name: 'click' });
    this.hints.show(cur.mission.id);
    this._btnSig = '';
    this._refresh();
  }

  _hideHint() {
    this.hints?.clear();
    this.game.events.emit('sfx', { name: 'click' });
    this._btnSig = '';
    this._refresh();
  }

  _build() {
    const id = this.hints?.build();
    if (id != null) this._chainNext = true; // keep guiding: the next step's hint follows the celebration
    this._btnSig = '';
    this._refresh();
  }

  _manual() {
    this.game.events.emit('sfx', { name: 'click' });
    this.hints?.manual();
  }

  _play() {
    const g = this.game;
    g.clock?.setSpeed?.(1);
    g.events.emit('sfx', { name: 'click' });
    this._btnSig = '';
    this._refresh();
  }

  // ------------------------------------------------------------------ celebration
  _onDone(p) {
    if (!p || this._disposed) return;
    if (this.hints?.missionId === p.id) {
      if (this.hints.active) this._chainNext = true;
      this.hints.clear();
    }
    if (!CHAIN.has(p.id)) this._chainNext = false;
    this._queue.push(p);
    if (!this._celebrating && this.root) this._celebrateNext();
  }

  _celebrateNext() {
    const item = this._queue.shift();
    if (!item || this._disposed) {
      this._celebrating = false;
      this._sig = ''; this._btnSig = '';
      this._refresh();
      if (this._chainNext) {
        this._chainNext = false;
        const cur = this._current();
        if (cur && !this.collapsed && hintSpec(cur.mission.id).kind !== 'panel') this._showMe();
      }
      return;
    }
    this._celebrating = true;
    this.welcomeEl.hidden = true;
    const list = this.game.objectives?.missions?.() || [];
    const m = list.find((x) => x.id === item.id);
    this.celeLabel.textContent = t(`mission.${item.id}`, m?.labelParams);
    this.celeReward.textContent = item.reward > 0 ? `+${fmtMoney(0)}` : '';
    this._count = item.reward > 0 ? { from: performance.now(), to: item.reward } : null;
    this._btnSig = '';
    this._renderButtons();
    if (this.collapsed) {
      this.root.classList.add('flash');
      this._later(() => { this.root.classList.remove('flash'); this._celebrateNext(); }, 1400);
      return;
    }
    this.root.classList.remove('obj-in', 'obj-out');
    this.root.classList.add('celebrate');
    this._later(() => {
      this.root.classList.add('obj-out');
      this._later(() => {
        this.root.classList.remove('celebrate', 'obj-out');
        this._sig = '';
        this._renderMission(this._current());
        this.root.classList.add('obj-in');
        this._later(() => { this.root.classList.remove('obj-in'); this._celebrateNext(); }, SLIDE_MS);
      }, SLIDE_MS);
    }, this._queue.length ? CELEBRATE_MS * 0.55 : CELEBRATE_MS); // several at once (e.g. an old save): quicker
  }

  _tickCount(now) {
    const c = this._count;
    const f = Math.min(1, (now - c.from) / COUNT_MS);
    const e = 1 - Math.pow(1 - f, 3);
    this.celeReward.textContent = `+${fmtMoney(Math.round((c.to * e) / 10) * 10)}`;
    if (f >= 1) { this.celeReward.textContent = `+${fmtMoney(c.to)}`; this._count = null; }
  }

  _later(fn, ms) {
    const id = setTimeout(() => {
      this._timers = this._timers.filter((x) => x !== id);
      if (!this._disposed) fn();
    }, ms);
    this._timers.push(id);
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    cancelAnimationFrame(this._raf);
    for (const id of this._timers) clearTimeout(id);
    this._timers.length = 0;
    for (const off of this._offs) { try { off?.(); } catch (e) { /* bus may be cleared */ } }
    this._offs.length = 0;
    try { this.hints?.dispose(); } catch (e) { /* scene already disposed */ }
    if (this.game.hints === this.hints) this.game.hints = null;
    if (this.game.objectiveCard === this) this.game.objectiveCard = null;
    this.root?.remove();
  }
}
