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
  official: 'bg-white/10 text-fg-2',
  mixtape: 'bg-accent-soft text-accent',
  live: 'bg-white/10 text-fg-2',
  remix: 'bg-white/10 text-fg-2',
  sped_up: 'bg-white/10 text-fg-2',
  slowed: 'bg-white/10 text-fg-2',
  fan_made: 'bg-white/10 text-fg-2',
  leak: 'bg-amber-400/15 text-amber-300',
};

export function LabelChip({ label, className }: { label: Label; className?: string }) {
  // Official is the norm; chips exist to call out unofficial material only.
  if (label === 'official') return null;
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center rounded-xs px-1.5 text-micro font-semibold uppercase',
        tone[label],
        className,
      )}
    >
      {text[label]}
    </span>
  );
}
