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
  /** Revealed by swiping left. */
  actionLabel: string;
  actionIcon: IconName;
  onCommit: () => void;
  tone?: 'accent' | 'danger';
  /** Px of travel that commits the action. */
  threshold?: number;
  /** Extra foreground classes. Without a bg class the row is see-through at rest and opaque (--bg) while displaced. */
  className?: string;
  disabled?: boolean;
}

const FLICK_VELOCITY = 700;

/** Swipe left to reveal an action. Past the threshold it arms, ticks, and commits on release. */
export function SwipeRow({
  children,
  actionLabel,
  actionIcon,
  onCommit,
  tone = 'accent',
  threshold = 88,
  className,
  disabled,
}: SwipeRowProps) {
  const reduce = useIsReducedMotion();
  const x = useMotionValue(0);
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const draggedRef = useRef(false);
  // Opaque only while moved, so rows at rest show the ambient wash behind them.
  const [moving, setMoving] = useState(false);

  const reveal = useTransform(x, [-threshold, -threshold * 0.3, 0], [1, 0.5, 0]);
  const iconScale = useTransform(x, [-threshold * 1.4, -threshold, -threshold * 0.4, 0], [1.1, 1, 0.7, 0.5]);

  useMotionValueEvent(x, 'change', (v) => {
    const next = v <= -threshold;
    if (next !== armedRef.current) {
      armedRef.current = next;
      setArmed(next);
      if (next) navigator.vibrate?.(8);
    }
  });

  const onDragEnd = (_: PointerEvent, info: PanInfo) => {
    const commit = x.get() <= -threshold || info.velocity.x < -FLICK_VELOCITY;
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
    <div className="relative overflow-hidden">
      <motion.div
        aria-hidden="true"
        className={cn(
          'absolute inset-0 flex items-center justify-end pr-6',
          tone === 'danger' ? 'bg-danger text-white' : 'bg-accent text-on-accent',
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
        className={cn('relative', moving && 'bg-bg', className)}
        style={{ x }}
        drag="x"
        dragDirectionLock
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={{ left: 0.7, right: 0 }}
        dragMomentum={false}
        onDragStart={() => {
          draggedRef.current = true;
          setMoving(true);
        }}
        onDragEnd={onDragEnd}
        onClickCapture={onClickCapture}
      >
        {children}
      </motion.div>
    </div>
  );
}
