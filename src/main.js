// Peakside bootstrap: menu -> createGame -> main loop.
import '@fontsource/nunito/400.css';
import '@fontsource/nunito/600.css';
import '@fontsource/nunito/700.css';
import '@fontsource/nunito/800.css';
import '@fontsource/nunito/900.css';
import './ui/style.css';
import * as THREE from 'three';
import { QUALITY_PRESETS } from './config/balance.js';
import { createGame } from './core/game.js';
import { t } from './core/i18n.js';
import { el } from './ui/dom.js';
import { showMainMenu, defaultQuality, QUALITY_KEY } from './ui/menu.js';
import { applyUiScale } from './ui/uiScale.js';
import { getSettings, autosaveNow, autoRotationVictim, exportStateToFile, AUTO_KEEP } from './core/save.js';
import { getMap } from './config/maps.js';
import { isProcedural, isResortMap, normalizeSite, preloadMapTerrain, randomSeed } from './world/procgen.js';
import { loadDomain, applyDomain } from './world/domain.js';
import { createState } from './core/state.js';
import { hostGame, joinGame } from './net/index.js';
import { initPwa, requestPersistence, setIdleCheck, updateIfIdle } from './pwa/pwa.js';
import { confirmModal } from './ui/kit.js';
import { showCrash, hideCrash, wasDismissed, noteError, isReportable, hasWebGL } from './ui/crash.js';
import { maybeStorageHint } from './ui/storageHint.js';
import { FramePacer, initPower, onPowerChange, pixelRatioCap } from './core/power.js';
import { applyPixelRatio } from './core/quality.js';
import './ui/power.css';

applyUiScale(getSettings().uiScale);   // GUI scale (settings)
setIdleCheck(() => !game && !!menu?.idle()); // a new version may reload the page (title screen only)
initPwa();                             // offline play / install (service worker in production builds)
initPower();                           // frame-rate cap, battery saver (src/core/power.js)
const app = document.getElementById('app');
const uiRoot = document.getElementById('ui');

let quality = defaultQuality();
let renderer = null;
let game = null;
let menu = null;
let running = false;
let last = 0;
let gestured = false;
let autoPaused = false;
let prevSpeed = 1;
const pacer = new FramePacer();        // which animation frames the loop runs (src/core/power.js)
// error net (ui/crash.js): `halted` stops the loop behind the "Oups" card; `tainted` = an exception happened since the
// player last chose to carry on: the leave saves below never write such a state over the last good autosave
let halted = false;
let tainted = false;
let lastLeaveAt = 0;

// ---------------------------------------------------------------- renderer
function createRenderer() {
  const q = QUALITY_PRESETS[quality];
  const canvas = document.createElement('canvas');
  canvas.id = 'game-canvas';
  app.insertBefore(canvas, uiRoot);
  const r = new THREE.WebGLRenderer({ canvas, antialias: q.antialias, powerPreference: 'high-performance' });
  r.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap(q.pixelRatio)));
  r.setSize(window.innerWidth, window.innerHeight);
  r.shadowMap.enabled = q.shadows > 0;
  r.shadowMap.type = THREE.PCFShadowMap;
  r.setClearColor(0xdff0ff);
  return r;
}

function destroyGame() {
  running = false;
  if (game) {
    try { game.net?.session.close(); } catch (e) { /* ignore */ } // leaving a multiplayer game leaves its room
    game.dispose();
    game = null;
  }
  if (renderer) {
    const canvas = renderer.domElement;
    renderer.dispose();
    renderer.forceContextLoss?.();
    canvas.remove();
    renderer = null;
  }
  uiRoot.replaceChildren();
  window.__peakside = null;
}

// ---------------------------------------------------------------- flow
function openMenu() {
  hideCrash();
  destroyGame();
  menu = showMainMenu(uiRoot, {
    quality,
    onQuality: (q) => { quality = q; try { localStorage.setItem(QUALITY_KEY, q); } catch (e) { /* ignore */ } },
    onStart: (mapId, opts) => start(mapId, opts),
    confirmStart: (opts, go, parent) => confirmRotation(opts, go, parent),
    onContinue: (state, opts) => start(state, opts || {}),
    // multiplayer: join a friend's room, then start from the host's state (src/net)
    onJoin: (code) => joinGame(code).then(({ state, net }) => start(state, { net })),
  });
  updateIfIdle(); // a version downloaded during the game that just ended
}

