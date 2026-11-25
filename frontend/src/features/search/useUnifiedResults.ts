import { useEffect, useState } from 'react';
import type {
  AlbumSummary,
  ArtistSummary,
  PersonalHit,
  PersonalSearchResults,
  SearchResults,
  SoundCloudResults,
  TasteProfile,
  Track,
  YtPlaylistSummary,
} from '../../api/types';
import {
  applyFrozen,
  artistAffinity,
  byAffinity,
  collectSongs,
  combineBonus,
  hasTaste,
  mergeBelowShown,
  pickTop,
  rankList,
  rankSongs,
  relevantHits,
  relevantResults,
  relevantSoundcloud,
  relevantTracks,
  tasteBonus,
  upstreamBonus,
  withPersonal,
} from './rank';
import type { Hit, Origin, TopPick, TopTaste } from './rank';

/** Longest the late sources may hold the single re-rank. */
export const HOLD_MS = 1500;
/** Longest the user's own matches may hold the re-rank after the main results (they are usually there first). */
export const PERSONAL_WAIT_MS = 300;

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

/** Personal ranking inputs: all optional, and any failure means ranking as without them. */
export interface PersonalInputs {
  taste?: TasteProfile | null;
  /** `/api/search/personal`, fired with the main search on the typed query. */
  library?: Late<PersonalSearchResults>;
  /** `/api/search/unreleased`: often late, merged below the protected rows. */
  unreleased?: Late<PersonalSearchResults>;
}

/** What the YT-Music-only view ranked with, kept per query so its painted rows never move. */
interface Early {
  query: string;
  taste: TasteProfile | null;
  library: PersonalSearchResults | null;
}

type Items = { track: Track; origin: Origin }[];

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

// Personal ranking pieces, each kept by argument identity like the rest, so a render with nothing
// new reuses the ranked view (and the render-phase freeze sees the same inputs).
const filterHits = lastCalls(relevantHits, 8);
const joinHits = lastCalls((a: PersonalHit[], b: PersonalHit[]): PersonalHit[] => (a.length === 0 ? b : b.length === 0 ? a : [...a, ...b]));
const addPersonal = lastCalls(withPersonal, 8);
const tasteFor = lastCalls(
  (query: string, items: Items, taste: TasteProfile | null, hits: PersonalHit[], artistGenres: Record<string, string[]> | undefined) =>
    tasteBonus(query, items, { taste, hits, artistGenres }),
  8,
);
const sumBonus = lastCalls(combineBonus, 8);
const topTasteFor = lastCalls((taste: TasteProfile | null, bonus: Map<string, number>): TopTaste | undefined =>
  hasTaste(taste) ? { affinity: (a: ArtistSummary) => artistAffinity(taste, a.name, a.browseId), bonus } : undefined,
);

/** Albums and artists by the user's artists first (relevance order otherwise). */
function shelves(albums: AlbumSummary[], artists: ArtistSummary[], taste: TasteProfile | null) {
  if (!hasTaste(taste)) return { albums, artists };
  return {
    albums: byAffinity(albums, (a) => artistAffinity(taste, a.artist)),
    artists: byAffinity(artists, (a) => artistAffinity(taste, a.name, a.browseId)),
  };
}

