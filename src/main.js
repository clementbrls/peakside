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

// ---------------------------------------------------------------- renderer
function createRenderer() {
  const q = QUALITY_PRESETS[quality];
  const canvas = document.createElement('canvas');
  canvas.id = 'game-canvas';
  app.insertBefore(canvas, uiRoot);
  const r = new THREE.WebGLRenderer({ canvas, antialias: q.antialias, powerPreference: 'high-performance' });
  r.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
  r.setSize(window.innerWidth, window.innerHeight);
  r.shadowMap.enabled = q.shadows > 0;
  r.shadowMap.type = THREE.PCFShadowMap;
  r.setClearColor(0xdff0ff);
  return r;
}

function destroyGame() {
  running = false;
  if (game) {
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
    onContinue: (state) => start(state, {}),
  });
}

function start(mapOrState, opts) {
  menu = null;
  const loading = el('div', { class: 'loading', text: t('ui.loading') });
  uiRoot.append(loading);
  // let the "loading" frame paint before the (synchronous) world generation
  requestAnimationFrame(() => setTimeout(() => {
    try {
      renderer = createRenderer();
      game = createGame(mapOrState, { renderer, quality, sandbox: opts?.sandbox, seed: opts?.seed, uiRoot });
      game.events.on('game:quit', () => openMenu());
      // pause menu -> Load / Import: tear the current game down and start the given saved state
      game.events.on('game:load', (st) => { if (st && typeof st === 'object') { destroyGame(); start(st, {}); } });
      window.__peakside = game; // handy for debugging in the console
      // dev panel "Carte": tear the game down and start a fresh one ({mapId, opts:{sandbox, seed}})
      game.events.on('game:new', (p) => { if (p && p.mapId) { destroyGame(); start(p.mapId, p.opts || {}); } });
      if (typeof mapOrState === 'object') game.events.emit('game:loaded');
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

function loop(now) {
  if (!running || !game) return;
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  game.update(dt);
  game.render();
}

// ---------------------------------------------------------------- global events
window.addEventListener('resize', () => game?.resize(window.innerWidth, window.innerHeight));

// first user gesture unlocks WebAudio
const unlock = () => {
  gestured = true;
  game?.audio?.unlock?.();
};
window.addEventListener('pointerdown', unlock, { passive: true });
window.addEventListener('keydown', unlock);

// pause when the tab is hidden, restore on return
document.addEventListener('visibilitychange', () => {
  if (!game) return;
  if (document.hidden) {
    if (game.state.time.speed > 0) { prevSpeed = game.state.time.speed; game.clock.setSpeed(0); autoPaused = true; }
  } else {
    last = performance.now();
    if (autoPaused && game.state.time.speed === 0) game.clock.setSpeed(prevSpeed);
    autoPaused = false;
  }
});

openMenu();
