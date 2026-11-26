import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { animate, motion, useMotionValue, useTransform } from 'motion/react';
import type { AnimationPlaybackControls, MotionValue } from 'motion/react';
import { useIsReducedMotion } from '../design/motion';
import { Icon } from './Icons';
import type { IconName } from './Icons';
import { cn } from './cn';
import { LONG_PRESS_MS, swallowReleaseClicks } from './useHoldDrag';
import { armDistance, follow, isArmed, lockDirection, releaseSide, returnVelocity, sideOf } from './swipeMath';
import type { Lock, Side } from './swipeMath';

export interface SwipeAction {
  /** Revealed under the row by the swipe. */
  label: string;
  icon: IconName;
  onCommit: () => void;
  /**
   * 'add' commits on release and springs the row back with a short confirmation; 'remove' slides
   * the row off, collapses it, then commits (the parent then drops the row).
   */
  kind: 'add' | 'remove';
}

export interface SwipeRowProps {
  children: ReactNode;
  /**
   * Swipe right (the finger moves left to right, the row slides right). Only ever "add to queue".
   * Revealed on the row's left edge.
   */
  right?: SwipeAction;
  /** Swipe left (the row slides left), e.g. remove. Revealed on the row's right edge. */
  left?: SwipeAction;
  /** Extra foreground classes. Without a bg class the row is see-through at rest and opaque (--bg) while displaced. */
  className?: string;
  /** Corner rounding of the clipping frame; match the row's own (default 'rounded-sm'). */
  rounded?: string;
  /**
   * A remove collapses the row's height so the rows below glide up (default). Off for rows in a
   * virtualized list (absolutely positioned at fixed offsets): the row slides off and fades instead.
   */
  collapse?: boolean;
}

/** Spring back to rest: soft, at most one small overshoot (see scripts/swipeMath.test.ts). */
const RETURN = { type: 'spring', stiffness: 380, damping: 32, mass: 1, restDelta: 0.3, restSpeed: 10 } as const;
/** Remove: carry on off-screen with the release velocity (about 220ms). */
const LEAVE = { type: 'spring', stiffness: 600, damping: 50, mass: 1, restDelta: 2, restSpeed: 50 } as const;
/** Remove: the row's height closes after it has slid off. */
const COLLAPSE = { duration: 0.24, ease: [0.32, 0.72, 0, 1] } as const;
/** Arm pop: starts at scale 1 moving outward, peaks near 1.15, settles back. */
const POP = { type: 'spring', velocity: 6.5, stiffness: 600, damping: 22 } as const;
/** The action layer fades in over the first px of travel. */
const FADE_PX = 16;
/**
 * A removed row still mounted this long (ms) after its commit is brought back (the removal did not
 * happen). Long enough for a remote queue (Connect) to confirm over a slow link.
 */
const RESTORE_MS = 15000;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

interface LayerProps {
  side: Side;
  action: SwipeAction;
  confirmed: boolean;
  x: MotionValue<number>;
  /** Side the current gesture reveals; the other side's layer stays hidden (even through an overshoot). */
  origin: MotionValue<Side | null>;
  /** 0 to 1: the armed look. */
  arm: MotionValue<number>;
  armPx: MotionValue<number>;
  pop: MotionValue<number>;
}

