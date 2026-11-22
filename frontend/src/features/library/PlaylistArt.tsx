import { motion } from 'motion/react';
import type { PlaylistSummary } from '../../api/types';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { cn } from '../../ui/cn';

type Shape = 'none' | 'sm' | 'md';

const radius: Record<Shape, string> = { none: 'rounded-none', sm: 'rounded-xs', md: 'rounded-md' };

/** Custom cover, 2x2 mosaic, single image or a note placeholder. Carries the `art-playlist-<id>` shared element. */
export function PlaylistArt({
  playlist,
  shape = 'md',
  className,
}: {
  playlist: Pick<PlaylistSummary, 'id' | 'coverUrl' | 'mosaic'>;
  shape?: Shape;
  className?: string;
}) {
  const { coverUrl, mosaic } = playlist;
  const layoutId = playlist.id > 0 ? `art-playlist-${playlist.id}` : undefined;
  const cells = mosaic.length >= 4 ? mosaic.slice(0, 4) : null;
  const single = coverUrl ?? mosaic[0] ?? null;

  return (
    <motion.div
      layoutId={layoutId}
      className={cn('relative aspect-square w-full shrink-0 overflow-hidden bg-surface-high', radius[shape], className)}
    >
      {!coverUrl && cells ? (
        <div className="grid size-full grid-cols-2 grid-rows-2">
          {cells.map((src, i) => (
            <Artwork key={`${src}:${i}`} src={src} shape="none" className="size-full" />
          ))}
        </div>
      ) : single ? (
        <Artwork src={single} shape="none" className="absolute inset-0 size-full" />
      ) : (
        <div className="flex size-full items-center justify-center text-fg-3">
          <Icon name="queue" size={shape === 'sm' ? 22 : 36} />
        </div>
      )}
    </motion.div>
  );
}
