import { dehydrate, hydrate } from '@tanstack/react-query';
import type { DehydratedState, Query, QueryClient } from '@tanstack/react-query';

/**
 * Keeps the user's library on disk (IndexedDB) so a cold start paints playlists, likes, history
 * and recently opened pages at once, then refreshes them in the background (restored data is stale).
 */

const DB_NAME = 'bootleg-query-cache';
const STORE = 'kv';
const KEY = 'client';
const MAX_AGE = 7 * 24 * 60 * 60_000;
/** Kept in memory this long after the last observer leaves, so revisits within a day never refetch first. */
const KEEP_IN_MEMORY = 24 * 60 * 60_000;
/**
 * The entry script's hashed URL. Its hash covers every chunk it imports, so each new build starts
 * with an empty cache and a changed data shape never loads.
 */
const BUSTER = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? 'dev';
const WRITE_DELAY_MS = 1000;
/** Most recent entries kept per catalog family (artist pages and each artist shelf apart), so the store stays a few MB at most. */
const CAP = 40;

/** Query-key roots worth restoring: per-user library data plus recently opened catalog pages. */
const USER_ROOTS = ['me', 'playlists', 'library', 'history', 'shares', 'users', 'home'];
const CAPPED_ROOTS = ['album', 'artist', 'artist-images', 'ytplaylist', 'unofficial', 'stats', 'search'];
/** Search results back the home feed but pile up per query, so they keep the default lifetime in memory. */
const LONG_LIVED_ROOTS = [...USER_ROOTS, ...CAPPED_ROOTS.filter((r) => r !== 'search')];

interface Stored {
  buster: string;
  savedAt: number;
  state: DehydratedState;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const store = (await db()).transaction(STORE, mode).objectStore(STORE);
  return new Promise((resolve, reject) => {
    const req = op(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const root = (q: Query) => String(q.queryKey[0]);

function shouldPersist(q: Query): boolean {
  if (q.state.status !== 'success' || q.state.data === undefined) return false;
  const r = root(q);
  // A signed-out `me` (null) must not skip the auth check on the next start.
  if (r === 'me') return q.state.data !== null;
  return USER_ROOTS.includes(r) || CAPPED_ROOTS.includes(r);
}

function snapshot(client: QueryClient): DehydratedState {
  const state = dehydrate(client, { shouldDehydrateQuery: shouldPersist, shouldDehydrateMutation: () => false });
  const seen = new Map<string, number>();
  const queries = [...state.queries]
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .filter((q) => {
      const r = String(q.queryKey[0]);
      if (!CAPPED_ROOTS.includes(r)) return true;
      // An artist's page and its shelves (['artist', id, 'unreleased']) count apart: a page must
      // not lose its place to the shelves of the same visits.
      const family = r === 'artist' ? `${r}/${String(q.queryKey[2] ?? '')}` : r;
      const n = (seen.get(family) ?? 0) + 1;
      seen.set(family, n);
      return n <= CAP;
    });
  return { ...state, queries };
}

async function write(client: QueryClient): Promise<void> {
  const value: Stored = { buster: BUSTER, savedAt: Date.now(), state: snapshot(client) };
  await run('readwrite', (s) => s.put(value, KEY));
}

/** Drop the saved cache (sign-out, session expiry): the next user must never see this library. */
export function clearPersistedQueries(): void {
  if (typeof indexedDB === 'undefined') return;
  void run('readwrite', (s) => s.delete(KEY)).catch(() => undefined);
}

/**
 * Restore the saved cache into `client`, then keep saving it. Resolves after the restore or after
 * `timeoutMs`, whichever is first, so a slow disk never holds up the first paint.
 */
export async function persistQueryCache(client: QueryClient, timeoutMs = 400): Promise<void> {
  for (const r of LONG_LIVED_ROOTS) client.setQueryDefaults([r], { gcTime: KEEP_IN_MEMORY });
  if (typeof indexedDB === 'undefined') return;

  const restore = run<Stored | undefined>('readonly', (s) => s.get(KEY))
    .then((saved) => {
      if (!saved) return;
      if (saved.buster !== BUSTER || Date.now() - saved.savedAt > MAX_AGE) return clearPersistedQueries();
      // hydrate keeps any newer data already in the client.
      hydrate(client, saved.state);
      // Shown at once, then refreshed as each page mounts (a revoked session is caught on the first paint).
      void client.invalidateQueries({ refetchType: 'none' });
    })
    .catch(() => undefined)
    .finally(() => subscribe(client));
  await Promise.race([restore, new Promise((r) => setTimeout(r, timeoutMs))]);
}

function subscribe(client: QueryClient): void {
  let timer: number | undefined;
  const flush = () => {
    window.clearTimeout(timer);
    timer = undefined;
    void write(client).catch(() => undefined);
  };
  client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type !== 'success') return;
    if (event.type !== 'updated' && event.type !== 'removed') return;
    const r = root(event.query);
    if (!USER_ROOTS.includes(r) && !CAPPED_ROOTS.includes(r)) return;
    timer ??= window.setTimeout(flush, WRITE_DELAY_MS);
  });
  // iOS may kill a backgrounded PWA without warning: save when the app is hidden.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer !== undefined) flush();
  });
}
