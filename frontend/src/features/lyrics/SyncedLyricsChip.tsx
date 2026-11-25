import type { Track } from '../../api/types';
import { cn } from '../../ui/cn';
import { useHasSyncedLyrics } from './syncedTag';

/** Quiet "S" chip, styled like the row ExplicitBadge, shown beside the runtime: time-synced lyrics exist for this version. */
export function SyncedLyricsChip({ track, className }: { track: Track; className?: string }) {
  if (!useHasSyncedLyrics(track)) return null;
  return (
    <span
      role="img"
      aria-label="Synced lyrics"
      title="Time-synced lyrics for this version"
      className={cn(
        'inline-flex size-3.5 shrink-0 select-none items-center justify-center rounded-[3px] bg-accent-soft text-[9px] font-bold leading-none text-accent',
        className,
      )}
    >
      S
    </span>
  );
}
