import type { ReactNode } from 'react';
import type { HTMLMotionProps } from 'motion/react';
import { Icon } from './Icons';
import type { IconName } from './Icons';
import { Pressable } from './Pressable';
import { cn } from './cn';

type Variant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const variants: Record<Variant, string> = {
  primary: 'bg-fg text-bg',
  accent: 'bg-accent text-on-accent',
  secondary: 'bg-surface-high text-fg hover:bg-surface-hover',
  ghost: 'text-fg-2 hover:bg-surface hover:text-fg',
  danger: 'bg-danger/15 text-danger hover:bg-danger/25',
};

const sizes: Record<Size, string> = {
  sm: 'min-h-11 px-4 text-caption gap-1.5',
  md: 'min-h-11 px-5 text-body gap-2',
  lg: 'min-h-12 px-7 text-sub gap-2.5',
};

export interface ButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  variant?: Variant;
  size?: Size;
  icon?: IconName;
  loading?: boolean;
  children?: ReactNode;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  loading,
  disabled,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <Pressable
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex items-center justify-center rounded-full font-semibold transition-colors duration-150',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <span
          className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
          aria-hidden="true"
        />
      ) : (
        icon && <Icon name={icon} size={size === 'lg' ? 22 : 18} />
      )}
      {children}
    </Pressable>
  );
}
