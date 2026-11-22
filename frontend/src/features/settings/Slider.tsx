import { useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { cn } from '../../ui/cn';

export interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  label: string;
  /** Spoken value, e.g. "4 seconds". */
  valueText?: string;
  disabled?: boolean;
}

/** Pointer-driven slider. 44px hit area; fill is scaleX, knob is translateX (no layout work while dragging). */
export function Slider({ value, min, max, step = 1, onChange, label, valueText, disabled }: SliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const frac = max > min ? (value - min) / (max - min) : 0;

  const commit = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const next = Math.round((min + f * (max - min)) / step) * step;
    if (next !== value) onChange(next);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    commit(e.clientX);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging) commit(e.clientX);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const d =
      e.key === 'ArrowRight' || e.key === 'ArrowUp'
        ? step
        : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
          ? -step
          : e.key === 'Home'
            ? min - value
            : e.key === 'End'
              ? max - value
              : 0;
    if (d === 0) return;
    e.preventDefault();
    onChange(Math.min(max, Math.max(min, value + d)));
  };

  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={valueText}
      aria-disabled={disabled || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      className={cn(
        'group relative flex h-11 w-full touch-none select-none items-center outline-none',
        disabled && 'opacity-40',
      )}
    >
      <div ref={trackRef} className="relative h-1.5 w-full rounded-full bg-surface-hover">
        <div
          className="absolute inset-0 origin-left rounded-full bg-accent"
          style={{ transform: `scaleX(${frac})` }}
        />
        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-full"
          style={{ transform: `translateX(${(frac - 1) * 100}%)` }}
        >
          <div
            className={cn(
              'absolute right-0 top-1/2 -mt-3 -mr-3 size-6 rounded-full bg-white shadow-[0_2px_8px_rgb(0_0_0/0.45)]',
              'transition-[scale] duration-150 group-focus-visible:ring-2 group-focus-visible:ring-accent',
              dragging && 'scale-110',
            )}
          />
        </div>
      </div>
    </div>
  );
}
