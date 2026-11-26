import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { api, isApiError } from './client';
import { notePending, pendingRetryDelay, pendingRun } from './pending';
import type {
  AlbumPage,
  AlbumSummary,
  ArtistPage,
  ArtistSummary,
  HistoryEntry,
  Lyrics,
  Playlist,
  PersonalSearchResults,
  PlaylistSummary,
  SearchResults,
  Share,
  SongCredits,
  SoundCloudResults,
  TasteProfile,
  Track,
  UnofficialShelf,
  UnofficialTape,
  UnreleasedResults,
  User,
} from './types';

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
  searchYoutube: (q: string) => ['search-youtube', q] as const,
  searchSoundcloud: (q: string) => ['search-soundcloud', q] as const,
  searchPersonal: (q: string) => ['search-personal', q] as const,
  searchUnreleased: (q: string) => ['search-unreleased', q] as const,
  /** Under the persisted 'me' root: restored on a cold start, cleared on sign-out. */
  taste: ['me', 'taste'] as const,
  suggest: (q: string) => ['suggest', q] as const,
  artist: (id: string) => ['artist', id] as const,
  album: (id: string) => ['album', id] as const,
  artistUnofficial: (id: string) => ['artist', id, 'unofficial'] as const,
  artistUnreleased: (id: string) => ['artist', id, 'unreleased'] as const,
  artistYoutube: (id: string) => ['artist', id, 'youtube'] as const,
  unofficial: (id: string) => ['unofficial', id] as const,
  ytPlaylist: (id: string) => ['ytplaylist', id] as const,
  artistImages: (ids: readonly string[]) => ['artist-images', ids.join(',')] as const,
  track: (videoId: string) => ['track', videoId] as const,
  related: (videoId: string) => ['related', videoId] as const,
  lyrics: (p: LyricsParams) => ['lyrics', p.videoId, p.title, p.artist, Math.round(p.duration)] as const,
  credits: (title: string, artist: string) => ['credits', title, artist] as const,
  likeIds: ['library', 'like-ids'] as const,
  likes: ['library', 'likes'] as const,
  savedAlbums: ['library', 'albums'] as const,
  savedArtists: ['library', 'artists'] as const,
  playlists: ['playlists', 'list'] as const,
  playlist: (id: number) => ['playlists', 'detail', id] as const,
  history: (limit: number) => ['history', limit] as const,
  users: ['users'] as const,
  shares: ['shares'] as const,
  sharesSent: ['shares', 'sent'] as const,
};

const enc = encodeURIComponent;

const fetchers = {
  search: (q: string, signal?: AbortSignal) => api.get<SearchResults>('/api/search', { query: { q }, signal }),
  searchYoutube: (q: string, signal?: AbortSignal) => api.get<Track[]>('/api/search/youtube', { query: { q }, signal }),
  searchSoundcloud: (q: string, signal?: AbortSignal) =>
    api.get<SoundCloudResults>('/api/search/soundcloud', { query: { q }, signal }),
  suggest: (q: string, signal?: AbortSignal) => api.get<string[]>('/api/search/suggest', { query: { q }, signal }),
  searchPersonal: (q: string, signal?: AbortSignal) =>
    api.get<PersonalSearchResults>('/api/search/personal', { query: { q }, signal }),
  searchUnreleased: (q: string, signal?: AbortSignal) =>
    api.get<PersonalSearchResults>('/api/search/unreleased', { query: { q }, signal }),
  taste: (signal?: AbortSignal) => api.get<TasteProfile>('/api/me/taste', { signal }),
  artist: (id: string) => api.get<ArtistPage>(`/api/artist/${enc(id)}`),
  album: (id: string) => api.get<AlbumPage>(`/api/album/${enc(id)}`),
  artistUnofficial: (id: string) => api.get<UnofficialShelf>(`/api/artist/${enc(id)}/unofficial`),
  artistYoutube: (id: string) => api.get<Track[]>(`/api/artist/${enc(id)}/youtube`),
  artistUnreleased: (id: string) => api.get<UnreleasedResults>(`/api/artist/${enc(id)}/unreleased`),
  unofficial: (id: string) => api.get<UnofficialTape>(`/api/unofficial/${enc(id)}`),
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
    staleTime: (query) => (query.state.data?.degraded ? 30_000 : TEN_MIN),
  });
}

/** Warm the cache for a likely search (hovered or pressed suggestion). */
export function prefetchSearch(client: QueryClient, q: string): void {
  const term = q.trim();
  if (!term) return;
  void client.prefetchQuery({
    queryKey: qk.search(term),
    queryFn: ({ signal }) => fetchers.search(term, signal),
    staleTime: TEN_MIN,
  });
}

/**
 * Plain-YouTube results for `q`; the page passes the query `/api/search` already answered, so
 * this loads after the main results. No placeholder: old rows must not sit under new results.
 */
