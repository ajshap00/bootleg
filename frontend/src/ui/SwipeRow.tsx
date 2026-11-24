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
}

/** Released moving outward faster than this (px/ms), any travel commits. */
const FLICK_VELOCITY = 0.7;

/**
 * Swipe to reveal an action. Past the threshold it arms, ticks, and commits on release.
 *
 * The row sits in a natively scrolling strip next to an empty slot of its own width, snapping back
 * to the row: the browser moves it (on iOS on the compositor, with native rubber-banding and
 * direction locking against the list's vertical scroll), and a passive scroll listener only fades
 * the action in. Touch only: a mouse or trackpad never swipes (desktop rows have their menus).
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
    const onTouchStart = () => {
      touching = true;
      velocity = 0;
      last = { t: performance.now(), travel: travel() };
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length || !touching) return;
      touching = false;
      const t = travel();
      if (armed || (t > 0 && velocity > FLICK_VELOCITY)) {
        commit.current();
        navigator.vibrate?.(14);
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [direction, threshold, solid, disabled]);

  if (disabled) return <div className={className}>{children}</div>;

  return (
    <div className="relative overflow-hidden rounded-sm">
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
