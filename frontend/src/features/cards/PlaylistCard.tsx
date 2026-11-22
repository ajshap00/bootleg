import { memo } from 'react';
import type { YtPlaylistSummary } from '../../api/types';
import { prefetchYtPlaylist } from '../../api/queries';
import { Artwork } from '../../ui/Artwork';
import { PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { usePrefetchHandlers } from './usePrefetchHandlers';

function PlaylistCardImpl({ playlist, className }: { playlist: YtPlaylistSummary; className?: string }) {
  const { ref, onPointerEnter } = usePrefetchHandlers((qc) => void prefetchYtPlaylist(qc, playlist.playlistId));
  const subtitle = ['Playlist', playlist.author, playlist.count].filter(Boolean).join(' · ');
  return (
    <PressableLink
      ref={ref}
      to={`/ytplaylist/${playlist.playlistId}`}
      onPointerEnter={onPointerEnter}
      state={{ art: playlist.artworkUrl }}
      className={cn('flex w-full min-w-0 flex-col gap-3 rounded-md text-left', className)}
    >
      <Artwork src={playlist.artworkUrl} alt="" layoutId={`art-ytplaylist-${playlist.playlistId}`} shape="md" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-fg">{playlist.title}</span>
        <span className="truncate text-caption text-fg-2">{subtitle}</span>
      </div>
    </PressableLink>
  );
}

export const PlaylistCard = memo(PlaylistCardImpl);