/** short label of a save: "<map> · Saison 2 · Semaine 5" */
function saveLabel(info) {
  const map = getMap(info.mapId);
  const site = info.mapSite ? ` · ${t(`map.stations.site.${info.mapSite}`)}` : '';
  return `${map ? t(map.nameKey) : info.mapId}${site} · ${t('panel.slot.when', { season: info.season, day: info.day })}`;
}

/** a new solo game would push the oldest autosave out of the rotation (core/saveCore.js AUTO_KEEP): say so first */
function confirmRotation(opts, go, parent) {
  const victim = opts && opts.mp ? null : autoRotationVictim(null);
  if (!victim) { go(); return; }
  confirmModal(parent || uiRoot, {
    title: t('ui.menu.newGame'), text: t('saves.rotation', { n: AUTO_KEEP, name: saveLabel(victim) }), okText: t('panel.menu.start'), onOk: go,
  });
}

// ---------------------------------------------------------------- leave saves
/**
 * Autosave when the player may be leaving: tab hidden, page closed, back to the menu, another game loaded. Same save as
 * the night one but at the current moment (mid-day included: the loader resumes the day, see simulation._resume).
 * Not for a multiplayer guest (the host's game: the guest keeps the night 'mp' save, docs/MULTIPLAYER.md), nor after
 * an exception the player has not chosen to carry on from.
 */
function leaveSave(reason) {
  const g = game;
  if (!g || g.net?.isGuest || tainted) return false;
  lastLeaveAt = performance.now();
  try { return autosaveNow(g, { reason }); } catch (e) { noteError(e, 'leave save'); return false; }
}

let startToken = 0;
async function start(mapOrState, opts) {
  menu = null;
  const token = ++startToken;
  const loading = el('div', { class: 'loading', text: t('ui.loading') });
  uiRoot.append(loading);
  const loaded = typeof mapOrState === 'object' && mapOrState !== null;
  const o = { ...(opts || {}) };
  const t0 = performance.now();
  let built = null; // sandbox on a real resort: a new state with its real lifts and pistes (src/world/domain.js)
  try {
    // real-terrain maps: fetch this game's terrain crop first (one ~80 KB file), the rest is synchronous
    const base = getMap(loaded ? mapOrState.mapId : mapOrState);
    if (!loaded && isProcedural(base) && o.seed == null) o.seed = randomSeed();
    await preloadMapTerrain(base, loaded ? { seed: mapOrState.mapSeed, site: mapOrState.mapSite } : { seed: o.seed, site: o.site });
    if (!loaded && o.built && o.sandbox && isResortMap(base)) {
      const domain = await loadDomain(normalizeSite(o.site));
      built = applyDomain(createState(base.id, { sandbox: true, site: o.site }), domain);
    }
  } catch (e) {
    console.error(e);
    loading.textContent = `${t('ui.terrainError')} (${e && e.message ? e.message : e})`;
    loading.append(el('button', { class: 'btn', text: t('panel.back'), onclick: () => openMenu() }));
    return;
  }
  if (token !== startToken) return;
  // no WebGL: a clear message and a way back, instead of the renderer's raw error
  if (!hasWebGL()) {
    loading.remove();
    showCrash({ kind: 'webgl', error: null, onBack: () => openMenu() });
    return;
  }
  const tFetch = performance.now() - t0;
  // let the "loading" frame paint before the (synchronous) world generation
  requestAnimationFrame(() => setTimeout(() => {
    try {
      quality = defaultQuality(); // may have been changed in game (settings panel)
      renderer = createRenderer();
      game = createGame(built || mapOrState, { built: !!built, renderer, quality, sandbox: o.sandbox, seed: o.seed, site: o.site, uiRoot, net: o.net || null });
      game.loadTimes = { fetchMs: Math.round(tFetch), totalMs: Math.round(performance.now() - t0) };
      game.events.on('game:quit', () => { leaveSave('quit'); openMenu(); });
      // pause menu -> Load / Import: autosave the current game, tear it down and start the given saved state
      game.events.on('game:load', (st) => {
        if (!st || typeof st !== 'object') return;
        if (st.gameId !== game?.state.gameId) leaveSave('load');
        destroyGame();
        start(st, {});
      });
      game.events.on('autosaved', (p) => {
        requestPersistence(); // first save of the page: ask the browser to keep our storage
        for (const d of p?.dropped || []) game?.events.emit('toast', { text: 'saves.dropped', params: { name: saveLabel(d) }, kind: 'info', ms: 6000 });
        if (game) maybeStorageHint(game); // iPhone / iPad outside the app: once, install or export
      });
      window.__peakside = game; // handy for debugging in the console
      game.pacer = pacer;
      // dev panel "Carte": tear the game down and start a fresh one ({mapId, opts:{sandbox, seed, site}})
      game.events.on('game:new', (p) => { if (p && p.mapId) { leaveSave('new'); destroyGame(); start(p.mapId, p.opts || {}); } });
      if (loaded) game.events.emit('game:loaded');
      // multiplayer host (menu -> Multiplayer -> Host a new game): open the room once the game runs
      if (o.mp === 'host') {
        const g0 = game;
        hostGame(g0).then((code) => g0.events.emit('ui:open', { panel: 'net', code })).catch((e) => {
          console.error(e);
          g0.events.emit('toast', { text: navigator.onLine === false ? 'net.err.offline' : 'net.err.hostFailed', kind: 'bad' });
        });
      }
      if (gestured) game.audio?.unlock?.();
      loading.remove();
      halted = false;
      tainted = false;
      running = true;
      last = performance.now();
      requestAnimationFrame(loop);
    } catch (e) {
      // the game could not be built (bad save, renderer...): calm card, the saved state can still be exported
      noteError(e, 'start');
      loading.remove();
      try { destroyGame(); } catch (x) { /* ignore */ }
      const st = loaded ? mapOrState : null;
      showCrash({
        kind: hasWebGL() ? 'start' : 'webgl', error: e, onBack: () => openMenu(),
        onExport: st ? () => { exportStateToFile(st); return true; } : null,
      });
    }
  }, 30));
}

