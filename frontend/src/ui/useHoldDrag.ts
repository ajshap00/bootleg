import { useEffect, useLayoutEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

export const LONG_PRESS_MS = 420;
/** Movement (px) that turns a press into a scroll, or a hold into a drag. */
export const MOVE_TOLERANCE = 8;

export interface Point {
  x: number;
  y: number;
}

export interface HoldDragOptions {
  /** The press was held still for LONG_PRESS_MS (touch/pen). */
  onHold?: (at: Point) => void;
  /** Lifted after a hold without moving. Only fires when `onDrag` is set. */
  onHoldRelease?: (at: Point) => void;
  /**
   * Held, then moved past MOVE_TOLERANCE (or, for a mouse, pressed then moved). Receives the live
   * event so a drag (motion's dragControls.start) can take over mid-gesture.
   */
  onDrag?: (e: PointerEvent) => void;
  disabled?: boolean;
}

type Phase = 'idle' | 'pressing' | 'held' | 'mouse' | 'dragging';

/**
 * Swallow every click at the window capture phase until the user starts a new gesture
 * (pointerdown or key press). The release that ends a long-press or a drag must never activate
 * what is under the finger: iOS hit-tests its synthesized click at the lift point.
 */
export function swallowReleaseClicks(): () => void {
  const swallow = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const disarm = () => {
    window.removeEventListener('click', swallow, true);
    window.removeEventListener('pointerdown', disarm, true);
    window.removeEventListener('keydown', disarm, true);
  };
  window.addEventListener('click', swallow, true);
  window.addEventListener('pointerdown', disarm, true);
  window.addEventListener('keydown', disarm, true);
  return disarm;
}

const LIFT_SCALE = '1.02';
const LIFT_SHADOW = '0 12px 32px rgb(0 0 0 / 0.45)';

/**
 * iOS-style press gesture for a row: hold still to "lift" it, then either move to drag or lift the
 * finger to get `onHoldRelease` (the song menu). A quick swipe before the hold elapses scrolls as
 * usual. Spread `handlers` on the row and attach `ref` to the same element.
 *
 * While lifted or dragging, a non-passive touchmove listener cancels native scrolling: touch-action
 * cannot change mid-gesture, and iOS ignores it anyway once the touch has started.
 */
export function useHoldDrag<T extends HTMLElement>(options: HoldDragOptions) {
  const ref = useRef<T>(null);
  const opts = useRef(options);
  useLayoutEffect(() => {
    opts.current = options;
  });
  const phase = useRef<Phase>('idle');
  const start = useRef<Point>({ x: 0, y: 0 });
  const timer = useRef<number | undefined>(undefined);
  const canDrag = !!options.onDrag;

  const lift = (on: boolean) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = 'scale 140ms ease-out, box-shadow 140ms ease-out';
    el.style.scale = on ? LIFT_SCALE : '';
    el.style.boxShadow = on ? LIFT_SHADOW : '';
  };

  const reset = () => {
    window.clearTimeout(timer.current);
    if (phase.current === 'held') lift(false);
    phase.current = 'idle';
  };

  useEffect(() => {
    const el = ref.current;
    if (!el || !canDrag) return;
    const onTouchMove = (e: TouchEvent) => {
      if ((phase.current === 'held' || phase.current === 'dragging') && e.cancelable) e.preventDefault();
    };
    const onTouchEnd = () => {
      if (phase.current === 'dragging') phase.current = 'idle';
    };
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    return () => {
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [canDrag]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onPointerDown = (e: ReactPointerEvent) => {
    reset();
    const { disabled, onDrag } = opts.current;
    if (disabled) return;
    start.current = { x: e.clientX, y: e.clientY };
    if (e.pointerType === 'mouse') {
      if (onDrag && e.button === 0) phase.current = 'mouse';
      return;
    }
    phase.current = 'pressing';
    timer.current = window.setTimeout(() => {
      phase.current = 'held';
      navigator.vibrate?.(12);
      if (opts.current.onDrag) lift(true);
      opts.current.onHold?.(start.current);
    }, LONG_PRESS_MS);
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    const p = phase.current;
    if (p === 'idle' || p === 'dragging') return;
    if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) <= MOVE_TOLERANCE) return;
    const { onDrag } = opts.current;
    if (p === 'pressing' || !onDrag) return reset();
    lift(false);
    phase.current = 'dragging';
    swallowReleaseClicks();
    onDrag(e.nativeEvent);
  };

  const onPointerUp = () => {
    const held = phase.current === 'held' && !!opts.current.onDrag;
    reset();
    if (held) opts.current.onHoldRelease?.(start.current);
  };

  return {
    ref,
    /** True from the hold until the finger lifts or a drag starts. */
    isHeld: () => phase.current === 'held',
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: reset },
  };
}
