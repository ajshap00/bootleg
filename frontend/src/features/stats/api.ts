import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Track } from '../../api/types';

export type StatSort = 'streams' | 'minutes';

export interface StatRange {
  days: number | null;
  start: string | null;
  end: string;
}

export interface StatTotals {
  streams: number;
  seconds: number;
  tracks: number;
  artists: number;
  albums: number;
  daysActive: number;
}

export interface StatPoint {
  start: string;
  streams: number;
  seconds: number;
}

export interface StatTimeline {
  bucket: 'day' | 'week' | 'month';
  points: StatPoint[];
}

export interface TrackStat {
  rank: number;
  track: Track;
  streams: number;
  seconds: number;
  artistKey: string;
  albumKey: string | null;
}

/** A song in "what you actually love": its streams, and plays skipped within the first 10 s. */
export interface LoveStat {
  rank: number;
  track: Track;
  streams: number;
  earlySkips: number;
  /** earlySkips / (streams + earlySkips), 0..1 */
  earlySkipRate: number;
  artistKey: string;
  albumKey: string | null;
}

export interface LoveStats {
  range: StatRange;
  loved: LoveStat[];
  skipped: LoveStat[];
}

export interface ArtistStat {
  rank: number;
  key: string;
  name: string;
  artistId: string | null;
  artworkUrl: string | null;
  streams: number;
  seconds: number;
  genres: string[];
}

export interface AlbumStat {
  rank: number;
  key: string;
  title: string;
  artist: string;
  artistKey: string;
  albumId: string | null;
  artworkUrl: string | null;
  streams: number;
  seconds: number;
}

export interface GenreStat {
  rank: number;
  genre: string;
  streams: number;
  seconds: number;
  artistCount: number;
  artists: string[];
  artworkUrls: string[];
}

interface Ranged {
  range: StatRange;
  sort: StatSort;
  totals: StatTotals;
  timeline: StatTimeline;
}

export interface StatsOverview extends Ranged {
  tracks: TrackStat[];
  artists: ArtistStat[];
  albums: AlbumStat[];
  genres: GenreStat[];
  genresPartial: boolean;
}

export interface ArtistStats extends Ranged {
  artist: ArtistStat;
  artistCount: number;
  firstPlayed: string | null;
  lastPlayed: string | null;
  tracks: TrackStat[];
  albums: AlbumStat[];
}

export interface AlbumStats extends Ranged {
  album: AlbumStat;
  albumCount: number;
  firstPlayed: string | null;
  lastPlayed: string | null;
  tracks: TrackStat[];
}

export interface GenreStats extends Ranged {
  genre: GenreStat;
  artists: ArtistStat[];
  tracks: TrackStat[];
  genresPartial: boolean;
}

/** What the API needs for a range: a preset (`days`, 0 = all time) or a custom local date span. */
export type RangeQuery = { days: number } | { from: string; to: string };

const TZ = () => -new Date().getTimezoneOffset();
const enc = encodeURIComponent;
const FIVE_MIN = 5 * 60_000;

function params(range: RangeQuery, sort: StatSort) {
  return { ...range, sort, tz: TZ() };
}

const rangeKey = (r: RangeQuery) => ('days' in r ? `d${r.days}` : `${r.from}_${r.to}`);

/** Every key starts with 'stats' so a history import invalidates them all. */
export const statsKeys = {
  overview: (r: RangeQuery, sort: StatSort, limit: number) => ['stats', 'overview', rangeKey(r), sort, limit] as const,
  artist: (key: string, r: RangeQuery, sort: StatSort) => ['stats', 'artist', key, rangeKey(r), sort] as const,
  album: (key: string, r: RangeQuery, sort: StatSort) => ['stats', 'album', key, rangeKey(r), sort] as const,
  genre: (genre: string, r: RangeQuery, sort: StatSort) => ['stats', 'genre', genre, rangeKey(r), sort] as const,
  love: (r: RangeQuery) => ['stats', 'love', rangeKey(r)] as const,
};

/** While genres are still being looked up in the background, poll with a gentle backoff. */
function genrePoll(partial: boolean | undefined, updates: number): number | false {
  if (!partial || updates > 12) return false;
  return Math.min(4000 * 1.4 ** updates, 30_000);
}

export const OVERVIEW_LIMIT = 50;

export function useStatsOverview(range: RangeQuery, sort: StatSort) {
  return useQuery({
    queryKey: statsKeys.overview(range, sort, OVERVIEW_LIMIT),
    queryFn: () => api.get<StatsOverview>('/api/stats/overview', { query: { ...params(range, sort), limit: OVERVIEW_LIMIT } }),
    placeholderData: keepPreviousData,
    staleTime: FIVE_MIN,
    refetchInterval: (q) => genrePoll(q.state.data?.genresPartial, q.state.dataUpdateCount),
  });
}

export function useArtistStats(key: string, range: RangeQuery, sort: StatSort) {
  return useQuery({
    queryKey: statsKeys.artist(key, range, sort),
    queryFn: () => api.get<ArtistStats>(`/api/stats/artist/${enc(key)}`, { query: params(range, sort) }),
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === key ? prev : undefined),
    staleTime: FIVE_MIN,
  });
}

export function useAlbumStats(key: string, range: RangeQuery, sort: StatSort) {
  return useQuery({
    queryKey: statsKeys.album(key, range, sort),
    queryFn: () => api.get<AlbumStats>(`/api/stats/album/${enc(key)}`, { query: params(range, sort) }),
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === key ? prev : undefined),
    staleTime: FIVE_MIN,
  });
}

export function useGenreStats(genre: string, range: RangeQuery, sort: StatSort) {
  return useQuery({
    queryKey: statsKeys.genre(genre, range, sort),
    queryFn: () => api.get<GenreStats>(`/api/stats/genre/${enc(genre)}`, { query: params(range, sort) }),
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === genre ? prev : undefined),
    staleTime: FIVE_MIN,
    refetchInterval: (q) => genrePoll(q.state.data?.genresPartial, q.state.dataUpdateCount),
  });
}

export const LOVE_LIMIT = 20;

export function useStatsLove(range: RangeQuery) {
  return useQuery({
    queryKey: statsKeys.love(range),
    queryFn: () => api.get<LoveStats>('/api/stats/love', { query: { ...range, tz: TZ(), limit: LOVE_LIMIT } }),
    placeholderData: keepPreviousData,
    staleTime: FIVE_MIN,
  });
}