export function useSearchYoutube(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: qk.searchYoutube(term),
    queryFn: ({ signal }) => fetchers.searchYoutube(term, signal),
    enabled: term.length > 0,
    // An empty answer is often a failed upstream search (cached 30 s server-side): retry sooner.
    staleTime: (query) => (query.state.data?.length ? TEN_MIN : 30_000),
  });
}

/** SoundCloud uploads and sets for `q`; loads after the main results like `useSearchYoutube`. */
export function useSearchSoundcloud(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: qk.searchSoundcloud(term),
    queryFn: ({ signal }) => fetchers.searchSoundcloud(term, signal),
    enabled: term.length > 0,
    staleTime: (query) => (query.state.data?.tracks.length ? TEN_MIN : 30_000),
  });
}

/**
 * The user's own tracks matching `q` (library plays and likes). Fired with the main search, on the
 * typed query. No retry and no placeholder: a failure or a missing endpoint just means no personal rows.
 */
export function useSearchPersonal(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: qk.searchPersonal(term),
    queryFn: ({ signal }) => fetchers.searchPersonal(term, signal),
    enabled: term.length > 0,
    retry: false,
    staleTime: 60_000,
  });
}

/** Unreleased songs by the user's top artists matching `q`; slow (time-boxed server-side), merged in late. */
export function useSearchUnreleased(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: qk.searchUnreleased(term),
    queryFn: ({ signal }) => fetchers.searchUnreleased(term, signal),
    enabled: term.length > 0,
    retry: false,
    staleTime: TEN_MIN,
  });
}

const TASTE_STALE = 15 * 60_000;

/** The user's listening profile for personal ranking. A failure leaves it undefined: ranking as without one. */
export function useTaste() {
  return useQuery({
    queryKey: qk.taste,
    queryFn: ({ signal }) => fetchers.taste(signal),
    retry: false,
    staleTime: TASTE_STALE,
  });
}

/** Load the taste profile ahead of the first search (app start, signed in). */
export function prefetchTaste(client: QueryClient): void {
  void client.prefetchQuery({
    queryKey: qk.taste,
    queryFn: ({ signal }) => fetchers.taste(signal),
    retry: false,
    staleTime: TASTE_STALE,
  });
}

/** Imperative search through the shared cache (same key and freshness as `useSearch`). */
export function fetchSearch(client: QueryClient, q: string): Promise<SearchResults> {
  const term = q.trim();
  return client.fetchQuery({
    queryKey: qk.search(term),
    queryFn: ({ signal }) => fetchers.search(term, signal),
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

/** Most artist ids one `/api/artist-images` request takes. */
export const ARTIST_IMAGES_MAX = 40;

/**
 * Pictures for up to 40 artists in one request: id to image URL, or null when the artist has none.
 * Pictures rarely change, so the answer is kept a day (and persisted to disk).
 */
export function useArtistImages(ids: readonly string[]) {
  // The first 40 distinct ids (callers pass the most prominent first), sorted so order changes reuse the cache.
  const key = [...new Set(ids)].slice(0, ARTIST_IMAGES_MAX).sort();
  return useQuery({
    queryKey: qk.artistImages(key),
    queryFn: ({ signal }): Promise<Record<string, string | null>> =>
      api
        .get<{ images: Record<string, string | null> }>('/api/artist-images', { query: { ids: key.join(',') }, signal })
        .then((r) => r.images),
    enabled: key.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 24 * 60 * 60_000,
  });
}

/**
 * The artist page. A `stale` answer (the server's stored copy while it rebuilds, or a partial page
 * after a slow YouTube call) paints at once, is refetched on mount and then with backoff, so the
 * full page replaces it in place.
 */
export function useArtist(id: string | undefined) {
  const key = qk.artist(id ?? '');
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const page = await fetchers.artist(id as string);
      notePending(pendingKey(key), page.stale);
      return page;
    },
    enabled: !!id,
    placeholderData: keepPreviousData,
    staleTime: (query) => (query.state.data?.stale ? 0 : TEN_MIN),
    // A few tries only: each one past the server's 30 s retry may rebuild the page (YouTube calls).
    refetchInterval: (query) => pendingRetryDelay(query.state.data?.stale, pendingRun(pendingKey(key)), STALE_TRIES),
  });
}

/** Refetches of a `stale` artist page (2 + 4 + 8 + 16 + 30 + 30 s). */
const STALE_TRIES = 6;

/** The `pending.ts` counter key of a query. */
export function pendingKey(key: readonly unknown[]): string {
  return key.join('/');
}

/**
 * Slow the first time (MusicBrainz); kept separate so the artist page never waits on it. While the
 * server answers `degraded` (still building or retrying) it is asked again with backoff.
 */
