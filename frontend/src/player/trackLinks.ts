import type { QueryClient } from '@tanstack/react-query';
import { fetchSearch } from '../api/queries';
import type { Track } from '../api/types';
import type { PlaybackContext } from './store';

/** Context kinds whose route is the place the track itself comes from. */
const SOURCE_KINDS: ReadonlySet<PlaybackContext['kind']> = new Set(['mixtape', 'unofficial', 'album', 'playlist']);

/** Where the title points: mixtape parent, album, or the source context. Null means plain text. */
export function titleRoute(track: Track, context: PlaybackContext | null): string | null {
  const at = track.id.indexOf('@');
  if (at > 0) return `/mixtape/${encodeURIComponent(track.id.slice(0, at))}`;
  if (track.albumId?.startsWith('unofficial:')) return `/unofficial/${encodeURIComponent(track.albumId.slice(11))}`;
  if (track.albumId) return `/album/${encodeURIComponent(track.albumId)}`;
  if (context?.route && SOURCE_KINDS.has(context.kind)) return context.route;
  return null;
}

/** Artist page when the track knows its artist; null means resolve on tap (`resolveArtistRoute`). */
export function artistRoute(track: Track): string | null {
  return track.artistId ? `/artist/${encodeURIComponent(track.artistId)}` : null;
}

/** "Frank Ocean - Topic" / "FrankOceanVEVO" -> "Frank Ocean" / "FrankOcean". */
function cleanArtist(name: string): string {
  return name.replace(/\s*-\s*topic$/i, '').replace(/vevo$/i, '').trim();
}

function normalize(name: string): string {
  return cleanArtist(name)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** For uploads without an artistId: the top search hit if it is this artist, else the search page. */
export async function resolveArtistRoute(client: QueryClient, artist: string): Promise<string> {
  const q = cleanArtist(artist) || artist;
  const fallback = `/search?q=${encodeURIComponent(q)}`;
  try {
    const { top } = await fetchSearch(client, q);
    if (top?.type === 'artist' && normalize(top.artist.name) === normalize(artist)) {
      return `/artist/${encodeURIComponent(top.artist.browseId)}`;
    }
  } catch {
    // Search failed (throttled/offline): the search page shows its own error state.
  }
  return fallback;
}
