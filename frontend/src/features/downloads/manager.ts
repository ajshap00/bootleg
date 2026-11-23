import type { Track } from '../../api/types';
import { isOffline } from '../../api/connectivity';
import { usePlayerStore } from '../../player/store';
import { toast } from '../../ui/toast';
import { collectionKey, downloadedIdFor, isDownloaded, useDownloads } from './store';
import type { CollectionKind, DownloadedCollection, TrackDownload } from './store';

// Cache names shared with the service worker (frontend/sw/sw.js).
const AUDIO = 'bootleg-audio-v1';
const IMG = 'bootleg-img-v1';
const DATA = 'bootleg-data-v1';
const CONCURRENCY = 2;
const RETRY_DELAYS_MS = [2_000, 6_000];

const audioPath = (videoId: string) => `/api/stream/${encodeURIComponent(videoId)}`;

export function downloadsSupported(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && 'caches' in window;
}

export interface CollectionInput {
  kind: CollectionKind;
  id: string;
  title: string;
  subtitle: string;
  artworkUrl?: string | null;
  route: string;
  apiPath: string;
  tracks: Track[];
  /** Extra artwork to keep (playlist mosaic or cover). */
  artwork?: (string | null | undefined)[];
}

// ----- store helpers -----

function setTrack(videoId: string, value: TrackDownload | null): void {
  useDownloads.setState((s) => {
    const tracks = { ...s.tracks };
    if (value) tracks[videoId] = value;
    else delete tracks[videoId];
    return { tracks };
  });
}

/** Re-derive each downloading collection's status from its tracks; toast on completion. */
function settleCollections(): void {
  const { collections, tracks } = useDownloads.getState();
  const next: Record<string, DownloadedCollection> = { ...collections };
  let changed = false;
  for (const c of Object.values(collections)) {
    if (c.status !== 'downloading') continue;
    const states = c.videoIds.map((id) => tracks[id]?.status ?? 'pending');
    if (states.includes('pending')) continue;
    const failed = states.filter((st) => st === 'error').length;
    next[c.key] = failed ? { ...c, status: 'error', error: `${failed} ${failed === 1 ? 'song' : 'songs'} failed` } : { ...c, status: 'done', error: undefined };
    changed = true;
    const quiet = quietKeys.delete(c.key);
    if (failed || !quiet) toast(failed ? `Couldn't download ${failed} of ${c.videoIds.length} songs in ${c.title}` : `Downloaded ${c.title}`);
  }
  if (changed) useDownloads.setState({ collections: next });
}

function notifyWorker(): void {
  navigator.serviceWorker?.controller?.postMessage({ type: 'downloads-changed' });
}

// ----- queue -----

const queue: string[] = [];
const active = new Map<string, AbortController>();

function enqueue(videoIds: string[]): void {
  for (const id of videoIds) {
    if (isDownloaded(id) || active.has(id) || queue.includes(id)) continue;
    setTrack(id, { status: 'pending', bytes: 0 });
    queue.push(id);
  }
  pump();
}

function pump(): void {
  while (active.size < CONCURRENCY && queue.length > 0 && navigator.onLine) {
    const id = queue.shift() as string;
    const ctrl = new AbortController();
    active.set(id, ctrl);
    void runTrack(id, ctrl.signal).finally(() => {
      active.delete(id);
      pump();
    });
  }
}

/** Short, human reason for a failed download. */
function reasonOf(e: unknown): string {
  const m = e instanceof Error ? e.message : '';
  const http = /^HTTP (\d+)/.exec(m);
  if (http) return `Server error (${http[1]})`;
  if (m.startsWith('incomplete')) return 'Download was cut short';
  return 'Network error';
}

class QuotaError extends Error {}

const isQuota = (e: unknown) =>
  e instanceof DOMException && (e.name === 'QuotaExceededError' || e.code === 22);

async function fetchIntoCache(videoId: string, signal: AbortSignal): Promise<number> {
  const res = await fetch(audioPath(videoId), { credentials: 'same-origin', signal });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  const expected = Number(res.headers.get('Content-Length') ?? 0);
  const cache = await caches.open(AUDIO);
  try {
    await cache.put(audioPath(videoId), res);
  } catch (e) {
    if (isQuota(e)) throw new QuotaError('Storage full');
    throw e;
  }
  // A body cut short mid-stream must not count as downloaded.
  const stored = await cache.match(audioPath(videoId));
  const size = stored ? (await stored.blob()).size : 0;
  if (!size || (expected && size !== expected)) {
    await cache.delete(audioPath(videoId));
    throw new Error(`incomplete download (${size} of ${expected} bytes)`);
  }
  return size;
}

