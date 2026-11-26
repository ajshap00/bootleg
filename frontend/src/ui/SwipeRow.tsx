import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Icon } from './Icons';
import type { IconName } from './Icons';
import { cn } from './cn';
import { overshootPx, releaseVelocity, springAtRest, springStep } from './spring';

export interface SwipeAction {
  /** Revealed under the row by the swipe. */
  label: string;
  icon: IconName;
  onCommit: () => void;
  tone?: 'glass' | 'danger';
  /** Run onCommit only after the row has glided back and landed (for actions that remove the row). */
  commitOnLand?: boolean;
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
  /** Share of the row width the row must travel to commit. */
  threshold?: number;
  /** Extra foreground classes. Without a bg class the row is see-through at rest and opaque (--bg) while displaced. */
  className?: string;
  /** Corner rounding of the clipping frame; match the row's own (default 'rounded-sm'). */
  rounded?: string;
}

type Side = 'left' | 'right';

/** Released moving outward faster than this (px/ms), any travel commits. */
const FLICK_VELOCITY = 0.7;
/** A scroll sample older than this (ms) at release means the finger had stopped: no release velocity. */
const STALE_SAMPLE_MS = 80;

/** The action under the row, on the edge the row moves away from; faded in by SwipeRow's scroll listener. */
function ActionLayer({
  side,
  action,
  layerRef,
  iconRef,
}: {
  side: Side;
  action: SwipeAction;
  layerRef: RefObject<HTMLDivElement | null>;
  iconRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      className={cn(
        'absolute inset-0 flex items-center opacity-0 transition-colors duration-150',
        side === 'right' ? 'justify-start pl-5' : 'justify-end pr-6',
        action.tone === 'danger' ? 'bg-danger text-white' : 'glass text-fg-2 data-armed:bg-accent/35 data-armed:text-fg',
      )}
    >
      <div ref={iconRef} className="flex flex-col items-center gap-0.5" style={{ transform: 'scale(0.5)' }}>
        <Icon name={action.icon} size={22} />
        <span className="text-micro font-bold uppercase">{action.label}</span>
      </div>
    </div>
  );
}

/**
 * Swipe to reveal an action. Past the threshold it arms, ticks, and commits on release.
 *
 * The row sits in a natively scrolling strip next to an empty slot of its own width (one slot per
 * side that has an action; with both, the row rests in the middle): while the finger is down the
 * browser moves it (on iOS on the compositor, with native rubber-banding and direction locking
 * against the list's vertical scroll), and a passive scroll listener only fades the action in. On
 * release one damped spring carries the row back to rest and through one soft overshoot.
 * Touch only: a mouse or trackpad never swipes (desktop rows have their menus). With no action the
 * row keeps the same element tree (so its children are not remounted) and simply does not scroll.
 */
