import { motion } from 'motion/react';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { cn } from '../../ui/cn';

type Shape = 'xs' | 'sm' | 'md' | 'lg';

const radius: Record<Shape, string> = {
  xs: 'rounded-xs',
  sm: 'rounded-sm',
  md: 'rounded-md',
  lg: 'rounded-lg',
};

export interface MosaicProps {
  /** Artwork urls. 4+ distinct make a 2x2 grid, 1-3 distinct show the first one full, 0 shows a placeholder. */
  urls: readonly string[];
  shape?: Shape;
  /** Shared-element id, e.g. `art-playlist-<id>`. */
  layoutId?: string;
  /** Fixed pixel width; omit to fill the parent. */
  size?: number;
  className?: string;
  /** Placeholder icon size in px. */
  iconSize?: number;
}

/** Square playlist cover: 2x2 grid of artwork, a single image, or a gradient placeholder. */
export function Mosaic({ urls, shape = 'md', layoutId, size, className, iconSize = 28 }: MosaicProps) {
  const distinct = [...new Set(urls)];
  // A grid with repeated covers looks broken; use it only with four different covers.
  const list = distinct.length >= 4 ? distinct.slice(0, 4) : distinct.slice(0, 1);
  return (
    <motion.div
      layoutId={layoutId}
      className={cn('relative aspect-square shrink-0 overflow-hidden bg-surface-high', radius[shape], className)}
      style={{ width: size }}
    >
      {list.length === 0 && (
        <div
          className="absolute inset-0 flex items-center justify-center text-fg-3"
          style={{ background: 'linear-gradient(145deg, var(--surface-hover) 0%, var(--surface) 55%, var(--bg-elevated) 100%)' }}
        >
          <Icon name="queue" size={iconSize} />
        </div>
      )}
      {list.length === 1 && <Artwork src={list[0]} shape="none" className="absolute inset-0 size-full" style={{ aspectRatio: 'auto' }} />}
      {list.length > 1 && (
        <div className="absolute inset-0 grid grid-cols-2 grid-rows-2">
          {[0, 1, 2, 3].map((i) => (
            <Artwork key={i} src={list[i]} shape="none" className="size-full" style={{ aspectRatio: 'auto' }} />
          ))}
        </div>
      )}
    </motion.div>
  );
}
