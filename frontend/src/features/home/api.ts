import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Track } from '../../api/types';

export interface NewRelease {
  /** `spotify:<albumId>`: opens the catalog album page. */
  browseId: string;
  title: string;
  artist: string;
  /** The YT artist page of the top artist it was found for. */
  artistId: string | null;
  releaseDate: string;
  kind: 'album' | 'single' | 'ep';
  trackCount: number;
  artworkUrl: string | null;
}

export interface HomeNewReleases {
  items: NewRelease[];
  /** A background refresh is running on the server: ask again shortly. */
  pending: boolean;
  updatedAt: string | null;
}

export interface RediscoverAlbum {
  key: string;
  title: string;
  artist: string;
  albumId: string;
  artworkUrl: string | null;
  streams: number;
  lastPlayedAt: string;
}

export interface RediscoverArtist {
  key: string;
  name: string;
  artistId: string;
  artworkUrl: string | null;
  streams: number;
  lastPlayedAt: string;
}

export interface HomeRediscover {
  albums: RediscoverAlbum[];
  artists: RediscoverArtist[];
}

export interface ForYouArtist {
  name: string;
  artistId: string;
  artworkUrl: string | null;
  /** A top artist of the user's this one was found through. */
  because: string | null;
}

export interface ForYouMix {
  /** `for-you` (the main mix), `new-for-you`, `on-repeat`, `release-radar`, `repeat-rewind` or `genre:<slug>`. */
  id: string;
  /** Missing in answers cached before it existed: see `mixKind`. */
  kind?: 'for_you' | 'new_for_you' | 'on_repeat' | 'release_radar' | 'repeat_rewind' | 'genre';
  genre: string | null;
  tracks: Track[];
  /** When the server last rebuilt this mix (ISO). Missing in older answers; see `mixUpdatedAt`. */
  updatedAt?: string | null;
  /** Snake-case spelling of `updatedAt`, accepted too. */
  updated_at?: string | null;
}

export interface ForYouAlbum {
  albumId: string;
  title: string;
  artist: string;
  artistId: string | null;
  artworkUrl: string | null;
  /** A top artist of the user's this one was found through. */
  because: string | null;
}

export interface HomeForYou {
  /** Songs the user hasn't played, in mix order (the main mix's tracks). */
  tracks: Track[];
  /** Absent in caches persisted before mixes existed: fall back to one mix from `tracks`. */
  mixes?: ForYouMix[];
  albums?: ForYouAlbum[];
  artists: ForYouArtist[];
  /** A background refresh is running on the server: ask again shortly. */
  pending: boolean;
  updatedAt: string | null;
}

export interface DiveInAlbum {
  key: string;
  title: string;
  artist: string;
  albumId: string;
  artworkUrl: string | null;
  playedTracks: number;
  trackCount: number | null;
}

export interface DiveInArtist {
  key: string;
  name: string;
  artistId: string;
  artworkUrl: string | null;
  playedTracks: number;
  streams: number;
}

export interface HomeDiveIn {
  albums: DiveInAlbum[];
  artists: DiveInArtist[];
}

// Root 'home' is persisted (api/persist.ts), so these shelves paint from disk on reopen.
const homeKeys = {
  newReleases: ['home', 'new-releases'] as const,
  rediscover: ['home', 'rediscover'] as const,
  forYou: ['home', 'for-you'] as const,
  diveIn: ['home', 'dive-in'] as const,
};

const PENDING_POLL_MS = 6000;
const MAX_POLLS = 10;

/** New releases from the user's top artists. Never blocks home: the server answers from cache at once. */
export function useNewReleases() {
  // Polls counted per mount (dataUpdateCount is restored from disk, so it would cap for good).
  const polls = useRef(0);
  return useQuery({
    queryKey: homeKeys.newReleases,
    queryFn: () => api.get<HomeNewReleases>('/api/home/new-releases'),
    staleTime: 30 * 60_000,
    // While the server refreshes in the background, look again a few times, then give up until next visit.
    refetchInterval: (q) => {
      if (!q.state.data?.pending || polls.current >= MAX_POLLS) return false;
      polls.current += 1;
      return PENDING_POLL_MS;
    },
  });
}

/** Albums and artists played a lot, but not in the last 60 days. Database only on the server. */
export function useRediscover() {
  return useQuery({
    queryKey: homeKeys.rediscover,
    queryFn: () => api.get<HomeRediscover>('/api/home/rediscover'),
    staleTime: 60 * 60_000,
  });
}

/** Songs and artists the user hasn't heard, found through their taste. Polls like new releases while the server builds it. */
export function useForYou() {
  const polls = useRef(0);
  return useQuery({
    queryKey: homeKeys.forYou,
    queryFn: () => api.get<HomeForYou>('/api/home/for-you'),
    staleTime: 30 * 60_000,
    refetchInterval: (q) => {
      if (!q.state.data?.pending || polls.current >= MAX_POLLS) return false;
      polls.current += 1;
      return PENDING_POLL_MS;
    },
  });
}

/** Albums and artists the user has only sampled a few songs of. */
export function useDiveIn() {
  return useQuery({
    queryKey: homeKeys.diveIn,
    queryFn: () => api.get<HomeDiveIn>('/api/home/dive-in'),
    staleTime: 60 * 60_000,
  });
}
