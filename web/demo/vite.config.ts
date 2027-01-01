import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { appName } from '../scripts/app-name.ts';

// `pnpm --dir web build:demo`: the click-through, in web/demo/dist. Relative addresses, so it works
// from any folder. The app's own build is web/vite.config.ts; this one never touches web/dist.
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  publicDir: '../public',
  plugins: [react(), tailwindcss()],
  define: appName,
  build: { assetsInlineLimit: 0, sourcemap: false, emptyOutDir: true },
});
