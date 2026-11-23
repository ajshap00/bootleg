import type { CSSProperties, ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, useAfterMorph } from '../design/motion';
import { Artwork } from './Artwork';
import { cn } from './cn';

/** Base block. Shimmer moves a highlight with transform only. */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <div
      aria-hidden="true"
      className={cn('relative overflow-hidden rounded-sm bg-surface-high', className)}
      style={style}
    >
      <div
        className="absolute inset-0 motion-safe:animate-[shimmer_1.6s_ease-in-out_infinite]"
        style={{ background: 'linear-gradient(90deg, transparent, rgb(255 255 255 / 0.05), transparent)' }}
      />
    </div>
  );
}

export function SkeletonText({ lines = 1, className }: { lines?: number; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className="h-3.5" style={{ width: i === lines - 1 && lines > 1 ? '62%' : '100%' }} />
      ))}
    </div>
  );
}

export function SkeletonArtwork({ shape = 'md', className }: { shape?: 'md' | 'lg' | 'full'; className?: string }) {
  return <Artwork shape={shape} className={cn('animate-pulse motion-reduce:animate-none', className)} />;
}

export function SkeletonTrackRow() {
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-1.5" aria-hidden="true">
      <Skeleton className="size-12 shrink-0 rounded-xs" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton className="h-3.5 w-3/5" />
        <Skeleton className="h-3 w-2/5" />
      </div>
    </div>
  );
}

export function SkeletonCard({ round }: { round?: boolean }) {
  return (
    <div className="flex w-full flex-col gap-3" aria-hidden="true">
      <Skeleton className={cn('aspect-square w-full', round ? 'rounded-full' : 'rounded-md')} />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3.5 w-4/5" />
        <Skeleton className="h-3 w-3/5" />
      </div>
    </div>
  );
}

/** Row height of TrackList / playlist rows (their VirtualList estimate). */
const LIST_ROW_H = 64;

/**
 * List held back until the page's shared-artwork morph lands (see
 * `useAfterMorph`). The full list height is reserved up front, so nothing
 * below jumps and back-navigation scroll restores; skeleton rows cross-fade
 * out over the list as it fades in.
 */
export function AfterMorph({ rows, children }: { rows: number; children: ReactNode }) {
  const ready = useAfterMorph();
  return (
    <div className="relative" style={ready ? undefined : { minHeight: rows * LIST_ROW_H }}>
      {ready && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1, transition: fadeFast }}>
          {children}
        </motion.div>
      )}
      <AnimatePresence initial={false}>
        {!ready && (
          <motion.div
            key="skeleton"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0"
            exit={{ opacity: 0, transition: fadeFast }}
          >
            {Array.from({ length: Math.min(rows, 8) }, (_, i) => (
              <SkeletonTrackRow key={i} />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
