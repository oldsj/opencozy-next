import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const root = import.meta.dirname;
export default defineConfig({
  root,
  publicDir: false,
  plugins: [
    react(), tailwindcss(),
    {
      name: 'font-licenses',
      generateBundle() {
        for (const fileName of ['AtkinsonHyperlegibleNext-OFL.txt', 'Fraunces-OFL.txt']) {
          const source = readFileSync(resolve(root, '../../design/src/fonts', fileName));
          this.emitFile({ type: 'asset', fileName, source });
        }
      },
    },
  ],
  build: { outDir: '../dist-joined', emptyOutDir: true, assetsInlineLimit: 0 },
});
