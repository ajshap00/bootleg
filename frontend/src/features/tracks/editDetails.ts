import type { QueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import { api } from '../../api/client';
import type { Track, TrackOverride, TrackOverrideInput } from '../../api/types';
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

const path = (id: string) => `/api/track-overrides/${encodeURIComponent(id)}`;

export const overrideKey = (id: string) => ['track-override', id] as const;
export const fetchOverride = (id: string) => api.get<TrackOverride>(path(id));
export const saveOverride = (id: string, body: TrackOverrideInput) => api.put<TrackOverride>(path(id), body);
export const resetOverride = (id: string) => api.del<TrackOverride>(path(id));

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
    album: t.album ?? null, albumId: t.albumId ?? null, explicit: t.explicit,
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
