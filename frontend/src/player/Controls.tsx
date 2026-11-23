import { motion } from 'motion/react';
import { springs, useIsReducedMotion } from '../design/motion';
import { Icon } from '../ui/Icons';
import type { IconName } from '../ui/Icons';
import { IconButton } from '../ui/IconButton';
import { Pressable } from '../ui/Pressable';
import { cn } from '../ui/cn';
import { toast } from '../ui/toast';
import { transport, useDisplayPlaying, useDisplayTrack, usePassive } from './connect';
import { useNowPlayingUi } from './nowPlayingStore';
import { usePlayerStore } from './store';

export function PlayPauseButton({ size = 'md', className }: { size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const playing = useDisplayPlaying();
  const passive = usePassive();
  const localBusy = usePlayerStore((s) => s.playing && (s.status === 'loading' || s.status === 'buffering'));
  const busy = !passive && localBusy;
  const disabled = !useDisplayTrack();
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
      onClick={() => transport.toggle()}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-full disabled:opacity-40',
        size === 'sm' ? 'text-fg' : 'fill-play',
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
  const disabled = !useDisplayTrack();
  return (
    <IconButton
      icon="prev"
      label="Previous"
      iconSize={iconSize}
      disabled={disabled}
      className="text-fg hover:text-fg"
      onClick={() => transport.prev()}
    />
  );
}

export function NextButton({ iconSize = 26 }: { iconSize?: number }) {
  const disabled = !useDisplayTrack();
  return (
    <IconButton
      icon="next"
      label="Next"
      iconSize={iconSize}
      disabled={disabled}
      className="text-fg hover:text-fg"
      onClick={() => transport.next()}
    />
  );
}

/** Hidden live region for state changes while a full-screen surface would hide a toast. */
function liveRegion(): HTMLElement {
  let el = document.getElementById('player-live');
  if (!el) {
    el = document.createElement('div');
    el.id = 'player-live';
    el.className = 'sr-only';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  return el;
}

let lastToast = 0;

/**
 * Brief confirmation of a playback mode change. A small toast, replacing the previous one so
 * repeated taps never stack; over Now Playing (where a toast would cover the transport) it is
 * announced to assistive tech only.
 */
function announce(message: string) {
  if (lastToast) toast.dismiss(lastToast);
  lastToast = 0;
  if (useNowPlayingUi.getState().open) liveRegion().textContent = message;
  else lastToast = toast(message, { duration: 1200 });
}

export interface PlayerToggleProps {
  icon: IconName;
  label: string;
  active: boolean;
  iconSize?: number;
  /** Small accent badge on the icon (repeat one shows "1"). */
  badge?: string;
  onClick: () => void;
  className?: string;
}

/**
 * Player on/off control. On: accent icon plus an accent dot under it, with a short pop as it
 * turns on. Off: muted. Reduced motion keeps only the colour and dot.
 */
export function PlayerToggle({ icon, label, active, iconSize = 22, badge, onClick, className }: PlayerToggleProps) {
  const reduce = useIsReducedMotion();
  return (
    <Pressable
      aria-label={label}
      aria-pressed={active}
      pressScale={0.88}
      onClick={onClick}
      className={cn(
        'relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-full transition-colors duration-150',
        active ? 'text-accent' : 'text-fg-2 hover:text-fg',
        className,
      )}
    >
      <motion.span
        className="relative flex"
        initial={false}
        animate={{ scale: active && !reduce ? [1, 1.18, 1] : 1 }}
        transition={active ? { duration: 0.32, times: [0, 0.35, 1], ease: 'easeOut' } : springs.snappy}
      >
        <Icon name={icon} size={iconSize} />
        {badge && (
          <span className="absolute -top-1.5 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-0.5 text-[9px] leading-none font-extrabold text-on-accent">
            {badge}
          </span>
        )}
      </motion.span>
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 rounded-full bg-accent transition-[opacity,scale] duration-200 motion-reduce:transition-opacity',
          active ? 'scale-100 opacity-100' : 'scale-0 opacity-0',
        )}
      />
    </Pressable>
  );
}

const REPEAT_LABEL = { off: 'Repeat off', all: 'Repeat all', one: 'Repeat one' } as const;

export function ShuffleButton({ iconSize = 22 }: { iconSize?: number }) {
  const shuffle = usePlayerStore((s) => s.shuffle);
  return (
    <PlayerToggle
      icon="shuffle"
      label={shuffle ? 'Shuffle on' : 'Shuffle off'}
      active={shuffle}
      iconSize={iconSize}
      onClick={() => {
        usePlayerStore.getState().setShuffle(!shuffle);
        announce(shuffle ? 'Shuffle off' : 'Shuffle on');
      }}
    />
  );
}

export function RepeatButton({ iconSize = 22 }: { iconSize?: number }) {
  const repeat = usePlayerStore((s) => s.repeat);
  return (
    <PlayerToggle
      icon="repeat"
      label={REPEAT_LABEL[repeat]}
      active={repeat !== 'off'}
      badge={repeat === 'one' ? '1' : undefined}
      iconSize={iconSize}
      onClick={() => {
        const store = usePlayerStore.getState();
        store.cycleRepeat();
        announce(REPEAT_LABEL[usePlayerStore.getState().repeat]);
      }}
    />
  );
}
