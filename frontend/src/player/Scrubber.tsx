import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../ui/cn';
import { formatTime } from './format';
import { getDisplayProgress, subscribeDisplayProgress, transport, useDisplayProgress, useDisplayTrack } from './connect';

/** Empty (width kept by the caller's className) until a duration is known, so idle never shows 0:00 / -0:00. */
export function Elapsed({ className }: { className?: string }) {
  const sec = useDisplayProgress((s) => Math.floor(s.position));
  const known = useDisplayProgress((s) => s.duration > 0);
  return <span className={cn('tabular', className)}>{known ? formatTime(sec) : ''}</span>;
}

export function Remaining({ className }: { className?: string }) {
  const sec = useDisplayProgress((s) => Math.floor(Math.max(0, s.duration - s.position)));
  const known = useDisplayProgress((s) => s.duration > 0);
  return <span className={cn('tabular', className)}>{known ? `-${formatTime(sec)}` : ''}</span>;
}

export interface ScrubberProps {
  className?: string;
  /** Show elapsed / remaining labels under the bar. */
  showTimes?: boolean;
}

const THUMB = 14;

/**
 * Seek bar. The fill and thumb are updated straight from the progress store with
 * transforms, so playback never re-renders React. Drag anywhere on the tall hit area.
 */
export function Scrubber({ className, showTimes = false }: ScrubberProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const bufferRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const widthRef = useRef(0);
  const dragRef = useRef<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const hasTrack = !!useDisplayTrack();
  const duration = useDisplayProgress((s) => s.duration);

  useEffect(() => {
    const paint = () => {
      const { position, duration: dur, buffered } = getDisplayProgress();
      const frac = dragRef.current ?? (dur > 0 ? Math.min(1, position / dur) : 0);
      if (fillRef.current) fillRef.current.style.transform = `scaleX(${frac})`;
      if (thumbRef.current) thumbRef.current.style.transform = `translate(${frac * widthRef.current - THUMB / 2}px, -50%)`;
      if (bufferRef.current) bufferRef.current.style.transform = `scaleX(${dur > 0 ? Math.min(1, buffered / dur) : 0})`;
      trackRef.current?.setAttribute('aria-valuenow', String(Math.floor(position)));
    };
    const el = trackRef.current;
    const measure = () => {
      widthRef.current = el?.clientWidth ?? 0;
      paint();
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (el) ro.observe(el);
    const unsub = subscribeDisplayProgress(paint);
    return () => {
      ro.disconnect();
      unsub();
    };
  }, []);

  useLayoutEffect(() => {
    if (drag !== null && bubbleRef.current) {
      const x = Math.max(0, Math.min(widthRef.current - 48, drag * widthRef.current - 24));
      bubbleRef.current.style.transform = `translateX(${x}px)`;
    }
  }, [drag]);

  const fracFromEvent = (e: React.PointerEvent) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  };

  const update = (frac: number) => {
    dragRef.current = frac;
    setDrag(frac);
    if (fillRef.current) fillRef.current.style.transform = `scaleX(${frac})`;
    if (thumbRef.current) thumbRef.current.style.transform = `translate(${frac * widthRef.current - THUMB / 2}px, -50%)`;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!hasTrack || duration <= 0 || e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    update(fracFromEvent(e));
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (dragRef.current !== null) update(fracFromEvent(e));
  };
  const finish = (e: React.PointerEvent, commit: boolean) => {
    const frac = dragRef.current;
    if (frac === null) return;
    dragRef.current = null;
    setDrag(null);
    if (commit) transport.seek(frac * duration);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const pos = getDisplayProgress().position;
    if (e.key === 'ArrowRight') transport.seek(Math.min(duration, pos + 5));
    else if (e.key === 'ArrowLeft') transport.seek(Math.max(0, pos - 5));
    else if (e.key === 'Home') transport.seek(0);
    else return;
    e.preventDefault();
  };

  const dragging = drag !== null;

  return (
    <div className={cn('w-full', className)}>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={hasTrack ? 0 : -1}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.floor(duration)}
        data-dragging={dragging || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finish(e, true)}
        onPointerCancel={(e) => finish(e, false)}
        onKeyDown={onKeyDown}
        className="group relative flex h-8 w-full cursor-pointer items-center"
        style={{ touchAction: 'none' }}
      >
        <div
          className={cn(
            'relative h-1 w-full overflow-hidden rounded-full bg-white/18 transition-transform duration-150 ease-out',
            'group-hover:scale-y-150 group-data-[dragging]:scale-y-[1.75]',
          )}
        >
          <div ref={bufferRef} className="absolute inset-0 origin-left bg-white/22 will-change-transform" style={{ transform: 'scaleX(0)' }} />
          <div ref={fillRef} className="absolute inset-0 origin-left bg-fg will-change-transform" style={{ transform: 'scaleX(0)' }} />
        </div>
        <div
          ref={thumbRef}
          className={cn(
            'pointer-events-none absolute top-1/2 left-0 rounded-full bg-fg will-change-transform shadow-[0_1px_6px_rgb(0_0_0/0.5)]',
            'opacity-0 transition-[opacity] duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 group-data-[dragging]:opacity-100',
          )}
          style={{ width: THUMB, height: THUMB, transform: `translate(${-THUMB / 2}px, -50%)` }}
        />
        {dragging && (
          <div
            ref={bubbleRef}
            className="pointer-events-none absolute -top-7 left-0 rounded-sm bg-surface-high px-2 py-0.5 text-caption font-semibold text-fg shadow-lg"
          >
            <span className="tabular">{formatTime((drag ?? 0) * duration)}</span>
          </div>
        )}
      </div>
      {showTimes && (
        <div className="-mt-1 flex justify-between text-caption font-medium text-fg-2">
          {dragging ? <span className="tabular">{formatTime((drag ?? 0) * duration)}</span> : <Elapsed />}
          <Remaining />
        </div>
      )}
    </div>
  );
}
