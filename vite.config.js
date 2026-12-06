import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { target: 'es2020', chunkSizeWarningLimit: 1500 },
  // lets a Cloudflare quick tunnel (*.trycloudflare.com) reach `vite preview`
  preview: { port: 4173, strictPort: true, allowedHosts: ['.trycloudflare.com'] },
});
