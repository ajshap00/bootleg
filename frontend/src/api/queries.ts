import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { api, isApiError } from './client';
import type { AlbumPage, ArtistPage, Lyrics, SearchResults, Track } from './types';

const TEN_MIN = 10 * 60_000;

export interface LyricsParams {
  videoId: string;
  title: string;
  artist: string;
  duration: number;
}

/** Query-key factory for every catalog GET. */
export const qk = {
  search: (q: string) => ['search', q] as const,
  suggest: (q: string) => ['suggest', q] as const,
  artist: (id: string) => ['artist', id] as const,
  album: (id: string) => ['album', id] as const,
  ytPlaylist: (id: string) => ['ytplaylist', id] as const,
  track: (videoId: string) => ['track', videoId] as const,
  related: (videoId: string) => ['related', videoId] as const,
  lyrics: (p: LyricsParams) => ['lyrics', p.videoId, p.title, p.artist, Math.round(p.duration)] as const,
};

const enc = encodeURIComponent;

const fetchers = {
  search: (q: string, signal?: AbortSignal) => api.get<SearchResults>('/api/search', { query: { q }, signal }),
  suggest: (q: string, signal?: AbortSignal) => api.get<string[]>('/api/search/suggest', { query: { q }, signal }),
  artist: (id: string) => api.get<ArtistPage>(`/api/artist/${enc(id)}`),
  album: (id: string) => api.get<AlbumPage>(`/api/album/${enc(id)}`),
  ytPlaylist: (id: string) => api.get<AlbumPage>(`/api/ytplaylist/${enc(id)}`),
  track: (videoId: string) => api.get<Track>(`/api/track/${enc(videoId)}`),
  related: (videoId: string) => api.get<Track[]>(`/api/related/${enc(videoId)}`),
  lyrics: async (p: LyricsParams): Promise<Lyrics | null> => {
    try {
      return await api.get<Lyrics>('/api/lyrics', {
        query: { videoId: p.videoId, title: p.title, artist: p.artist, duration: Math.round(p.duration) },
      });
    } catch (e) {
      if (isApiError(e) && e.status === 404) return null;
      throw e;
    }
  },
};

export function useSearch(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: qk.search(term),
    queryFn: ({ signal }) => fetchers.search(term, signal),
    enabled: term.length > 0,
    placeholderData: keepPreviousData,
    staleTime: TEN_MIN,
  });
}

export function useSuggest(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: qk.suggest(term),
    queryFn: ({ signal }) => fetchers.suggest(term, signal),
    enabled: term.length > 0,
    placeholderData: keepPreviousData,
    staleTime: TEN_MIN,
  });
}

export function useArtist(id: string | undefined) {
  return useQuery({
    queryKey: qk.artist(id ?? ''),
    queryFn: () => fetchers.artist(id as string),
    enabled: !!id,
    placeholderData: keepPreviousData,
    staleTime: TEN_MIN,
  });
}

export function useAlbum(id: string | undefined) {
  return useQuery({
    queryKey: qk.album(id ?? ''),
    queryFn: () => fetchers.album(id as string),
    enabled: !!id,
    placeholderData: keepPreviousData,
    staleTime: TEN_MIN,
  });
}

export function useYtPlaylist(id: string | undefined) {
  return useQuery({
    queryKey: qk.ytPlaylist(id ?? ''),
    queryFn: () => fetchers.ytPlaylist(id as string),
    enabled: !!id,
    placeholderData: keepPreviousData,
    staleTime: TEN_MIN,
  });
}

export function useTrack(videoId: string | undefined) {
  return useQuery({
    queryKey: qk.track(videoId ?? ''),
    queryFn: () => fetchers.track(videoId as string),
    enabled: !!videoId,
    staleTime: TEN_MIN,
  });
}

export function useRelated(videoId: string | undefined) {
  return useQuery({
    queryKey: qk.related(videoId ?? ''),
    queryFn: () => fetchers.related(videoId as string),
    enabled: !!videoId,
    placeholderData: keepPreviousData,
    staleTime: TEN_MIN,
  });
}

/** Resolves to null when no lyrics exist (404); other errors surface normally. */
export function useLyrics(params: LyricsParams | null) {
  return useQuery({
    queryKey: qk.lyrics(params ?? { videoId: '', title: '', artist: '', duration: 0 }),
    queryFn: () => fetchers.lyrics(params as LyricsParams),
    enabled: !!params?.videoId,
    retry: false,
    placeholderData: keepPreviousData,
    staleTime: TEN_MIN,
  });
}

export function prefetchArtist(qc: QueryClient, id: string): Promise<void> {
  return qc.prefetchQuery({ queryKey: qk.artist(id), queryFn: () => fetchers.artist(id), staleTime: TEN_MIN });
}

export function prefetchAlbum(qc: QueryClient, id: string): Promise<void> {
  return qc.prefetchQuery({ queryKey: qk.album(id), queryFn: () => fetchers.album(id), staleTime: TEN_MIN });
}

export function prefetchYtPlaylist(qc: QueryClient, id: string): Promise<void> {
  return qc.prefetchQuery({
    queryKey: qk.ytPlaylist(id),
    queryFn: () => fetchers.ytPlaylist(id),
    staleTime: TEN_MIN,
  });
}

/** Calls `fn` once, the first time `ref` scrolls near the viewport. `enabled` false never observes. */
export function usePrefetchOnVisible(ref: RefObject<Element | null>, fn: () => void, enabled = true): void {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          fnRef.current();
        }
      },
      { rootMargin: '120px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled]);
}
