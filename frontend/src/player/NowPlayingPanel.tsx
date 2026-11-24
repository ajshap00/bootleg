import type { CSSProperties } from 'react';
import { Link } from 'react-router';
import { useCachedArtist } from '../api/queries';
import type { Track } from '../api/types';
import { LikeButton } from '../features/tracks/LikeButton';
import { TrackMenu } from '../features/tracks/TrackMenu';
import { useUiStore } from '../layout/uiStore';
import { Artwork } from '../ui/Artwork';
import { ContextMenuTrigger } from '../ui/ContextMenu';
import { EmptyState } from '../ui/EmptyState';
import { ExplicitBadge } from '../ui/ExplicitBadge';
import { Pressable } from '../ui/Pressable';
import { ArtworkCrossfade } from './ArtworkBackdrop';
import { toBackdrop } from './color';
import type { ArtworkColors } from './color';
import { queueActions, useDisplayTrack } from './connect';
import { useQueueView } from './queueView';
import { TrackArtistLink, TrackTitleLink } from './TrackLinks';
import { useContextPlaylistRemoval } from './useContextPlaylistRemoval';

const NEXT_UP_COUNT = 3;

const rgb = (c: readonly [number, number, number]) => `${c[0]} ${c[1]} ${c[2]}`;

/** Artwork wash at the top of the panel; toBackdrop keeps it dark enough for fg-2 text. */
function washStyle(c: ArtworkColors): CSSProperties {
  return {
    background: `linear-gradient(to bottom, rgb(${rgb(toBackdrop(c.dominant))} / 0.85) 0%, rgb(${rgb(toBackdrop(c.secondary))} / 0.45) 45%, transparent 85%)`,
  };
}

/** Artwork-tinted backdrop for the panel's Now Playing view; crossfades with the track. */
export function NowPlayingWash() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <ArtworkCrossfade layerStyle={washStyle} />
    </div>
  );
}

/** Desktop right panel home view: the shown track (remote one while passive), what plays next, the artist. */
export function NowPlayingPanel() {
  const track = useDisplayTrack();
  return (
    <div className="h-full overflow-y-auto px-4 pt-1 pb-6">
      {track ? <NowPlayingBody track={track} /> : <EmptyState icon="disc" title="Nothing playing" description="Play a song and it shows up here." />}
    </div>
  );
}

function NowPlayingBody({ track }: { track: Track }) {
  const onRemoveFromPlaylist = useContextPlaylistRemoval(track);
  return (
    <div className="flex flex-col gap-4">
      <TrackMenu track={track} onRemoveFromPlaylist={onRemoveFromPlaylist}>
        <Artwork src={track.artworkUrl} shape="lg" className="w-full shadow-[0_16px_40px_rgb(0_0_0/0.45)]" priority />
        <div className="mt-4 flex items-start gap-1">
          <div className="flex min-w-0 flex-1 flex-col items-start">
            <div className="flex max-w-full items-center gap-2">
              <TrackTitleLink track={track} className="min-w-0 text-heading font-bold text-fg" />
              <ExplicitBadge explicit={track.explicit} size="md" />
            </div>
            <TrackArtistLink track={track} className="text-body text-fg-2" />
          </div>
          <LikeButton track={track} size={22} className="shrink-0" />
          <ContextMenuTrigger label={`More options for ${track.title}`} />
        </div>
      </TrackMenu>
      <NextUpCard />
      <ArtistCard track={track} />
    </div>
  );
}

function NextUpCard() {
  const view = useQueueView();
  const items = [...view.nextUp, ...view.rest].slice(0, NEXT_UP_COUNT);
  const open = () => useUiStore.getState().openRightPanel('queue');
  return (
    <section aria-labelledby="np-next-up" className="rounded-lg bg-white/[0.06] p-2">
      <div className="flex items-center justify-between pr-1 pl-2">
        <h3 id="np-next-up" className="text-sub font-bold text-fg">
          Next up
        </h3>
        <Pressable onClick={open} className="min-h-11 rounded-full px-2 text-caption font-semibold text-fg-2 hover:text-fg">
          Open queue
        </Pressable>
      </div>
      {items.length === 0 ? (
        <p className="px-2 pb-2 text-caption text-fg-3">Nothing after this song.</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item.uid}>
              <Pressable
                pressScale={0.98}
                disabled={!view.editable}
                onClick={() => queueActions.jump(item.uid)}
                aria-label={`Play ${item.track.title} by ${item.track.artist}`}
                className="flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-white/5 disabled:opacity-100"
              >
                <Artwork src={item.track.artworkUrl} shape="sm" size={40} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-semibold text-fg">{item.track.title}</span>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ExplicitBadge explicit={item.track.explicit} />
                    <span className="truncate text-caption text-fg-2">{item.track.artist}</span>
                  </span>
                </span>
              </Pressable>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Shown only when the artist page is already cached: no upstream fetch just for this card. */
function ArtistCard({ track }: { track: Track }) {
  const artist = useCachedArtist(track.artistId).data;
  if (!artist || !track.artistId) return null;
  const photo = artist.headerUrl ?? artist.artworkUrl;
  return (
    <Link
      to={`/artist/${track.artistId}`}
      aria-label={`Go to artist ${artist.name}`}
      className="group overflow-hidden rounded-lg bg-white/[0.06] transition-colors hover:bg-white/10"
    >
      {photo && <Artwork src={photo} shape="none" aspect={16 / 9} className="w-full" />}
      <div className="p-3">
        <p className="text-micro font-semibold tracking-wide text-fg-2 uppercase">About the artist</p>
        <p className="mt-0.5 truncate text-sub font-bold text-fg group-hover:underline">{artist.name}</p>
        {artist.subscribers && <p className="text-caption text-fg-2">{artist.subscribers} subscribers</p>}
      </div>
    </Link>
  );
}
