import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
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
  /** Shown over the placeholder when there is no src or the image fails to load. Omit to keep the plain placeholder. */
  fallback?: ReactNode;
}

const LOADED_KEY = 'bootleg-art-loaded';
const LOADED_CAP = 2000;

function readLoaded(): Set<string> {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(LOADED_KEY) ?? '[]');
    return new Set(Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * Srcs that have loaded before, kept across reloads (the browser and service worker caches hold the
 * bytes): remounts and cold starts paint them at full opacity at once, with no placeholder fade.
 */
const loadedSrcs = readLoaded();
let saveTimer: number | undefined;
/** Order changed (a known src was used again) since the last save. */
let reordered = false;

function saveLoaded(): void {
  window.clearTimeout(saveTimer);
  saveTimer = undefined;
  reordered = false;
  try {
    localStorage.setItem(LOADED_KEY, JSON.stringify([...loadedSrcs].slice(-LOADED_CAP)));
  } catch {
    // Storage full or blocked: the in-memory set still covers this session.
  }
}

/** Record `src` as loaded and most recently used, so the cap drops the art nobody looks at. */
function markLoaded(src: string): void {
  if (loadedSrcs.delete(src)) {
    loadedSrcs.add(src);
    reordered = true;
    return;
  }
  loadedSrcs.add(src);
  saveTimer ??= window.setTimeout(saveLoaded, 2000);
}

// The app can be closed or killed in the background before the timer fires.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && (saveTimer !== undefined || reordered)) saveLoaded();
});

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
  fallback,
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
      {!showImage && fallback}
      {showImage && (
        <img
          // Callback ref covers images that finished loading before hydration.
          ref={(el) => {
            if (el?.complete && el.naturalWidth > 0 && src) {
              markLoaded(src);
              if (loadedSrc !== src) setLoadedSrc(src);
            }
          }}
          src={src}
          alt={alt}
          draggable={false}
          // Cached art decodes before it paints, so a remount shows it at once instead of a blank frame.
          decoding={instant ? 'sync' : 'async'}
          // Known images come from cache: fetch them at once rather than after layout.
          loading={priority || instant ? 'eager' : 'lazy'}
          onLoad={() => {
            markLoaded(src);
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
