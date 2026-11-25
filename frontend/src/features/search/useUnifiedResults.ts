import { useEffect, useState } from 'react';
import type { AlbumSummary, SearchResults, SoundCloudResults, Track, YtPlaylistSummary } from '../../api/types';
import { applyFrozen, collectSongs, mergeBelowShown, pickTop, rankList, rankSongs, relevantResults, relevantSoundcloud, relevantTracks, upstreamBonus } from './rank';
import type { Hit, TopPick } from './rank';

/** Longest the late sources may hold the single re-rank. */
export const HOLD_MS = 1500;

export const CHIPS = ['all', 'songs', 'artists', 'albums', 'sets', 'playlists', 'soundcloud', 'youtube'] as const;
export type Chip = (typeof CHIPS)[number];

export interface UnifiedResults {
  query: string;
  top: TopPick | null;
  /** Unified, deduped, relevance-ranked songs from every source. */
  songs: Hit[];
  artists: SearchResults['artists'];
  albums: AlbumSummary[];
  /** SoundCloud sets plus mixtape albums. */
  sets: (YtPlaylistSummary | AlbumSummary)[];
  playlists: YtPlaylistSummary[];
  scSets: YtPlaylistSummary[];
  scTracks: Hit[];
  /** YT Music videos plus plain-YouTube results. */
  youtube: Hit[];
  /** A late source (SoundCloud or plain YouTube) is still loading. */
  loadingMore: boolean;
  scPending: boolean;
  ytPending: boolean;
  /** Nothing anywhere, and nothing still loading. */
  empty: boolean;
  counts: Record<Chip, number>;
}

interface Late<T> {
  data?: T;
  pending: boolean;
}

/** Orders captured at the single re-rank, keyed by the query they answer. */
interface Frozen {
  query: string;
  songs: string[];
  youtube: string[];
  top: TopPick | null;
}

const isMixtapeAlbum = (a: AlbumSummary) => a.kind === 'mixtape';

/**
 * Remembers the last few results of `fn` by argument identity. Query data keeps its identity in
 * the query cache, so a Search page mounted again (Back from an artist) reuses the ranked view
 * instead of filtering and ranking every row again on the way in.
 */
function lastCalls<A extends readonly unknown[], R>(fn: (...args: A) => R, size = 4): (...args: A) => R {
  const calls: { args: A; value: R }[] = [];
  return (...args) => {
    const at = calls.findIndex((c) => c.args.every((v, k) => Object.is(v, args[k])));
    const call = at >= 0 ? calls.splice(at, 1)[0] : undefined;
    const value = call ? call.value : fn(...args);
    calls.unshift({ args, value });
    calls.length = Math.min(calls.length, size);
    return value;
  };
}

const filterResults = lastCalls(relevantResults);
const bonusFor = lastCalls(upstreamBonus);
const filterSoundcloud = lastCalls(relevantSoundcloud);
const filterTracks = lastCalls(relevantTracks);
const collect = lastCalls((data: SearchResults, sc?: SoundCloudResults, yt?: Track[]) => {
  const all = collectSongs(data, sc, yt);
  return {
    all,
    early: all.filter((i) => i.origin === 'ytm-song' || i.origin === 'ytm-video'),
    ytItems: all.filter((i) => i.origin === 'ytm-video' || i.origin === 'youtube'),
  };
});

/**
 * The order captured at each response's re-rank, so a page mounted again on the same response
 * keeps it rather than ranking again. A new response for the query starts over, as on first load.
 */
const frozenFor = new WeakMap<SearchResults, Frozen>();

type Songs = ReturnType<typeof collect>;

