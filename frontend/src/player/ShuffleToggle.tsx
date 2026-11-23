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
      className={cn('size-12', className)}
      onClick={() => usePlayerStore.getState().setShuffle(!shuffle)}
    />
  );
}
