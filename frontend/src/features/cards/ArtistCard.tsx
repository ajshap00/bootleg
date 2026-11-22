import { memo } from 'react';
import type { ArtistSummary } from '../../api/types';
import { prefetchArtist } from '../../api/queries';
import { Artwork } from '../../ui/Artwork';
import { PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { usePrefetchHandlers } from './usePrefetchHandlers';

function ArtistCardImpl({ artist, className }: { artist: ArtistSummary; className?: string }) {
  const { ref, onPointerEnter } = usePrefetchHandlers((qc) => void prefetchArtist(qc, artist.browseId));
  return (
    <PressableLink
      ref={ref}
      to={`/artist/${artist.browseId}`}
      onPointerEnter={onPointerEnter}
      state={{ art: artist.artworkUrl }}
      className={cn('flex w-full min-w-0 flex-col items-center gap-3 rounded-md text-center', className)}
    >
      <Artwork src={artist.artworkUrl} alt="" layoutId={`art-artist-${artist.browseId}`} shape="full" className="w-full" />
      <div className="flex w-full min-w-0 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-fg">{artist.name}</span>
        <span className="truncate text-caption text-fg-2">{artist.subscribers ?? 'Artist'}</span>
      </div>
    </PressableLink>
  );
}

export const ArtistCard = memo(ArtistCardImpl);
