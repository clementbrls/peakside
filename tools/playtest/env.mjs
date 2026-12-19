// Peakside — Node environment of the headless game (tools/playtest). Import it FIRST (before any src/ module):
//  1. module hooks: `.css` imports load as empty modules, and src/core/i18n.js gets its locale files through static
//     imports instead of Vite's import.meta.glob;
//  2. a minimal browser surface: document / window / localStorage / navigator / requestAnimationFrame. DOM elements
//     and 2D canvas contexts are inert stubs: the headless game never builds the UI, the audio, the input tools or
//     the camera (createGame({headless: true}), src/core/game.js), so the stubs only absorb the canvas textures and
//     labels that the entity systems make while they build their meshes.
//  3. the real-terrain assets are read from public/terrain on disk (tools/dem/node.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOCALES = path.join(ROOT, 'src/locales');

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default "";', shortCircuit: true };
    if (url.endsWith('/src/core/i18n.js')) {
      const r = nextLoad(url, context);
      let src = String(r.source);
      const imports = [], entries = [];
      let i = 0;
      for (const lang of fs.readdirSync(LOCALES).sort()) {
        const dir = path.join(LOCALES, lang);
        if (!fs.statSync(dir).isDirectory()) continue;
        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js')).sort()) {
          imports.push(`import __loc${i} from ${JSON.stringify(pathToFileURL(path.join(dir, f)).href)};`);
          entries.push(`${JSON.stringify(`../locales/${lang}/${f}`)}: __loc${i}`);
          i++;
        }
      }
      src = src.replace(/import\.meta\.glob\([^)]*\)/, `({${entries.join(', ')}})`);
      return { format: 'module', source: imports.join('\n') + '\n' + src, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

// ------------------------------------------------------------------ inert DOM
const STORE = Symbol('store');
/** an object that accepts anything: unknown properties are callable stubs, writes are kept, numbers read as 0 */
export function stub(init = {}) {
  const store = Object.assign(Object.create(null), init);
  const fn = function () {};
  return new Proxy(fn, {
    get(t, k) {
      if (k === STORE) return store;
      if (k in store) return store[k];
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === 'then' || typeof k === 'symbol') return undefined;   // never a thenable / iterable
      if (k === 'length') return 0;
      const s = stub();
      store[k] = s;
      return s;
    },
    set(t, k, v) { store[k] = v; return true; },
    has(t, k) { return k in store; },
    apply() { return stub(); },
    construct() { return stub(); },
  });
}

function element(tag) {
  const el = stub({ tagName: String(tag).toUpperCase(), style: stub(), dataset: {}, children: [], width: 300, height: 150, clientWidth: 1280, clientHeight: 720, isConnected: false });
  if (String(tag).toLowerCase() === 'canvas') {
    const ctx = stub({ measureText: (s) => ({ width: 7 * String(s || '').length, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }) });
    ctx.getImageData = (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, (w | 0) * (h | 0) * 4)) });
    ctx.createImageData = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, (w | 0) * (h | 0) * 4)) });
    el.getContext = () => ctx;
    el.toDataURL = () => 'data:,';
  }
  el.querySelector = () => null;
  el.querySelectorAll = () => [];
  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720, x: 0, y: 0 });
  return el;
}

class MemStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}

if (!globalThis.document) {
  const body = element('body');
  const documentElement = element('html');
  documentElement.lang = 'fr';
  globalThis.document = {
    createElement: element,
    createElementNS: (ns, tag) => element(tag),
    createTextNode: () => element('#text'),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
    body, head: element('head'), documentElement,
    hidden: true, visibilityState: 'hidden',
  };
  const win = globalThis;
  win.window = win;
  win.innerWidth = 1280; win.innerHeight = 720; win.devicePixelRatio = 1;
  win.addEventListener ??= () => {};
  win.removeEventListener ??= () => {};
  win.requestAnimationFrame ??= (f) => setTimeout(() => f(performance.now()), 16);
  win.cancelAnimationFrame ??= (id) => clearTimeout(id);
  win.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  win.getComputedStyle ??= () => stub();
  win.Image ??= class { constructor() { return element('img'); } };
  win.HTMLCanvasElement ??= class {};
  win.localStorage = new MemStorage();
  globalThis.localStorage.setItem('peakside.lang', 'fr');
}

// real-terrain maps: read the terrain assets from disk
await import('../dem/node.mjs');
