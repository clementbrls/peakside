// UISystem: owns the DOM overlay for a running game (HUD, toolbar, toasts, info panel, report modals,
// dock panels, pause menu). Panels are opened through the `ui:open` event ({panel}) or game.ui.open(id).
import { el, panel, isTyping } from './dom.js';
import { Hud } from './hud.js';
import { Toolbar } from './toolbar.js';
import { Toasts } from './toast.js';
import { Journal } from './journal.js'; // resort log (news that does not pop up)
import { InfoPanel } from './infoPanel.js';
import { ReportModal } from './reportModal.js';
import { Fx } from './fx.js'; // F2 juice (floating money + star card)
import { ThoughtFeed } from './thoughtFeed.js';
import { Compass } from './compass.js'; // north / slope exposure, in the top bar
import { EventCard } from './eventCard.js'; // F4 daily events card
import { InvestorCard } from './investorCard.js'; // investor offers (src/sim/investors.js)
import { FinancePanel } from './financePanel.js';
import { BankPanel } from './bankPanel.js';
import { StationPanel } from './stationPanel.js';
import { ObjectiveCard } from './objectiveCard.js'; // F1 objective card + "Montre-moi" hints
import { Milestones } from './milestones.js'; // fanfare when the resort crosses a hidden threshold (renown, lift fleet)
import { openSettings } from './settingsPanel.js';
import { isDevEnabled, setDevEnabled, isDevHotkey } from './devMode.js'; // developer mode flag (the panel itself is loaded on demand)
import { openModal, confirmModal, modalCount, closeAllModals } from './kit.js';
import { buildSlotList, pickSaveFile } from './menu.js';
import { t, onLangChange } from '../core/i18n.js';
import { getMap } from '../config/maps.js';
import { saveGame, loadGame, exportToFile, attachAutosave, getSettings } from '../core/save.js';
import { NetChip, openNetPanel } from './netPanel.js';
import { FundingCard, openDigest } from './goal.js'; // build preview "missing X · ~N weeks" card, "advance to the goal" digest

const DOCKS = { station: StationPanel, finances: FinancePanel, bank: BankPanel };

export class UISystem {
  constructor(game) {
    this.game = game;
    this.panels = {};
    this.dock = null;
    this._holds = 0;
    this._pm = null;
    this.objective = new ObjectiveCard(game, this); // mounts itself after init()
  }

  init() {
    const { game } = this;
    this.root = el('div', { class: 'game-ui' });
    (game.uiRoot || document.getElementById('ui') || document.body).append(this.root);
    // the night-report preference is persisted separately from saves
    if (game.state.options) game.state.options.nightReport = getSettings().nightReport;
    this.journal = game.journal = new Journal(game);
    this.toasts = new Toasts(game, this.root);
    this.hud = new Hud(game, this.root);
    this.leftStack = el('div', { class: 'left-stack' }); // objective / event / investor cards stack here (no overlap)
    this.root.append(this.leftStack);
    this.compass = new Compass(game, this.hud.right); // after the weather chip (right group of the top bar)
    this.hud.watch(this.compass.root);
    this.toolbar = new Toolbar(game, this.root);
    this.info = new InfoPanel(game, this.root);
    this.report = new ReportModal(game, this.root);
    this.fx = new Fx(game, this.root); // F2 juice
    this.feed = new ThoughtFeed(game, this.root);
    this.eventCard = new EventCard(game, this.leftStack, this.root); // F4 daily events (cleans itself up with the root)
    this.investorCard = new InvestorCard(game, this.leftStack, this.root); // investor offers, stacked under the event card
    this._fitT = setInterval(() => this._fitLeft(), 500);
    this.milestones = new Milestones(game);
    this.funding = new FundingCard(game, this.root);
    for (const id of Object.keys(DOCKS)) this.registerPanel(id, () => this.toggleDock(id));
    this.registerPanel('menu', () => this._pauseMenu());
    this.netChip = new NetChip(game, this.root); // multiplayer room chip (hidden in solo)
    this.registerPanel('net', () => { if (!this._netOpen) { this._netOpen = openNetPanel(game, this.root); const c = this._netOpen.close; this._netOpen.close = () => { this._netOpen = null; c(); }; } });
    this._offAuto = attachAutosave(game);
    this._offs = [
      game.events.on('ui:open', ({ panel: p, tab }) => (tab ? this.openDockTab(p, tab) : this.open(p))),
      game.events.on('autosaved', () => this._flashSaved()),
      game.events.on('fastforward:digest', (d) => openDigest(game, this.root, d)),
      // a toast needs the room under the cards (phones): the offer and the event fold too (the objective and the feed
      // fold themselves)
      game.events.on('ui:needRoom', () => { this.investorCard?.fold?.(); this.eventCard?.fold?.(); }),
      onLangChange(() => { if (this.dock) { const id = this.dock.id; this.closeDock(); this.openDock(id); } }),
    ];
    this._onKey = (e) => this._key(e);
    window.addEventListener('keydown', this._onKey, true);
    if (isDevEnabled()) this._mountDev(false); // developer mode (persisted / ?dev): nothing is loaded when it is off
  }

