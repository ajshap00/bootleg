import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { releaseStamp } from './releaseStamp';
import { useArtistImages, useHistory, useLikeIds, useLikes, usePlaylists, useShares } from '../../api/queries';
import type { PlaylistSummary, Share } from '../../api/types';
import { playOrToggle, useIsPlayingNow } from '../../player/playSource';
import type { PlaybackContext } from '../../player/store';
import { ErrorState } from '../../ui/ErrorState';
import { Icon } from '../../ui/Icons';
import { LogoMark } from '../../ui/Logo';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { cn } from '../../ui/cn';
import { Shelf, ShelfSkeleton } from '../cards';
import { SettingsButton } from '../auth';
import { LikedArt, PlaylistArt } from '../library';
import { useRecentSearches } from '../search/recentStore';
import { useIsOffline } from '../../api/connectivity';
import { OfflineDownloads } from '../downloads';
import { useDiveIn, useForYou, useNewReleases, useRediscover } from './api';
import type { NewRelease } from './api';
import { asItem, pickHero, preferUnseen, playedEntities, quickMix, recentCollections, scoreItems, searchEntities, topArtists } from './feed';
import type { HomeItem } from './feed';
import { entityRoute } from './entity';
import { CollectionCard, MixCard, QuickTile } from './HomeCards';
import { mixArtistCandidates, mixesOf, pickMixPhotos } from './mixes';
import { HomeHero, LikedHero, WelcomeHero } from './HomeHero';
import { readVisits } from './visits';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

const SHARED_RECENT_MS = 7 * 24 * 3600 * 1000;
/** Quick grid: six on phones, eight on desktop. */
const QUICK_COUNT = 8;
const QUICK_PHONE = 6;
const SHELF_COUNT = 14;
const GUTTER = 'px-4 lg:px-8';
const BIG_CARD = 'w-40 sm:w-44 lg:w-52';
/**
 * Desktop hero + quick grid follow the main column (`main` container), not the window: stacked
 * rows in a narrow column, side by side once the grid beside the hero has room for two tile columns.
 */
const TOP_ROW = 'grid gap-3 lg:gap-4';
const TOP_ROW_SPLIT = '@min-[1180px]/main:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]';
/** Phones: two columns. Desktop: as many 240px+ tiles as fit the grid's own width. */
const QUICK_GRID = 'grid grid-cols-2 content-start gap-2 lg:grid-cols-[repeat(auto-fill,minmax(min(240px,100%),1fr))]';

// The staggered rise plays on the first home render of a page session only; later visits paint at rest.
let revealed = false;