// frame pacing: the loop runs at the frame-rate cap while playing, at a few frames per second while the game is
// paused and nothing moves (src/core/power.js). dt is the real time since the last frame that ran.
function loop(now) {
  if (!running || !game) return;
  requestAnimationFrame(loop);
  if (halted || !pacer.shouldRun(now, game)) return;
  game.frame = (game.frame || 0) + 1; // frames that ran (the money labels follow them, src/ui/fx.js)
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  try {
    game.update(dt);
    game.render();
  } catch (e) {
    gameError(e, 'loop');
  }
}

/**
 * An exception in the running game: stop the loop behind the "Oups" card (export, reload, carry on). An error the
 * player already carried on from comes back to the console only, unless it repeats in the loop (then the game
 * cannot run: the card again).
 */
function gameError(e, kind) {
  noteError(e, kind);
  if (kind !== 'loop' && wasDismissed(e)) return;
  if (!game) { showCrash({ kind: 'global', error: e, onContinue: () => {} }); return; }
  halted = true;
  tainted = true;
  const g = game;
  showCrash({
    kind, error: e,
    onExport: () => { exportStateToFile(g.state); return true; },
    onContinue: kind === 'loop' && wasDismissed(e) ? null : () => { halted = false; tainted = false; last = performance.now(); },
  });
}

// errors outside the loop (UI handlers, timers, promises): same card, filtered (isReportable)
window.addEventListener('error', (ev) => { if (isReportable(ev.error)) gameError(ev.error, 'global'); });
window.addEventListener('unhandledrejection', (ev) => { if (isReportable(ev.reason)) gameError(ev.reason, 'global'); });

// ---------------------------------------------------------------- global events
window.addEventListener('resize', () => game?.resize(window.innerWidth, window.innerHeight));
// battery saver switched (settings, or the laptop plugged in / unplugged in "auto"): pixel ratio of the running game
onPowerChange(() => { if (game) applyPixelRatio(game); });

// first user gesture unlocks WebAudio
const unlock = () => {
  gestured = true;
  game?.audio?.unlock?.();
};
window.addEventListener('pointerdown', unlock, { passive: true });
window.addEventListener('keydown', unlock);

// pause when the tab is hidden (after saving: the player may never come back, a phone may kill the tab), restore on return
document.addEventListener('visibilitychange', () => {
  if (!game) return;
  if (document.hidden) leaveSave('hidden');
  if (game.net?.isGuest) return; // a guest's speed is the host's
  if (document.hidden) {
    if (game.state.time.speed > 0) { prevSpeed = game.state.time.speed; game.clock.setSpeed(0); autoPaused = true; }
  } else {
    last = performance.now();
    if (autoPaused && game.state.time.speed === 0) game.clock.setSpeed(prevSpeed);
    autoPaused = false;
  }
});

// page closed or reloaded (usually right after 'hidden', which already saved)
window.addEventListener('pagehide', () => { if (performance.now() - lastLeaveAt > 1500) leaveSave('pagehide'); });

openMenu();
