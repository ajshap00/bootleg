import { useState } from 'react';
import type { CSSProperties } from 'react';
import { motion } from 'motion/react';
import { springs } from '../design/motion';
import { cn } from './cn';

type Shape = 'md' | 'lg' | 'sm' | 'full' | 'none';

const radius: Record<Shape, string> = {
  none: 'rounded-none',
  sm: 'rounded-sm',
  md: 'rounded-md',
  lg: 'rounded-lg',
  full: 'rounded-full',
};

export interface ArtworkProps {
  src?: string | null;
  alt?: string;
  shape?: Shape;
  /** width / height. Reserved before the image loads, so no layout shift. */
  aspect?: number;
  /** Shared-element id, e.g. `art-album-<browseId>`. */
  layoutId?: string;
  /** Fixed pixel width; omit to fill the parent. */
  size?: number;
  className?: string;
  style?: CSSProperties;
  priority?: boolean;
}

/** Srcs that have loaded once: remounted instances (layoutId targets, recycled rows) show them instantly. */
const loadedSrcs = new Set<string>();

/** Image in a reserved box: gradient placeholder, fades the image in when loaded. */
export function Artwork({
  src,
  alt = '',
  shape = 'md',
  aspect = 1,
  layoutId,
  size,
  className,
  style,
  priority,
}: ArtworkProps) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(() => (src && loadedSrcs.has(src) ? src : null));
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = !!src && failedSrc !== src;
  const loaded = !!src && loadedSrc === src;
  // Cached at mount: paint at full opacity from frame 1, no fade.
  const [instant] = useState(() => !!src && loadedSrcs.has(src));

  return (
    <motion.div
      layoutId={layoutId}
      // Shared-element morphs share the sheet spring with the panels they ride on.
      transition={layoutId ? springs.sheet : undefined}
      className={cn('relative shrink-0 overflow-hidden bg-surface-high', radius[shape], className)}
      style={{ aspectRatio: aspect, width: size, ...style }}
    >
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(145deg, var(--surface-hover) 0%, var(--surface) 55%, var(--bg-elevated) 100%)',
        }}
      />
      {showImage && (
        <img
          // Callback ref covers images that finished loading before hydration.
          ref={(el) => {
            if (el?.complete && el.naturalWidth > 0 && src) {
              loadedSrcs.add(src);
              if (loadedSrc !== src) setLoadedSrc(src);
            }
          }}
          src={src}
          alt={alt}
          draggable={false}
          decoding="async"
          loading={priority ? 'eager' : 'lazy'}
          onLoad={() => {
            loadedSrcs.add(src);
            setLoadedSrc(src);
          }}
          onError={() => setFailedSrc(src)}
          className={cn('absolute inset-0 size-full object-cover', !instant && 'transition-opacity duration-300 ease-out')}
          style={{ opacity: loaded ? 1 : 0 }}
        />
      )}
    </motion.div>
  );
}
