import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

import { appName } from './scripts/app-name.ts';

// /sw.js: src/offline/worker.js with the list of this build's files, so the wall and a child's page
// open without a network.
const offlineWorker = (): Plugin => ({
  name: 'offline-worker',
  apply: 'build',
  generateBundle: {
    order: 'post',
    handler(_options, bundle) {
      // Cache only the entry and its static dependencies. The optional
      // Home import and its CSS must never be necessary to open a day.
      const files = ['/', '/favicon.svg'];
      const seen = new Set<string>();
      function include(name: string) {
        if (seen.has(name)) return;
        seen.add(name);
        files.push('/' + name);
        const file = bundle[name];
        if (file.type !== 'chunk') return;
        file.imports.forEach(include);
        file.viteMetadata?.importedCss.forEach(include);
        file.viteMetadata?.importedAssets.forEach(include);
      }
      for (const file of Object.values(bundle)) {
        if (file.type === 'chunk' && file.isEntry) include(file.fileName);
        if (file.type === 'asset' && file.fileName.endsWith('.ttf')) include(file.fileName);
      }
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
  define: appName,
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: `http://127.0.0.1:${process.env.API_PORT ?? '8080'}`, changeOrigin: true, ws: true },
      '^/(mcp|signin|device/session)(\\?|$)': `http://127.0.0.1:${process.env.API_PORT ?? '8080'}`,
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
    include: ['src/**/*.test.{ts,tsx}', 'demo/*.test.ts', 'design/src/**/*.test.{ts,tsx}'],
  },
});
