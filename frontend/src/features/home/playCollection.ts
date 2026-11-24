import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { prefetchAlbum, prefetchArtist, prefetchYtPlaylist, qk } from '../../api/queries';
import type { AlbumPage, ArtistPage, Mixtape, Playlist, Track } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { toast } from '../../ui/toast';
import { mixtapeKey, wholeTrack } from '../mixtape/api';
import { entityRoute } from './entity';
import type { Entity } from './entity';

interface Loaded {
  tracks: Track[];
  context: PlaybackContext;
}

/** Same context the album page builds, so "From ..." and the queue link match. */
function albumLoaded(p: AlbumPage | undefined, route: string): Loaded | null {
  if (!p) return null;
  const numbered = p.kind === 'album' || p.kind === 'single' || p.kind === 'ep';
  return { tracks: p.tracks, context: { kind: numbered ? 'album' : 'playlist', label: p.title, route } };
}

/** Tracks through the shared query cache: a page already opened plays without a request. */
async function load(qc: QueryClient, e: Entity): Promise<Loaded | null> {
  const route = entityRoute(e);
  switch (e.kind) {
    case 'album':
      await prefetchAlbum(qc, e.id);
      return albumLoaded(qc.getQueryData<AlbumPage>(qk.album(e.id)), route);
    case 'ytplaylist':
      await prefetchYtPlaylist(qc, e.id);
      return albumLoaded(qc.getQueryData<AlbumPage>(qk.ytPlaylist(e.id)), route);
    case 'artist': {
      await prefetchArtist(qc, e.id, { intent: true });
      const a = qc.getQueryData<ArtistPage>(qk.artist(e.id));
      return a ? { tracks: a.topSongs, context: { kind: 'artist', label: a.name, route } } : null;
    }
    case 'playlist': {
      const id = Number(e.id);
      const p = await qc.fetchQuery({
        queryKey: qk.playlist(id),
        queryFn: () => api.get<Playlist>(`/api/playlists/${id}`),
        staleTime: 60_000,
      });
      return { tracks: p.entries.map((x) => x.track), context: { kind: 'playlist', label: p.name, route } };
    }
    case 'mixtape': {
      const m = await qc.fetchQuery({
        queryKey: mixtapeKey(e.id),
        queryFn: () => api.get<Mixtape>(`/api/mixtape/${encodeURIComponent(e.id)}`),
        staleTime: 5 * 60_000,
      });
      const tracks = m.source === 'none' || m.tracks.length === 0 ? [wholeTrack(m)] : m.tracks;
      return { tracks, context: { kind: 'mixtape', label: m.title, route } };
    }
  }
}

/** Play a whole album, playlist, mixtape or an artist's top songs from the start. */
export async function playCollection(qc: QueryClient, e: Entity): Promise<void> {
  const loaded = await load(qc, e).catch(() => null);
  if (!loaded?.tracks.length) {
    toast(`Couldn't play ${e.title}`);
    return;
  }
  usePlayerStore.getState().play(loaded.tracks.slice(), 0, loaded.context);
}
