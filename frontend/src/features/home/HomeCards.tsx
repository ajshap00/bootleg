import { useState } from 'react';
import type { PointerEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { prefetchAlbum, prefetchArtist, prefetchYtPlaylist } from '../../api/queries';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { usePlayerStore } from '../../player/store';
import { cn } from '../../ui/cn';
import { PlaylistArt } from '../library';
import { entityRoute } from './entity';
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

/** Hover prefetch only: prefetching every card scrolled into view would fan out on home load. */
function prefetch(qc: QueryClient, item: HomeItem): void {
  if (item.kind === 'album') void prefetchAlbum(qc, item.id);
  else if (item.kind === 'artist') void prefetchArtist(qc, item.id);
  else if (item.kind === 'ytplaylist') void prefetchYtPlaylist(qc, item.id);
}

function useLinkProps(item: HomeItem) {
  const qc = useQueryClient();
  return {
    to: entityRoute(item),
    state: { art: item.artworkUrl },
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType === 'mouse') prefetch(qc, item);
    },
  };
}

/**
 * Play/pause for a whole collection. Shows pause while this collection is the one playing,
 * a spinner while its tracks load, and presses down like the player controls.
 */
function PlayButton({ item, size = 'md', className }: { item: HomeItem; size?: 'sm' | 'md'; className?: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const route = entityRoute(item);
  const isCurrent = usePlayerStore((st) => st.context?.route === route);
  const playing = usePlayerStore((st) => st.context?.route === route && st.playing);
  const onClick = async () => {
    if (busy) return;
    if (isCurrent) {
      usePlayerStore.getState().toggle();
      return;
    }
    setBusy(true);
    try {
      await playCollection(qc, item);
    } finally {
      setBusy(false);
    }
  };
  const dim = size === 'sm' ? 'size-10' : 'size-11';
  return (
    <Pressable
      aria-label={playing ? `Pause ${item.title}` : `Play ${item.title}`}
      aria-busy={busy}
      data-playing={playing}
      pressScale={0.88}
      onClick={() => void onClick()}
      className={cn(
        'fill-accent flex shrink-0 items-center justify-center rounded-full transition-transform duration-150 hover:scale-105',
        dim,
        className,
      )}
    >
      {busy ? (
        <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
      ) : (
        // The play triangle sits 1px right so it reads as optically centred.
        <Icon name={playing ? 'pause' : 'play'} size={size === 'sm' ? 18 : 20} className={playing ? '' : 'translate-x-px'} />
      )}
    </Pressable>
  );
}

function Art({ item, size }: { item: HomeItem; size?: number }) {
  if (item.playlist && size)
    return (
      <div className="size-14 shrink-0">
        <PlaylistArt playlist={item.playlist} shape="none" />
      </div>
    );
  if (item.playlist) return <PlaylistArt playlist={item.playlist} />;
  const shape = item.kind === 'artist' ? 'full' : size ? 'none' : 'md';
  return <Artwork src={item.artworkUrl} alt="" shape={shape} size={size} className={size ? 'size-14 shrink-0' : 'w-full'} />;
}

/** Shelf card: tap opens the collection, the accent button plays all of it. */
export function CollectionCard({ item }: { item: HomeItem }) {
  const round = item.kind === 'artist';
  return (
    <div className="group/card relative w-full min-w-0">
      <PressableLink
        {...useLinkProps(item)}
        className={cn('flex w-full min-w-0 flex-col gap-3 rounded-md', round ? 'items-center text-center' : 'text-left')}
      >
        <Art item={item} />
        <div className="flex w-full min-w-0 flex-col gap-0.5">
          <span className="truncate text-body font-semibold text-fg">{item.title}</span>
          <span className="truncate text-caption text-fg-2">{subtitle(item)}</span>
        </div>
      </PressableLink>
      {/* Touch: always shown. Mouse: rises in on card hover or focus, and stays while this collection plays. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-end justify-end p-2.5">
        <PlayButton
          item={item}
          className="pointer-events-auto shadow-[0_8px_20px_rgb(0_0_0/0.5)] [@media(hover:hover)]:translate-y-1.5 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-[opacity,translate,scale] [@media(hover:hover)]:duration-200 [@media(hover:hover)]:group-hover/card:translate-y-0 [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:translate-y-0 [@media(hover:hover)]:group-focus-within/card:opacity-100 data-[playing=true]:translate-y-0 data-[playing=true]:opacity-100"
        />
      </div>
    </div>
  );
}

const TILE = 'flex min-h-14 w-full min-w-0 items-center gap-3 overflow-hidden rounded-sm bg-surface-high pr-3 lg:pr-1 text-left transition-colors duration-150 hover:bg-surface-hover';

/** Compact top-grid tile. */
export function QuickTile({ item }: { item: HomeItem }) {
  return (
    <div className={cn('group/tile', TILE)}>
      <PressableLink {...useLinkProps(item)} pressScale={0.97} className="flex min-w-0 flex-1 items-center gap-3">
        <Art item={item} size={56} />
        <span className="line-clamp-2 min-w-0 flex-1 text-caption font-semibold text-fg">{item.title}</span>
      </PressableLink>
      {/* Desktop only: at phone width the button would crush the title; the cards below keep theirs. */}
      <span className="hidden lg:block">
        <PlayButton item={item} size="sm" className="mr-1 opacity-0 transition-opacity duration-150 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 data-[playing=true]:opacity-100" />
      </span>
    </div>
  );
}