/** The action under the row, on the edge the row moves away from. Driven entirely by motion values. */
function ActionLayer({ side, action, confirmed, x, origin, arm, armPx, pop }: LayerProps) {
  const add = action.kind === 'add';
  const travel = useTransform(() => (side === 'right' ? x.get() : -x.get()));
  const progress = useTransform(() => clamp01(travel.get() / armPx.get()));
  // Read every motion value on every run: a function transform subscribes only to the values its
  // first run reads, so a short-circuited travel.get() (origin still null) left the layer stuck hidden.
  const visible = useTransform(() => {
    const t = travel.get();
    return origin.get() === side ? clamp01(t / FADE_PX) : 0;
  });
  const bg = useTransform(() => {
    const a = arm.get();
    const ramp = (add ? 0.28 : 0.35) * progress.get();
    return ramp + ((add ? 0.45 : 1) - ramp) * a;
  });
  const scale = useTransform(() => (0.6 + 0.4 * progress.get()) * pop.get());
  const labelRamp = useTransform(progress, [0.5, 0.8], [0, 1]);
  return (
    <motion.div
      aria-hidden="true"
      className={cn('absolute inset-0 flex items-center gap-2.5', side === 'right' ? 'pl-5' : 'flex-row-reverse pr-5')}
      style={{ opacity: visible }}
    >
      <motion.div className={cn('absolute inset-0', add ? 'bg-accent' : 'bg-danger')} style={{ opacity: bg }} />
      <motion.div className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white" style={{ scale }}>
        <motion.span className={cn('absolute inset-0 rounded-full', add ? 'bg-accent' : 'bg-white/15')} style={{ opacity: arm }} />
        <Icon name={confirmed ? 'check' : action.icon} size={20} className="relative" />
      </motion.div>
      <motion.span className="relative text-micro font-bold text-white uppercase" style={{ opacity: confirmed ? 1 : labelRamp }}>
        {confirmed ? 'Queued' : action.label}
      </motion.span>
    </motion.div>
  );
}

interface Gesture {
  /** Touch.identifier of the finger driving the row. */
  id: number;
  target: EventTarget | null;
  sx: number;
  sy: number;
  t0: number;
  lock: Lock;
  /** Row offset when the touch began (non-zero when it caught the row mid-return). */
  base: number;
  /** Finger x when the horizontal lock happened: travel is measured from here, so nothing jumps by the slop. */
  lockX: number;
}

/** The touch started on a control that owns its own drag (the reorder handle, a slider). */
function ownsTouch(target: EventTarget | null, root: HTMLElement): boolean {
  for (let n = target instanceof Element ? target : null; n && n !== root; n = n.parentElement) {
    if (n.matches('input[type="range"]')) return true;
    if (getComputedStyle(n).touchAction === 'none') return true;
  }
  return false;
}

/**
 * Swipe to reveal an action, iOS style. The row is a transform driven by the finger (compositor
 * only): the first move past a few px picks a direction; a clearly horizontal one towards a side
 * with an action locks the swipe (and cancels native scrolling from then on), anything else is
 * left to the page. Past the arm distance it rubber-bands, arms with a tick, and commits on release.
 * Touch only: a mouse or trackpad never swipes (desktop rows have their menus). The element tree is
 * the same with or without actions, so children are never remounted.
 */
