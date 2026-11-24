import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { cn } from '../ui/cn';
import { resetWidth, saveSizes, setWidth, shownWidth, stepWidth, widthRange } from './panelSizes';
import type { PanelTarget } from './panelSizes';

const STEP = 16;
const BIG_STEP = 64;

export interface ResizeHandleProps {
  target: PanelTarget;
  label: string;
  /** Which edge of its panel the handle straddles. */
  edge: 'left' | 'right';
}

/**
 * Drag edge for a desktop panel (role="separator"). Pointer capture keeps the drag on the handle;
 * widths go straight to CSS variables, and aria-valuenow is written to the DOM, so a drag never
 * re-renders. Arrows resize (Shift for bigger steps), Enter or a double-click resets.
 */
export function ResizeHandle({ target, label, edge }: ResizeHandleProps) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const { min, max } = widthRange(target);
  // Sidebar grows rightward, the right panel leftward.
  const dir = target === 'sidebar' ? 1 : -1;

  const show = (w: number) => ref.current?.setAttribute('aria-valuenow', String(Math.round(w)));

  const end = () => {
    if (!drag.current) return;
    drag.current = null;
    ref.current?.removeAttribute('data-dragging');
    document.documentElement.removeAttribute('data-resizing');
    saveSizes();
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, width: shownWidth(target) };
    e.currentTarget.setAttribute('data-dragging', '');
    document.documentElement.setAttribute('data-resizing', '');
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    show(setWidth(target, d.width + dir * (e.clientX - d.x)));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? BIG_STEP : STEP;
    let w: number;
    if (e.key === 'ArrowRight') w = stepWidth(target, dir * step);
    else if (e.key === 'ArrowLeft') w = stepWidth(target, -dir * step);
    else if (e.key === 'Enter') w = resetWidth(target);
    else return;
    e.preventDefault();
    saveSizes();
    show(w);
  };

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(shownWidth(target))}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => show(resetWidth(target))}
      onKeyDown={onKeyDown}
      className={cn(
        'group absolute top-0 bottom-0 z-10 w-2 cursor-col-resize touch-none rounded-full outline-none focus-visible:bg-accent/15 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset',
        edge === 'right' ? '-right-1' : '-left-1',
      )}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent transition-colors duration-150 group-hover:bg-white/25 group-focus-visible:bg-accent group-data-[dragging]:bg-accent"
      />
    </div>
  );
}
