import { api, isApiError } from '../api/client';
import type { Track } from '../api/types';

/**
 * Tracks with no audio of their own: imported Spotify history and catalog album tracks YouTube
 * hides (`spotify:<id>`), and Apple catalog tracks (`itunes:<id>`). The server finds a playable match.
 */
const RESOLVE_PREFIXES = ['spotify:', 'itunes:'] as const;

export function isResolveOnPlayId(videoId: string): boolean {
  return RESOLVE_PREFIXES.some((p) => videoId.startsWith(p));
}

export function isResolveOnPlay(track: Pick<Track, 'videoId'>): boolean {
  return isResolveOnPlayId(track.videoId);
}

/** id → playable match, or null when the server found none (404). Failed lookups are not kept. */
const cache = new Map<string, Promise<Track | null>>();

/** Resolve a resolve-on-play id to a playable Track, once per id per session. Rejects on network/server errors. */
export function resolveTrack(id: string): Promise<Track | null> {
  let p = cache.get(id);
  if (!p) {
    p = api
      .get<Track>(`/api/resolve/${encodeURIComponent(id)}`)
      .catch((e: unknown) => {
        if (isApiError(e) && e.status === 404) return null;
        cache.delete(id);
        throw e;
      });
    cache.set(id, p);
  }
  return p;
}
