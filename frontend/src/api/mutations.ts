import { useMutation, useQueryClient } from '@tanstack/react-query';
import { shrinkImage } from '../ui/shrinkImage';
import type { MutationKey, QueryClient, QueryKey } from '@tanstack/react-query';
import { toast } from '../ui/toast';
import { api } from './client';
import { qk } from './queries';
import type {
  AlbumSummary,
  ArtistSummary,
  Playlist,
  PlaylistEntry,
  PlaylistSummary,
  Track,
} from './types';

type Snapshot = [QueryKey, unknown][];

interface OptimisticOptions<V, R> {
  mutationKey: MutationKey;
  mutationFn: (v: V) => Promise<R>;
  /** Key prefixes this mutation edits optimistically; snapshotted for rollback. */
  touches: (v: V) => QueryKey[];
  apply: (qc: QueryClient, v: V) => void;
  /** Key prefixes to refetch once the last in-flight mutation of this kind settles. */
  invalidate: (v: V) => QueryKey[];
  errorMessage: string;
  onSuccess?: (qc: QueryClient, result: R, v: V) => void;
}

/** onMutate snapshot + optimistic write, onError rollback + toast, onSettled minimal invalidation. */
function useOptimistic<V, R>(o: OptimisticOptions<V, R>) {
  const qc = useQueryClient();
  return useMutation<R, Error, V, Snapshot>({
    mutationKey: o.mutationKey,
    mutationFn: o.mutationFn,
    onMutate: async (v) => {
      const keys = o.touches(v);
      await Promise.all(keys.map((queryKey) => qc.cancelQueries({ queryKey })));
      const snapshot = keys.flatMap((queryKey) => qc.getQueriesData({ queryKey }));
      o.apply(qc, v);
      return snapshot;
    },
    onError: (e, _v, snapshot) => {
      snapshot?.forEach(([key, data]) => qc.setQueryData(key, data));
      toast(e.message || o.errorMessage);
    },
    onSuccess: (result, v) => o.onSuccess?.(qc, result, v),
    onSettled: (_r, _e, v) => {
      if (qc.isMutating({ mutationKey: o.mutationKey }) > 1) return;
      o.invalidate(v).forEach((queryKey) => void qc.invalidateQueries({ queryKey }));
    },
  });
}

const enc = encodeURIComponent;

const chains = new Map<string, Promise<unknown>>();

