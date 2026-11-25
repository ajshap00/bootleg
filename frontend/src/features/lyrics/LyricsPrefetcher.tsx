import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchLyrics } from '../../api/queries';
import { resolveNext, usePlayerStore } from '../../player/store';
import type { Track } from '../../api/types';
import { lyricsParams } from './params';

/** Wait so the lyrics request does not compete with the new track's stream start. */
const PREFETCH_DELAY_MS = 1000;
/** The next track's lyrics come after the current one's (and after its stream has started). */
const NEXT_PREFETCH_DELAY_MS = 3000;

/**
 * Prefetches the current track's lyrics shortly after it changes, so the lyrics view opens filled,
 * then the next track's, so a skip usually finds them cached (the line under the cover and the
 * Lyrics card show at once instead of waiting on a request).
 */
export function LyricsPrefetcher() {
  const track = usePlayerStore((s) => s.current?.track);
  const next = usePlayerStore((s) => resolveNext(s, false)?.current?.track);
  usePrefetch(track, PREFETCH_DELAY_MS);
  usePrefetch(next, NEXT_PREFETCH_DELAY_MS);
  return null;
}

function usePrefetch(track: Track | undefined, delay: number) {
  const client = useQueryClient();
  useEffect(() => {
    const params = lyricsParams(track);
    if (!params?.videoId) return;
    const timer = window.setTimeout(() => prefetchLyrics(client, params), delay);
    return () => window.clearTimeout(timer);
  }, [client, track, delay]);
}
