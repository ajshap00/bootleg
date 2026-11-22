import { useRef, useState } from 'react';
import { IconButton } from '../ui/IconButton';
import { cn } from '../ui/cn';
import { usePlayerStore } from './store';

/** Desktop volume: mute toggle plus a draggable bar. */
export function VolumeControl({ className }: { className?: string }) {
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
        onKeyDown={(e) => {
          const s = usePlayerStore.getState();
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') s.setVolume(s.volume + 0.05);
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') s.setVolume(s.volume - 0.05);
          else return;
          e.preventDefault();
        }}
      >
        <div className="h-1 w-full overflow-hidden rounded-full bg-white/18 transition-transform duration-150 group-hover:scale-y-150 group-data-[active]:scale-y-150">
          <div className="h-full w-full origin-left bg-fg" style={{ transform: `scaleX(${volume})` }} />
        </div>
      </div>
    </div>
  );
}
