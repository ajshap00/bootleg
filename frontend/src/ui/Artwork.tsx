import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { motion } from 'motion/react';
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
  /** Fixed pixel width; omit to fill the parent. */
  size?: number;
  className?: string;
  style?: CSSProperties;
  priority?: boolean;
}

/** Srcs that have loaded once: remounted instances (recycled rows, remounts) show them instantly. */
const loadedSrcs = new Set<string>();

const BUCKETS = [120, 240, 480, 720, 1080];

/** Round a device-pixel need up to a bucket, so a few variants cover every size and caches stay warm. */
function bucketFor(cssPx: number): number {
  const need = Math.ceil(cssPx * Math.min(window.devicePixelRatio || 1, 3));
  return BUCKETS.find((b) => b >= need) ?? 1080;
}

/** Image in a reserved box: gradient placeholder, fades the image in when loaded. */
export function Artwork({
  src: rawSrc,
  alt = '',
  shape = 'md',
  aspect = 1,
  size,
  className,
  style,
  priority,
}: ArtworkProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  // Fill-the-parent boxes are measured once, before paint, so the image is requested once at the right size.
  const [measured, setMeasured] = useState(0);
  useLayoutEffect(() => {
    if (!size && boxRef.current) setMeasured(boxRef.current.offsetWidth || 480);
  }, [size]);
  const px = size ?? measured;
  // Only proxied remote art (`/api/img?u=…`) takes a size hint; local files like `/api/img/cover/x.jpg` don't.
  const sized = !!rawSrc && rawSrc.startsWith('/api/img?') && !rawSrc.includes('&s=');
  const src = !rawSrc ? null : !sized ? rawSrc : px > 0 ? `${rawSrc}&s=${bucketFor(px)}` : null;
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = !!src && failedSrc !== src;
  const loaded = !!src && (loadedSrc === src || loadedSrcs.has(src));
  // Cached when first requested: paint at full opacity from frame 1, no fade.
  const [instant, setInstant] = useState<boolean | null>(null);
  if (instant === null && src) setInstant(loadedSrcs.has(src));

  return (
    <motion.div
      ref={boxRef}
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