async function runTrack(videoId: string, signal: AbortSignal): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      const bytes = await fetchIntoCache(videoId, signal);
      if (signal.aborted) return;
      setTrack(videoId, { status: 'done', bytes });
      notifyWorker();
      settleCollections();
      return;
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof QuotaError) return stopForQuota();
      // Lost the network: keep it pending; the 'online' listener resumes the queue.
      if (!navigator.onLine) {
        queue.unshift(videoId);
        return;
      }
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        setTrack(videoId, { status: 'error', bytes: 0, error: reasonOf(e) });
        settleCollections();
        return;
      }
      await new Promise((r) => setTimeout(r, delay));
      if (signal.aborted) return;
    }
  }
}

function stopForQuota(): void {
  for (const id of queue.splice(0)) setTrack(id, { status: 'error', bytes: 0, error: 'Storage full' });
  for (const [id, ctrl] of active) {
    ctrl.abort();
    setTrack(id, { status: 'error', bytes: 0, error: 'Storage full' });
  }
  useDownloads.setState((s) => {
    const collections = { ...s.collections };
    for (const c of Object.values(collections)) {
      if (c.status === 'downloading') collections[c.key] = { ...c, status: 'error', error: 'Storage full' };
    }
    return { collections };
  });
  toast('Storage is full. Remove some downloads and try again.', { duration: 6000 });
}

// ----- public actions -----

let persistAsked = false;

