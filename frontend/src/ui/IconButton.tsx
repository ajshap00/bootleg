import type { HTMLMotionProps } from 'motion/react';
import { Icon } from './Icons';
import type { IconName } from './Icons';
import { Pressable } from './Pressable';
import { cn } from './cn';

type Variant = 'ghost' | 'filled' | 'accent' | 'solid';

const variants: Record<Variant, string> = {
  ghost: 'text-fg-2 hover:text-fg',
  filled: 'bg-surface-high text-fg hover:bg-surface-hover',
  accent: 'bg-accent text-on-accent',
  solid: 'bg-fg text-bg',
};

export interface IconButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  icon: IconName;
  /** Required accessible name; icon-only controls have no visible text. */
  label: string;
  variant?: Variant;
  /** Icon size in px. The tap target is always at least 44x44. */
  iconSize?: number;
  active?: boolean;
}

export function IconButton({
  icon,
  label,
  variant = 'ghost',
  iconSize = 22,
  active,
  className,
  ...rest
}: IconButtonProps) {
  return (
    <Pressable
      aria-label={label}
      aria-pressed={active}
      pressScale={0.88}
      className={cn(
        'inline-flex min-h-11 min-w-11 items-center justify-center rounded-full transition-colors duration-150',
        variants[variant],
        active && 'text-accent',
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={iconSize} />
    </Pressable>
  );
}
