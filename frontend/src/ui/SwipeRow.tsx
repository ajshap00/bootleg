import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Icon } from './Icons';
import type { IconName } from './Icons';
import { cn } from './cn';

export interface SwipeRowProps {
  children: ReactNode;
  /** Revealed under the row by the swipe. */
  actionLabel: string;
  actionIcon: IconName;
  onCommit: () => void;
  /** Which way the row slides. It never moves the other way. Song rows use 'right' (add to queue). */
  direction?: 'left' | 'right';
  tone?: 'glass' | 'danger';
  /** Share of the row width the row must travel to commit. */
  threshold?: number;
  /** Extra foreground classes. Without a bg class the row is see-through at rest and opaque (--bg) while displaced. */
  className?: string;
  disabled?: boolean;
  /** Corner rounding of the clipping frame; match the row's own (default 'rounded-sm'). */
  rounded?: string;
  /** Run onCommit only after the row has glided back and bounced (for actions that remove the row). */
  commitOnLand?: boolean;
}

/** Released moving outward faster than this (px/ms), any travel commits. */
const FLICK_VELOCITY = 0.7;
/** Release-to-rest glide, slower than the browser's own snap. */
const RETURN_MS = 340;
/** Landing bounce: overshoot (px) past rest, only after at least BOUNCE_MIN_TRAVEL px of travel. */
const BOUNCE_PX = 7;
const BOUNCE_MS = 360;
const BOUNCE_MIN_TRAVEL = 12;

const easeOutCubic = (p: number) => 1 - (1 - p) ** 3;

/**
 * Swipe to reveal an action. Past the threshold it arms, ticks, and commits on release.
 *
 * The row sits in a natively scrolling strip next to an empty slot of its own width: while the
 * finger is down the browser moves it (on iOS on the compositor, with native rubber-banding and
 * direction locking against the list's vertical scroll), and a passive scroll listener only fades
 * the action in. On release the row eases back to rest itself and lands with a small bounce.
 * Touch only: a mouse or trackpad never swipes (desktop rows have their menus).
 */
export function SwipeRow({
  children,
  actionLabel,
  actionIcon,
  onCommit,
  direction = 'right',
  tone = 'glass',
  threshold = 0.3,
  className,
  disabled,
  rounded = 'rounded-sm',
  commitOnLand,
}: SwipeRowProps) {
  const strip = useRef<HTMLDivElement>(null);
  const action = useRef<HTMLDivElement>(null);
  const icon = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const commit = useRef(onCommit);
  useEffect(() => {
    commit.current = onCommit;
  });
  // Opaque only while moved, so rows at rest show the ambient wash behind them (unless the caller set a bg).
  const solid = /(^|\s)bg-/.test(className ?? '');

  useEffect(() => {
    const el = strip.current;
    if (!el || disabled) return;
    // Revealing scrolls towards the empty slot: negative scrollLeft for a right swipe (row-reverse strip).
    const sign = direction === 'right' ? -1 : 1;
    let touching = false;
    let armed = false;
    let last = { t: 0, travel: 0 };
    let velocity = 0;
    const travel = () => Math.max(0, el.scrollLeft * sign);
    const onScroll = () => {
      const t = travel();
      const now = performance.now();
      if (now > last.t) velocity = (t - last.travel) / (now - last.t);
      last = { t: now, travel: t };
      const reveal = Math.min(1, t / (el.clientWidth * threshold));
      const next = reveal >= 1;
      if (next !== armed) {
        armed = next;
        action.current?.toggleAttribute('data-armed', armed);
        if (armed && touching) navigator.vibrate?.(8);
      }
      if (action.current) action.current.style.opacity = String(reveal);
      if (icon.current) icon.current.style.transform = `scale(${armed ? 1.12 : 0.5 + 0.5 * reveal})`;
      if (!solid) row.current?.classList.toggle('bg-bg', t > 0.5);
    };
    // Release takeover: native snapping returns the row too briskly, so on release the strip stops
    // scrolling natively (no snap, overflow hidden kills momentum) and eases scrollLeft back to 0
    // itself. Programmatic scrolls still fire `scroll`, so the fade and arm logic above keep working.
    let frame = 0;
    let bounce: Animation | undefined;
    // commitOnLand: a commit waiting for the landing (or for a new touch, which ends the landing early).
    let pending = false;
    const landed = () => {
      if (!pending) return;
      pending = false;
      commit.current();
    };
    const freeze = () => {
      el.style.scrollSnapType = 'none';
      el.style.overflowX = 'hidden';
    };
    const release = () => {
      el.style.scrollSnapType = '';
      el.style.overflowX = '';
    };
    const stopReturn = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      bounce?.cancel();
      bounce = undefined;
      release();
      landed();
    };
    const settle = (from: number) => {
      const distance = Math.abs(from);
      if (distance < 0.5) return landed();
      freeze();
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.scrollLeft = 0;
        release();
        return landed();
      }
      const start = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, (now - start) / RETURN_MS);
        el.scrollLeft = from * (1 - easeOutCubic(p));
        if (p < 1) {
          frame = requestAnimationFrame(step);
          return;
        }
        frame = 0;
        release();
        // Overshoot past rest in the direction of travel (away from the reveal side), then settle.
        if (distance > BOUNCE_MIN_TRAVEL && row.current?.animate) {
          const o = BOUNCE_PX * sign;
          bounce = row.current.animate(
            [
              { transform: 'translateX(0)' },
              { transform: `translateX(${o}px)` },
              { transform: `translateX(${-o * 0.3}px)` },
              { transform: 'translateX(0)' },
            ],
            { duration: BOUNCE_MS, easing: 'ease-out' },
          );
          bounce.onfinish = () => {
            bounce = undefined;
            landed();
          };
        } else landed();
      };
      frame = requestAnimationFrame(step);
    };
    const onTouchStart = () => {
      // A new touch catches the row wherever the return animation has it and scrolls natively again.
      stopReturn();
      touching = true;
      velocity = 0;
      last = { t: performance.now(), travel: travel() };
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length || !touching) return;
      touching = false;
      const t = travel();
      if (armed || (t > 0 && velocity > FLICK_VELOCITY)) {
        if (commitOnLand) pending = true;
        else commit.current();
        navigator.vibrate?.(14);
      }
      settle(el.scrollLeft);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      stopReturn();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [direction, threshold, solid, disabled, commitOnLand]);

  if (disabled) return <div className={className}>{children}</div>;

  return (
    <div className={cn('relative overflow-hidden', rounded)}>
      <div
        ref={action}
        aria-hidden="true"
        className={cn(
          'absolute inset-0 flex items-center opacity-0 transition-colors duration-150',
          direction === 'right' ? 'justify-start pl-5' : 'justify-end pr-6',
          tone === 'danger' ? 'bg-danger text-white' : 'glass text-fg-2 data-armed:bg-accent/35 data-armed:text-fg',
        )}
      >
        <div ref={icon} className="flex flex-col items-center gap-0.5" style={{ transform: 'scale(0.5)' }}>
          <Icon name={actionIcon} size={22} />
          <span className="text-micro font-bold uppercase">{actionLabel}</span>
        </div>
      </div>
      <div
        ref={strip}
        className={cn(
          'no-scrollbar relative flex snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain [@media(pointer:fine)]:overflow-x-hidden',
          direction === 'right' && 'flex-row-reverse',
        )}
      >
        <div ref={row} data-swipe-row="" className={cn('relative w-full shrink-0 snap-start', className)}>
          {children}
        </div>
        <div aria-hidden="true" className="w-full shrink-0" />
      </div>
    </div>
  );
}