const buildView = lastCalls(
  (
    query: string,
    data: SearchResults,
    live: Frozen | null,
    { all, ytItems }: Songs,
    earlyItems: Items,
    allItems: Items,
    earlyBonus: Map<string, number> | undefined,
    lateBonus: Map<string, number> | undefined,
    earlyTop: TopTaste | undefined,
    shelfTaste: TasteProfile | null,
    scSets: YtPlaylistSummary[],
    scPending: boolean,
    ytPending: boolean,
  ): UnifiedResults => {
    let songs: Hit[];
    let yt: Hit[];
    let top: TopPick | null;
    if (live) {
      songs = applyFrozen(live.songs, rankSongs(query, allItems, new Set(live.songs), lateBonus));
      yt = applyFrozen(live.youtube, rankList(query, ytItems));
      top = live.top;
    } else {
      // Holding: YT Music only (songs + its videos, plus the user's own matches if already here), ranked on their own.
      songs = rankSongs(query, earlyItems, undefined, earlyBonus);
      yt = rankList(query, ytItems.filter((i) => i.origin === 'ytm-video'));
      top = pickTop(query, data, songs, [], earlyTop);
    }
    // The source chips list that source's catalog results only, never the user's own rows.
    const scTracks = live ? rankList(query, all.filter((i) => i.origin === 'soundcloud')) : [];
    const shownSets = live ? scSets : [];

    const sets = [...shownSets, ...data.albums.filter(isMixtapeAlbum)];
    const { playlists } = data;
    const { albums, artists } = shelves(data.albums.filter((a) => !isMixtapeAlbum(a)), data.artists, shelfTaste);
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
const NO_PERSONAL: PersonalInputs = {};

/** A personal answer counts only for the query the main results answer (the server caches by lowercase query). */
const sameQuery = (a: string | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Merge the three search requests into one ranked view without rows jumping around.
 * Rows sharing no meaningful word with the query are dropped first (`relevantResults`), so a
 * gibberish query ends in the empty state. YT Music renders first in its own ranked order. The merged order is computed once, when both
 * late sources settle or `HOLD_MS` passes, whichever is first; after that the order is frozen and
 * later arrivals only slot in below the fold (`applyFrozen`). The top rows already painted from
 * YT Music alone keep their places through that re-rank, so a tap never lands on a row that just
 * moved. A new `data.query` starts over.
 *
 * Personal ranking (`personal`): the taste profile is preloaded, so its bonus applies from the
 * first render. The user's own matches join the YT-Music-only view if they arrive within
 * `PERSONAL_WAIT_MS` of the main results (the re-rank waits that long for them); later ones, and
 * the unreleased matches, merge in below the protected rows like any late source. Without a
 * profile or matches every result is exactly as before.
 */
export function useUnifiedResults(
  rawData: SearchResults | undefined,
  soundcloud: Late<SoundCloudResults>,
  youtube: Late<Track[]>,
  personal: PersonalInputs = NO_PERSONAL,
): UnifiedResults | null {
  const query = rawData?.query ?? '';
  const filtered = rawData ? filterResults(rawData) : null;
  const data = filtered?.data;
  const bonus = filtered ? bonusFor(filtered.data, filtered.lyricKeys) : undefined;
  const scData = soundcloud.data ? filterSoundcloud(query, soundcloud.data) : undefined;
  const ytData = youtube.data ? filterTracks(query, youtube.data) : undefined;
  const [expired, setExpired] = useState<string | null>(null);
  const [personalWaited, setPersonalWaited] = useState<string | null>(null);
  useEffect(() => {
    if (!query) return;
    const id = window.setTimeout(() => setExpired(query), HOLD_MS);
    const pid = window.setTimeout(() => setPersonalWaited(query), PERSONAL_WAIT_MS);
    return () => {
      window.clearTimeout(id);
      window.clearTimeout(pid);
    };
  }, [query]);

  const taste = hasTaste(personal.taste) ? personal.taste : null;
  const libRes = query && sameQuery(personal.library?.data?.query, query) ? personal.library?.data : undefined;
  const unrelRes = query && sameQuery(personal.unreleased?.data?.query, query) ? personal.unreleased?.data : undefined;
  // Settled: answered for this query, failed, or never asked.
  const libSettled = !!libRes || !personal.library?.pending;
  const joinWindow = personalWaited !== query;

  const lateSettled = !soundcloud.pending && !youtube.pending;
  const holdOver = (lateSettled || expired === query) && (libSettled || !joinWindow);
  // A page mounted again starts from the order this response already froze.
  const [frozen, setFrozen] = useState<Frozen | null>(() => (rawData && frozenFor.get(rawData)) || null);
  // What the YT-Music-only view of this query ranked with (render-phase update, no effect). Its
  // presence means that view has been rendered.
  const [early, setEarly] = useState<Early | null>(null);
  const earlyKept = early?.query === query ? early : null;
  let earlyNow = earlyKept;
  if (data && frozen?.query !== query) {
    if (!earlyNow && !holdOver) earlyNow = { query, taste, library: libRes ?? null };
    // The user's own matches arrived within the wait: they join the early view (and its protected rows).
    else if (earlyNow && !earlyNow.library && libRes && joinWindow) earlyNow = { ...earlyNow, library: libRes };
    if (earlyNow !== earlyKept) setEarly(earlyNow);
  }

  const songs = data ? collect(data, scData, ytData) : null;
  const scSets = scData?.sets ?? NO_SETS;

  const earlyHits = filterHits(query, earlyNow?.library ?? undefined);
  const allHits = joinHits(filterHits(query, libRes), filterHits(query, unrelRes));
  const earlyTaste = earlyNow ? earlyNow.taste : taste;
  const genres = data?.artistGenres;
  const earlyItems = songs ? addPersonal(songs.early, earlyHits) : null;
  const allItems = songs ? addPersonal(songs.all, allHits) : null;
  const earlyTasteBonus = earlyItems ? tasteFor(query, earlyItems, earlyTaste, earlyHits, genres) : null;
  const lateTasteBonus = allItems ? tasteFor(query, allItems, taste, allHits, genres) : null;
  const earlyBonus = earlyTasteBonus ? sumBonus(bonus, earlyTasteBonus) : bonus;
  const lateBonus = lateTasteBonus ? sumBonus(bonus, lateTasteBonus) : bonus;

  // The single re-rank: capture the merged order once per query (render-phase update, no effect).
  const freezeNow = !!data && holdOver && frozen?.query !== query;
  if (freezeNow && rawData && data && songs && earlyItems && allItems && lateTasteBonus) {
    // Rows already on screen keep their places; the merged ranking fills in below them.
    const merged = earlyNow
      ? mergeBelowShown(query, earlyItems, allItems, lateBonus, earlyBonus)
      : rankSongs(query, allItems, undefined, lateBonus);
    const next: Frozen = {
      query,
      songs: merged.map((h) => h.key),
      youtube: rankList(query, songs.ytItems).map((h) => h.key),
      top: pickTop(query, data, merged, scSets, topTasteFor(taste, lateTasteBonus)),
    };
    frozenFor.set(rawData, next);
    setFrozen(next);
  }
  const live = frozen?.query === query ? frozen : null;

  if (!data || !songs || !earlyItems || !allItems || !earlyTasteBonus) return null;
  return buildView(
    query,
    data,
    live,
    songs,
    earlyItems,
    allItems,
    earlyBonus,
    lateBonus,
    topTasteFor(earlyTaste, earlyTasteBonus),
    live ? taste : earlyTaste,
    scSets,
    soundcloud.pending,
    youtube.pending,
  );
}