const buildView = lastCalls(
  (
    query: string,
    data: SearchResults,
    live: Frozen | null,
    { all, early, ytItems }: Songs,
    bonus: Map<string, number> | undefined,
    scSets: YtPlaylistSummary[],
    scPending: boolean,
    ytPending: boolean,
  ): UnifiedResults => {
    let songs: Hit[];
    let yt: Hit[];
    let top: TopPick | null;
    if (live) {
      songs = applyFrozen(live.songs, rankSongs(query, all, new Set(live.songs), bonus));
      yt = applyFrozen(live.youtube, rankList(query, ytItems));
      top = live.top;
    } else {
      // Holding: YT Music only (songs + its videos), ranked on their own.
      songs = rankSongs(query, early, undefined, bonus);
      yt = rankList(query, ytItems.filter((i) => i.origin === 'ytm-video'));
      top = pickTop(query, data, songs);
    }
    const scTracks = live ? rankList(query, all.filter((i) => i.origin === 'soundcloud')) : [];
    const shownSets = live ? scSets : [];

    const albums = data.albums.filter((a) => !isMixtapeAlbum(a));
    const sets = [...shownSets, ...data.albums.filter(isMixtapeAlbum)];
    const { artists, playlists } = data;
    const loadingMore = scPending || ytPending;
    const counts: Record<Chip, number> = {
      all: 1,
      songs: songs.length,
      artists: artists.length,
      albums: albums.length,
      sets: sets.length,
      playlists: playlists.length,
      soundcloud: scTracks.length + shownSets.length,
      youtube: yt.length,
    };
    const empty = !top && !loadingMore && Object.entries(counts).every(([k, v]) => k === 'all' || v === 0);
    return {
      query,
      top,
      songs,
      artists,
      albums,
      sets,
      playlists,
      scSets: shownSets,
      scTracks,
      youtube: yt,
      loadingMore,
      scPending,
      ytPending,
      empty,
      counts,
    };
  },
);

const NO_SETS: YtPlaylistSummary[] = [];

/**
 * Merge the three search requests into one ranked view without rows jumping around.
 * Rows sharing no meaningful word with the query are dropped first (`relevantResults`), so a
 * gibberish query ends in the empty state. YT Music renders first in its own ranked order. The merged order is computed once, when both
 * late sources settle or `HOLD_MS` passes, whichever is first; after that the order is frozen and
 * later arrivals only slot in below the fold (`applyFrozen`). The top rows already painted from
 * YT Music alone keep their places through that re-rank, so a tap never lands on a row that just
 * moved. A new `data.query` starts over.
 */
export function useUnifiedResults(
  rawData: SearchResults | undefined,
  soundcloud: Late<SoundCloudResults>,
  youtube: Late<Track[]>,
): UnifiedResults | null {
  const query = rawData?.query ?? '';
  const filtered = rawData ? filterResults(rawData) : null;
  const data = filtered?.data;
  const bonus = filtered ? bonusFor(filtered.data, filtered.lyricKeys) : undefined;
  const scData = soundcloud.data ? filterSoundcloud(query, soundcloud.data) : undefined;
  const ytData = youtube.data ? filterTracks(query, youtube.data) : undefined;
  const [expired, setExpired] = useState<string | null>(null);
  useEffect(() => {
    if (!query) return;
    const id = window.setTimeout(() => setExpired(query), HOLD_MS);
    return () => window.clearTimeout(id);
  }, [query]);

  const lateSettled = !soundcloud.pending && !youtube.pending;
  const holdOver = lateSettled || expired === query;
  // A page mounted again starts from the order this response already froze.
  const [frozen, setFrozen] = useState<Frozen | null>(() => (rawData && frozenFor.get(rawData)) || null);
  // The query whose YT-Music-only view has been rendered (render-phase update, no effect).
  const [earlyShown, setEarlyShown] = useState<string | null>(null);

  const songs = data ? collect(data, scData, ytData) : null;
  const scSets = scData?.sets ?? NO_SETS;

  if (data && !holdOver && earlyShown !== query) setEarlyShown(query);

  // The single re-rank: capture the merged order once per query (render-phase update, no effect).
  const freezeNow = !!data && holdOver && frozen?.query !== query;
  if (freezeNow && rawData && data && songs) {
    // Rows already on screen keep their places; the merged ranking fills in below them.
    const merged = earlyShown === query ? mergeBelowShown(query, songs.early, songs.all, bonus) : rankSongs(query, songs.all, undefined, bonus);
    const next: Frozen = {
      query,
      songs: merged.map((h) => h.key),
      youtube: rankList(query, songs.ytItems).map((h) => h.key),
      top: pickTop(query, data, merged, scSets),
    };
    frozenFor.set(rawData, next);
    setFrozen(next);
  }
  const live = frozen?.query === query ? frozen : null;

  return data && songs ? buildView(query, data, live, songs, bonus, scSets, soundcloud.pending, youtube.pending) : null;
}
