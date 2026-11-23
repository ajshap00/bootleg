import { useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { animate, motion, useMotionValue, useMotionValueEvent, useTransform } from 'motion/react';
import type { PanInfo } from 'motion/react';
import { springs, useIsReducedMotion } from '../design/motion';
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

const FLICK_VELOCITY = 700;

/**
 * Swipe to reveal an action. Past the threshold it arms, ticks, and commits on release.
 * The row only moves in `direction`. The drag is direction-locked, so vertical scrolling is unaffected
 * until the finger clearly moves sideways.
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
  const sign = direction === 'right' ? 1 : -1;
  const reduce = useIsReducedMotion();
  const x = useMotionValue(0);
  const rowRef = useRef<HTMLDivElement>(null);
  const widthRef = useRef(320);
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const draggedRef = useRef(false);
  // Opaque only while moved, so rows at rest show the ambient wash behind them.
  const [moving, setMoving] = useState(false);

  const commitAt = () => widthRef.current * threshold;
  const reveal = useTransform(x, (v) => Math.min(1, Math.max(0, (v * sign) / commitAt())));
  const iconScale = useTransform(reveal, [0, 0.4, 1], [0.5, 0.8, 1]);

  useMotionValueEvent(x, 'change', (v) => {
    const next = v * sign >= commitAt();
    if (next !== armedRef.current) {
      armedRef.current = next;
      setArmed(next);
      if (next) navigator.vibrate?.(8);
    }
  });

  const onDragEnd = (_: PointerEvent, info: PanInfo) => {
    const travel = x.get() * sign;
    const commit = travel >= commitAt() || (info.velocity.x * sign > FLICK_VELOCITY && travel > 0);
    if (commit) {
      onCommit();
      if (!reduce) navigator.vibrate?.(14);
    }
    void animate(x, 0, reduce ? { duration: 0.15 } : springs.bouncy).then(() => setMoving(false));
    // Mouse/trackpad drags fire a click on release; swallow it, then re-arm next tick.
    setTimeout(() => {
      draggedRef.current = false;
    }, 0);
  };

  const onClickCapture = (e: MouseEvent) => {
    if (!draggedRef.current) return;
    e.preventDefault();
    e.stopPropagation();
  };

  if (disabled) return <div className={className}>{children}</div>;

  return (
    <div ref={rowRef} className="relative overflow-hidden rounded-sm">
      <motion.div
        aria-hidden="true"
        className={cn(
          'absolute inset-0 flex items-center transition-colors duration-150',
          direction === 'right' ? 'justify-start pl-5' : 'justify-end pr-6',
          tone === 'danger' ? 'bg-danger text-white' : cn('glass', armed ? 'bg-accent/35 text-fg' : 'text-fg-2'),
        )}
        style={{ opacity: reveal }}
      >
        <motion.div
          className="flex flex-col items-center gap-0.5"
          style={{ scale: iconScale }}
          animate={{ scale: armed ? 1.12 : 1 }}
          transition={springs.bouncy}
        >
          <Icon name={actionIcon} size={22} />
          <span className="text-micro font-bold uppercase">{actionLabel}</span>
        </motion.div>
      </motion.div>
      <motion.div
        data-swipe-row=""
        className={cn('relative', moving && 'bg-bg', className)}
        style={{ x }}
        drag="x"
        dragDirectionLock
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={direction === 'right' ? { left: 0, right: 0.85 } : { left: 0.7, right: 0 }}
        dragMomentum={false}
        onDragStart={() => {
          draggedRef.current = true;
          widthRef.current = rowRef.current?.offsetWidth ?? widthRef.current;
          setMoving(true);
        }}
        onDrag={() => {
          if (x.get() * sign < 0) x.set(0);
        }}
        onDragEnd={onDragEnd}
        onClickCapture={onClickCapture}
      >
        {children}
      </motion.div>
    </div>
  );
}