export function SwipeRow({ children, right, left, threshold = 0.3, className, rounded = 'rounded-sm' }: SwipeRowProps) {
  const strip = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const rightLayer = useRef<HTMLDivElement>(null);
  const rightIcon = useRef<HTMLDivElement>(null);
  const leftLayer = useRef<HTMLDivElement>(null);
  const leftIcon = useRef<HTMLDivElement>(null);
  const actions = useRef({ left, right });
  useEffect(() => {
    actions.current = { left, right };
  });
  // Opaque only while moved, so rows at rest show the ambient wash behind them (unless the caller set a bg).
  const solid = /(^|\s)bg-/.test(className ?? '');
  const hasLeft = !!left;
  const hasRight = !!right;
  const two = hasLeft && hasRight;
  // One-sided strips keep a single slot; a right swipe uses a row-reverse strip (negative scrollLeft).
  const reverse = !two && !hasLeft;
  const active = hasLeft || hasRight;

  // Layout effect: the two-sided strip must sit at its middle rest position before the first paint.
  useLayoutEffect(() => {
    const el = strip.current;
    const rowEl = row.current;
    if (!el || !rowEl) return;
    // Rest scroll position: 0 for one-sided strips, one (fractional) slot width for two-sided ones.
    let rest = two ? el.getBoundingClientRect().width : 0;
    el.scrollLeft = rest;
    if (!active) return;
    const layers: Record<Side, [RefObject<HTMLDivElement | null>, RefObject<HTMLDivElement | null>]> = {
      left: [leftLayer, leftIcon],
      right: [rightLayer, rightIcon],
    };
    // Offset from rest: negative when the row has moved right (revealing the right-swipe action).
    const offset = () => el.scrollLeft - rest;
    const sideOf = (o: number): Side | null => (o < 0 ? (hasRight ? 'right' : null) : o > 0 ? (hasLeft ? 'left' : null) : null);
    let touching = false;
    let armed: Side | null = null;
    let last = { t: 0, o: 0 };
    // Velocity of the offset, px/ms.
    let velocity = 0;
    const onScroll = () => {
      const o = offset();
      const now = performance.now();
      if (now > last.t) velocity = (o - last.o) / (now - last.t);
      last = { t: now, o };
      const side = sideOf(o);
      const t = side ? Math.abs(o) : 0;
      const reveal = Math.min(1, t / (el.clientWidth * threshold));
      const next = side && reveal >= 1 ? side : null;
      if (next !== armed) {
        armed = next;
        leftLayer.current?.toggleAttribute('data-armed', armed === 'left');
        rightLayer.current?.toggleAttribute('data-armed', armed === 'right');
        if (armed && touching) navigator.vibrate?.(8);
      }
      for (const s of ['left', 'right'] as const) {
        const [layer, icon] = layers[s];
        const r = s === side ? reveal : 0;
        if (layer.current) layer.current.style.opacity = String(r);
        if (icon.current) icon.current.style.transform = `scale(${armed === s ? 1.12 : 0.5 + 0.5 * r})`;
      }
      if (!solid) rowEl.classList.toggle('bg-bg', t > 1);
    };
    // Release takeover: on release the strip stops scrolling natively (no snap, overflow hidden kills
    // momentum) and a spring drives the row back to rest. On the reveal side it moves scrollLeft, so
    // the fade and arm logic above keep working; past rest (the overshoot) scrollLeft stays at rest
    // and the row is translated instead, so the other side's action never shows.
    let frame = 0;
    // commitOnLand: a commit waiting for the landing (or for a new touch, which ends the landing early).
    let pending: (() => void) | null = null;
    const landed = () => {
      const fire = pending;
      pending = null;
      fire?.();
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
      // Drops at most the (capped) overshoot: the reveal-side part is already in scrollLeft.
      rowEl.style.transform = '';
      release();
      landed();
    };
    const settle = () => {
      const o = offset();
      // Scroll direction of the side released on; x runs positive towards it.
      const s = o < 0 ? -1 : 1;
      let x = Math.abs(o);
      let v = performance.now() - last.t > STALE_SAMPLE_MS ? 0 : releaseVelocity(velocity * s);
      const finish = () => {
        frame = 0;
        el.scrollLeft = rest;
        rowEl.style.transform = '';
        release();
        landed();
      };
      if (springAtRest(x, v)) return finish();
      freeze();
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
      let prev = performance.now();
      const step = (now: number) => {
        const dt = Math.min(0.05, Math.max(0, (now - prev) / 1000));
        prev = now;
        [x, v] = springStep(x, v, dt);
        if (springAtRest(x, v)) return finish();
        if (x >= 0) {
          el.scrollLeft = rest + x * s;
          rowEl.style.transform = '';
        } else {
          el.scrollLeft = rest;
          rowEl.style.transform = `translateX(${-overshootPx(x) * s}px)`;
        }
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    };
    const onTouchStart = () => {
      // A new touch catches the row wherever the spring has it and scrolls natively again.
      stopReturn();
      touching = true;
      velocity = 0;
      last = { t: performance.now(), o: offset() };
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length || !touching) return;
      touching = false;
      const o = offset();
      const side = sideOf(o);
      const outward = o < 0 ? -velocity : velocity;
      const action = side ? actions.current[side] : undefined;
      if (side && action && (armed === side || outward > FLICK_VELOCITY)) {
        const fire = () => actions.current[side]?.onCommit();
        if (action.commitOnLand) pending = fire;
        else fire();
        navigator.vibrate?.(14);
      }
      settle();
    };
    // Keep the two-sided strip centred when the row's width changes.
    const resize = two
      ? new ResizeObserver(() => {
          rest = el.getBoundingClientRect().width;
          if (!touching && !frame) el.scrollLeft = rest;
        })
      : null;
    resize?.observe(el);
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      stopReturn();
      resize?.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [two, active, hasLeft, hasRight, threshold, solid]);

  return (
    <div className={cn('relative overflow-hidden', rounded)}>
      {right ? <ActionLayer side="right" action={right} layerRef={rightLayer} iconRef={rightIcon} /> : null}
      {left ? <ActionLayer side="left" action={left} layerRef={leftLayer} iconRef={leftIcon} /> : null}
      <div
        ref={strip}
        className={cn(
          'no-scrollbar relative flex overflow-y-hidden',
          active
            ? 'snap-x snap-mandatory overflow-x-auto overscroll-x-contain [@media(pointer:fine)]:overflow-x-hidden'
            : 'overflow-x-hidden',
          reverse && 'flex-row-reverse',
        )}
      >
        {two ? <div aria-hidden="true" className="w-full shrink-0" /> : null}
        <div ref={row} data-swipe-row="" className={cn('relative w-full shrink-0 snap-start', className)}>
          {children}
        </div>
        <div aria-hidden="true" className="w-full shrink-0" />
      </div>
    </div>
  );
}
