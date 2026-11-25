import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Track } from '../../api/types';
import { lyricsParams } from './params';

/**
 * The "Synced" tag on track rows: this exact version has time-synced lyrics that line up with it.
 * The server answers from lyrics lookups it already made (by playing, or its paced warm-up of
 * unreleased and From YouTube shelves) with the same rule the lyrics view uses, so a tag never
 * promises lines the player will not show. Rows ask one by one; asks made in the same tick go out
 * as one request. Not looked up yet = no tag for now: the server queues it for its paced warm-up,
 * so the tag shows on a later visit.
 */
interface Ask {
  videoId: string;
  duration: number;
  /** Sent so a row not looked up yet is queued for the server's paced warm-up. */
  title: string;
  artist: string;
}

const BATCH = 200;
let waiting: { ask: Ask; done: (synced: boolean) => void; fail: (e: unknown) => void }[] = [];
let scheduled = false;

function flush() {
  scheduled = false;
  const batch = waiting;
  waiting = [];
  for (let i = 0; i < batch.length; i += BATCH) {
    const part = batch.slice(i, i + BATCH);
    api
      .post<{ ids: string[] }>('/api/lyrics/synced', { tracks: part.map((p) => p.ask) })
      .then(({ ids }) => {
        const synced = new Set(ids);
        for (const p of part) p.done(synced.has(p.ask.videoId));
      })
      .catch((e: unknown) => {
        for (const p of part) p.fail(e);
      });
  }
}

function ask(a: Ask): Promise<boolean> {
  return new Promise((done, fail) => {
    waiting.push({ ask: a, done, fail });
    if (!scheduled) {
      scheduled = true;
      setTimeout(flush, 0);
    }
  });
}

/** Whether `track` (the version that would play) is known to have lyrics that line up. */
export function useHasSyncedLyrics(track: Track): boolean {
  const p = lyricsParams(track);
  const a = p && p.duration > 0 ? { videoId: p.videoId, duration: Math.round(p.duration), title: p.title, artist: p.artist } : null;
  const q = useQuery({
    queryKey: ['lyrics-synced', a?.videoId ?? '', a?.duration ?? 0],
    queryFn: () => ask(a as Ask),
    enabled: !!a,
    retry: false,
    staleTime: 5 * 60_000,
  });
  return q.data === true;
}
