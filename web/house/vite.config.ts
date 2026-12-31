import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;
export default defineConfig({
  root,
  base: './',
  publicDir: false,
  server: { host: '127.0.0.1', port: 7230, strictPort: true },
  preview: { host: '127.0.0.1', port: 7231, strictPort: true },
  plugins: [
    {
      name: 'demo-wall-slots',
      enforce: 'pre',
      resolveId(source, importer) {
        if (importer?.endsWith('/src/routes/home.tsx') && source === '@app/design') {
          return resolve(root, 'demo/phone-today.tsx');
        }
        if (importer?.endsWith('/src/routes/today.tsx') && (source === '@app/design' || source === './wall-view')) {
          return resolve(root, 'demo/wall.tsx');
        }
        return null;
      },
    },
    react(), tailwindcss(),
    {
      name: 'portable-preview',
      // No module fetch or crossorigin attribute when opened from a local folder.
      apply: 'build',
      transformIndexHtml: { order: 'post', handler: html => html.replace('type="module"', 'defer').replaceAll(' crossorigin', '') },
      generateBundle() {
        for (const file of ['AtkinsonHyperlegibleNext-OFL.txt', 'Fraunces-OFL.txt', 'IBMPlexMono-OFL.txt']) {
          const dir = file.startsWith('IBM') ? 'demo/fonts' : '../design/src/fonts';
          this.emitFile({ type: 'asset', fileName: file, source: readFileSync(resolve(root, dir, file)) });
        }
      },
    },
  ],
  // The imported API client constructs absolute Requests. file: has no origin.
  // Every Request is answered by demoFetch within the page.
  define: process.env.VITEST ? {} : { 'window.location.origin': JSON.stringify('https://example.test') },
  build: { cssCodeSplit: false, modulePreload: false, assetsInlineLimit: 0, sourcemap: false, rolldownOptions: { output: { format: 'iife' } } },
  test: { include: ['src/*.test.ts', 'src/*.test.tsx'], environment: 'node' },
});
