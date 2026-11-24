import { IconButton } from '../ui/IconButton';
import { cn } from '../ui/cn';
import { usePlayerStore } from './store';

/** Collection header shuffle: flips the global shuffle mode only; never starts playback. */
export function ShuffleToggle({ className, disabled }: { className?: string; disabled?: boolean }) {
  const shuffle = usePlayerStore((s) => s.shuffle);
  return (
    <IconButton
      icon="shuffle"
      label={shuffle ? 'Shuffle on' : 'Shuffle off'}
      variant="filled"
      active={shuffle}
      disabled={disabled}
      className={cn('relative size-12', className)}
      // On: accent tint and ring around the accent icon, so the state reads at a glance.
      style={
        shuffle
          ? { background: 'rgb(var(--accent-rgb) / 0.18)', boxShadow: 'inset 0 0 0 1.5px rgb(var(--accent-rgb) / 0.7)' }
          : undefined
      }
      onClick={() => usePlayerStore.getState().setShuffle(!shuffle)}
    />
  );
}
