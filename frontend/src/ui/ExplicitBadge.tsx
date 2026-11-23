import { cn } from './cn';

/** Apple Music style "E" chip. Renders nothing unless `explicit` is true. */
export function ExplicitBadge({ explicit, size = 'sm', className }: { explicit?: boolean; size?: 'sm' | 'md'; className?: string }) {
  if (explicit !== true) return null;
  return (
    <span
      role="img"
      aria-label="Explicit"
      title="Explicit"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-[3px] bg-fg-3 font-bold leading-none text-bg select-none',
        size === 'md' ? 'size-4 text-[10px]' : 'size-3.5 text-[9px]',
        className,
      )}
    >
      E
    </span>
  );
}
