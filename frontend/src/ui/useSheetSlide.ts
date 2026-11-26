import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { animate } from 'motion/react';
import type { MotionValue } from 'motion/react';
import { SETTLE_OMEGA, fadeFast } from '../design/motion';
import { springFrames } from '../design/springFrames';
import { setGestureActive } from '../player/gesture';

/** A dismiss aims this far (px) past the bottom edge, so it leaves at speed instead of creeping off. */
const DISMISS_PAST = 16;

export interface SheetSlideOptions {
  reduce: boolean;
  /** Released past this offset (px) or faster than `dismissVelocity` (px/s) downward, it dismisses. */
  dismissOffset: number;
  dismissVelocity: number;
  /** The sheet has slid off: close it now (the slide is over, so the close re-render lands after it). */
  onDismissed: () => void;
  /** A dismiss slide starts, lasting `duration` ms (fade a backdrop alongside it). */
  onDismissStart?: (duration: number) => void;
}

export interface SheetSlide {
  /** Track a compositor animation on the sheet (an entrance), so a grab can stop it mid-way. */
  play: (a: Animation) => void;
  /** A finger takes the sheet: it stays where it is on screen, and background work holds off. */
  grab: () => void;
  /** Background work holds off (a drag whose start stopSlide already handled). */
  hold: () => void;
  /**
   * A pointer went down on a drag handle: stop any slide under it. If it lifts without starting a
   * drag, the sheet settles from where it stopped (a tap mid-slide must not strand it part-way).
   */
  press: () => void;
  /** Finger lifted with this offset (px) and velocity (px/s): settle back or dismiss. */
  release: (offset: number, velocity: number) => void;
  /** Slide off with this velocity, then onDismissed. */
  dismiss: (velocity: number) => void;
}

/**
 * Drag-to-dismiss mechanics for a bottom sheet whose `y` the finger drives. Releases run as
 * compositor animations (WAAPI keyframes of a critically damped spring carrying the finger's
 * velocity), so a busy main thread cannot stall them; while the finger is down and until the sheet
 * settles, the gesture flag holds off progress repaints and other background work.
 */
export function useSheetSlide(root: RefObject<HTMLElement | null>, y: MotionValue<number>, opts: SheetSlideOptions): SheetSlide {
  const anim = useRef<Animation | null>(null);
  const latest = useRef(opts);
  useLayoutEffect(() => {
    latest.current = opts;
  });
  // The flag stays up from the grab until the sheet settles; a newer grab owns it after that.
  const holds = useRef(0);
  useEffect(() => () => setGestureActive(false), []);

  const stopSlide = () => {
    const a = anim.current;
    const el = root.current;
    anim.current = null;
    if (!a || !el || a.playState === 'finished') return;
    const at = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
    a.cancel();
    y.jump(at);
    el.style.setProperty('transform', `translateY(${at}px)`);
  };
  /** True once it lands (not interrupted by a grab). */
  const slide = (to: number, velocity: number, clamp: { min?: number; max?: number }, onStart?: (ms: number) => void) => {
    const el = root.current;
    if (!el) return Promise.resolve(false);
    const { frames, duration } = springFrames(y.get(), to, velocity, { omega: SETTLE_OMEGA, ...clamp });
    const end = frames[frames.length - 1] ?? to;
    // The resting value goes in first, so nothing jumps when the animation ends.
    y.jump(end);
    el.style.setProperty('transform', end ? `translateY(${end}px)` : 'none');
    const a = el.animate(
      frames.map((v) => ({ transform: `translateY(${v}px)` })),
      { duration, easing: 'linear' },
    );
    anim.current = a;
    onStart?.(duration);
    return a.finished.then(
      () => {
        if (anim.current === a) anim.current = null;
        return true;
      },
      () => false,
    );
  };
  const hold = () => {
    holds.current++;
    setGestureActive(true);
  };
  const settled = () => {
    const mine = holds.current;
    return () => {
      if (holds.current === mine) setGestureActive(false);
    };
  };
  const dismiss = (velocity: number) => {
    const h = root.current?.offsetHeight ?? window.innerHeight;
    const done = settled();
    void slide(h + DISMISS_PAST, velocity, { max: h }, latest.current.onDismissStart).then((landed) => {
      done();
      if (landed) latest.current.onDismissed();
    });
  };
  const release = (offset: number, velocity: number) => {
    const { reduce, dismissOffset, dismissVelocity, onDismissed } = latest.current;
    const back = offset <= dismissOffset && velocity <= dismissVelocity;
    if (reduce) {
      setGestureActive(false);
      if (back) animate(y, 0, fadeFast);
      else onDismissed();
    } else if (back) {
      void slide(0, velocity, { min: Math.min(0, y.get()) }).then(settled());
    } else {
      dismiss(velocity);
    }
  };
  return {
    play: (a) => {
      anim.current = a;
    },
    grab: () => {
      stopSlide();
      hold();
    },
    hold,
    press: () => {
      if (!anim.current) return;
      stopSlide();
      const before = holds.current;
      const lift = () => {
        window.removeEventListener('pointerup', lift, true);
        window.removeEventListener('pointercancel', lift, true);
        if (holds.current === before) release(y.get(), 0);
      };
      window.addEventListener('pointerup', lift, true);
      window.addEventListener('pointercancel', lift, true);
    },
    release,
    dismiss,
  };
}

