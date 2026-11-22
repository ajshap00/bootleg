import { motion } from 'motion/react';
import { springs } from '../design/motion';
import { Icon } from '../ui/Icons';
import { IconButton } from '../ui/IconButton';
import { cn } from '../ui/cn';
import { usePlayerStore } from './store';

export function PlayPauseButton({ size = 'md', className }: { size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const playing = usePlayerStore((s) => s.playing);
  const busy = usePlayerStore((s) => s.playing && (s.status === 'loading' || s.status === 'buffering'));
  const disabled = usePlayerStore((s) => !s.current);
  const dim = { sm: 'size-11', md: 'size-10', lg: 'size-[72px]' }[size];
  const icon = { sm: 24, md: 22, lg: 34 }[size];
  return (
    <motion.button
      type="button"
      aria-label={playing ? 'Pause' : 'Play'}
      aria-busy={busy || undefined}
      disabled={disabled}
      whileTap={{ scale: 0.9 }}
      transition={springs.snappy}
      onClick={() => usePlayerStore.getState().toggle()}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-full disabled:opacity-40',
        size === 'sm' ? 'text-fg' : 'bg-fg text-bg',
        dim,
        className,
      )}
    >
      <Icon name={playing ? 'pause' : 'play'} size={icon} />
      {busy && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0.5 animate-spin rounded-full border-2 border-current/25 border-t-current motion-reduce:animate-pulse"
        />
      )}
    </motion.button>
  );
}

export function PrevButton({ iconSize = 26 }: { iconSize?: number }) {
  const disabled = usePlayerStore((s) => !s.current);
  return (
    <IconButton
      icon="prev"
      label="Previous"
      iconSize={iconSize}
      disabled={disabled}
      className="text-fg hover:text-fg"
      onClick={() => usePlayerStore.getState().prev()}
    />
  );
}

export function NextButton({ iconSize = 26 }: { iconSize?: number }) {
  const disabled = usePlayerStore((s) => !s.current);
  return (
    <IconButton
      icon="next"
      label="Next"
      iconSize={iconSize}
      disabled={disabled}
      className="text-fg hover:text-fg"
      onClick={() => usePlayerStore.getState().next(false)}
    />
  );
}

export function ShuffleButton({ iconSize = 22 }: { iconSize?: number }) {
  const shuffle = usePlayerStore((s) => s.shuffle);
  return (
    <IconButton
      icon="shuffle"
      label={shuffle ? 'Shuffle on' : 'Shuffle off'}
      active={shuffle}
      iconSize={iconSize}
      onClick={() => usePlayerStore.getState().setShuffle(!shuffle)}
    />
  );
}

export function RepeatButton({ iconSize = 22 }: { iconSize?: number }) {
  const repeat = usePlayerStore((s) => s.repeat);
  return (
    <IconButton
      icon={repeat === 'one' ? 'repeat-one' : 'repeat'}
      label={`Repeat ${repeat}`}
      active={repeat !== 'off'}
      iconSize={iconSize}
      onClick={() => usePlayerStore.getState().cycleRepeat()}
    />
  );
}