function greeting(hour = new Date().getHours()): string {
  if (hour < 5) return 'Good night';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function SeeAll({ to, children = 'See all' }: { to: string; children?: ReactNode }) {
  return (
    <PressableLink to={to} className="inline-flex min-h-11 items-center transition-colors duration-150 hover:text-fg">
      {children}
    </PressableLink>
  );
}

function ItemShelf({ title, items, seeAll, meta }: { title: string; items: HomeItem[]; seeAll?: ReactNode; meta?: (i: HomeItem) => string }) {
  if (items.length === 0) return null;
  return (
    <Shelf title={title} seeAll={seeAll} gutter={GUTTER}>
      {items.map((it) => (
        <CollectionCard key={it.key} item={it} meta={meta?.(it)} />
      ))}
    </Shelf>
  );
}

function isRecentShare(s: Share): boolean {
  return Date.now() - new Date(s.createdAt).getTime() < SHARED_RECENT_MS;
}

/** Shared playlists only: home shows no single songs, so shared songs stay in the inbox. */
function SharedPlaylists({ shown }: { shown: Share[] }) {
  return (
    <Shelf title="Shared with you" gutter={GUTTER} seeAll={<SeeAll to="/shares">Open inbox</SeeAll>}>
      {shown.map((s) => (
        <PressableLink key={s.id} to="/shares" className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left">
          <PlaylistArt playlist={s.playlist!} className="w-full" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-body font-semibold text-fg">{s.playlist!.name}</span>
            <span className="truncate text-caption text-fg-2">{`From ${s.from.username}`}</span>
          </div>
        </PressableLink>
      ))}
    </Shelf>
  );
}

const LIKED_CONTEXT: PlaybackContext = { kind: 'liked', label: 'Liked Songs', route: '/library/liked' };

/** Liked Songs as the first card of the playlists shelf: opens the list, the disc plays it all. */
function LikedCard({ count }: { count: number }) {
  const likes = useLikes();
  const nowPlaying = useIsPlayingNow(LIKED_CONTEXT);
  const play = () => {
    const tracks = likes.data;
    if (tracks?.length) playOrToggle(tracks.slice(), 0, LIKED_CONTEXT);
  };
  return (
    <div className="group/card relative w-full min-w-0">
      <PressableLink to="/library/liked" className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left">
        <LikedArt className="w-full rounded-md" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-body font-semibold text-fg">Liked Songs</span>
          <span className="truncate text-caption text-fg-2">{`${count} ${count === 1 ? 'song' : 'songs'}`}</span>
        </div>
      </PressableLink>
      <div className="pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-end justify-end p-2.5">
        <Pressable
          aria-label={nowPlaying ? 'Pause Liked Songs' : 'Play Liked Songs'}
          pressScale={0.88}
          disabled={!likes.data?.length}
          onClick={play}
          className="fill-accent pointer-events-auto flex size-11 items-center justify-center rounded-full shadow-[0_8px_20px_rgb(0_0_0/0.5)] [@media(hover:hover)_and_(prefers-reduced-motion:no-preference)]:translate-y-1.5 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-[opacity,translate] [@media(hover:hover)]:duration-200 [@media(hover:hover)]:group-hover/card:translate-y-0 [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:translate-y-0 [@media(hover:hover)]:group-focus-within/card:opacity-100"
        >
          <Icon name={nowPlaying ? 'pause' : 'play'} size={20} className={nowPlaying ? '' : 'translate-x-px'} />
        </Pressable>
      </div>
    </div>
  );
}

const RELEASE_KIND = { album: 'Album', single: 'Single', ep: 'EP' } as const;
function releaseItem(r: NewRelease): HomeItem {
  return asItem({ kind: 'album', id: r.browseId, title: r.title, subtitle: r.artist, artworkUrl: r.artworkUrl });
}

/** Larger cards with a date stamp: the freshest thing on the page reads that way. */
function NewReleases({ items }: { items: NewRelease[] }) {
  return (
    <Shelf title="New from your artists" gutter={GUTTER} itemWidth={BIG_CARD}>
      {items.map((r) => (
        <CollectionCard
          key={r.browseId}
          item={releaseItem(r)}
          meta={`${RELEASE_KIND[r.kind]} · ${r.artist}`}
          badge={
            <span className="rounded-full bg-black/60 px-2 py-0.5 text-micro font-bold text-white shadow-[0_2px_8px_rgb(0_0_0/0.4)]">
              {releaseStamp(r.releaseDate)}
            </span>
          }
        />
      ))}
    </Shelf>
  );
}

function lastPlayedLabel(iso: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `Last played ${d.toLocaleDateString('en', sameYear ? { month: 'long' } : { month: 'short', year: 'numeric' })}`;
}

function HomeSkeleton() {
  return (
    <div className="flex flex-col gap-9" aria-hidden="true">
      <div className={cn(TOP_ROW, TOP_ROW_SPLIT, GUTTER)}>
        <Skeleton className="h-[184px] w-full rounded-xl lg:h-[296px]" />
        <div className={QUICK_GRID}>
          {Array.from({ length: QUICK_COUNT }, (_, i) => (
            <Skeleton key={i} className={cn('h-14 w-full rounded-sm lg:h-16', i >= QUICK_PHONE && 'hidden lg:block')} />
          ))}
        </div>
      </div>
      <ShelfSkeleton count={6} />
    </div>
  );
}

function playlistItem(p: PlaylistSummary): HomeItem {
  return { kind: 'playlist', id: String(p.id), key: `/playlist/${p.id}`, title: p.name, playlist: p, score: 0, lastAt: 0, plays: 0 };
}

/** One section of the first-load stagger. */
function Reveal({ i, on, children }: { i: number; on: boolean; children: ReactNode }) {
  return (
    <div className={on ? 'home-reveal' : undefined} style={on ? ({ '--i': i } as CSSProperties) : undefined}>
      {children}
    </div>
  );
}

/** / */
export function HomePage() {
  useDocumentTitle('Home');
  const navigate = useNavigate();
  const qc = useQueryClient();
  const history = useHistory(100);
  const playlists = usePlaylists();
  const likeIds = useLikeIds();
  const rediscover = useRediscover();
  const releases = useNewReleases().data?.items ?? [];
  const forYou = useForYou();
  const diveIn = useDiveIn();
  const mixes = useMemo(() => mixesOf(forYou.data), [forYou.data]);
  const shares = useShares().data;
  const shared = (shares ?? []).filter((s) => s.playlist && (!s.seen || isRecentShare(s)));
  const terms = useRecentSearches((s) => s.items);
  // Read once per visit to home: the pages that write visits are elsewhere.
  const [visits] = useState(readVisits);

  const mine = useMemo(() => (playlists.data ?? []).filter((p) => p.id > 0), [playlists.data]);
  const feed = useMemo(() => {
    const plays = playedEntities(history.data ?? [], qc);
    const searched = searchEntities(terms, qc, [...visits, ...plays.map((p) => p.entity)]);
    const items = [...scoreItems({ plays, visits, searched, playlists: mine }).values()];
    const searchedKeys = new Set(searched.map((e) => entityRoute(e)));
    const byKey = new Map(items.map((i) => [i.key, i]));

    const hero = pickHero(items);
    const rest = items.filter((i) => i !== hero);
    const quick = quickMix(rest, QUICK_COUNT, 4);
    // A thin profile still gets a full grid: top it up with the user's own playlists.
    for (const p of mine) {
      if (quick.length >= QUICK_COUNT) break;
      const key = `/playlist/${p.id}`;
      if (key !== hero?.key && !quick.some((q) => q.key === key)) quick.push(playlistItem(p));
    }
    const seen = new Set([...(hero ? [hero.key] : []), ...quick.map((i) => i.key)]);
    const recent = preferUnseen(recentCollections(rest), seen).slice(0, SHELF_COUNT);
    const artists = preferUnseen(topArtists(rest), seen).slice(0, SHELF_COUNT);
    for (const i of [...recent, ...artists]) seen.add(i.key);
    const fromSearch = [...searchedKeys]
      .map((k) => byKey.get(k))
      .filter((i): i is HomeItem => !!i && !seen.has(i.key))
      .slice(0, SHELF_COUNT);
    return { hero, quick, recent, artists, fromSearch, seen };
  }, [history.data, qc, visits, terms, mine]);

  const suggested = useMemo(
    () =>
      (forYou.data?.artists ?? []).map((a) => ({
        item: asItem({ kind: 'artist', id: a.artistId, title: a.name, artworkUrl: a.artworkUrl }),
        label: a.because ? `Because you like ${a.because}` : 'Artist',
      })),
    [forYou.data],
  );

  const recommended = useMemo(
    () =>
      (forYou.data?.albums ?? []).map((a) => ({
        item: asItem({ kind: 'album', id: a.albumId, title: a.title, subtitle: a.artist, artworkUrl: a.artworkUrl }),
        label: a.artist,
      })),
    [forYou.data],
  );

  const dive = useMemo(() => {
    const d = diveIn.data;
    if (!d) return [];
    const all = [
      ...d.albums.map((a) => ({
        item: asItem({ kind: 'album', id: a.albumId, title: a.title, subtitle: a.artist, artworkUrl: a.artworkUrl }),
        label:
          a.trackCount != null
            ? `You've played ${a.playedTracks} of ${a.trackCount}`
            : `You've played ${a.playedTracks} ${a.playedTracks === 1 ? 'song' : 'songs'}`,
      })),
      ...d.artists.map((a) => ({
        item: asItem({ kind: 'artist', id: a.artistId, title: a.name, artworkUrl: a.artworkUrl }),
        label: `${a.playedTracks} ${a.playedTracks === 1 ? 'song' : 'songs'} played`,
      })),
    ];
    return all.filter((x) => !feed.seen.has(x.item.key)).slice(0, SHELF_COUNT);
  }, [diveIn.data, feed.seen]);

  // Artist pictures in one batched request, most prominent first; initials show while loading or when there is none.
  // Mix covers are artist photos too: their candidates go right after the top of the page.
  const artistIds = useMemo(() => {
    const missing = (items: HomeItem[]) => items.filter((i) => i.kind === 'artist' && !i.artworkUrl).map((i) => i.id);
    return [
      ...missing([...(feed.hero ? [feed.hero] : []), ...feed.quick]),
      ...mixArtistCandidates(mixes).flat(),
      ...missing([...feed.recent, ...feed.artists, ...feed.fromSearch, ...suggested.map((x) => x.item), ...dive.map((x) => x.item)]),
    ];
  }, [feed, mixes, suggested, dive]);
  const images = useArtistImages(artistIds).data;
  const mixPhotos = useMemo(() => pickMixPhotos(mixes, images), [mixes, images]);
  const pic = useCallback(
    (i: HomeItem): HomeItem => (images && i.kind === 'artist' && !i.artworkUrl && images[i.id] ? { ...i, artworkUrl: images[i.id] } : i),
    [images],
  );
  const withArt = useMemo(() => {
    if (!images) return feed;
    return {
      ...feed,
      hero: feed.hero && pic(feed.hero),
      quick: feed.quick.map(pic),
      recent: feed.recent.map(pic),
      artists: feed.artists.map(pic),
      fromSearch: feed.fromSearch.map(pic),
    };
  }, [feed, images, pic]);

  const back = useMemo(() => {
    const d = rediscover.data;
    if (!d) return [];
    const all = [
      ...d.albums.map((a) => ({ streams: a.streams, at: a.lastPlayedAt, item: asItem({ kind: 'album', id: a.albumId, title: a.title, subtitle: a.artist, artworkUrl: a.artworkUrl }) })),
      ...d.artists.map((a) => ({ streams: a.streams, at: a.lastPlayedAt, item: asItem({ kind: 'artist', id: a.artistId, title: a.name, artworkUrl: a.artworkUrl }) })),
    ].sort((a, b) => b.streams - a.streams);
    const labels = new Map(all.map((x) => [x.item.key, lastPlayedLabel(x.at)]));
    const items = all.map((x) => x.item).filter((i) => !feed.seen.has(i.key)).slice(0, SHELF_COUNT);
    return items.map((item) => ({ item, label: labels.get(item.key) ?? '' }));
  }, [rediscover.data, feed.seen]);

  const loading = !history.data && !history.isError;
  const likeCount = likeIds.data?.size ?? 0;
  const offline = useIsOffline();

  const [reveal] = useState(() => !revealed);
  useEffect(() => {
    if (!loading) revealed = true;
  }, [loading]);
  const animate = reveal && !loading;

  const hero = withArt.hero ? (
    <HomeHero key={withArt.hero.key} item={withArt.hero} />
  ) : likeCount > 0 ? (
    <LikedHero count={likeCount} />
  ) : (
    <WelcomeHero onSearch={() => void navigate('/search')} />
  );

  let n = 0;
  const section = (node: ReactNode) => (
    <Reveal i={n++} on={animate}>
      {node}
    </Reveal>
  );

  return (
    <div className="flex flex-col gap-9 pb-10 lg:gap-11 lg:pb-16">
      <header className={cn('flex items-center gap-3 pt-[calc(var(--safe-top)+12px)] lg:pt-8', GUTTER)}>
        <LogoMark size={30} className="lg:hidden" />
        <h1 className="min-w-0 flex-1 truncate text-title font-extrabold text-fg">{greeting()}</h1>
        <SettingsButton className="-mr-2 lg:hidden" />
      </header>

      {offline ? (
        <div className={GUTTER}>
          <OfflineDownloads />
        </div>
      ) : history.isError ? (
        <ErrorState error={history.error} onRetry={() => void history.refetch()} />
      ) : loading ? (
        <HomeSkeleton />
      ) : (
        <>
          {section(
            <div className={cn(TOP_ROW, withArt.quick.length > 0 && TOP_ROW_SPLIT, GUTTER)}>
              {hero}
              {withArt.quick.length > 0 && (
                <div className={QUICK_GRID}>
                  {withArt.quick.map((it, i) => (
                    <QuickTile key={it.key} item={it} className={i >= QUICK_PHONE ? 'hidden lg:flex' : undefined} />
                  ))}
                </div>
              )}
            </div>,
          )}
          {releases.length > 0 && section(<NewReleases items={releases} />)}
          {withArt.recent.length > 0 && section(<ItemShelf title="Recently played" items={withArt.recent} seeAll={<SeeAll to="/library/history" />} />)}
          {(mixes.length > 0 || recommended.length > 0) &&
            section(
              <Shelf title="For you" gutter={GUTTER}>
                {[
                  ...mixes.map((m) => <MixCard key={m.id} mix={m} photo={mixPhotos.get(m.id)} />),
                  ...recommended.map(({ item, label }) => <CollectionCard key={item.key} item={item} meta={label} />),
                ]}
              </Shelf>,
            )}
          {(likeCount > 0 || mine.length > 0) &&
            section(
              <Shelf title="Your playlists" gutter={GUTTER} seeAll={<SeeAll to="/library" />}>
                {[
                  ...(likeCount > 0 ? [<LikedCard key="liked" count={likeCount} />] : []),
                  ...mine.slice(0, SHELF_COUNT).map((p) => <CollectionCard key={p.id} item={playlistItem(p)} />),
                ]}
              </Shelf>,
            )}
          {suggested.length > 0 &&
            section(
              <Shelf title="Artists you might like" gutter={GUTTER}>
                {suggested.map(({ item, label }) => (
                  <CollectionCard key={item.key} item={pic(item)} meta={label} />
                ))}
              </Shelf>,
            )}
          {withArt.artists.length > 0 && section(<ItemShelf title="Your top artists" items={withArt.artists} seeAll={<SeeAll to="/stats" />} />)}
          {back.length >= 3 &&
            section(
              <Shelf title="Rediscover" gutter={GUTTER}>
                {back.map(({ item, label }) => (
                  <CollectionCard key={item.key} item={item} meta={label} />
                ))}
              </Shelf>,
            )}
          {dive.length > 0 &&
            section(
              <Shelf title="Dive in" gutter={GUTTER}>
                {dive.map(({ item, label }) => (
                  <CollectionCard key={item.key} item={pic(item)} meta={label} />
                ))}
              </Shelf>,
            )}
          {shared.length > 0 && section(<SharedPlaylists shown={shared} />)}
          {withArt.fromSearch.length > 0 && section(<ItemShelf title="From your searches" items={withArt.fromSearch} />)}
        </>
      )}
    </div>
  );
}
