import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// /sw.js: src/offline/worker.js with the list of this build's files, so the wall and a child's page
// open without a network.
const offlineWorker = (): Plugin => ({
  name: 'offline-worker',
  apply: 'build',
  generateBundle: {
    order: 'post',
    handler(_options, bundle) {
      const files = ['/', '/favicon.svg', ...Object.keys(bundle).filter((file) => file.startsWith('assets/')).map((file) => `/${file}`)];
      const source = readFileSync(new URL('src/offline/worker.js', import.meta.url), 'utf8');
      const version = createHash('sha256').update(source).update(files.join()).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.replace('__FILES__', () => JSON.stringify(files)).replace('__VERSION__', version) });
    },
  },
});

// In development Vite serves the app on :5173 and forwards /api, /signin and the link that opens a child's
// page to the server, so the browser sees one origin, as in production.
export default defineConfig({
  plugins: [react(), tailwindcss(), offlineWorker()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: `http://127.0.0.1:${process.env.API_PORT ?? '8080'}`, changeOrigin: true, ws: true },
      '^/(signin|device/session)(\\?|$)': `http://127.0.0.1:${process.env.API_PORT ?? '8080'}`,
    },
  },
  build: {
    // No inline scripts or styles, so the strict CSP holds; no source maps shipped.
    assetsInlineLimit: 0,
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
    // The old Account page (single sign-on) is out of the app and only waits to be deleted.
    exclude: ['src/routes/account.test.tsx'],
    include: ['src/**/*.test.{ts,tsx}', 'design/src/**/*.test.{ts,tsx}'],
  },
});
