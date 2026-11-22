import { useRef, useState } from 'react';
import { IconButton } from '../ui/IconButton';
import { cn } from '../ui/cn';
import { usePlayerStore } from './store';

const BAR_W = 96; // matches w-24

/** Desktop volume: mute toggle plus a draggable bar. */
export function VolumeControl({ className, idle }: { className?: string; idle?: boolean }) {
  const volume = usePlayerStore((s) => s.volume);
  const barRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const lastNonZero = useRef(1);
  const [active, setActive] = useState(false);

  const setFrom = (e: React.PointerEvent) => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    usePlayerStore.getState().setVolume((e.clientX - rect.left) / rect.width);
  };

  return (
    <div className={cn('flex items-center gap-1', className)}>
      <IconButton
        icon="volume"
        label={volume === 0 ? 'Unmute' : 'Mute'}
        className={volume === 0 ? 'opacity-50' : undefined}
        onClick={() => {
          if (volume > 0) lastNonZero.current = volume;
          usePlayerStore.getState().setVolume(volume === 0 ? lastNonZero.current : 0);
        }}
      />
      <div
        ref={barRef}
        role="slider"
        tabIndex={0}
        aria-label="Volume"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(volume * 100)}
        data-active={active || undefined}
        className="group flex h-8 w-24 cursor-pointer items-center"
        style={{ touchAction: 'none' }}
        onPointerDown={(e) => {
          dragging.current = true;
          setActive(true);
          e.currentTarget.setPointerCapture(e.pointerId);
          setFrom(e);
        }}
        onPointerMove={(e) => dragging.current && setFrom(e)}
        onPointerUp={() => {
          dragging.current = false;
          setActive(false);
        }}
        onPointerCancel={() => {
          dragging.current = false;
          setActive(false);
        }}
        onKeyDown={(e) => {
          const s = usePlayerStore.getState();
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') s.setVolume(s.volume + 0.05);
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') s.setVolume(s.volume - 0.05);
          else return;
          e.preventDefault();
        }}
      >
        <div className="relative h-full w-full">
          <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-fg-3 transition-transform duration-150 group-hover:scale-y-150 group-data-[active]:scale-y-150">
            <div className={cn('h-full w-full origin-left', idle ? 'bg-fg-2' : 'bg-fg')} style={{ transform: `scaleX(${volume})` }} />
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-0 size-3 rounded-full bg-fg opacity-0 shadow-[0_1px_4px_rgb(0_0_0/0.5)] transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 group-data-[active]:opacity-100"
            style={{ transform: `translate(${volume * BAR_W - 6}px, -50%)` }}
          />
        </div>
      </div>
    </div>
  );
}
