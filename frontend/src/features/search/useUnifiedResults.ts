import { useEffect, useMemo, useState } from 'react';
import type { AlbumSummary, SearchResults, SoundCloudResults, Track, YtPlaylistSummary } from '../../api/types';
import { applyFrozen, collectSongs, pickTop, rankList, rankSongs, serverOrder } from './rank';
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

/** Spotify-first results keep Spotify's order among the official songs. */
const officialOrder = (data: SearchResults, songs: Hit[]) => (data.spotify ? serverOrder(songs, data.songs) : songs);

/**
 * Merge the three search requests into one ranked view without rows jumping around.
 * YT Music renders first in its own ranked order. The merged order is computed once, when both
 * late sources settle or `HOLD_MS` passes, whichever is first; after that the order is frozen and
 * later arrivals only slot in below the fold (`applyFrozen`). A new `data.query` starts over.
 */
export function useUnifiedResults(
  data: SearchResults | undefined,
  soundcloud: Late<SoundCloudResults>,
  youtube: Late<Track[]>,
): UnifiedResults | null {
  const query = data?.query ?? '';
  const [expired, setExpired] = useState<string | null>(null);
  useEffect(() => {
    if (!query) return;
    const id = window.setTimeout(() => setExpired(query), HOLD_MS);
    return () => window.clearTimeout(id);
  }, [query]);

  const lateSettled = !soundcloud.pending && !youtube.pending;
  const holdOver = lateSettled || expired === query;
  const [frozen, setFrozen] = useState<Frozen | null>(null);

  const all = useMemo(() => (data ? collectSongs(data, soundcloud.data, youtube.data) : []), [data, soundcloud.data, youtube.data]);
  const ytItems = useMemo(() => all.filter((i) => i.origin === 'ytm-video' || i.origin === 'youtube'), [all]);
  const scSets = useMemo(() => soundcloud.data?.sets ?? [], [soundcloud.data]);

  // The single re-rank: capture the merged order once per query (render-phase update, no effect).
  const freezeNow = !!data && holdOver && frozen?.query !== query;
  if (freezeNow && data) {
    const songs = officialOrder(data, rankSongs(query, all));
    setFrozen({
      query,
      songs: songs.map((h) => h.key),
      youtube: rankList(query, ytItems).map((h) => h.key),
      top: pickTop(query, data, songs, scSets),
    });
  }
  const live = frozen?.query === query ? frozen : null;

  return useMemo(() => {
    if (!data) return null;
    let songs: Hit[];
    let yt: Hit[];
    let top: TopPick | null;
    if (live) {
      songs = applyFrozen(live.songs, rankSongs(query, all, new Set(live.songs)));
      yt = applyFrozen(live.youtube, rankList(query, ytItems));
      top = live.top;
    } else {
      // Holding: YT Music only (songs + its videos), ranked on their own.
      const early = all.filter((i) => i.origin === 'ytm-song' || i.origin === 'ytm-video');
      songs = officialOrder(data, rankSongs(query, early));
      yt = rankList(query, ytItems.filter((i) => i.origin === 'ytm-video'));
      top = pickTop(query, data, songs);
    }
    const scTracks = live ? rankList(query, all.filter((i) => i.origin === 'soundcloud')) : [];
    const shownSets = live ? scSets : [];

    const albums = data.albums.filter((a) => !isMixtapeAlbum(a));
    const sets = [...shownSets, ...data.albums.filter(isMixtapeAlbum)];
    const { artists, playlists } = data;
    const loadingMore = soundcloud.pending || youtube.pending;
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
      scPending: soundcloud.pending,
      ytPending: youtube.pending,
      empty,
      counts,
    };
  }, [data, live, query, all, ytItems, scSets, soundcloud.pending, youtube.pending]);
}
