/* Bootleg service worker. Hand-written; the build (bootleg-sw plugin in vite.config.ts)
 * prepends `VERSION` and `PRECACHE` (the built file list) and the functions of range.js,
 * and emits the result as /sw.js. Registered only in production builds in a secure context.
 *
 * Caches:
 *   bootleg-shell-<VERSION>  app shell (index.html + built assets), replaced per build
 *   bootleg-audio-v1         downloaded tracks, key /api/stream/<videoId>, full body
 *   bootleg-img-v1           artwork of downloaded items, key = /api/img... URL
 *   bootleg-data-v1          JSON of downloaded collections + /api/auth/me, /api/library/like-ids
 * The audio, image and data caches are written by the download manager
 * (src/features/downloads) and keep fixed names so a deploy never wipes downloads.
 */
/* global VERSION, PRECACHE, rangeResponse */

const SHELL = `bootleg-shell-${VERSION}`;
const AUDIO = 'bootleg-audio-v1';
const IMG = 'bootleg-img-v1';
const DATA = 'bootleg-data-v1';
/** API reads kept fresh in DATA on every success, so the app can start offline. */
const SHELL_API = ['/api/auth/me', '/api/library/like-ids'];
/** With a cached copy at hand, stop waiting for a hanging server (PC off behind Tailscale) after this. */
const NET_TIMEOUT_MS = 4000;

/** After a request found the server unreachable, answer from cache at once for a while. */
const DOWN_GRACE_MS = 30000;
let downUntil = 0;
const markDown = () => {
  downUntil = Date.now() + DOWN_GRACE_MS;
};
const markUp = () => {
  downUntil = 0;
};
const believedDown = () => Date.now() < downUntil;

/** Paths in AUDIO, or null until loaded (then every stream request checks the cache). */
let audioPaths = null;

async function loadAudioPaths() {
  const keys = await (await caches.open(AUDIO)).keys();
  audioPaths = new Set(keys.map((k) => new URL(k.url).pathname));
}
loadAudioPaths().catch(() => undefined);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('bootleg-shell-') && name !== SHELL) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'downloads-changed') event.waitUntil(loadAudioPaths());
});

const timeout = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A proxy (Tailscale serve) answering for a server that is off; our own 502s carry JSON. */
const serverDown = (res) =>
  res.status >= 502 && res.status <= 504 && !(res.headers.get('Content-Type') || '').includes('json');

/** A cached response marked so the page knows it is looking at offline data. */
function offlineCopy(res) {
  const headers = new Headers(res.headers);
  headers.set('X-Bootleg-Offline', '1');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function offlineError() {
  return new Response(JSON.stringify({ error: 'offline', message: "You're offline." }), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'X-Bootleg-Offline': '1' },
  });
}

async function navigate(event) {
  const cached = await caches.match('/index.html', { cacheName: SHELL });
  const net = fetch(event.request)
    .then((res) => {
      if (serverDown(res)) markDown();
      else markUp();
      return cached && serverDown(res) ? cached : res;
    })
    .catch(() => {
      markDown();
      return cached || Response.error();
    });
  if (!cached) return net;
  event.waitUntil(net.catch(() => undefined));
  if (believedDown()) return cached;
  return Promise.race([net, timeout(NET_TIMEOUT_MS).then(() => (markDown(), cached))]);
}

async function apiRead(event, url) {
  const req = event.request;
  const cache = await caches.open(DATA);
  const cached = await cache.match(req, { ignoreVary: true });
  const keep = cached || SHELL_API.includes(url.pathname);
  const spare = cached && cached.clone(); // second body for the timeout path
  const net = fetch(req)
    .then(async (res) => {
      if (serverDown(res)) markDown();
      else markUp();
      if (res.ok && keep) await cache.put(req, res.clone());
      else if (res.status === 401 && cached) await cache.delete(req, { ignoreVary: true });
      if (cached && serverDown(res)) return offlineCopy(cached);
      return res;
    })
    .catch(() => {
      markDown();
      return cached ? offlineCopy(cached) : offlineError();
    });
  if (!cached) return net;
  event.waitUntil(net.catch(() => undefined));
  if (believedDown()) return offlineCopy(spare);
  return Promise.race([net, timeout(NET_TIMEOUT_MS).then(() => (markDown(), offlineCopy(spare)))]);
}

async function logout(event) {
  const res = await fetch(event.request);
  if (res.ok) {
    const cache = await caches.open(DATA);
    await Promise.all(SHELL_API.map((p) => cache.delete(p, { ignoreSearch: true, ignoreVary: true })));
  }
  return res;
}

async function audio(req, path) {
  const cached = await caches.match(path, { cacheName: AUDIO, ignoreVary: true });
  if (!cached) return fetch(req);
  return rangeResponse(cached, req.headers.get('Range'));
}

async function image(req) {
  return (await caches.match(req, { cacheName: IMG, ignoreVary: true })) || fetch(req);
}

async function shellAsset(req) {
  return (await caches.match(req, { cacheName: SHELL })) || fetch(req);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;

  if (req.method === 'POST' && path === '/api/auth/logout') return event.respondWith(logout(event));
  if (req.method !== 'GET') return;

  if (req.mode === 'navigate') return event.respondWith(navigate(event));
  if (path.startsWith('/api/stream/')) {
    // Not downloaded: leave the request to the browser untouched (native streaming path).
    if (audioPaths && !audioPaths.has(path)) return;
    return event.respondWith(audio(req, path));
  }
  // Connect: a live event stream and live state, never cached or proxied (a proxied stream outlives its tab).
  if (path.startsWith('/api/connect/')) return;
  if (path.startsWith('/api/img')) return event.respondWith(image(req));
  if (path.startsWith('/api/')) return event.respondWith(apiRead(event, url));
  if (PRECACHE.includes(path)) return event.respondWith(shellAsset(req));
});
