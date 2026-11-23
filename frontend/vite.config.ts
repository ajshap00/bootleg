import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** Files from public/ the app shell needs offline (the build bundle lists everything else). */
const PUBLIC_SHELL = [
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icon-16.png',
  '/icon-32.png',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

/**
 * Emit /sw.js: sw/range.js + sw/sw.js with the build's file list and a version prepended.
 * The version changes whenever a built file name changes, so browsers install the new worker.
 */
function serviceWorker(): Plugin {
  const read = (name: string) => readFileSync(new URL(`./sw/${name}`, import.meta.url), 'utf8');
  return {
    name: 'bootleg-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((f) => !f.endsWith('.map')).map((f) => `/${f}`);
      const precache = [...new Set([...built, ...PUBLIC_SHELL])].sort();
      const range = read('range.js').replace(/^export /gm, '');
      const body = read('sw.js');
      const version = createHash('sha256').update(precache.join('\n')).update(range).update(body).digest('hex').slice(0, 12);
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `const VERSION = ${JSON.stringify(version)};\nconst PRECACHE = ${JSON.stringify(precache)};\n${range}\n${body}`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  server: {
    host: true,
    proxy: {
      '/api': { target: process.env.BOOTLEG_API ?? 'http://127.0.0.1:8000', changeOrigin: false },
    },
  },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 800 },
});
