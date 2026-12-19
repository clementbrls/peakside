import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { pwaPlugin } from './tools/pwa-plugin.mjs';

// the game version shown on the title screen and in the credits (src/config/version.js): package.json's, at build time
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  base: './',
  build: { target: 'es2020', chunkSizeWarningLimit: 1500 },
  define: { __APP_VERSION__: JSON.stringify(version) },
  // offline play: writes dist/sw.js (service worker + precache list), see src/pwa/
  plugins: [pwaPlugin()],
  // lets a Cloudflare quick tunnel (*.trycloudflare.com) reach `vite preview`
  preview: { port: 4173, strictPort: true, allowedHosts: ['.trycloudflare.com'] },
});
