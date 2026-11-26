import { useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { prefetchAlbum, prefetchArtist, prefetchOnView, prefetchYtPlaylist, usePrefetchOnVisible } from '../../api/queries';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { Pressable, PressableLink } from '../../ui/Pressable';
import type { Track } from '../../api/types';
import { transport } from '../../player/connect';
import { playOrToggle, useIsPlayingFrom, useIsPlayingNow } from '../../player/playSource';
import type { PlaybackContext } from '../../player/store';
import { cn } from '../../ui/cn';
import { PlaylistArt } from '../library';
import { Mosaic } from '../playlists';
import type { ForYouMix } from './api';
import { entityRoute } from './entity';
import { mixColor, mixContext, mixRoute, mixShortBlurb, mixTitle } from './mixes';
import type { HomeItem } from './feed';
import { playCollection } from './playCollection';

const KIND_LABEL: Record<HomeItem['kind'], string> = {
  album: 'Album',
  mixtape: 'Mixtape',
  playlist: 'Playlist',
  ytplaylist: 'Playlist',
  artist: 'Artist',
};

function subtitle(item: HomeItem): string {
  if (item.kind === 'artist') return 'Artist';
  if (item.playlist) return `Playlist · ${item.playlist.trackCount} ${item.playlist.trackCount === 1 ? 'song' : 'songs'}`;
  return [KIND_LABEL[item.kind], item.subtitle].filter(Boolean).join(' · ');
}

/** `intent`: a press (the page is about to open), not a hover or a card in view (see `prefetchArtist`). */
function prefetch(qc: QueryClient, item: HomeItem, intent: boolean): Promise<void> {
  if (item.kind === 'album') return prefetchAlbum(qc, item.id);
  if (item.kind === 'artist') return prefetchArtist(qc, item.id, { intent });
  if (item.kind === 'ytplaylist') return prefetchYtPlaylist(qc, item.id);
  return Promise.resolve();
}

const noHover = () => typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches;

/**
 * Mouse: prefetch on hover. Any pointer down: prefetch with intent, before the tap lands.
 * Touch (no hover): also the cards that scroll into view, through the capped view queue so home
 * load never fans out.
 */
function useLinkProps(item: HomeItem) {
  const qc = useQueryClient();
  const ref = useRef<HTMLAnchorElement | null>(null);
  const [touch] = useState(noHover);
  usePrefetchOnVisible(ref, () => prefetchOnView(() => prefetch(qc, item, false)), touch);
  return {
    ref,
    to: entityRoute(item),
    state: { art: item.artworkUrl, name: item.kind === 'artist' ? item.title : undefined },
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType === 'mouse') void prefetch(qc, item, false);
    },
    onPointerDown: () => void prefetch(qc, item, true),
  };
}

/**
 * Play/pause for a whole collection. Shows pause while this collection is the one playing,
 * a spinner while its tracks load, and presses down like the player controls.
 */
