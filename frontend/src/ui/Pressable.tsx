import { motion } from 'motion/react';
import type { HTMLMotionProps } from 'motion/react';
import { Link } from 'react-router';
import type { ComponentProps } from 'react';
import { PRESS_SCALE, springs, useIsReducedMotion } from '../design/motion';
import { cn } from './cn';

type PressProps = { pressScale?: number };

function usePressAnimation(pressScale: number, disabled?: boolean) {
  const reduce = useIsReducedMotion();
  if (disabled) return {};
  return { whileTap: reduce ? { opacity: 0.65 } : { scale: pressScale }, transition: springs.snappy };
}

/** Button with transform-only press feedback that starts on the first frame. */
export function Pressable({
  pressScale = PRESS_SCALE,
  className,
  type = 'button',
  disabled,
  ...rest
}: HTMLMotionProps<'button'> & PressProps) {
  return (
    <motion.button
      type={type}
      disabled={disabled}
      className={cn('select-none disabled:cursor-default disabled:opacity-40', className)}
      {...usePressAnimation(pressScale, disabled)}
      {...rest}
    />
  );
}

const MotionLink = motion.create(Link);

/** Router link with the same press feedback as Pressable. */
export function PressableLink({
  pressScale = PRESS_SCALE,
  className,
  ...rest
}: ComponentProps<typeof MotionLink> & PressProps) {
  return <MotionLink className={cn('select-none', className)} {...usePressAnimation(pressScale)} {...rest} />;
}
