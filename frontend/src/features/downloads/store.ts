import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Track } from '../../api/types';
import { isResolveOnPlayId } from '../../player/resolvedTrack';
import { coreTitle, sameRecording } from '../search/rank';

export type CollectionKind = 'album' | 'ytplaylist' | 'playlist' | 'mixtape' | 'unofficial';

/** A downloaded (or downloading) album, playlist, mixtape or unofficial tape. */
export interface DownloadedCollection {
  /** `${kind}:${id}` */
  key: string;
  kind: CollectionKind;
  id: string;
  title: string;
  subtitle: string;
  artworkUrl: string | null;
  /** App route of the page, e.g. /album/MPRE... */
  route: string;
  /** API read whose JSON is kept for offline rendering, e.g. /api/album/MPRE... */
  apiPath: string;
  /** Distinct audio files: `Track.videoId` (mixtape segments share their parent's). */
  videoIds: string[];
  /** One track per audio file, kept so failed songs can be listed and played. Absent in older saves. */
  items?: Track[];
  /** /api/img URLs kept for offline display. */
  artwork: string[];
  addedAt: number;
  /** done/error are derived from the tracks by the manager after every track result. */
  status: 'downloading' | 'done' | 'error';
  error?: string;
}

export interface TrackDownload {
  status: 'pending' | 'done' | 'error';
  bytes: number;
  /** Short reason, set with status 'error'. */
  error?: string;
}

interface DownloadsState {
  collections: Record<string, DownloadedCollection>;
  /** Per audio file, keyed by videoId; shared by every collection that lists it. */
  tracks: Record<string, TrackDownload>;
}

export const useDownloads = create<DownloadsState>()(
  persist(() => ({ collections: {}, tracks: {} }), { name: 'bootleg-downloads', version: 1 }),
);

export const collectionKey = (kind: CollectionKind, id: string) => `${kind}:${id}`;

export function isDownloaded(videoId: string): boolean {
  return useDownloads.getState().tracks[videoId]?.status === 'done';
}

type IndexState = Pick<DownloadsState, 'collections' | 'tracks'>;

/** Downloaded collections' tracks grouped by song name, rebuilt only when the collections change. */
let indexFor: Record<string, DownloadedCollection> | null = null;
let songIndex = new Map<string, Track[]>();

function songsByTitle(collections: Record<string, DownloadedCollection>): Map<string, Track[]> {
  if (collections === indexFor) return songIndex;
  const index = new Map<string, Track[]>();
  for (const c of Object.values(collections)) {
    for (const t of c.items ?? []) {
      if (!t || t.segmentStart != null) continue;
      const key = coreTitle(t.title);
      if (key) index.set(key, [...(index.get(key) ?? []), t]);
    }
  }
  indexFor = collections;
  songIndex = index;
  return index;
}

/**
 * The videoId whose audio is on the device for this track: its own, or a downloaded copy of the same
 * recording under another id (album page vs playlist, music video vs audio, Spotify import). Null when none.
 */
export function downloadedIdFor(track: Track, s: IndexState = useDownloads.getState()): string | null {
  if (s.tracks[track.videoId]?.status === 'done') return track.videoId;
  // A resolve-on-play track playing its match keeps its catalog id, which is what a download stored.
  if (isResolveOnPlayId(track.id) && s.tracks[track.id]?.status === 'done') return track.id;
  const key = coreTitle(track.title);
  if (!key) return null;
  const copy = songsByTitle(s.collections)
    .get(key)
    ?.find((t) => s.tracks[t.videoId]?.status === 'done' && sameRecording(track, t));
  return copy?.videoId ?? null;
}

export function useIsTrackDownloaded(track: Track): boolean {
  return useDownloads((s) => downloadedIdFor(track, s) !== null);
}

export interface CollectionProgress {
  done: number;
  total: number;
  bytes: number;
}

export function progressOf(c: DownloadedCollection, tracks: Record<string, TrackDownload>): CollectionProgress {
  let done = 0;
  let bytes = 0;
  for (const id of c.videoIds) {
    const t = tracks[id];
    if (t?.status === 'done') {
      done += 1;
      bytes += t.bytes;
    }
  }
  return { done, total: c.videoIds.length, bytes };
}

/** Collection status plus done count, as one primitive-compared selector result. */
export function useCollectionState(key: string): { status: DownloadedCollection['status'] | null; done: number; total: number } {
  const status = useDownloads((s) => s.collections[key]?.status ?? null);
  const done = useDownloads((s) => {
    const c = s.collections[key];
    return c ? progressOf(c, s.tracks).done : 0;
  });
  const total = useDownloads((s) => s.collections[key]?.videoIds.length ?? 0);
  return { status, done, total };
}

/** Videos of a collection whose download failed. */
export function failedIdsOf(c: DownloadedCollection, tracks: Record<string, TrackDownload>): string[] {
  return c.videoIds.filter((id) => tracks[id]?.status === 'error');
}

export function useFailedCount(key: string): number {
  return useDownloads((s) => {
    const c = s.collections[key];
    return c ? failedIdsOf(c, s.tracks).length : 0;
  });
}

export function useTrackFailed(videoId: string): boolean {
  return useDownloads((s) => s.tracks[videoId]?.status === 'error');
}
