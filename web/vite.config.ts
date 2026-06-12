import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

// Vite root is web/. The build emits into ../public (served by the existing
// express.static in server.js). emptyOutDir:true is explicit so the out-of-root
// build never prompts (which would hang the automated `npm run build`).
//
// server.proxy is for `npm run dev` only: it forwards /api to the running
// server.js and proxies the WebSocket at the root so the dev server reaches the
// real backend. The production build talks to its own origin, so no proxy applies.
const ROOT = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: ROOT,
  plugins: [react()],
  base: '/',
  build: {
    outDir: '../public',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:3000', changeOrigin: true },
      // The app opens a WebSocket to the page origin (server.js upgrades any path
      // at the root). Proxy the upgrade to the backend during dev.
      '/socket': { target: 'ws://127.0.0.1:3000', ws: true },
      '^/$': { target: 'ws://127.0.0.1:3000', ws: true },
    },
  },
});
