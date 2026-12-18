// Minimal i18n. Locale files live in src/locales/<lang>/<module>.js (default export = flat object).
const modules = import.meta.glob('../locales/*/*.js', { eager: true, import: 'default' });

const dict = { fr: {}, en: {} };
for (const [path, obj] of Object.entries(modules)) {
  const m = /locales\/([a-z]+)\//.exec(path);
  if (!m || !obj) continue;
  const lang = m[1];
  dict[lang] = Object.assign(dict[lang] || {}, obj);
}

export const LANGS = ['fr', 'en'];
const STORAGE_KEY = 'peakside.lang';
const listeners = new Set();

function detect() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && LANGS.includes(saved)) return saved;
  } catch (e) { /* ignore */ }
  const nav = (typeof navigator !== 'undefined' && (navigator.language || '')) || 'en';
  return nav.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

let lang = detect();
if (typeof document !== 'undefined') document.documentElement.lang = lang;

export function getLang() {
  return lang;
}

export function setLang(l) {
  if (!LANGS.includes(l) || l === lang) return;
  lang = l;
  try { localStorage.setItem(STORAGE_KEY, l); } catch (e) { /* ignore */ }
  if (typeof document !== 'undefined') document.documentElement.lang = l;
  for (const fn of [...listeners]) fn(l);
}

/** subscribe to language changes; returns unsubscribe */
export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function hasKey(key) {
  return key in dict[lang] || key in dict.en || key in dict.fr;
}

// touch screens: a key may have a "<key>@touch" variant ("Touchez…" instead of "Cliquez…"), used automatically
const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** Translate `key`, interpolating {param} placeholders. Falls back en -> fr -> the key itself. */
export function t(key, params) {
  let s;
  if (TOUCH) { const k = `${key}@touch`; s = dict[lang][k]; if (s === undefined) s = dict.en[k]; }
  if (s === undefined) s = dict[lang][key];
  if (s === undefined) s = dict.en[key];
  if (s === undefined) s = dict.fr[key];
  if (s === undefined) s = key;
  if (params && typeof s === 'string' && s.indexOf('{') >= 0) {
    s = s.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? params[k] : m));
  }
  return s;
}