export function useArtistUnofficial(id: string | undefined) {
  const key = qk.artistUnofficial(id ?? '');
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const shelf = await fetchers.artistUnofficial(id as string);
      notePending(pendingKey(key), shelf.degraded);
      return shelf;
    },
    enabled: !!id,
    retry: 2,
    staleTime: (query) => (query.state.data?.degraded ? 0 : 60 * 60_000),
    refetchInterval: (query) => pendingRetryDelay(query.state.data?.degraded, pendingRun(pendingKey(key))),
  });
}

/** The "From YouTube" shelf: its search is slower than the page, so it loads on its own. */
export function useArtistYoutube(id: string | undefined) {
  return useQuery({
    queryKey: qk.artistYoutube(id ?? ''),
    queryFn: () => fetchers.artistYoutube(id as string),
    enabled: !!id,
    retry: 1,
    staleTime: TEN_MIN,
  });
}

/**
 * Fan uploads. While the server answers `degraded` (a search still running or due a retry) the
 * list is asked for again with backoff until it is complete.
 */
export function useArtistUnreleased(id: string | undefined) {
  const key = qk.artistUnreleased(id ?? '');
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const found = await fetchers.artistUnreleased(id as string);
      notePending(pendingKey(key), found.degraded);
      return found;
    },
    enabled: !!id,
    retry: 2,
    staleTime: (query) => (query.state.data?.degraded ? 0 : TEN_MIN),
    refetchInterval: (query) => pendingRetryDelay(query.state.data?.degraded, pendingRun(pendingKey(key))),
  });
}