/**
 * Touch on `el`, settled on the first move (the only one whose default can still be prevented):
 * down while `scroller` (or `el` itself when null) is at its top drives the sheet; anything else is left to the browser
 * (native scrolling, sideways carousels). From the lock on, the finger drives `y`, measured from
 * where it locked so nothing jumps by the slop. Listen on the smallest element that needs it: the
 * touchmove listener is non-passive.
 */
export function useTouchDismiss(
  el: HTMLElement | null,
  scroller: RefObject<HTMLElement | null> | null,
  y: MotionValue<number>,
  grab: () => void,
  release: (offset: number, velocity: number) => void,
) {
  const handlers = useRef({ grab, release });
  useLayoutEffect(() => {
    handlers.current = { grab, release };
  });
  useEffect(() => {
    if (!el) return;
    let start: { x: number; y: number; top: boolean } | null = null;
    let dragging = false;
    let origin = 0;
    const onStart = (e: TouchEvent) => {
      if (dragging) return; // a second finger mid-drag must not strand the sheet
      const t = e.touches[0];
      start = e.touches.length === 1 && t && grabbable(e.target, el) ? { x: t.clientX, y: t.clientY, top: ((scroller ? scroller.current : el)?.scrollTop ?? 0) <= 0 } : null;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      // Something inside claimed the gesture (a held row lifting into a reorder drag, whose own
      // listener runs first): leave it the touch, and settle the sheet if a jitter had pulled it.
      if (e.defaultPrevented) {
        if (dragging) handlers.current.release(y.get(), 0);
        start = null;
        dragging = false;
        return;
      }
      if (!dragging) {
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        if (!(e.cancelable && start.top && dy > 0 && Math.abs(dx) <= dy)) {
          start = null;
          return;
        }
        dragging = true;
        handlers.current.grab();
        origin = t.clientY - y.get();
      }
      e.preventDefault();
      y.set(Math.max(0, t.clientY - origin));
    };
    const onEnd = () => {
      if (dragging) handlers.current.release(y.get(), y.getVelocity());
      start = null;
      dragging = false;
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [el, scroller, y]);
}

/**
 * A touch from `target` may pull the sheet: not on a control that owns its own drag (slider, text
 * field, touch-action none), and not inside a nested scroller that is scrolled down (that drag
 * scrolls it back up first).
 */
function grabbable(target: EventTarget | null, root: HTMLElement): boolean {
  for (let n = target instanceof Element ? target : null; n && n !== root; n = n.parentElement) {
    if (n.matches('input[type="range"], textarea, select, [contenteditable="true"]')) return false;
    const style = getComputedStyle(n);
    if (style.touchAction === 'none') return false;
    if (n.scrollTop > 0 && /auto|scroll/.test(style.overflowY)) return false;
  }
  return true;
}