  /** autosave: no toast, the Menu button gets a small green dot for a moment */
  _flashSaved() {
    const tb = this.toolbar?.root;
    if (!tb) return;
    tb.classList.add('saved');
    clearTimeout(this._savedT);
    this._savedT = setTimeout(() => tb.classList.remove('saved'), 1500);
  }

  rebuildFromState() { this.hud?.refresh(); }

  /** the left column (objective, event, investor cards) would run into the toolbar: fold one card per tick into its
   *  pill / title line, the investor offer first, then the event, then the objective */
  _fitLeft() {
    const s = this.leftStack;
    if (!s || s.offsetParent === null || s.scrollHeight <= s.clientHeight + 2) return;
    for (const c of [this.investorCard, this.eventCard, this.objective]) if (c?.fold?.()) return;
  }

  // ------------------------------------------------------------------ developer mode (src/ui/devPanel.js)
  /** turns the developer mode on / off (persisted in localStorage; Settings toggle). On: the panel is shown. */
  setDevMode(on) {
    setDevEnabled(!!on);
    if (on) this._mountDev(true); else this._unmountDev();
  }

  _mountDev(show) {
    if (this.dev) { if (show) this.dev.show(true); return; }
    if (this._devLoading) { this._devShow = this._devShow || show; return; }
    this._devLoading = true;
    this._devShow = show;
    import('./devPanel.js').then(({ DevPanel }) => {
      this._devLoading = false;
      if (!this.root?.isConnected || !isDevEnabled() || this.dev) return; // game closed / mode switched off meanwhile
      this.dev = new DevPanel(this.game, this.root);
      if (this._devShow) this.dev.show(true);
    }).catch((e) => { this._devLoading = false; console.error('[ui] dev panel failed', e); });
  }

  _unmountDev() {
    try { this.dev?.dispose(); } catch (e) { console.error('[ui] dev panel dispose', e); }
    this.dev = null;
  }

  /** register the opener of a panel id: station | finances | bank | menu | ... */
  registerPanel(id, openFn) { this.panels[id] = openFn; }

  open(panelId) {
    const fn = this.panels[panelId];
    if (fn) return fn();
    this.game.events.emit('toast', { text: t('ui.comingSoon'), kind: 'info' });
  }

  /**
   * Freeze / unfreeze the game clock for modals (reference counted).
   * @param {boolean} on
   */
  hold(on) {
    this._holds = Math.max(0, this._holds + (on ? 1 : -1));
    if (this.game.clock) this.game.clock.hold = this._holds > 0;
  }

  // ------------------------------------------------------------------ dock panels (station / finances / bank)
  toggleDock(id) {
    if (this.dock?.id === id) this.closeDock();
    else this.openDock(id);
  }

  /**
   * Opens a dock panel on one of its tabs (StationPanel.setTab); closes it when it already shows that tab.
   * @param {string} id e.g. 'station'
   * @param {string} tab e.g. 'objectives' | 'visitors'
   */
  openDockTab(id, tab) {
    if (this.dock?.id === id && this.dock.view?.tab === tab) { this.closeDock(); return; }
    if (this.dock?.id !== id) this.openDock(id);
    this.dock?.view?.setTab?.(tab);
  }

  openDock(id) {
    const Cls = DOCKS[id];
    if (!Cls) return;
    this.closeDock();
    const p = panel(t(Cls.titleKey()), { className: `dock dock-${id}`, closable: false });
    p.header.append(el('button', { class: 'icon-btn panel-close', 'aria-label': t('panel.close'), onclick: () => this.closeDock(), html: '&times;' }));
    this.root.append(p.root);
    let view = null;
    try { view = new Cls(this.game, p.body); } catch (e) { console.error(`[ui] panel ${id} failed`, e); }
    this.dock = { id, panel: p, view };
    this.root.classList.add('has-dock');
    this.toolbar?.buttons?.[`panel:${id}`]?.classList.add('open');
    view?.update?.(1);
  }

  closeDock() {
    if (!this.dock) return;
    const { id, panel: p, view } = this.dock;
    try { view?.dispose?.(); } catch (e) { console.error(e); }
    p.root.remove();
    this.toolbar?.buttons?.[`panel:${id}`]?.classList.remove('open');
    this.root.classList.remove('has-dock');
    this.dock = null;
  }

  // ------------------------------------------------------------------ keyboard
  _key(e) {
    if (isDevHotkey(e) && isDevEnabled()) { // F9 / Ctrl+Shift+D: show / hide the dev panel
      e.preventDefault();
      if (this.dev) this.dev.toggle(); else this._mountDev(true);
      return;
    }
    if (e.key !== 'Escape' || isTyping(e)) return;
    if (modalCount() > 0) return; // kit.js closes the topmost modal
    if (this.dock) { e.preventDefault(); e.stopImmediatePropagation(); this.closeDock(); return; }
    if (this.info?.isOpen) return; // the select tool clears the selection (and the info panel with it)
    if (this.game.tools?.active && this.game.tools.active !== 'select') return; // tools handle Esc themselves
    e.preventDefault();
    this._pauseMenu();
  }

