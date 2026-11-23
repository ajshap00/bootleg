import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useHistory, useLikeIds, useLikes, usePlaylists, useShares } from '../../api/queries';
import type { PlaylistSummary, Share } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PressableLink } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { IconButton } from '../../ui/IconButton';
import { Shelf, ShelfSkeleton } from '../cards';
import { SettingsButton } from '../auth';
import { LikedArt, PlaylistArt } from '../library';
import { useRecentSearches } from '../search/recentStore';
import { useIsOffline } from '../../api/connectivity';
import { OfflineDownloads } from '../downloads';
import { preferUnseen, playedEntities, quickMix, recentCollections, scoreItems, searchEntities, topArtists } from './feed';
import type { HomeItem } from './feed';
import { entityRoute } from './entity';
import { CollectionCard, QuickTile } from './HomeCards';
import { readVisits } from './visits';

const SHARED_RECENT_MS = 7 * 24 * 3600 * 1000;
const QUICK_COUNT = 6;
const SHELF_COUNT = 14;

function greeting(hour = new Date().getHours()): string {
  if (hour < 5) return 'Good night';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function ItemShelf({ title, items, seeAll }: { title: string; items: HomeItem[]; seeAll?: ReactNode }) {
  if (items.length === 0) return null;
  return (
    <Shelf title={title} seeAll={seeAll}>
      {items.map((it) => (
        <CollectionCard key={it.key} item={it} />
      ))}
    </Shelf>
  );
}

function isRecentShare(s: Share): boolean {
  return Date.now() - new Date(s.createdAt).getTime() < SHARED_RECENT_MS;
}

/** Shared playlists only: home shows no single songs, so shared songs stay in the inbox. */
function SharedPlaylists() {
  const { data } = useShares();
  const shown = (data ?? []).filter((s) => s.playlist && (!s.seen || isRecentShare(s)));
  if (shown.length === 0) return null;
  return (
    <Shelf
      title="Shared with you"
      seeAll={<PressableLink to="/shares" className="inline-flex min-h-11 items-center">Open inbox</PressableLink>}
    >
      {shown.map((s) => (
        <PressableLink key={s.id} to="/shares" className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left">
          <PlaylistArt playlist={s.playlist!} />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-body font-semibold text-fg">{s.playlist!.name}</span>
            <span className="truncate text-caption text-fg-2">{`From ${s.from.username}`}</span>
          </div>
        </PressableLink>
      ))}
    </Shelf>
  );
}

function LikedShortcut() {
  const ids = useLikeIds();
  const likes = useLikes();
  const count = ids.data?.size;
  const play = () => {
    const tracks = likes.data;
    if (tracks?.length)
      usePlayerStore.getState().play(tracks.slice(), 0, { kind: 'liked', label: 'Liked Songs', route: '/library/liked' });
  };
  return (
    <div className="mx-4 flex min-h-16 items-center gap-1 overflow-hidden rounded-md bg-surface-high pr-2 transition-colors duration-150 hover:bg-surface-hover lg:max-w-xl">
      <PressableLink to="/library/liked" pressScale={0.98} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <div className="size-16 shrink-0"><LikedArt className="size-full rounded-none" iconSize={26} /></div>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-body font-semibold text-fg">Liked Songs</span>
          <span className="truncate text-caption text-fg-2">
            {count === undefined ? '' : `${count} ${count === 1 ? 'song' : 'songs'}`}
          </span>
        </span>
      </PressableLink>
      <IconButton icon="play" label="Play Liked Songs" variant="accent" disabled={!likes.data?.length} onClick={play} />
    </div>
  );
}

function HomeSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-hidden="true">
      <div className="grid grid-cols-2 gap-2 px-4 lg:grid-cols-3">
        {Array.from({ length: QUICK_COUNT }, (_, i) => (
          <Skeleton key={i} className="h-14 w-full rounded-sm" />
        ))}
      </div>
      <ShelfSkeleton count={6} />
    </div>
  );
}

function playlistItem(p: PlaylistSummary): HomeItem {
  return { kind: 'playlist', id: String(p.id), key: `/playlist/${p.id}`, title: p.name, playlist: p, score: 0, lastAt: 0, plays: 0 };
}

/** / */
export function HomePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const history = useHistory(100);
  const playlists = usePlaylists();
  const likeIds = useLikeIds();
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

    const quick = quickMix(items, QUICK_COUNT, 3);
    // A thin profile still gets a full grid: top it up with the user's own playlists.
    for (const p of mine) {
      if (quick.length >= QUICK_COUNT) break;
      if (!quick.some((q) => q.key === `/playlist/${p.id}`)) quick.push(playlistItem(p));
    }
    const seen = new Set(quick.map((i) => i.key));
    const jump = preferUnseen(recentCollections(items), seen).slice(0, SHELF_COUNT);
    const artists = preferUnseen(topArtists(items), seen).slice(0, SHELF_COUNT);
    for (const i of [...jump, ...artists]) seen.add(i.key);
    const fromSearch = [...searchedKeys]
      .map((k) => byKey.get(k))
      .filter((i): i is HomeItem => !!i && !seen.has(i.key))
      .slice(0, SHELF_COUNT);
    return { quick, jump, artists, fromSearch };
  }, [history.data, qc, visits, terms, mine]);

  const loading = !history.data && !history.isError;
  const hasLikes = (likeIds.data?.size ?? 0) > 0;
  // The big welcome only makes sense for a truly empty account, not one with likes, playlists or visits.
  const firstRun = feed.quick.length === 0 && !hasLikes;
  const offline = useIsOffline();

  return (
    <div className="flex flex-col gap-8 pb-24">
      <div className="flex items-center justify-between px-4 pt-[calc(var(--safe-top)+12px)] lg:pt-8">
        <h1 className="text-display font-extrabold text-fg">{greeting()}</h1>
        <SettingsButton className="lg:hidden" />
      </div>

      {offline ? (
        <div className="px-4">
          <OfflineDownloads />
        </div>
      ) : history.isError ? (
        <ErrorState error={history.error} onRetry={() => void history.refetch()} />
      ) : loading ? (
        <HomeSkeleton />
      ) : firstRun ? (
        <EmptyState
          icon="search"
          title="Let's find your sound"
          description="Search for an artist, an album or a mixtape. What you play shows up here."
          className="py-10"
          action={<Button variant="primary" size="lg" icon="search" onClick={() => void navigate('/search')}>Start searching</Button>}
        />
      ) : (
        <>
          {feed.quick.length > 0 && (
            <div className="grid grid-cols-2 gap-2 px-4 lg:grid-cols-3">
              {feed.quick.map((it) => (
                <QuickTile key={it.key} item={it} />
              ))}
            </div>
          )}
          <ItemShelf title="Jump back in" items={feed.jump} />
          <ItemShelf title="Your top artists" items={feed.artists} />
          <ItemShelf title="From your searches" items={feed.fromSearch} />
          <SharedPlaylists />
          <LikedShortcut />
          <ItemShelf
            title="Your playlists"
            items={mine.slice(0, SHELF_COUNT).map(playlistItem)}
            seeAll={<PressableLink to="/library" className="inline-flex min-h-11 items-center">See all</PressableLink>}
          />
        </>
      )}
    </div>
  );
}
