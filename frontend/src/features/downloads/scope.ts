import { createContext, useContext } from 'react';
import type { Track } from '../../api/types';
import { useDownloads, useIsTrackDownloaded, useTrackFailed } from './store';

const DownloadScopeContext = createContext<string | null>(null);

/** Wraps a collection page's rows with its download key (`collectionKey`), so rows can also mark what is missing. */
export const DownloadScope = DownloadScopeContext.Provider;

/**
 * What a song row shows for downloads:
 * - 'failed': this id's download failed (always shown).
 * - Inside a page whose collection download is on: 'missing' until the song is on the device, then 'downloaded'.
 * - Elsewhere: 'downloaded' when a copy is on the device, else nothing.
 */
export type TrackMark = 'failed' | 'missing' | 'downloaded' | null;

export function useTrackMark(track: Track): TrackMark {
  const scope = useContext(DownloadScopeContext);
  const scopeOn = useDownloads((s) => (scope ? scope in s.collections : false));
  const done = useIsTrackDownloaded(track);
  const failed = useTrackFailed(track.videoId);
  if (failed) return 'failed';
  if (scopeOn) return done ? 'downloaded' : 'missing';
  return done ? 'downloaded' : null;
}