export function SwipeRow({ children, right, left, className, rounded = 'rounded-sm', collapse = true }: SwipeRowProps) {
  const frame = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const reduce = useIsReducedMotion();
  const x = useMotionValue(0);
  const arm = useMotionValue(0);
  const armPx = useMotionValue(140);
  const pop = useMotionValue(1);
  const origin = useMotionValue<Side | null>(null);
  // An add that just committed: its layer stays (with the confirmation) while the row closes, even
  // though the parent drops the action on the next render (the song is now queued).
  const [latch, setLatch] = useState<{ side: Side; action: SwipeAction } | null>(null);
  // Opaque only while moved, so rows at rest show the ambient wash behind them (unless the caller set a bg).
  const solid = /(^|\s)bg-/.test(className ?? '');
  const live = useRef({ left, right, reduce, collapse, solid });
  useLayoutEffect(() => {
    live.current = { left, right, reduce, collapse, solid };
  });
  const active = !!(left || right);
  // See-through rows turn opaque while displaced. A style from a motion value, not a hand-toggled
  // class: a re-render mid-swipe would rewrite className and drop it.
  const fill = useTransform(x, (v) => (Math.abs(v) > 0.5 ? 'var(--color-bg)' : 'transparent'));

  useEffect(() => {
    const el = frame.current;
    const rowEl = row.current;
    if (!el || !rowEl) return;
    const fine = matchMedia('(pointer: fine)');
    const has = (side: Side) => !!live.current[side];
    let g: Gesture | null = null;
    let anim: AnimationPlaybackControls | null = null;
    let armed = false;
    // A remove in flight: new touches are ignored; its commit still fires if the row unmounts first.
    let leaving = false;
    let pending: (() => void) | null = null;
    let restoreTimer = 0;

    const setArmed = (on: boolean, haptic = true) => {
      if (on === armed) return;
      armed = on;
      if (on && haptic) navigator.vibrate?.(8);
      if (live.current.reduce) {
        arm.set(on ? 1 : 0);
        return;
      }
      animate(arm, on ? 1 : 0, { duration: 0.15, ease: 'easeOut' });
      if (on) animate(pop, 1, POP);
    };
    const stop = () => {
      anim?.stop();
      anim = null;
    };
    const rested = () => {
      origin.set(null);
      setArmed(false);
      arm.set(0);
      setLatch(null);
    };
    const springBack = (velocity: number) => {
      stop();
      if (live.current.reduce || x.get() === 0) {
        x.set(0);
        rested();
        return;
      }
      anim = animate(x, 0, { ...RETURN, velocity: returnVelocity(x.get(), velocity), onComplete: rested });
    };
    const commitNow = () => {
      if (!pending) return;
      const fire = pending;
      pending = null;
      fire?.();
      // Still here a while later: the removal did not happen (a remote queue that refused it); bring the row back.
      restoreTimer = window.setTimeout(() => {
        leaving = false;
        x.set(0);
        rested();
        if (live.current.reduce) {
          el.style.height = '';
          el.style.opacity = '';
          return;
        }
        const h = el.scrollHeight;
        animate(el, { height: [el.offsetHeight, h], opacity: [Number(el.style.opacity || 1), 1] }, { ...COLLAPSE, onComplete: () => {
          el.style.height = '';
          el.style.opacity = '';
        } });
      }, RESTORE_MS);
    };
    const remove = (side: Side, action: SwipeAction, velocity: number) => {
      leaving = true;
      pending = () => action.onCommit();
      stop();
      if (live.current.reduce) {
        // No slide: hide the row at once, so a slow or refused removal never leaves it half off-screen.
        x.set(0);
        el.style.opacity = '0';
        return commitNow();
      }
      const w = el.offsetWidth + 20;
      anim = animate(x, side === 'right' ? w : -w, {
        ...LEAVE,
        // Only outward speed carries over: a finger easing back in must not dip the row before it leaves.
        velocity: side === 'right' ? Math.max(0, velocity) : Math.min(0, velocity),
        onComplete: () => {
          anim = null;
          if (live.current.collapse) {
            animate(el, { height: [el.offsetHeight, 0], opacity: [1, 0] }, { ...COLLAPSE, onComplete: commitNow });
          } else {
            animate(el, { opacity: [1, 0] }, { duration: 0.18, ease: 'easeOut', onComplete: commitNow });
          }
        },
      });
    };
    const release = (cancelled: boolean) => {
      const v = x.getVelocity(); // px/s
      const side = cancelled ? null : releaseSide(x.get(), v / 1000, armPx.get(), has);
      const action = side ? live.current[side] : undefined;
      if (!side || !action) {
        setArmed(false);
        return springBack(v);
      }
      if (action.kind === 'remove') return remove(side, action, v);
      // Add: commit now (the row stays), confirm, and spring back.
      setArmed(true, false);
      if (!live.current.reduce) animate(pop, 1, POP);
      navigator.vibrate?.(14);
      setLatch({ side, action });
      action.onCommit();
      springBack(v);
    };

    // The press under the finger (motion's whileTap scale, the hold timer) ends when the swipe locks:
    // native scrolling used to cancel it, a locked swipe does not.
    let pointerId = 0;
    const onPointerDown = (e: PointerEvent) => {
      pointerId = e.pointerId;
    };
    const cancelPress = (target: EventTarget | null) => {
      target?.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, isPrimary: true, pointerType: 'touch', pointerId }));
    };
    const finger = (e: TouchEvent, id: number) => {
      for (const t of Array.from(e.touches)) if (t.identifier === id) return t;
      return undefined;
    };

    const onStart = (e: TouchEvent) => {
      if (leaving || fine.matches) return;
      if (g) {
        // A stale gesture whose end never arrived: a fresh single touch replaces it.
        if (e.touches.length !== 1) return;
        g = null;
      }
      if (e.touches.length !== 1) return;
      if (!live.current.left && !live.current.right && x.get() === 0) return;
      const t = e.touches[0];
      if (!t || ownsTouch(e.target, el)) return;
      // Catch the row wherever a return has it. A latched add confirmation stays until the row rests.
      stop();
      armPx.set(armDistance(el.offsetWidth));
      g = {
        id: t.identifier,
        target: e.target,
        sx: t.clientX,
        sy: t.clientY,
        t0: performance.now(),
        lock: 'pending',
        base: x.get(),
        lockX: t.clientX,
      };
    };
    const abandon = (gesture: Gesture) => {
      gesture.lock = 'vertical';
      if (x.get() !== 0 && !anim) springBack(0);
    };
    const onMove = (e: TouchEvent) => {
      if (!g || g.lock === 'vertical') return;
      const t = finger(e, g.id);
      if (!t) return;
      if (g.lock === 'pending') {
        // A held row lifting into a reorder drag (its own listener, deeper, runs first) owns the touch.
        if (e.defaultPrevented) return abandon(g);
        const base = g.base;
        const lock = lockDirection(t.clientX - g.sx, t.clientY - g.sy, (s) => has(s) || base !== 0);
        if (lock === 'pending') return;
        // Too late to claim (the browser is scrolling), or the press was held long enough for the song menu.
        if (lock === 'vertical' || !e.cancelable || performance.now() - g.t0 >= LONG_PRESS_MS) return abandon(g);
        g.lock = 'horizontal';
        g.lockX = t.clientX;
        origin.set(sideOf(base) ?? (t.clientX > g.sx ? 'right' : 'left'));
        swallowReleaseClicks();
        cancelPress(g.target);
      }
      if (e.cancelable) e.preventDefault();
      const nx = follow(g.base + t.clientX - g.lockX, armPx.get(), has);
      x.set(nx);
      const side = sideOf(nx);
      if (side && side !== origin.get() && has(side)) origin.set(side);
      setArmed(isArmed(nx, armPx.get(), has));
    };
    const onEnd = (e: TouchEvent) => {
      // Only the driving finger lifting ends the gesture.
      if (!g || finger(e, g.id)) return;
      const lock = g.lock;
      g = null;
      if (lock === 'horizontal') release(e.type === 'touchcancel');
      else if (x.get() !== 0 && !anim && !leaving) springBack(0);
    };

    el.addEventListener('pointerdown', onPointerDown, { passive: true });
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
      stop();
      window.clearTimeout(restoreTimer);
      // Unmounted mid-remove (the sheet closed): the removal still happens.
      const fire = pending;
      pending = null;
      fire?.();
    };
  }, [x, arm, armPx, pop, origin]);

  const layer = (side: Side) => {
    const action = side === 'right' ? right : left;
    const shown = action ?? (latch?.side === side ? latch.action : undefined);
    return shown ? (
      <ActionLayer
        side={side}
        action={shown}
        confirmed={latch?.side === side}
        x={x}
        origin={origin}
        arm={arm}
        armPx={armPx}
        pop={pop}
      />
    ) : null;
  };

  return (
    <div ref={frame} className={cn('relative overflow-hidden', rounded)} style={active || latch ? { touchAction: 'pan-y' } : undefined}>
      {layer('right')}
      {layer('left')}
      <motion.div ref={row} data-swipe-row="" className={cn('relative', className)} style={solid ? { x } : { x, backgroundColor: fill }}>
        {children}
      </motion.div>
    </div>
  );
}
