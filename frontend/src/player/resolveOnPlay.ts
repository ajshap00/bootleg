import { api, isApiError } from '../api/client';
import type { Track } from '../api/types';

export { isResolveOnPlay, isResolveOnPlayId } from './resolvedTrack';

/** id → playable match, or null when the server found none (404). Failed lookups are not kept. */
const cache = new Map<string, Promise<Track | null>>();

/** A lookup slower than this is abandoned, so a hung server never leaves the player looping silence. */
const RESOLVE_TIMEOUT_MS = 15_000;

/**
 * Resolve a resolve-on-play id to a playable Track, once per id per session. Rejects on
 * network/server errors and after RESOLVE_TIMEOUT_MS (the next call tries again).
 */
export function resolveTrack(id: string): Promise<Track | null> {
  let p = cache.get(id);
  if (!p) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), RESOLVE_TIMEOUT_MS);
    p = api
      .get<Track>(`/api/resolve/${encodeURIComponent(id)}`, { signal: abort.signal })
      .catch((e: unknown) => {
        if (isApiError(e) && e.status === 404) return null;
        cache.delete(id);
        throw e;
      })
      .finally(() => clearTimeout(timer));
    cache.set(id, p);
  }
  return p;
}
