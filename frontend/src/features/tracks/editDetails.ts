import { shrinkImage } from '../../ui/shrinkImage';
import type { QueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import { api } from '../../api/client';
import type {
  AlbumOverride, AlbumPage, AlbumSuggestion, ArtworkSuggestion, Track, TrackOverride, TrackOverrideInput,
} from '../../api/types';
import { usePlayerStore } from '../../player/store';

interface EditDetailsState {
  track: Track | null;
  open: (track: Track) => void;
  close: () => void;
}

/** Opens the "Edit details" sheet from anywhere: `editDetailsStore.getState().open(track)`. */
export const useEditDetailsStore = create<EditDetailsState>((set) => ({
  track: null,
  open: (track) => set({ track }),
  close: () => set({ track: null }),
}));
export const editDetailsStore = useEditDetailsStore;

interface AlbumArtState {
  album: AlbumPage | null;
  open: (album: AlbumPage) => void;
  close: () => void;
}

/** Opens the album artwork picker (album page ⋯ sheet): `albumArtStore.getState().open(page)`. */
export const useAlbumArtStore = create<AlbumArtState>((set) => ({
  album: null,
  open: (album) => set({ album }),
  close: () => set({ album: null }),
}));
export const albumArtStore = useAlbumArtStore;

const path = (id: string) => `/api/track-overrides/${encodeURIComponent(id)}`;

export const overrideKey = (id: string) => ['track-override', id] as const;
export const fetchOverride = (id: string) => api.get<TrackOverride>(path(id));
export const saveOverride = (id: string, body: TrackOverrideInput) => api.put<TrackOverride>(path(id), body);
export const resetOverride = (id: string) => api.del<TrackOverride>(path(id));
/** The same partial change on several stored songs ("Rename album for all N songs"). */
export const saveOverrides = (trackIds: string[], body: Omit<TrackOverrideInput, 'track'>) =>
  api.patch<TrackOverride[]>('/api/track-overrides', { ...body, trackIds });

export const albumSuggestKey = (q: string, artistIds: readonly string[], warm: number) =>
  ['album-suggest', q, artistIds.join(','), warm] as const;
export const fetchAlbumSuggestions = (q: string, artistIds: readonly string[]) =>
  api.get<AlbumSuggestion[]>(
    `/api/track-overrides/albums?q=${encodeURIComponent(q)}&artist_ids=${encodeURIComponent(artistIds.join(','))}`,
  );

export interface ArtworkTarget {
  trackId?: string;
  albumId?: string;
  title?: string;
  artist?: string;
  artistIds?: readonly string[];
}
export const artworkKey = (t: ArtworkTarget, more = false) =>
  ['artwork-suggest', t.trackId ?? '', t.albumId ?? '', (t.artistIds ?? []).join(','), ...(more ? ['more'] : [])] as const;
export function fetchArtworkSuggestions(t: ArtworkTarget, more = false) {
  const p = new URLSearchParams();
  if (t.trackId) p.set('track_id', t.trackId);
  if (t.albumId) p.set('album_id', t.albumId);
  if (t.title) p.set('title', t.title);
  if (t.artist) p.set('artist', t.artist);
  if (t.artistIds?.length) p.set('artist_ids', t.artistIds.join(','));
  if (more) p.set('more', '1');
  return api.get<ArtworkSuggestion[]>(`/api/track-overrides/artwork?${p.toString()}`);
}

export const fetchArtworkSearch = (q: string) =>
  api.get<ArtworkSuggestion[]>(`/api/track-overrides/artwork/search?q=${encodeURIComponent(q)}`);

/** Stores an image (jpg/png/webp, 5 MB max); returns the URL to send as an artworkUrl. */
export async function uploadArtwork(file: File) {
  const body = new FormData();
  body.append('file', await shrinkImage(file));
  return api.post<{ url: string }>('/api/track-overrides/artwork/upload', body);
}

const albumArtPath = (id: string) => `/api/track-overrides/album-art/${encodeURIComponent(id)}`;
export const saveAlbumArt = (albumId: string, artworkUrl: string) =>
  api.put<AlbumOverride>(albumArtPath(albumId), { artworkUrl });
export const resetAlbumArt = (albumId: string) => api.del<AlbumOverride>(albumArtPath(albumId));
export const fetchAlbumArt = (albumId: string) => api.get<AlbumOverride>(albumArtPath(albumId));

/** After an album artwork change: every album card, page and song that shows it refetches. */
export function refreshAfterAlbumArt(qc: QueryClient): void {
  void qc.invalidateQueries({ predicate: (q) => TRACK_BEARING.has(String(q.queryKey[0])) });
}

/** Query roots whose responses carry Tracks (the server applies overrides to all of them). */
const TRACK_BEARING = new Set([
  'search', 'search-youtube', 'search-soundcloud', 'artist', 'album', 'unofficial', 'ytplaylist',
  'track', 'related', 'library', 'playlists', 'history', 'shares', 'stats',
]);

/** Show saved details everywhere at once: refetch track-bearing queries, patch the player queue. */
export function applySavedDetails(qc: QueryClient, result: TrackOverride): void {
  qc.setQueryData(overrideKey(result.trackId), result);
  void qc.invalidateQueries({ predicate: (q) => TRACK_BEARING.has(String(q.queryKey[0])) });
  const t = result.track;
  if (!t) return;
  const patch = {
    title: t.title, artist: t.artist, artistId: t.artistId ?? null,
    album: t.album ?? null, albumId: t.albumId ?? null, explicit: t.explicit, artworkUrl: t.artworkUrl ?? null,
  };
  const s = usePlayerStore.getState();
  const items = [...s.queue, ...s.nextUp, ...(s.current ? [s.current] : [])];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.track.id !== result.trackId || seen.has(item.uid)) continue;
    seen.add(item.uid);
    s.replaceTrack(item.uid, { ...item.track, ...patch });
  }
}
