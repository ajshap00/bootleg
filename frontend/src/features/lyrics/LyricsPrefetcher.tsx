import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchLyrics } from '../../api/queries';
import { usePlayerStore } from '../../player/store';
import { lyricsParams } from './params';

/** Wait so the lyrics request does not compete with the new track's stream start. */
const PREFETCH_DELAY_MS = 1000;

/** Prefetches the current track's lyrics shortly after it changes, so the lyrics view opens filled. */
export function LyricsPrefetcher() {
  const client = useQueryClient();
  const track = usePlayerStore((s) => s.current?.track);
  useEffect(() => {
    const params = lyricsParams(track);
    if (!params?.videoId) return;
    const timer = window.setTimeout(() => prefetchLyrics(client, params), PREFETCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [client, track]);
  return null;
}
