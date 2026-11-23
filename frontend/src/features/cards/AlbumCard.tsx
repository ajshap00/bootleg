import { memo } from 'react';
import type { AlbumSummary } from '../../api/types';
import { prefetchAlbum, prefetchYtPlaylist } from '../../api/queries';
import { Artwork } from '../../ui/Artwork';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { usePrefetchHandlers } from './usePrefetchHandlers';

const KIND_LABEL: Record<AlbumSummary['kind'], string> = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
  playlist: 'Playlist',
  mixtape: 'Mixtape',
};

function albumSubtitle(a: AlbumSummary): string {
  return [KIND_LABEL[a.kind], a.year, a.artist].filter(Boolean).join(' · ');
}

function AlbumCardImpl({ album, className }: { album: AlbumSummary; className?: string }) {
  const isPlaylist = album.kind === 'playlist';
  const { ref, onPointerEnter } = usePrefetchHandlers((qc) =>
    void (isPlaylist ? prefetchYtPlaylist(qc, album.browseId) : prefetchAlbum(qc, album.browseId)),
  );
  const to = isPlaylist ? `/ytplaylist/${album.browseId}` : `/album/${album.browseId}`;

  return (
    <PressableLink
      ref={ref}
      to={to}
      onPointerEnter={onPointerEnter}
      state={{ art: album.artworkUrl }}
      className={cn('flex w-full min-w-0 flex-col gap-3 rounded-md text-left', className)}
    >
      <Artwork src={album.artworkUrl} alt="" shape="md" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-body font-semibold text-fg">{album.title}</span>
          <ExplicitBadge explicit={album.explicit} />
        </span>
        <span className="truncate text-caption text-fg-2">{albumSubtitle(album)}</span>
      </div>
    </PressableLink>
  );
}

export const AlbumCard = memo(AlbumCardImpl);