  // ------------------------------------------------------------------ pause menu
  _pauseMenu() {
    if (this._pm) return;
    const { game } = this;
    const map = getMap(game.state.mapId);
    const m = openModal(this.root, { game, title: t('ui.menu.paused'), className: 'modal-pause', onClose: () => { this._pm = null; } });
    this._pm = m;
    const s = game.state.time;
    const btn = (key, fn, cls = '') => el('button', { class: `btn menu-btn ${cls}`, text: t(key), onclick: fn });
    m.body.append(
      el('div', { class: 'pause-sub', text: `${map ? t(map.nameKey) : ''} · ${t('panel.slot.when', { season: s.season, day: s.day })}` }),
      el('div', { class: 'menu-col' }, [
        btn('ui.menu.resume', () => m.close(), 'btn-primary'),
        btn('panel.menu.save', () => this._slotsModal('save')),
        btn('panel.menu.load', () => this._slotsModal('load')),
        btn('panel.menu.export', () => { exportToFile(game); game.events.emit('toast', { text: 'panel.exported', kind: 'good' }); }),
        btn('panel.menu.import', () => this._import()),
        btn('net.menu.title', () => { m.close(); this.open('net'); }),
        btn('panel.settings.title', () => openSettings(this.root, { game })),
        btn('ui.menu.backToMenu', () => confirmModal(this.root, {
          title: t('ui.menu.backToMenu'), text: t('panel.menu.quitConfirm'), okText: t('panel.menu.quit'), danger: true, game,
          onOk: () => { m.close(); game.events.emit('game:quit'); },
        })),
      ]),
    );
  }

  _slotsModal(mode) {
    const { game } = this;
    const m = openModal(this.root, { game, title: t(mode === 'save' ? 'panel.menu.save' : 'panel.menu.load'), className: 'modal-slots' });
    const holder = el('div');
    m.body.append(holder);
    const refresh = () => {
      holder.replaceChildren(buildSlotList({
        slots: mode === 'save' ? ['1', '2', '3'] : ['auto', 'mp', '1', '2', '3'], mode, parent: this.root, game, onChange: refresh,
        onPick: (slot, info) => {
          if (mode === 'save') {
            const doSave = () => {
              const ok = saveGame(game, slot);
              game.events.emit('toast', { text: ok ? 'panel.saved' : 'panel.saveFailed', kind: ok ? 'good' : 'bad' });
              game.events.emit('sfx', { name: ok ? 'cash' : 'error' });
              refresh();
            };
            if (info.exists) confirmModal(this.root, { title: t('panel.menu.save'), text: t('panel.menu.overwrite'), okText: t('panel.menu.save'), game, onOk: doSave });
            else doSave();
          } else {
            const st = loadGame(slot);
            if (!st) { game.events.emit('toast', { text: 'panel.import.invalid', kind: 'bad' }); return; }
            this._confirmLoad(st);
          }
        },
      }));
    };
    refresh();
    m.body.append(el('div', { class: 'row-end' }, el('button', { class: 'btn', text: t('panel.close'), onclick: () => m.close() })));
  }

  _confirmLoad(state) {
    const { game } = this;
    confirmModal(this.root, {
      title: t('panel.menu.load'), text: t('panel.menu.loadConfirm'), okText: t('panel.menu.load'), game, danger: true,
      onOk: () => game.events.emit('game:load', state),
    });
  }

  _import() {
    pickSaveFile()
      .then((st) => this._confirmLoad(st))
      .catch((e) => { if (e?.message !== 'cancel') this.game.events.emit('toast', { text: e?.message === 'outdated' ? 'panel.import.outdated' : 'panel.import.invalid', kind: 'bad' }); });
  }

  update(dt, simDt) {
    this.hud?.update(dt);
    this.compass?.update();
    this.info?.update(dt);
    try { this.dock?.view?.update?.(dt); } catch (e) { if (!this._dockErr) { this._dockErr = true; console.error('[ui] dock update', e); } }
  }

  dispose() {
    window.removeEventListener('keydown', this._onKey, true);
    clearInterval(this._fitT);
    this.netChip?.dispose();
    this.milestones?.dispose();
    this._unmountDev();
    this._offAuto?.();
    for (const off of this._offs || []) off();
    this.closeDock();
    this.info?.dispose();
    this.report?.dispose();
    this.fx?.dispose();
    this.feed?.dispose();
    this.compass?.dispose();
    this.hud?.dispose();
    this.toolbar?.dispose();
    this.funding?.dispose();
    this.toasts?.dispose();
    clearTimeout(this._savedT);
    this.journal?.dispose();
    if (this.game.journal === this.journal) this.game.journal = null;
    closeAllModals();
    if (this.game.clock) this.game.clock.hold = false;
    this.root?.remove();
  }
}
