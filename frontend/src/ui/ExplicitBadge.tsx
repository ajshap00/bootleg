import { cn } from './cn';

/** Apple Music style "E" chip. `sm` is the quiet row chip (before the artist name); `md` sits by header titles. Renders nothing unless `explicit` is true. */
export function ExplicitBadge({ explicit, size = 'sm', className }: { explicit?: boolean; size?: 'sm' | 'md'; className?: string }) {
  if (explicit !== true) return null;
  return (
    <span
      role="img"
      aria-label="Explicit"
      title="Explicit"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-[3px] font-bold leading-none select-none',
        size === 'md' ? 'size-4 bg-fg-3 text-[10px] text-bg' : 'size-3.5 bg-surface-high text-[9px] text-fg-2',
        className,
      )}
    >
      E
    </span>
  );
}
