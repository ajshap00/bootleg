import { motion } from 'motion/react';
import { useIsReducedMotion } from '../design/motion';
import { cn } from '../ui/cn';

/** Three equalizer bars. Transform-only; static when paused or when motion is reduced. */
export function PlayingIndicator({ playing, className }: { playing: boolean; className?: string }) {
  const reduce = useIsReducedMotion();
  const peaks = [0.9, 0.5, 0.75];
  return (
    <span aria-hidden="true" className={cn('flex h-4 w-4 items-end justify-between text-accent', className)}>
      {peaks.map((peak, i) => (
        <motion.span
          key={i}
          className="block h-full w-[3px] origin-bottom rounded-full bg-current"
          initial={false}
          animate={
            playing && !reduce
              ? { scaleY: [0.25, peak, 0.35, 1, 0.25] }
              : { scaleY: [0.4, 0.8, 0.55][i] ?? 0.5 }
          }
          transition={
            playing && !reduce
              ? { duration: 1 + i * 0.17, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
        />
      ))}
    </span>
  );
}
