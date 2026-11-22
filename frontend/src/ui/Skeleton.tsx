import type { CSSProperties } from 'react';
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
