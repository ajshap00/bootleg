import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

/** Dev server: serve the stream overlay's own entry at /overlay, as the backend does in production. */
function overlayRoute(): Plugin {
  return {
    name: 'bootleg-overlay-route',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url && /^\/overlay\/?(\?|$)/.test(req.url)) req.url = req.url.replace(/^\/overlay\/?/, '/overlay.html');
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker(), overlayRoute()],
  server: {
    host: true,
    proxy: {
      '/api': { target: process.env.BOOTLEG_API ?? 'http://127.0.0.1:8000', changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 800,
    // Second page: the stream overlay (/overlay), kept apart from the app bundle.
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        overlay: fileURLToPath(new URL('./overlay.html', import.meta.url)),
      },
    },
  },
});
