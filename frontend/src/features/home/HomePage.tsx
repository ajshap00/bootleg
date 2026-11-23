import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { prefetchAlbum, useHistory, useLikeIds, useLikes, usePlaylists } from '../../api/queries';
import type { Track } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { IconButton } from '../../ui/IconButton';
import { Shelf, ShelfSkeleton } from '../cards';
import { usePrefetchHandlers } from '../cards/usePrefetchHandlers';
import { SettingsButton } from '../auth';
import { LikedArt, PlaylistArt } from '../library';
import { SharedShelf } from '../shares/SharedShelf';
import { artistRoute, titleRoute } from '../../player/trackLinks';
import { useIsOffline } from '../../api/connectivity';
import { OfflineDownloads } from '../downloads';

const HISTORY_CONTEXT: PlaybackContext = { kind: 'history', label: 'Recently played', route: '/library/history' };
const QUICK_COUNT = 6;
const SHELF_COUNT = 14;

function greeting(hour = new Date().getHours()): string {
  if (hour < 5) return 'Good night';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

interface QuickPick {
  key: string;
  title: string;
  artworkUrl?: string | null;
  to?: string;
  track: Track;
}

/** Newest first, one per album (or per track when it has no album). */
function quickPicks(tracks: Track[]): QuickPick[] {
  const seen = new Set<string>();
  const out: QuickPick[] = [];
  for (const t of tracks) {
    const key = t.albumId ? `a:${t.albumId}` : `t:${t.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(
      t.albumId
        ? { key, title: t.album ?? t.title, artworkUrl: t.artworkUrl, to: `/album/${t.albumId}`, track: t }
        : { key, title: t.title, artworkUrl: t.artworkUrl, track: t },
    );
    if (out.length === QUICK_COUNT) break;
  }
  return out;
}

function distinctTracks(tracks: Track[], max: number): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of tracks) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
    if (out.length === max) break;
  }
  return out;
}

const TILE = 'flex min-h-14 w-full min-w-0 items-center gap-3 overflow-hidden rounded-sm bg-surface-high pr-3 lg:pr-1 text-left transition-colors duration-150 hover:bg-surface-hover';

/** Where tapping a song goes: its album or mixtape, else its artist. Null: nowhere to go, so it plays. */
function listingRoute(track: Track): string | null {
  return titleRoute(track, null) ?? artistRoute(track);
}

function playFrom(tracks: Track[], track: Track) {
  const i = tracks.findIndex((t) => t.id === track.id);
  usePlayerStore.getState().play(tracks.slice(), Math.max(0, i), HISTORY_CONTEXT);
}

function QuickTile({ pick, tracks }: { pick: QuickPick; tracks: Track[] }) {
  const albumId = pick.track.albumId;
  const { ref, onPointerEnter } = usePrefetchHandlers((qc) => {
    if (albumId) void prefetchAlbum(qc, albumId);
  });
  const to = pick.to ?? listingRoute(pick.track);
  const inner = (
    <>
      <Artwork src={pick.artworkUrl} shape="none" size={56} className="size-14" />
      <span className="line-clamp-2 min-w-0 flex-1 text-caption font-semibold text-fg">{pick.title}</span>
    </>
  );
  return (
    <div className={TILE}>
      {to ? (
        <PressableLink ref={ref} to={to} onPointerEnter={onPointerEnter} pressScale={0.97} className="flex min-w-0 flex-1 items-center gap-3">
          {inner}
        </PressableLink>
      ) : (
        <Pressable pressScale={0.97} className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => playFrom(tracks, pick.track)}>
          {inner}
        </Pressable>
      )}
      {/* Desktop only: at phone width the button would crush the title; the cards below keep theirs. */}
      <span className="hidden lg:block">
        <IconButton icon="play" label={`Play ${pick.track.title}`} iconSize={18} onClick={() => playFrom(tracks, pick.track)} />
      </span>
    </div>
  );
}

function TrackCard({ track, onPlay }: { track: Track; onPlay: () => void }) {
  const to = listingRoute(track);
  const body = (
    <>
      <Artwork src={track.artworkUrl} shape="md" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-fg">{track.title}</span>
        <span className="truncate text-caption text-fg-2">{track.artist}</span>
      </div>
    </>
  );
  return (
    <div className="relative w-full min-w-0">
      {to ? (
        <PressableLink to={to} className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left">
          {body}
        </PressableLink>
      ) : (
        <Pressable onClick={onPlay} className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left">
          {body}
        </Pressable>
      )}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-end justify-end p-2">
        <IconButton
          icon="play"
          label={`Play ${track.title}`}
          variant="accent"
          iconSize={18}
          className="pointer-events-auto shadow-[0_6px_16px_rgb(0_0_0/0.45)]"
          onClick={onPlay}
        />
      </div>
    </div>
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

/** / */
export function HomePage() {
  const navigate = useNavigate();
  const history = useHistory(100);
  const playlists = usePlaylists();
  const likeIds = useLikeIds();

  const tracks = useMemo(() => (history.data ?? []).map((e) => e.track), [history.data]);
  const picks = useMemo(() => quickPicks(tracks), [tracks]);
  const recent = useMemo(() => distinctTracks(tracks, SHELF_COUNT), [tracks]);
  const mine = (playlists.data ?? []).filter((p) => p.id > 0).slice(0, SHELF_COUNT);

  const loading = !history.data && !history.isError;
  const noHistory = !!history.data && history.data.length === 0;
  const hasLikes = (likeIds.data?.size ?? 0) > 0;
  // The big welcome only makes sense for a truly empty account, not one with likes or playlists.
  const firstRun = noHistory && !hasLikes && mine.length === 0;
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
      ) : (
        <>
          {firstRun ? (
            <EmptyState
              icon="search"
              title="Let's find your sound"
              description="Search for a song, an artist or a mixtape. What you play shows up here."
              className="py-10"
              action={<Button variant="primary" size="lg" icon="search" onClick={() => void navigate('/search')}>Start searching</Button>}
            />
          ) : noHistory ? null : (
            <>
              <div className="grid grid-cols-2 gap-2 px-4 lg:grid-cols-3">
                {picks.map((p) => (
                  <QuickTile key={p.key} pick={p} tracks={tracks} />
                ))}
              </div>
              <Shelf
                title="Recently played"
                seeAll={<PressableLink to="/library/history" className="inline-flex min-h-11 items-center">See all</PressableLink>}
              >
                {recent.map((t) => (
                  <TrackCard
                    key={t.id}
                    track={t}
                    onPlay={() => usePlayerStore.getState().play(tracks.slice(), Math.max(0, tracks.findIndex((x) => x.id === t.id)), HISTORY_CONTEXT)}
                  />
                ))}
              </Shelf>
            </>
          )}
          <SharedShelf />
          {(hasLikes || !firstRun) && <LikedShortcut />}
          {mine.length > 0 && (
            <Shelf
              title="Your playlists"
              seeAll={<PressableLink to="/library" className="inline-flex min-h-11 items-center">See all</PressableLink>}
            >
              {mine.map((p) => (
                <PressableLink key={p.id} to={`/playlist/${p.id}`} className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left">
                  <PlaylistArt playlist={p} />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-body font-semibold text-fg">{p.name}</span>
                    <span className="truncate text-caption text-fg-2">{`${p.trackCount} ${p.trackCount === 1 ? 'song' : 'songs'}`}</span>
                  </div>
                </PressableLink>
              ))}
            </Shelf>
          )}
        </>
      )}
    </div>
  );
}