/** Runs `send` after the previous request for the same key settles, so toggles reach the server in tap order. */
function chained<R>(key: string, send: () => Promise<R>): Promise<R> {
  const p = (chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(send);
  chains.set(key, p);
  return p;
}

/** Writes the server playlist into the cache only when no other playlist mutation is in flight (this one still counts). */
function settlePlaylist(q: QueryClient, playlist: Playlist) {
  if (q.isMutating({ mutationKey: ['playlist'] }) <= 1) q.setQueryData(qk.playlist(playlist.id), playlist);
}

function patchPlaylist(qc: QueryClient, id: number, fn: (p: Playlist) => Playlist) {
  qc.setQueryData<Playlist>(qk.playlist(id), (p) => (p ? fn(p) : p));
}

function patchSummary(qc: QueryClient, id: number, fn: (p: PlaylistSummary) => PlaylistSummary) {
  qc.setQueryData<PlaylistSummary[]>(qk.playlists, (list) => list?.map((p) => (p.id === id ? fn(p) : p)));
}

/** Applies `fn` to a playlist's cached detail and mirrors count/mosaic/updatedAt into the list. */
function patchEntries(qc: QueryClient, id: number, fn: (entries: PlaylistEntry[]) => PlaylistEntry[]) {
  const now = new Date().toISOString();
  patchPlaylist(qc, id, (p) => {
    const entries = fn(p.entries).map((e, i) => ({ ...e, position: i }));
    return { ...p, entries, trackCount: entries.length, updatedAt: now };
  });
  const detail = qc.getQueryData<Playlist>(qk.playlist(id));
  patchSummary(qc, id, (s) => ({
    ...s,
    trackCount: detail ? detail.entries.length : s.trackCount,
    updatedAt: now,
    mosaic: detail
      ? [...new Set(detail.entries.flatMap((e) => (e.track.artworkUrl ? [e.track.artworkUrl] : [])))].slice(0, 4)
      : s.mosaic,
  }));
}

let tempId = -1;
const nextTempId = () => tempId--;

// ---------- likes ----------

export interface SetLikeInput {
  track: Track;
  like: boolean;
}

function useSetLike() {
  return useOptimistic<SetLikeInput, unknown>({
    mutationKey: ['like'],
    mutationFn: ({ track, like }) =>
      chained(`like:${track.id}`, () =>
        like ? api.put('/api/library/likes', track) : api.del(`/api/library/likes/${enc(track.id)}`),
      ),
    touches: () => [qk.likeIds, qk.likes],
    apply: (qc, { track, like }) => {
      qc.setQueryData<string[]>(qk.likeIds, (ids) => {
        const rest = (ids ?? []).filter((id) => id !== track.id);
        return like ? [...rest, track.id] : rest;
      });
      qc.setQueryData<Track[]>(qk.likes, (list) =>
        list ? (like ? [track, ...list.filter((t) => t.id !== track.id)] : list.filter((t) => t.id !== track.id)) : list,
      );
    },
    invalidate: () => [qk.likeIds, qk.likes],
    errorMessage: "Couldn't update Liked Songs",
  });
}

/** `toggle(track)` flips the like instantly, toasts with Undo, rolls back on error. */
export function useToggleLike() {
  const qc = useQueryClient();
  const { mutate } = useSetLike();
  const isLiked = (id: string) => qc.getQueryData<string[]>(qk.likeIds)?.includes(id) ?? false;
  const toggle = (track: Track) => {
    const like = !isLiked(track.id);
    mutate({ track, like });
    toast(like ? 'Added to Liked Songs' : 'Removed from Liked Songs', {
      action: { label: 'Undo', onClick: () => mutate({ track, like: !like }) },
    });
  };
  return { toggle, isLiked };
}

// ---------- saved albums / artists ----------

function useSetSaved<T extends AlbumSummary | ArtistSummary>(kind: 'albums' | 'artists') {
  const key = kind === 'albums' ? qk.savedAlbums : qk.savedArtists;
  const idOf = (x: AlbumSummary | ArtistSummary) => x.browseId;
  return useOptimistic<{ item: T; save: boolean }, unknown>({
    mutationKey: ['save', kind],
    mutationFn: ({ item, save }) =>
      chained(`${kind}:${idOf(item)}`, () =>
        save ? api.put(`/api/library/${kind}`, item) : api.del(`/api/library/${kind}/${enc(idOf(item))}`),
      ),
    touches: () => [key],
    apply: (qc, { item, save }) =>
      qc.setQueryData<T[]>(key, (list) => {
        const rest = (list ?? []).filter((x) => idOf(x) !== idOf(item));
        return save ? [item, ...rest] : rest;
      }),
    invalidate: () => [key],
    errorMessage: "Couldn't update your library",
  });
}

export function useToggleSaveAlbum() {
  const qc = useQueryClient();
  const { mutate } = useSetSaved<AlbumSummary>('albums');
  const isSaved = (id: string) => qc.getQueryData<AlbumSummary[]>(qk.savedAlbums)?.some((a) => a.browseId === id) ?? false;
  const toggle = (album: AlbumSummary) => {
    const save = !isSaved(album.browseId);
    mutate({ item: album, save });
    toast(save ? 'Saved to Library' : 'Removed from Library', {
      action: { label: 'Undo', onClick: () => mutate({ item: album, save: !save }) },
    });
  };
  return { toggle, isSaved };
}

export function useToggleSaveArtist() {
  const qc = useQueryClient();
  const { mutate } = useSetSaved<ArtistSummary>('artists');
  const isSaved = (id: string) => qc.getQueryData<ArtistSummary[]>(qk.savedArtists)?.some((a) => a.browseId === id) ?? false;
  const toggle = (artist: ArtistSummary) => {
    const save = !isSaved(artist.browseId);
    mutate({ item: artist, save });
    toast(save ? 'Following artist' : 'Unfollowed artist', {
      action: { label: 'Undo', onClick: () => mutate({ item: artist, save: !save }) },
    });
  };
  return { toggle, isSaved };
}

// ---------- playlists ----------

export interface CreatePlaylistInput {
  name: string;
  tracks?: Track[];
}

/** Temp id each optimistic create put in the list, keyed by its variables (same object in onSuccess). */
const createTempIds = new WeakMap<CreatePlaylistInput, number>();

export function useCreatePlaylist() {
  return useOptimistic<CreatePlaylistInput, Playlist>({
    mutationKey: ['playlist', 'create'],
    mutationFn: ({ name, tracks }) => api.post<Playlist>('/api/playlists', { name, tracks: tracks ?? [] }),
    touches: () => [qk.playlists],
    apply: (qc, v) => {
      const { name, tracks } = v;
      const t = tracks ?? [];
      const temp: PlaylistSummary = {
        id: nextTempId(),
        name,
        trackCount: t.length,
        coverUrl: null,
        mosaic: t.flatMap((x) => (x.artworkUrl ? [x.artworkUrl] : [])).slice(0, 4),
        updatedAt: new Date().toISOString(),
      };
      createTempIds.set(v, temp.id);
      qc.setQueryData<PlaylistSummary[]>(qk.playlists, (list) => [temp, ...(list ?? [])]);
    },
    onSuccess: (qc, playlist, v) => {
      qc.setQueryData(qk.playlist(playlist.id), playlist);
      // Swap the temp id for the real one now: a tap before the refetch would open /playlist/-1.
      const tempId = createTempIds.get(v);
      if (tempId === undefined) return;
      qc.setQueryData<PlaylistSummary[]>(qk.playlists, (list) => {
        if (!list) return list;
        if (list.some((p) => p.id === playlist.id)) return list.filter((p) => p.id !== tempId);
        return list.map((p) => (p.id === tempId ? { ...p, id: playlist.id } : p));
      });
    },
    invalidate: () => [qk.playlists],
    errorMessage: "Couldn't create playlist",
  });
}

export function useRenamePlaylist() {
  return useOptimistic<{ id: number; name: string }, Playlist>({
    mutationKey: ['playlist', 'rename'],
    mutationFn: ({ id, name }) => api.patch<Playlist>(`/api/playlists/${id}`, { name }),
    touches: ({ id }) => [qk.playlists, qk.playlist(id)],
    apply: (qc, { id, name }) => {
      patchSummary(qc, id, (s) => ({ ...s, name }));
      patchPlaylist(qc, id, (p) => ({ ...p, name }));
    },
    invalidate: ({ id }) => [qk.playlists, qk.playlist(id)],
    errorMessage: "Couldn't rename playlist",
  });
}

export function useDeletePlaylist() {
  const qc = useQueryClient();
  const create = useCreatePlaylist();
  const del = useOptimistic<{ id: number }, unknown>({
    mutationKey: ['playlist', 'delete'],
    mutationFn: ({ id }) => api.del(`/api/playlists/${id}`),
    touches: () => [qk.playlists],
    apply: (q, { id }) => {
      q.setQueryData<PlaylistSummary[]>(qk.playlists, (list) => list?.filter((p) => p.id !== id));
    },
    onSuccess: (q, _r, { id }) => q.removeQueries({ queryKey: qk.playlist(id) }),
    invalidate: () => [qk.playlists],
    errorMessage: "Couldn't delete playlist",
  });
  /** Toasts "Deleted <name>" with Undo, which recreates it with the same name and tracks. */
  return {
    ...del,
    mutate: async (id: number) => {
      const summary = qc.getQueryData<PlaylistSummary[]>(qk.playlists)?.find((p) => p.id === id);
      let detail = qc.getQueryData<Playlist>(qk.playlist(id));
      if (!detail) {
        try {
          detail = await qc.fetchQuery({ queryKey: qk.playlist(id), queryFn: () => api.get<Playlist>(`/api/playlists/${id}`) });
        } catch {
          detail = undefined;
        }
      }
      const name = detail?.name ?? summary?.name ?? 'Playlist';
      const tracks = detail?.entries.map((e) => e.track) ?? [];
      del.mutate({ id });
      // Without the detail an undo would recreate an empty playlist, so only offer it when we have the tracks.
      toast(`Deleted ${name}`, detail ? { action: { label: 'Undo', onClick: () => create.mutate({ name, tracks }) } } : undefined);
    },
  };
}

export interface AddToPlaylistInput {
  playlistId: number;
  tracks: Track[];
  /** Insert index; omitted appends. */
  position?: number;
  /** Skip the toast (used by Undo). */
  silent?: boolean;
}

export function useAddToPlaylist() {
  return useOptimistic<AddToPlaylistInput, Playlist>({
    mutationKey: ['playlist', 'add'],
    // One request at a time per playlist: positional inserts sent together can land out of order.
    // The optimistic insert still shows at once (onMutate does not wait for the chain).
    mutationFn: ({ playlistId, tracks, position }) =>
      chained(`playlist-add:${playlistId}`, () =>
        api.post<Playlist>(`/api/playlists/${playlistId}/tracks`, { tracks, position }),
      ),
    touches: ({ playlistId }) => [qk.playlists, qk.playlist(playlistId)],
    apply: (q, { playlistId, tracks, position, silent }) => {
      const now = new Date().toISOString();
      const added: PlaylistEntry[] = tracks.map((track) => ({ entryId: nextTempId(), position: 0, addedAt: now, track }));
      patchEntries(q, playlistId, (entries) => {
        const at = position ?? entries.length;
        return [...entries.slice(0, at), ...added, ...entries.slice(at)];
      });
      if (!silent) {
        const name = q.getQueryData<PlaylistSummary[]>(qk.playlists)?.find((p) => p.id === playlistId)?.name;
        toast(name ? `Added to ${name}` : 'Added to playlist');
      }
    },
    onSuccess: settlePlaylist,
    invalidate: ({ playlistId }) => [qk.playlists, qk.playlist(playlistId)],
    errorMessage: "Couldn't add to playlist",
  });
}

/** Removals closer together than this join one toast; it also auto-dismisses after this long. */
const REMOVAL_BATCH_MS = 3500;
let removalBatch: { playlistId: number; at: number; items: { track: Track; index: number }[] } | null = null;

export function useRemoveFromPlaylist() {
  const add = useAddToPlaylist();
  const remove = useOptimistic<{ playlistId: number; entryId: number }, Playlist>({
    mutationKey: ['playlist', 'remove'],
    mutationFn: ({ playlistId, entryId }) => api.del<Playlist>(`/api/playlists/${playlistId}/tracks/${entryId}`),
    touches: ({ playlistId }) => [qk.playlists, qk.playlist(playlistId)],
    apply: (q, { playlistId, entryId }) => patchEntries(q, playlistId, (entries) => entries.filter((e) => e.entryId !== entryId)),
    onSuccess: settlePlaylist,
    invalidate: ({ playlistId }) => [qk.playlists, qk.playlist(playlistId)],
    errorMessage: "Couldn't remove track",
  });
  const qc = useQueryClient();
  /** Removes the entry and toasts with Undo, which re-adds the track at the same position. */
  const mutate = (playlistId: number, entryId: number) => {
    const entries = qc.getQueryData<Playlist>(qk.playlist(playlistId))?.entries ?? [];
    const index = entries.findIndex((e) => e.entryId === entryId);
    const entry = entries[index];
    remove.mutate({ playlistId, entryId });
    if (!entry) return;
    // Quick successive removals share one toast ("Removed 3 songs") whose Undo restores them all.
    const now = Date.now();
    if (!removalBatch || removalBatch.playlistId !== playlistId || now - removalBatch.at > REMOVAL_BATCH_MS) {
      removalBatch = { playlistId, at: now, items: [] };
    }
    const batch = removalBatch;
    batch.at = now;
    batch.items.push({ track: entry.track, index });
    const n = batch.items.length;
    toast(n === 1 ? 'Removed from playlist' : `Removed ${n} songs`, {
      group: `playlist-remove:${playlistId}`,
      duration: REMOVAL_BATCH_MS,
      action: {
        label: 'Undo',
        onClick: () => {
          if (removalBatch === batch) removalBatch = null;
          // Re-add newest first so each earlier position is still right when its turn comes. All rows
          // reappear at once; the add mutation sends the requests one at a time, in this order.
          for (const it of batch.items.slice().reverse())
            add.mutate({ playlistId, tracks: [it.track], position: it.index, silent: true });
        },
      },
    });
  };
  return { ...remove, mutate };
}

export function useReorderPlaylist() {
  return useOptimistic<{ playlistId: number; entryIds: number[] }, Playlist>({
    mutationKey: ['playlist', 'reorder'],
    mutationFn: ({ playlistId, entryIds }) => api.put<Playlist>(`/api/playlists/${playlistId}/order`, { entryIds }),
    touches: ({ playlistId }) => [qk.playlist(playlistId)],
    apply: (q, { playlistId, entryIds }) =>
      patchPlaylist(q, playlistId, (p) => {
        const byId = new Map(p.entries.map((e) => [e.entryId, e]));
        const entries = entryIds.flatMap((id, i) => {
          const e = byId.get(id);
          return e ? [{ ...e, position: i }] : [];
        });
        return { ...p, entries };
      }),
    invalidate: ({ playlistId }) => [qk.playlist(playlistId), qk.playlists],
    errorMessage: "Couldn't reorder playlist",
  });
}

export function useUploadCover() {
  return useOptimistic<{ playlistId: number; file: File }, Playlist>({
    mutationKey: ['playlist', 'cover'],
    mutationFn: async ({ playlistId, file }) => {
      const body = new FormData();
      body.append('file', await shrinkImage(file));
      return api.post<Playlist>(`/api/playlists/${playlistId}/cover`, body);
    },
    touches: () => [],
    apply: () => undefined,
    onSuccess: settlePlaylist,
    invalidate: ({ playlistId }) => [qk.playlist(playlistId), qk.playlists],
    errorMessage: "Couldn't upload cover",
  });
}

export function useRemoveCover() {
  return useOptimistic<{ playlistId: number }, Playlist>({
    mutationKey: ['playlist', 'cover-remove'],
    mutationFn: ({ playlistId }) => api.del<Playlist>(`/api/playlists/${playlistId}/cover`),
    touches: ({ playlistId }) => [qk.playlists, qk.playlist(playlistId)],
    apply: (q, { playlistId }) => {
      patchSummary(q, playlistId, (s) => ({ ...s, coverUrl: null }));
      patchPlaylist(q, playlistId, (p) => ({ ...p, coverUrl: null }));
    },
    invalidate: ({ playlistId }) => [qk.playlist(playlistId), qk.playlists],
    errorMessage: "Couldn't remove cover",
  });
}
