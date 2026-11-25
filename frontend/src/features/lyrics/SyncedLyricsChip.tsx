import type { Track } from '../../api/types';
import { CHIP_CLASS } from '../../ui/LabelChip';
import { cn } from '../../ui/cn';
import { useHasSyncedLyrics } from './syncedTag';

export function SyncedLyricsChip({ track, className }: { track: Track; className?: string }) {
  if (!useHasSyncedLyrics(track)) return null;
  return (
    <span className={cn(CHIP_CLASS, 'bg-accent-soft text-accent ring-accent/30', className)} title="Time-synced lyrics for this version">
      Synced
    </span>
  );
}
