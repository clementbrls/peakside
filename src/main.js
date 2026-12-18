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
import { getSettings } from './core/save.js';
import { getMap } from './config/maps.js';
import { isProcedural, preloadMapTerrain, randomSeed } from './world/procgen.js';
import { hostGame, joinGame } from './net/index.js';
import { initPwa } from './pwa/pwa.js';
import { FramePacer, initPower, onPowerChange, pixelRatioCap } from './core/power.js';
import { applyPixelRatio } from './core/quality.js';
import './ui/power.css';

applyUiScale(getSettings().uiScale);   // GUI scale (settings)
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
  destroyGame();
  menu = showMainMenu(uiRoot, {
    quality,
    onQuality: (q) => { quality = q; try { localStorage.setItem(QUALITY_KEY, q); } catch (e) { /* ignore */ } },
    onStart: (mapId, opts) => start(mapId, opts),
    onContinue: (state, opts) => start(state, opts || {}),
    // multiplayer: join a friend's room, then start from the host's state (src/net)
    onJoin: (code) => joinGame(code).then(({ state, net }) => start(state, { net })),
  });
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
  try {
    // real-terrain maps: fetch this game's terrain crop first (one ~80 KB file), the rest is synchronous
    const base = getMap(loaded ? mapOrState.mapId : mapOrState);
    if (!loaded && isProcedural(base) && o.seed == null) o.seed = randomSeed();
    await preloadMapTerrain(base, loaded ? { seed: mapOrState.mapSeed, site: mapOrState.mapSite } : { seed: o.seed, site: o.site });
  } catch (e) {
    console.error(e);
    loading.textContent = `${t('ui.terrainError')} (${e && e.message ? e.message : e})`;
    loading.append(el('button', { class: 'btn', text: t('panel.back'), onclick: () => openMenu() }));
    return;
  }
  if (token !== startToken) return;
  const tFetch = performance.now() - t0;
  // let the "loading" frame paint before the (synchronous) world generation
  requestAnimationFrame(() => setTimeout(() => {
    try {
      quality = defaultQuality(); // may have been changed in game (settings panel)
      renderer = createRenderer();
      game = createGame(mapOrState, { renderer, quality, sandbox: o.sandbox, seed: o.seed, site: o.site, uiRoot, net: o.net || null });
      game.loadTimes = { fetchMs: Math.round(tFetch), totalMs: Math.round(performance.now() - t0) };
      game.events.on('game:quit', () => openMenu());
      // pause menu -> Load / Import: tear the current game down and start the given saved state
      game.events.on('game:load', (st) => { if (st && typeof st === 'object') { destroyGame(); start(st, {}); } });
      window.__peakside = game; // handy for debugging in the console
      game.pacer = pacer;
      // dev panel "Carte": tear the game down and start a fresh one ({mapId, opts:{sandbox, seed, site}})
      game.events.on('game:new', (p) => { if (p && p.mapId) { destroyGame(); start(p.mapId, p.opts || {}); } });
      if (loaded) game.events.emit('game:loaded');
      // multiplayer host (menu -> Multijoueur -> Héberger): open the room once the game runs
      if (o.mp === 'host') {
        const g0 = game;
        hostGame(g0).then((code) => g0.events.emit('ui:open', { panel: 'net', code })).catch((e) => {
          console.error(e);
          g0.events.emit('toast', { text: navigator.onLine === false ? 'net.err.offline' : 'net.err.hostFailed', kind: 'bad' });
        });
      }
      if (gestured) game.audio?.unlock?.();
      loading.remove();
      running = true;
      last = performance.now();
      requestAnimationFrame(loop);
    } catch (e) {
      console.error(e);
      loading.textContent = String(e && e.message ? e.message : e);
    }
  }, 30));
}

// frame pacing: the loop runs at the frame-rate cap while playing, at a few frames per second while the game is
// paused and nothing moves (src/core/power.js). dt is the real time since the last frame that ran.
function loop(now) {
  if (!running || !game) return;
  requestAnimationFrame(loop);
  if (!pacer.shouldRun(now, game)) return;
  game.frame = (game.frame || 0) + 1; // frames that ran (the money labels follow them, src/ui/fx.js)
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  game.update(dt);
  game.render();
}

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

// pause when the tab is hidden, restore on return
document.addEventListener('visibilitychange', () => {
  if (!game || game.net?.isGuest) return; // a guest's speed is the host's
  if (document.hidden) {
    if (game.state.time.speed > 0) { prevSpeed = game.state.time.speed; game.clock.setSpeed(0); autoPaused = true; }
  } else {
    last = performance.now();
    if (autoPaused && game.state.time.speed === 0) game.clock.setSpeed(prevSpeed);
    autoPaused = false;
  }
});

openMenu();
