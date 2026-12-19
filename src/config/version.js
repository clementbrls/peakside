// Game version (package.json "version"), injected at build time by vite.config.js (`define`). Plain Node (tools/)
// has no such constant: 'dev' there.
/* global __APP_VERSION__ */
export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
/** "Report a bug" (Settings > Credits, pause menu): a new GitHub issue */
export const ISSUES_URL = 'https://github.com/clementbrls/peakside/issues/new';
