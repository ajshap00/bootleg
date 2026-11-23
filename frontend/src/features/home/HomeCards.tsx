import { useState } from 'react';
import type { PointerEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { prefetchAlbum, prefetchArtist, prefetchYtPlaylist } from '../../api/queries';
import { Artwork } from '../../ui/Artwork';
import { IconButton } from '../../ui/IconButton';
import type { IconButtonProps } from '../../ui/IconButton';
import { PressableLink } from '../../ui/Pressable';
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

function PlayButton({ item, ...rest }: { item: HomeItem } & Omit<IconButtonProps, 'icon' | 'label'>) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const onClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await playCollection(qc, item);
    } finally {
      setBusy(false);
    }
  };
  return <IconButton icon="play" label={`Play ${item.title}`} aria-busy={busy} onClick={() => void onClick()} {...rest} />;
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
    <div className="relative w-full min-w-0">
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
      <div className="pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-end justify-end p-2">
        <PlayButton
          item={item}
          variant="accent"
          iconSize={18}
          className="pointer-events-auto shadow-[0_6px_16px_rgb(0_0_0/0.45)]"
        />
      </div>
    </div>
  );
}

const TILE = 'flex min-h-14 w-full min-w-0 items-center gap-3 overflow-hidden rounded-sm bg-surface-high pr-3 lg:pr-1 text-left transition-colors duration-150 hover:bg-surface-hover';

/** Compact top-grid tile. */
export function QuickTile({ item }: { item: HomeItem }) {
  return (
    <div className={TILE}>
      <PressableLink {...useLinkProps(item)} pressScale={0.97} className="flex min-w-0 flex-1 items-center gap-3">
        <Art item={item} size={56} />
        <span className="line-clamp-2 min-w-0 flex-1 text-caption font-semibold text-fg">{item.title}</span>
      </PressableLink>
      {/* Desktop only: at phone width the button would crush the title; the cards below keep theirs. */}
      <span className="hidden lg:block">
        <PlayButton item={item} iconSize={18} />
      </span>
    </div>
  );
}
