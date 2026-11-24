import { api, isApiError } from '../api/client';
import { queryClient } from '../api/queryClient';
import type { Track } from '../api/types';
import { withArtwork } from './resolvedArt';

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
    void p.then((match) => match?.artworkUrl && showArtwork(id, match.artworkUrl), () => undefined);
    cache.set(id, p);
  }
  return p;
}

/** Lists that show stored tracks (stats, history, likes, playlists). */
const TRACK_LISTS = new Set(['stats', 'history', 'library', 'playlists']);

/**
 * The server stores a match's artwork on a resolve-on-play track that had none: show it in the
 * cached lists now instead of after their next refetch.
 */
function showArtwork(id: string, art: string): void {
  queryClient.setQueriesData(
    { predicate: (q) => TRACK_LISTS.has(String(q.queryKey[0])) },
    (data: unknown) => (data === undefined ? data : withArtwork(data, id, art)),
  );
}