async function keepJson(apiPath: string): Promise<void> {
  const res = await fetch(apiPath, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await (await caches.open(DATA)).put(apiPath, res);
}

async function keepArtwork(urls: string[]): Promise<void> {
  const cache = await caches.open(IMG);
  await Promise.all(
    urls.map(async (u) => {
      if (await cache.match(u)) return;
      const res = await fetch(u, { credentials: 'same-origin' }).catch(() => null);
      if (res?.ok) await cache.put(u, res).catch(() => undefined);
    }),
  );
}

/** Start downloading a collection: its JSON, artwork and every distinct audio file. */
/** Collections being brought up to date in the background: no "Downloaded" toast when they settle. */
const quietKeys = new Set<string>();

export async function downloadCollection(input: CollectionInput, opts: { quiet?: boolean } = {}): Promise<void> {
  if (!downloadsSupported()) {
    toast('Downloads need the app opened over HTTPS.');
    return;
  }
  if (!persistAsked) {
    persistAsked = true;
    void navigator.storage?.persist?.().catch(() => false);
  }
  const videoIds = [...new Set(input.tracks.map((t) => t.videoId))];
  const artwork = [
    ...new Set([input.artworkUrl, ...input.tracks.map((t) => t.artworkUrl), ...(input.artwork ?? [])].filter((u): u is string => !!u && u.startsWith('/api/'))),
  ];
  const key = collectionKey(input.kind, input.id);
  if (opts.quiet) quietKeys.add(key);
  else quietKeys.delete(key);
  try {
    await keepJson(input.apiPath);
    // The sign-in check must answer offline too, or the app stops at an error screen.
    await keepJson('/api/auth/me');
  } catch (e) {
    toast(isQuota(e) ? 'Storage is full.' : `Couldn't download ${input.title}. Check your connection.`);
    return;
  }
  const collection: DownloadedCollection = {
    key,
    kind: input.kind,
    id: input.id,
    title: input.title,
    subtitle: input.subtitle,
    artworkUrl: input.artworkUrl ?? null,
    route: input.route,
    apiPath: input.apiPath,
    videoIds,
    items: videoIds.map((id) => input.tracks.find((t) => t.videoId === id) as Track),
    artwork,
    addedAt: useDownloads.getState().collections[key]?.addedAt ?? Date.now(),
    status: 'downloading',
  };
  useDownloads.setState((s) => ({ collections: { ...s.collections, [key]: collection } }));
  void keepArtwork(artwork);
  enqueue(videoIds);
  settleCollections(); // every track may already be on the device
}

/** Retry the failed tracks of a collection. */
export function retryCollection(key: string): void {
  const c = useDownloads.getState().collections[key];
  if (!c) return;
  useDownloads.setState((s) => ({ collections: { ...s.collections, [key]: { ...c, status: 'downloading', error: undefined } } }));
  for (const id of c.videoIds) if (useDownloads.getState().tracks[id]?.status === 'error') setTrack(id, null);
  enqueue(c.videoIds);
  settleCollections();
}

/** Remove a collection; audio and artwork go only when no other downloaded collection uses them. */
export async function removeCollection(key: string): Promise<void> {
  const { collections } = useDownloads.getState();
  const gone = collections[key];
  if (!gone) return;
  const rest = Object.values(collections).filter((c) => c.key !== key);
  const keptAudio = new Set(rest.flatMap((c) => c.videoIds));
  const keptArt = new Set(rest.flatMap((c) => c.artwork));
  const dropAudio = gone.videoIds.filter((id) => !keptAudio.has(id));

  useDownloads.setState((s) => {
    const next = { ...s.collections };
    delete next[key];
    const tracks = { ...s.tracks };
    for (const id of dropAudio) delete tracks[id];
    return { collections: next, tracks };
  });
  for (const id of dropAudio) {
    active.get(id)?.abort();
    const i = queue.indexOf(id);
    if (i >= 0) queue.splice(i, 1);
  }
  if (!downloadsSupported()) return;
  const [audio, img, data] = await Promise.all([caches.open(AUDIO), caches.open(IMG), caches.open(DATA)]);
  await Promise.all([
    ...dropAudio.map((id) => audio.delete(audioPath(id))),
    ...gone.artwork.filter((u) => !keptArt.has(u)).map((u) => img.delete(u)),
    rest.some((c) => c.apiPath === gone.apiPath) ? Promise.resolve(true) : data.delete(gone.apiPath),
  ]);
  notifyWorker();
}

export async function removeAll(): Promise<void> {
  for (const key of Object.keys(useDownloads.getState().collections)) await removeCollection(key);
}

// ----- boot: reconcile with Cache Storage, resume, offline playback guard -----

let booted = false;
let lastGuardToast = 0;

/** Offline, a track that is not on the device cannot play: skip to the next downloaded one. */
function guardOfflinePlayback(): void {
  usePlayerStore.subscribe((s, prev) => {
    if (s.loadToken === prev.loadToken || !s.current || !isOffline()) return;
    if (downloadedIdFor(s.current.track)) return;
    const title = s.current.track.title;
    const next = s.queue.slice(s.index + 1).find((i) => downloadedIdFor(i.track));
    if (Date.now() - lastGuardToast > 3000) {
      lastGuardToast = Date.now();
      toast(next ? `You're offline: "${title}" isn't downloaded, skipped` : `You're offline: "${title}" isn't downloaded`);
    }
    if (next) s.playItem(next.uid);
    else s.pause();
  });
}

/** Tracks in a kept collection JSON: `tracks` (album, YT playlist, mixtape, unofficial) or `entries[].track` (playlist). */
function tracksOfJson(json: unknown): Track[] {
  const j = json as { tracks?: unknown; entries?: { track?: Track }[] } | null;
  if (Array.isArray(j?.tracks)) return j.tracks as Track[];
  if (Array.isArray(j?.entries)) return j.entries.map((e) => e.track).filter((t): t is Track => !!t);
  return [];
}

/** Older saves have no `items`: rebuild them once from the collection JSON kept in the data cache. */
async function backfillItems(): Promise<void> {
  const missing = Object.values(useDownloads.getState().collections).filter((c) => !c.items);
  if (!missing.length) return;
  const data = await caches.open(DATA);
  const found: Record<string, Track[]> = {};
  for (const c of missing) {
    const res = await data.match(c.apiPath).catch(() => undefined);
    const tracks = res ? tracksOfJson(await res.json().catch(() => null)) : [];
    const items = c.videoIds.map((id) => tracks.find((t) => t.videoId === id)).filter((t): t is Track => !!t);
    if (items.length) found[c.key] = items;
  }
  if (!Object.keys(found).length) return;
  useDownloads.setState((s) => {
    const collections = { ...s.collections };
    for (const [key, items] of Object.entries(found)) if (collections[key]) collections[key] = { ...collections[key], items };
    return { collections };
  });
}

export async function initDownloads(): Promise<void> {
  if (booted) return;
  booted = true;
  guardOfflinePlayback();
  window.addEventListener('online', pump);
  if (!downloadsSupported()) return;
  const keys = await (await caches.open(AUDIO)).keys();
  const onDevice = new Set(keys.map((k) => new URL(k.url).pathname));
  const { collections, tracks } = useDownloads.getState();
  const referenced = new Set(Object.values(collections).flatMap((c) => c.videoIds));

  // The index says done but the browser dropped the file (eviction): download it again.
  const nextTracks: Record<string, TrackDownload> = {};
  for (const [id, t] of Object.entries(tracks)) {
    if (!referenced.has(id)) continue;
    nextTracks[id] = t.status === 'done' && !onDevice.has(audioPath(id)) ? { status: 'pending', bytes: 0 } : t;
  }
  const nextCollections = { ...collections };
  for (const c of Object.values(collections)) {
    if (c.status === 'done' && c.videoIds.some((id) => nextTracks[id]?.status !== 'done')) {
      nextCollections[c.key] = { ...c, status: 'downloading' };
    }
  }
  useDownloads.setState({ collections: nextCollections, tracks: nextTracks });
  await backfillItems().catch(() => undefined);

  // Orphans: files no collection references (a removal interrupted by closing the app).
  const audio = await caches.open(AUDIO);
  const wanted = new Set([...referenced].map(audioPath));
  await Promise.all([...onDevice].filter((p) => !wanted.has(p)).map((p) => audio.delete(p)));

  for (const c of Object.values(nextCollections)) {
    if (c.status === 'downloading') {
      for (const id of c.videoIds) if (nextTracks[id]?.status === 'pending') setTrack(id, null);
      enqueue(c.videoIds);
    }
  }
  settleCollections();
  notifyWorker();
}
