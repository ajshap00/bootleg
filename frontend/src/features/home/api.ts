import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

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

// Root 'home' is persisted (api/persist.ts), so both shelves paint from disk on reopen.
const homeKeys = {
  newReleases: ['home', 'new-releases'] as const,
  rediscover: ['home', 'rediscover'] as const,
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