export function PlayButton({
  item,
  size = 'md',
  label,
  shortLabel,
  className,
}: {
  item: HomeItem;
  size?: 'sm' | 'md' | 'lg';
  /** Visible text: turns the disc into a pill (the home hero). */
  label?: string;
  /** Replaces `label` inside a narrow home hero (its `hero` container). */
  shortLabel?: string;
  className?: string;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const route = entityRoute(item);
  const routeContext: PlaybackContext = { kind: 'other', label: item.title, route };
  const isCurrent = useIsPlayingFrom(routeContext);
  const playing = useIsPlayingNow(routeContext);
  const onClick = async () => {
    if (busy) return;
    if (isCurrent) {
      transport.toggle();
      return;
    }
    setBusy(true);
    try {
      await playCollection(qc, item);
    } finally {
      setBusy(false);
    }
  };
  const dim = label ? 'h-12 gap-2 pl-4 pr-5 whitespace-nowrap' : size === 'sm' ? 'size-10' : size === 'lg' ? 'size-14' : 'size-11';
  const icon = size === 'sm' ? 18 : size === 'lg' || label ? 22 : 20;
  return (
    <Pressable
      aria-label={playing ? `Pause ${item.title}` : `Play ${item.title}`}
      aria-busy={busy}
      data-playing={playing}
      pressScale={0.88}
      onClick={() => void onClick()}
      className={cn(
        'fill-accent flex shrink-0 items-center justify-center rounded-full transition-transform duration-150 [@media(hover:hover)_and_(prefers-reduced-motion:no-preference)]:hover:scale-105',
        dim,
        className,
      )}
    >
      {busy ? (
        <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
      ) : (
        // The play triangle sits 1px right so it reads as optically centred.
        <Icon name={playing ? 'pause' : 'play'} size={icon} className={playing ? '' : 'translate-x-px'} />
      )}
      {label &&
        (playing || !shortLabel ? (
          <span className="text-body font-bold">{playing ? 'Pause' : label}</span>
        ) : (
          <>
            <span className="text-body font-bold @max-[400px]/hero:hidden">{label}</span>
            <span className="hidden text-body font-bold @max-[400px]/hero:inline">{shortLabel}</span>
          </>
        ))}
    </Pressable>
  );
}

function Art({ item }: { item: HomeItem }) {
  if (item.playlist) return <PlaylistArt playlist={item.playlist} className="w-full" />;
  return (
    <Artwork
      src={item.artworkUrl}
      alt=""
      shape={item.kind === 'artist' ? 'full' : 'md'}
      className="w-full"
      fallback={<ArtInitials name={item.title} className="text-heading" />}
    />
  );
}

// Desktop hover: the art rises a little and its shadow deepens. Touch and reduced motion: no lift.
const RISE =
  'transition-[translate,box-shadow] duration-300 ease-[var(--ease-out)] [@media(hover:hover)_and_(prefers-reduced-motion:no-preference)]:group-hover/card:-translate-y-1';
const LIFT = `${RISE} [@media(hover:hover)]:group-hover/card:shadow-[0_18px_30px_-14px_rgb(0_0_0/0.8)]`;

/**
 * Shelf card: tap opens the collection, the accent button plays all of it.
 * `meta` replaces the kind/artist line; `badge` sits on the art's top-left corner.
 */
export function CollectionCard({ item, meta, badge }: { item: HomeItem; meta?: string; badge?: ReactNode }) {
  const round = item.kind === 'artist';
  return (
    <div className="group/card relative w-full min-w-0">
      <PressableLink
        {...useLinkProps(item)}
        className={cn('flex w-full min-w-0 flex-col gap-3 rounded-md', round ? 'items-center text-center' : 'text-left')}
      >
        <div className={cn('relative w-full', round ? 'rounded-full' : 'rounded-md', LIFT)}>
          <Art item={item} />
          {badge && <div className="absolute top-2 left-2">{badge}</div>}
        </div>
        <div className="flex w-full min-w-0 flex-col gap-0.5">
          <span title={item.title} className="truncate text-body font-semibold text-fg">{item.title}</span>
          <span className="truncate text-caption text-fg-2">{meta ?? subtitle(item)}</span>
        </div>
      </PressableLink>
      {/* Touch: always shown. Mouse: rises in on card hover or focus, and stays while this collection plays. */}
      <div className={cn('pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-end justify-end p-2.5', RISE)}>
        <PlayButton
          item={item}
          className="pointer-events-auto shadow-[0_8px_20px_rgb(0_0_0/0.5)] [@media(hover:hover)_and_(prefers-reduced-motion:no-preference)]:translate-y-1.5 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-[opacity,translate,scale] [@media(hover:hover)]:duration-200 [@media(hover:hover)]:group-hover/card:translate-y-0 [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:translate-y-0 [@media(hover:hover)]:group-focus-within/card:opacity-100 data-[playing=true]:translate-y-0 data-[playing=true]:opacity-100"
        />
      </div>
    </div>
  );
}

const DISC =
  'fill-accent flex size-11 items-center justify-center rounded-full shadow-[0_8px_20px_rgb(0_0_0/0.5)] [@media(hover:hover)_and_(prefers-reduced-motion:no-preference)]:translate-y-1.5 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-[opacity,translate] [@media(hover:hover)]:duration-200 [@media(hover:hover)]:group-hover/card:translate-y-0 [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:translate-y-0 [@media(hover:hover)]:group-focus-within/card:opacity-100 data-[playing=true]:translate-y-0 data-[playing=true]:opacity-100';

/** Long names shrink so two lines hold them: "Release Radar" fits big, "Alternative R&B Mix" smaller. */
function coverTitleSize(title: string): string {
  if (title.length > 22) return 'text-[clamp(11px,7.5cqw,22px)]';
  if (title.length > 13) return 'text-[clamp(12px,9cqw,26px)]';
  return 'text-[clamp(13px,11cqw,30px)]';
}

/**
 * A For you mix cover, one look for the whole set: an artist photo filling the square, a solid band
 * of the mix's color along the bottom fading up into the photo, and "Made for you" over the mix name
 * on it. No photo (loading, or none found): the mosaic of the mix's covers under a full wash of the
 * color, with the same name.
 */
export function MixCover({
  title,
  tracks,
  photo,
  color = 'var(--accent-rgb)',
  priority,
  shape = 'md',
  className = 'w-full',
}: {
  title: string;
  tracks: readonly Track[];
  photo?: string | null;
  /** The band color, "r g b" (`mixColor`); defaults to the accent. */
  color?: string;
  priority?: boolean;
  shape?: 'md' | 'lg';
  /** Width (and any shadow); defaults to filling the parent. */
  className?: string;
}) {
  const urls = photo ? [] : tracks.map((t) => t.artworkUrl).filter((u): u is string => !!u);
  // Photo: solid band on the bottom 26%, fading out over the next 22%. No photo: the color washes the whole mosaic.
  const wash = photo
    ? `linear-gradient(to top, rgb(${color}) 0%, rgb(${color}) 26%, rgb(${color} / 0.55) 36%, rgb(${color} / 0) 48%)`
    : `linear-gradient(to top, rgb(${color}) 0%, rgb(${color}) 26%, rgb(${color} / 0.7) 55%, rgb(${color} / 0.45) 100%)`;
  return (
    <div
      className={cn(
        '@container/cover relative aspect-square shrink-0 overflow-hidden bg-surface-high',
        shape === 'lg' ? 'rounded-lg' : 'rounded-md',
        className,
      )}
    >
      {photo ? (
        <Artwork src={photo} alt="" shape="none" priority={priority} className="absolute inset-0 size-full object-cover" style={{ aspectRatio: 'auto' }} />
      ) : (
        <Mosaic urls={urls} shape={shape} className="absolute inset-0 size-full" />
      )}
      <div aria-hidden="true" className="absolute inset-0" style={{ background: wash }} />
      <div aria-hidden="true" className="absolute inset-x-0 bottom-0 flex flex-col gap-[1.5cqw] px-[7cqw] pb-[6cqw] text-white">
        <span className="text-[clamp(8px,4.2cqw,12px)] leading-none font-semibold tracking-[0.08em] uppercase opacity-80">Made for you</span>
        <span className={cn('line-clamp-2 leading-[1.05] font-extrabold tracking-[-0.03em] break-words', coverTitleSize(title))}>{title}</span>
      </div>
    </div>
  );
}

/** A For you mix: the card opens the mix page; the disc over the art plays the mix without opening it. */
export function MixCard({ mix, photo }: { mix: ForYouMix; photo?: string | null }) {
  const title = mixTitle(mix);
  const context = mixContext(mix);
  const playing = useIsPlayingNow(context);
  const n = mix.tracks.length;
  const meta = `${n} ${n === 1 ? 'song' : 'songs'} · ${mixShortBlurb(mix)}`;
  return (
    <div className="group/card relative w-full min-w-0">
      <PressableLink to={mixRoute(mix.id)} className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left">
        <div className={cn('relative w-full rounded-md', LIFT)}>
          <MixCover title={title} tracks={mix.tracks} photo={photo} color={mixColor(mix)} />
        </div>
        <div className="flex w-full min-w-0 flex-col gap-0.5">
          <span title={title} className="truncate text-body font-semibold text-fg">{title}</span>
          <span title={meta} className="truncate text-caption text-fg-2">{meta}</span>
        </div>
      </PressableLink>
      <div className={cn('pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-end justify-end p-2.5', RISE)}>
        <Pressable
          aria-label={playing ? `Pause ${title}` : `Play ${title}`}
          data-playing={playing}
          pressScale={0.88}
          onClick={() => playOrToggle(mix.tracks.slice(), 0, context)}
          className={cn('pointer-events-auto', DISC)}
        >
          <Icon name={playing ? 'pause' : 'play'} size={20} className={playing ? '' : 'translate-x-px'} />
        </Pressable>
      </div>
    </div>
  );
}

// Desktop tiles are size containers: a narrow tile drops its kind label and shows the kind by art shape.
// No container on phones, so the @…/tile rules below never apply there.
const TILE =
  'fill-glass flex min-h-14 w-full min-w-0 items-stretch gap-3 overflow-hidden rounded-sm pr-3 text-left lg:@container/tile lg:min-h-16 lg:pr-1';

/** First letters of the first two words: the tile's stand-in when an artist or album has no art. */
function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
}

