import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { cn } from '../ui/cn';
import { SLEEP_MINUTES, useSleepLabel, useSleepTimer } from './sleepTimer';
import { usePlayerStore } from './store';

/** Moon glyph (no moon in the icon set). */
export function MoonIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a.6.6 0 0 0-.8-.7A9.5 9.5 0 1 0 21.2 15a.6.6 0 0 0-.7-.8Z" />
    </svg>
  );
}

/** Small moon + time chip; renders nothing while no timer is armed. */
export function SleepIndicator({ className }: { className?: string }) {
  const label = useSleepLabel();
  if (!label) return null;
  return (
    <span
      className={cn('inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-micro font-semibold text-fg-2', className)}
      aria-label={`Sleep timer: ${label}`}
    >
      <MoonIcon size={12} />
      <span className="tabular-nums">{label}</span>
    </span>
  );
}

const chip =
  'flex min-h-11 items-center justify-center rounded-full bg-surface-high px-4 text-body font-semibold text-fg hover:bg-surface-hover';

/** Duration chips plus cancel. `onDone` runs after a choice (e.g. close a sheet). */
export function SleepTimerPicker({ onDone }: { onDone?: () => void }) {
  const mode = useSleepTimer((s) => s.mode);
  const fading = useSleepTimer((s) => s.fading);
  const label = useSleepLabel();
  const hasTrack = usePlayerStore((s) => !!s.current);
  const { startMinutes, startEndOfTrack, cancel } = useSleepTimer.getState();
  const act = (fn: () => void) => () => {
    fn();
    onDone?.();
  };
  return (
    <div className="px-4 pb-4">
      {label && (
        <div className="mb-3 flex items-center justify-between rounded-md bg-surface-high px-4 py-3">
          <span className="flex items-center gap-2 text-body text-fg">
            <MoonIcon size={18} />
            <span className="tabular-nums">{label}</span>
          </span>
          {!fading && mode && (
            <Pressable onClick={act(cancel)} className="min-h-11 px-2 text-body font-semibold text-accent">
              Cancel
            </Pressable>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        {SLEEP_MINUTES.map((m) => (
          <Pressable key={m} className={chip} onClick={act(() => startMinutes(m))}>
            {m} min
          </Pressable>
        ))}
        <Pressable className={cn(chip, 'col-span-2')} disabled={!hasTrack} onClick={act(startEndOfTrack)}>
          End of track
        </Pressable>
      </div>
    </div>
  );
}

/** Row used inside sheets: opens the picker. */
export function SleepRow({ onClick }: { onClick: () => void }) {
  const label = useSleepLabel();
  return (
    <Pressable
      pressScale={0.98}
      onClick={onClick}
      className="flex min-h-12 w-full items-center gap-4 rounded-md px-4 text-left text-body font-medium text-fg hover:bg-white/5"
    >
      <MoonIcon size={20} />
      <span className="flex-1">Sleep timer</span>
      {label && <span className="text-caption tabular-nums text-fg-2">{label}</span>}
      <Icon name="chevron-left" size={16} className="rotate-180 text-fg-3" />
    </Pressable>
  );
}
