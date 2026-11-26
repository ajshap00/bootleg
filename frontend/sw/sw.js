/* Bootleg service worker. Hand-written; the build (bootleg-sw plugin in vite.config.ts)
 * prepends `VERSION` and `PRECACHE` (the built file list) and the functions of range.js,
 * and emits the result as /sw.js. Registered only in production builds in a secure context.
 *
 * Caches:
 *   bootleg-shell-<VERSION>  app shell (index.html + built assets), replaced per build
 *   bootleg-audio-v1         downloaded tracks, key /api/stream/<videoId>, full body
 *   bootleg-img-v1           artwork of downloaded items, key = /api/img... URL
 *   bootleg-art-v1           artwork seen while browsing, cache-first, trimmed to ART_CAP entries
 *   bootleg-data-v1          JSON of downloaded collections + /api/auth/me, /api/library/like-ids
 * The audio, image and data caches are written by the download manager
 * (src/features/downloads) and keep fixed names so a deploy never wipes downloads.
 */
/* global VERSION, PRECACHE, rangeResponse */

const SHELL = `bootleg-shell-${VERSION}`;
const AUDIO = 'bootleg-audio-v1';
const IMG = 'bootleg-img-v1';
/** Browsing artwork: separate from IMG so trimming it never touches downloads. */
const ART = 'bootleg-art-v1';
const ART_CAP = 1500;
let artPuts = 0;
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
      await trimArt().catch(() => undefined);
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

/**
 * `net`, or `fallback()` when the server has not answered within NET_TIMEOUT_MS (it then counts
 * as down). A request that already settled never marks the server down.
 */
function raceNet(net, fallback) {
  let settled = false;
  const done = () => {
    settled = true;
  };
  net.then(done, done);
  return Promise.race([net, timeout(NET_TIMEOUT_MS).then(() => (settled ? net : (markDown(), fallback())))]);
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
  return raceNet(net, () => cached);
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
  return raceNet(net, () => offlineCopy(spare));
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

/** Drop the oldest entries (keys come back in insertion order) once ART is over its cap. */
async function trimArt() {
  const cache = await caches.open(ART);
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - ART_CAP))) await cache.delete(k);
}

/** Artwork URLs never change content (immutable upstream images, random cover names): cache-first. */
async function image(event) {
  const req = event.request;
  const hit =
    (await caches.match(req, { cacheName: IMG, ignoreVary: true })) ||
    (await caches.match(req, { cacheName: ART, ignoreVary: true }));
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && (res.headers.get('Content-Type') || '').startsWith('image/')) {
    const copy = res.clone();
    event.waitUntil(
      caches
        .open(ART)
        .then((c) => c.put(req, copy))
        // First put of each worker life, then every 50th: the worker restarts often.
        .then(() => (artPuts++ % 50 === 0 ? trimArt() : undefined))
        .catch(() => undefined),
    );
  }
  return res;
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

  // Stream overlay (Settings preview iframe): always live from the server, never the app shell.
  if (path === '/overlay' || path === '/overlay/' || path === '/overlay.html' || path.startsWith('/api/overlay/')) return;
  if (req.mode === 'navigate') return event.respondWith(navigate(event));
  if (path.startsWith('/api/stream/')) {
    // Not downloaded: leave the request to the browser untouched (native streaming path).
    if (audioPaths && !audioPaths.has(path)) return;
    return event.respondWith(audio(req, path));
  }
  // Connect: a live event stream and live state, never cached or proxied (a proxied stream outlives its tab).
  if (path.startsWith('/api/connect/')) return;
  if (path.startsWith('/api/img')) return event.respondWith(image(event));
  if (path.startsWith('/api/')) return event.respondWith(apiRead(event, url));
  if (PRECACHE.includes(path)) return event.respondWith(shellAsset(req));
});
