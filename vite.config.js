import { defineConfig } from 'vite';
import { pwaPlugin } from './tools/pwa-plugin.mjs';

export default defineConfig({
  base: './',
  build: { target: 'es2020', chunkSizeWarningLimit: 1500 },
  // offline play: writes dist/sw.js (service worker + precache list), see src/pwa/
  plugins: [pwaPlugin()],
  // lets a Cloudflare quick tunnel (*.trycloudflare.com) reach `vite preview`
  preview: { port: 4173, strictPort: true, allowedHosts: ['.trycloudflare.com'] },
});
