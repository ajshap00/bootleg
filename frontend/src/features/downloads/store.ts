import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Track } from '../../api/types';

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

export function useIsTrackDownloaded(videoId: string): boolean {
  return useDownloads((s) => s.tracks[videoId]?.status === 'done');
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
