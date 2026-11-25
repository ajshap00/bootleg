import type { Track } from '../../api/types';
import { Icon } from '../../ui/Icons';
import { cn } from '../../ui/cn';
import { useHasSyncedLyrics } from './syncedTag';

/** A small, quiet lyrics mark (no pill): time-synced lyrics exist for this version. */
export function SyncedLyricsChip({ track, className }: { track: Track; className?: string }) {
  if (!useHasSyncedLyrics(track)) return null;
  return (
    <span className={cn('inline-flex shrink-0 items-center text-fg-3', className)} title="Time-synced lyrics for this version">
      <Icon name="lyrics" size={12} />
      <span className="sr-only">Synced lyrics</span>
    </span>
  );
}
