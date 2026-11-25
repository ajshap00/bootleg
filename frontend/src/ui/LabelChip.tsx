import type { Label } from '../api/types';
import { cn } from './cn';

const text: Record<Label, string> = {
  official: 'Official',
  mixtape: 'Mixtape',
  live: 'Live',
  remix: 'Remix',
  sped_up: 'Sped up',
  slowed: 'Slowed',
  fan_made: 'Fan made',
  leak: 'Leak',
};

const tone: Record<Label, string> = {
  official: 'bg-white/8 text-fg-2 ring-white/12',
  mixtape: 'bg-accent-soft text-accent ring-accent/30',
  live: 'bg-white/8 text-fg-2 ring-white/12',
  remix: 'bg-white/8 text-fg-2 ring-white/12',
  sped_up: 'bg-white/8 text-fg-2 ring-white/12',
  slowed: 'bg-white/8 text-fg-2 ring-white/12',
  fan_made: 'bg-white/8 text-fg-2 ring-white/12',
  leak: 'bg-amber-400/15 text-amber-300 ring-amber-300/30',
};

/** Shared chip shape (also the "Synced" lyrics tag). */
// Inset hairline ring: reads as a glass edge without any blur (chips repeat in lists).
export const CHIP_CLASS =
  'inline-flex h-[18px] shrink-0 items-center rounded-xs px-1.5 text-micro font-semibold uppercase ring-1 ring-inset';

export function LabelChip({ label, className }: { label: Label; className?: string }) {
  // Official is the norm; chips exist to call out unofficial material only.
  if (label === 'official') return null;
  return (
    <span
      className={cn(CHIP_CLASS, tone[label], className)}
    >
      {text[label]}
    </span>
  );
}