/** Initials over the placeholder fill: stands in for missing art (an artist whose page is not cached yet). */
export function ArtInitials({ name, className }: { name: string; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('absolute inset-0 flex items-center justify-center bg-surface-high font-bold text-fg-2', className)}>
      {initials(name)}
    </span>
  );
}

/** Square art filling the tile's height, flush with its left edge; the tile's radius clips it. Narrow tile: artists turn round. */
function TileArt({ item }: { item: HomeItem }) {
  return (
    // Explicit size: Safari gives an aspect-ratio box with only a stretched height zero width.
    <div className={cn('size-14 shrink-0 lg:size-16', item.kind === 'artist' && '@max-[200px]/tile:overflow-hidden @max-[200px]/tile:rounded-full')}>
      {item.playlist ? (
        <PlaylistArt playlist={item.playlist} shape="none" className="w-full" />
      ) : (
        <Artwork
          src={item.artworkUrl}
          alt=""
          shape="none"
          className="size-full"
          fallback={<ArtInitials name={item.title} className="text-body" />}
        />
      )}
    </div>
  );
}

/** Compact top-grid tile. */
export function QuickTile({ item, className }: { item: HomeItem; className?: string }) {
  return (
    <div className={cn('group/tile', TILE, className)}>
      <PressableLink {...useLinkProps(item)} pressScale={0.97} className="flex min-w-0 flex-1 items-stretch gap-3">
        <TileArt item={item} />
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span title={item.title} className="truncate text-caption font-semibold text-fg lg:line-clamp-2 lg:whitespace-normal lg:break-words">
            {item.title}
          </span>
          <span className="truncate text-[11px] leading-[14px] text-fg-2 @max-[200px]/tile:hidden">{item.playlist ? 'Playlist' : KIND_LABEL[item.kind]}</span>
        </span>
      </PressableLink>
      {/* Desktop only: at phone width the button would crush the title; the cards below keep theirs. */}
      <span className="hidden self-center @min-[200px]/tile:block">
        <PlayButton item={item} size="sm" className="mr-1 opacity-0 transition-opacity duration-150 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 data-[playing=true]:opacity-100" />
      </span>
    </div>
  );
}
