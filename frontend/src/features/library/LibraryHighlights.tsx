import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useHistory, useLikes } from '../../api/queries';
import type { Track } from '../../api/types';
import { playOrToggle, useIsPlayingNow } from '../../player/playSource';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import type { IconName } from '../../ui/Icons';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { Shelf } from '../cards';
import { CreatePlaylistDialog } from '../playlists/CreatePlaylist';
import { LIKED_GRADIENT } from './LikedArt';
import { pluralSongs } from './format';

const LIKED_CONTEXT: PlaybackContext = { kind: 'liked', label: 'Liked Songs', route: '/library/liked' };
const HISTORY_CONTEXT: PlaybackContext = { kind: 'history', label: 'Recently played', route: '/library/history' };
const FAN = ['-rotate-[10deg] translate-x-3', 'rotate-0 z-10 -translate-y-1', 'rotate-[10deg] -translate-x-3'];

/** The first `max` tracks with distinct ids. */
function distinct(tracks: Track[], max: number): Track[] {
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

/** Big gradient card for Liked Songs: count, the latest likes fanned out, and a play button. */
export function LikedHero({ className }: { className?: string }) {
  const likes = useLikes();
  const tracks = likes.data;
  const playing = useIsPlayingNow(LIKED_CONTEXT);
  const covers = useMemo(() => {
    const urls: string[] = [];
    for (const t of tracks ?? []) {
      if (t.artworkUrl && !urls.includes(t.artworkUrl)) urls.push(t.artworkUrl);
      if (urls.length === 3) break;
    }
    return urls;
  }, [tracks]);

  return (
    <section aria-label="Liked Songs" className={cn('relative isolate overflow-hidden rounded-xl', className)}>
      <div aria-hidden="true" className="absolute inset-0 -z-10" style={{ background: LIKED_GRADIENT }} />
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10"
        style={{ background: 'radial-gradient(120% 90% at 100% 100%, rgb(12 12 16 / 0.55), transparent 60%)' }}
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-xl shadow-[inset_0_1px_0_rgb(255_255_255/0.22),inset_0_0_0_1px_rgb(255_255_255/0.08)]" />

      <PressableLink
        to="/library/liked"
        pressScale={0.985}
        className="flex h-full min-h-40 flex-col justify-between gap-6 p-5 lg:min-h-56 lg:p-7"
      >
        <span className="flex size-11 items-center justify-center rounded-full bg-white/18 text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]">
          <Icon name="heart-filled" size={22} />
        </span>
        <span className="flex min-w-0 flex-col gap-1 pr-16">
          <h2 className="text-title font-extrabold text-white lg:text-[44px] lg:leading-[1] lg:tracking-[-0.035em]">Liked Songs</h2>
          <span className="truncate text-body text-white/80">
            {!tracks ? ' ' : tracks.length ? pluralSongs(tracks.length) : 'Tap the heart on any song'}
            {tracks?.[0] && <span className="hidden sm:inline"> · Latest: {tracks[0].title}</span>}
          </span>
        </span>
      </PressableLink>

      {covers.length > 0 && (
        <div aria-hidden="true" className="pointer-events-none absolute top-5 right-5 flex lg:top-7 lg:right-7">
          {covers.map((src, i) => (
            <div
              key={src}
              className={cn(
                'size-16 overflow-hidden rounded-sm shadow-[0_10px_24px_-8px_rgb(0_0_0/0.6)] ring-1 ring-white/15 lg:size-24 lg:rounded-md',
                FAN[covers.length === 1 ? 1 : i + (covers.length === 2 ? 1 : 0)],
              )}
            >
              <Artwork src={src} shape="none" className="size-full" />
            </div>
          ))}
        </div>
      )}

      {!!tracks?.length && (
        <Pressable
          aria-label={playing ? 'Pause Liked Songs' : 'Play Liked Songs'}
          onClick={() => playOrToggle(tracks.slice(), 0, LIKED_CONTEXT)}
          className="fill-solid absolute right-5 bottom-5 flex size-13 items-center justify-center rounded-full lg:right-7 lg:bottom-7 lg:size-14"
        >
          <Icon name={playing ? 'pause' : 'play'} size={24} />
        </Pressable>
      )}
    </section>
  );
}

function QuickCardBody({ icon, tint, title, meta }: { icon: IconName; tint: string; title: string; meta: string }) {
  return (
    <>
      <span
        className="flex size-11 shrink-0 items-center justify-center rounded-md text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.2)] lg:size-14"
        style={{ background: tint }}
      >
        <Icon name={icon} size={24} />
      </span>
      <span className="flex w-full min-w-0 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-fg">{title}</span>
        <span className="truncate text-caption text-fg-2">{meta}</span>
      </span>
    </>
  );
}

// Phones: icon over label (two across). Desktop: icon beside label (stacked beside the hero).
const QUICK = 'fill-glass flex w-full min-w-0 flex-col items-start gap-3 rounded-lg p-3.5 text-left lg:h-full lg:flex-row lg:items-center lg:p-4';

/** Glass shortcut card linking to Downloads. */
export function DownloadsCard({ count }: { count: number }) {
  return (
    <PressableLink to="/library/downloads" pressScale={0.97} className={QUICK}>
      <QuickCardBody
        icon="downloaded"
        tint="linear-gradient(145deg, rgb(var(--accent-rgb)), rgb(var(--accent-rgb) / 0.45))"
        title="Downloads"
        meta={count ? `${count} on this device` : 'Listen offline'}
      />
    </PressableLink>
  );
}

/** Glass card that opens the new-playlist dialog. */
export function NewPlaylistCard() {
  const [naming, setNaming] = useState(false);
  return (
    <>
      <Pressable pressScale={0.97} onClick={() => setNaming(true)} className={QUICK}>
        <QuickCardBody icon="plus" tint="linear-gradient(145deg, #3a3a46, #24242c)" title="New playlist" meta="Start a fresh mix" />
      </Pressable>
      <CreatePlaylistDialog open={naming} onClose={() => setNaming(false)} />
    </>
  );
}

function TrackCard({ track, onPlay }: { track: Track; onPlay: () => void }) {
  return (
    <Pressable
      aria-label={`Play ${track.title} by ${track.artist}`}
      onClick={onPlay}
      className="flex w-full min-w-0 flex-col gap-2.5 rounded-md text-left"
    >
      <span className="block w-full overflow-hidden rounded-md shadow-[0_10px_24px_-12px_rgb(0_0_0/0.7)]">
        <Artwork src={track.artworkUrl} shape="none" />
      </span>
      <span className="flex w-full min-w-0 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-fg">{track.title}</span>
        <span className="truncate text-caption text-fg-2">{track.artist}</span>
      </span>
    </Pressable>
  );
}

/** Distinct recently played songs as a scroller; tap plays from that song on. */
export function RecentlyPlayedShelf({ seeAll }: { seeAll?: ReactNode }) {
  // Same limit as Home's feed, so both read one cached query.
  const q = useHistory(100);
  const tracks = useMemo(() => distinct((q.data ?? []).map((e) => e.track), 16), [q.data]);
  if (tracks.length === 0) return null;
  return (
    <div className="-mx-4 mt-7 lg:-mx-8">
      <Shelf title="Recently played" gutter="px-4 lg:px-8" itemWidth="w-28 sm:w-36 lg:w-40" seeAll={seeAll}>
        {tracks.map((t, i) => (
          <TrackCard key={t.id} track={t} onPlay={() => usePlayerStore.getState().play(tracks.slice(), i, HISTORY_CONTEXT)} />
        ))}
      </Shelf>
    </div>
  );
}