/** Resolving can take ~10 s; the result is stable, so cache it for an hour. */
export function useUnofficialTape(id: string | undefined) {
  return useQuery({
    queryKey: qk.unofficial(id ?? ''),
    queryFn: () => fetchers.unofficial(id as string),
    enabled: !!id,
    retry: (count, e) => !(isApiError(e) && e.status >= 400 && e.status < 500) && count < 1,
    staleTime: 60 * 60_000,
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

/** Warm the lyrics cache (same key, fetcher and freshness as `useLyrics`). */
export function prefetchLyrics(client: QueryClient, params: LyricsParams): void {
  void client.prefetchQuery({
    queryKey: qk.lyrics(params),
    queryFn: () => fetchers.lyrics(params),
    retry: false,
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

/**
 * The artist page for a card that is on screen (Now Playing). Fetched the way a prefetch is, so
 * the server never starts the Unreleased shelf's searches just because a song is playing.
 */
export function useArtistForCard(id: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: qk.artist(id ?? ''),
    queryFn: () => api.get<ArtistPage>(`/api/artist/${enc(id as string)}`, { query: { prefetch: true } }),
    enabled: !!id && enabled,
    staleTime: TEN_MIN,
  });
}

/** Song credits from Genius; empty lists when there is no confident match. Kept an hour. */
export function useCredits(track: { title: string; artist: string; duration: number } | null, enabled: boolean) {
  return useQuery({
    queryKey: qk.credits(track?.title ?? '', track?.artist ?? ''),
    queryFn: ({ signal }) => {
      const t = track as NonNullable<typeof track>;
      return api.get<SongCredits>('/api/credits', {
        query: { title: t.title, artist: t.artist, duration: Math.round(t.duration) },
        signal,
      });
    },
    enabled: !!track?.title && !!track.artist && enabled,
    retry: false,
    staleTime: 60 * 60_000,
  });
}

const ONE_MIN = 60_000;

/** All liked track ids as a Set, for instant heart state. */
export function useLikeIds() {
  return useQuery({
    queryKey: qk.likeIds,
    queryFn: () => api.get<string[]>('/api/library/like-ids'),
    select: (ids) => new Set(ids),
    staleTime: ONE_MIN,
  });
}

/** True when the track is liked. Re-renders only when this one track flips. */
export function useIsLiked(trackId: string): boolean {
  const { data } = useQuery({
    queryKey: qk.likeIds,
    queryFn: () => api.get<string[]>('/api/library/like-ids'),
    select: (ids) => ids.includes(trackId),
    staleTime: ONE_MIN,
  });
  return data ?? false;
}

export function useLikes() {
  return useQuery({
    queryKey: qk.likes,
    queryFn: () => api.get<Track[]>('/api/library/likes'),
    staleTime: ONE_MIN,
  });
}

export function useSavedAlbums() {
  return useQuery({
    queryKey: qk.savedAlbums,
    queryFn: () => api.get<AlbumSummary[]>('/api/library/albums'),
    staleTime: ONE_MIN,
  });
}

export function useSavedArtists() {
  return useQuery({
    queryKey: qk.savedArtists,
    queryFn: () => api.get<ArtistSummary[]>('/api/library/artists'),
    staleTime: ONE_MIN,
  });
}

export function useIsAlbumSaved(browseId: string | undefined): boolean {
  const { data } = useSavedAlbums();
  return !!browseId && !!data?.some((a) => a.browseId === browseId);
}

export function useIsArtistSaved(browseId: string | undefined): boolean {
  const { data } = useSavedArtists();
  return !!browseId && !!data?.some((a) => a.browseId === browseId);
}

export function usePlaylists() {
  return useQuery({
    queryKey: qk.playlists,
    queryFn: () => api.get<PlaylistSummary[]>('/api/playlists'),
    staleTime: ONE_MIN,
  });
}

export function usePlaylist(id: number | undefined) {
  return useQuery({
    queryKey: qk.playlist(id ?? -1),
    queryFn: () => api.get<Playlist>(`/api/playlists/${id as number}`),
    enabled: id !== undefined && Number.isFinite(id),
    staleTime: ONE_MIN,
  });
}

/** Warm a playlist before it opens (pointer over or pressing its link). */
export function prefetchPlaylist(qc: QueryClient, id: number): void {
  if (id < 0) return;
  void qc.prefetchQuery({
    queryKey: qk.playlist(id),
    queryFn: () => api.get<Playlist>(`/api/playlists/${id}`),
    staleTime: ONE_MIN,
  });
}

export function useHistory(limit = 100) {
  return useQuery({
    queryKey: qk.history(limit),
    queryFn: () => api.get<HistoryEntry[]>('/api/history', { query: { limit } }),
    staleTime: ONE_MIN,
  });
}

export function useUsers() {
  return useQuery({
    queryKey: qk.users,
    queryFn: () => api.get<User[]>('/api/users'),
    staleTime: TEN_MIN,
  });
}

/** Polling knobs for the app-wide share watcher; plain readers pass nothing. */
export interface SharesPollOptions {
  refetchInterval?: number | false;
  refetchIntervalInBackground?: boolean;
  refetchOnWindowFocus?: boolean;
}

/** Received shares (inbox), newest first. */
export function useShares(poll?: SharesPollOptions) {
  return useQuery({
    queryKey: qk.shares,
    queryFn: () => api.get<Share[]>('/api/shares'),
    staleTime: 30_000,
    ...poll,
  });
}

/** Shares this user sent, newest first, each with its recipient (`to`) and `seen`. */
export function useSentShares() {
  return useQuery({
    queryKey: qk.sharesSent,
    queryFn: () => api.get<Share[]>('/api/shares/sent'),
    staleTime: 30_000,
  });
}

/**
 * `intent`: the user is about to open it (pointer down, Play). A Spotify artist from
 * search costs a YT artist search on the server, so only an intent prefetch fetches one, never a view.
 */
export function prefetchArtist(qc: QueryClient, id: string, { intent = false }: { intent?: boolean } = {}): Promise<void> {
  if (id.startsWith('spotify:') && !intent) return Promise.resolve();
  // Without intent the server builds the page but does not start the Unreleased shelf's searches.
  const queryFn = intent
    ? () => fetchers.artist(id)
    : () => api.get<ArtistPage>(`/api/artist/${enc(id)}`, { query: { prefetch: true } });
  return qc.prefetchQuery({ queryKey: qk.artist(id), queryFn, staleTime: TEN_MIN });
}

const VIEW_PREFETCH_CONCURRENCY = 2;
const VIEW_PREFETCH_QUEUE = 6;
let viewPrefetching = 0;
const viewPrefetchQueue: (() => Promise<void>)[] = [];

function startViewPrefetch(run: () => Promise<void>): void {
  viewPrefetching += 1;
  void run()
    .catch(() => undefined)
    .finally(() => {
      viewPrefetching -= 1;
      const next = viewPrefetchQueue.shift();
      if (next) startViewPrefetch(next);
    });
}

/**
 * A prefetch for something that merely scrolled into view: at most 2 run at once and at most 6
 * wait, the rest are dropped (a tap still prefetches), so a page of cards never fans out.
 */
export function prefetchOnView(run: () => Promise<void>): void {
  if (viewPrefetching < VIEW_PREFETCH_CONCURRENCY) startViewPrefetch(run);
  else if (viewPrefetchQueue.length < VIEW_PREFETCH_QUEUE) viewPrefetchQueue.push(run);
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

/** Stream overlay link (GET /api/overlay/settings). Holds a secret: never persisted (not in persist.ts roots). */
export interface OverlaySettings {
  token: string;
  path: string;
}

export const overlaySettingsKey = ['overlay-settings'] as const;

export function useOverlaySettings() {
  return useQuery({
    queryKey: overlaySettingsKey,
    queryFn: ({ signal }) => api.get<OverlaySettings>('/api/overlay/settings', { signal }),
    staleTime: Infinity,
  });
}
