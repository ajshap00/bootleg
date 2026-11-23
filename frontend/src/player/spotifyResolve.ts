import { api, isApiError } from '../api/client';
import type { Track } from '../api/types';

/** Imported Spotify history tracks (`spotify:` ids) have no audio; the server finds a playable match. */
export function isSpotifyTrack(track: Pick<Track, 'videoId'>): boolean {
  return track.videoId.startsWith('spotify:');
}

/** id → playable match, or null when the server found none (404). Failed lookups are not kept. */
const cache = new Map<string, Promise<Track | null>>();

/** Resolve a `spotify:` id to a playable Track, once per id per session. Rejects on network/server errors. */
export function resolveSpotify(id: string): Promise<Track | null> {
  let p = cache.get(id);
  if (!p) {
    p = api
      .get<Track>(`/api/spotify-track/${encodeURIComponent(id)}/resolve`)
      .catch((e: unknown) => {
        if (isApiError(e) && e.status === 404) return null;
        cache.delete(id);
        throw e;
      });
    cache.set(id, p);
  }
  return p;
}
