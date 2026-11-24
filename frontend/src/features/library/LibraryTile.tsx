import { memo } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { PressableLink as Link } from '../../ui/Pressable';
import { cn } from '../../ui/cn';

function PendingBox({ className, children }: ComponentProps<typeof Link>) {
  return (
    <div aria-busy="true" className={cn('opacity-60', className as string)}>
      {children as ReactNode}
    </div>
  );
}

export type LibraryView = 'list' | 'grid';

export interface LibraryTileProps {
  to: string;
  title: string;
  subtitle: string;
  view: LibraryView;
  /** Square artwork node; the tile sizes it. */
  art: ReactNode;
  round?: boolean;
  /** Optimistic item without a server id yet: shown but not tappable. */
  pending?: boolean;
  /** Small mark before the subtitle, e.g. the downloaded icon. */
  badge?: ReactNode;
  /** Called when the pointer moves over or presses the tile: warm the page's data. */
  onIntent?: () => void;
}

function Tile({ to, title, subtitle, view, art, round, pending, badge, onIntent }: LibraryTileProps) {
  const PressableLink = pending ? PendingBox : Link;
  const intent = onIntent && { onPointerEnter: onIntent, onPointerDown: onIntent };
  if (view === 'list') {
    return (
      <PressableLink to={to} {...intent} className="flex min-h-16 items-center gap-3 rounded-md px-1 py-1.5 text-left">
        <div className={cn('size-14 shrink-0 overflow-hidden', round ? 'rounded-full' : 'rounded-xs')}>{art}</div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-body font-semibold text-fg">{title}</span>
          <span className="flex min-w-0 items-center gap-1.5">
            {badge}
            <span className="truncate text-caption text-fg-2">{subtitle}</span>
          </span>
        </div>
      </PressableLink>
    );
  }
  return (
    <PressableLink
      to={to}
      {...intent}
      className={cn('flex w-full min-w-0 flex-col gap-3 rounded-md', round ? 'items-center text-center' : 'text-left')}
    >
      <div className={cn('w-full overflow-hidden shadow-[0_12px_28px_-14px_rgb(0_0_0/0.75)]', round ? 'rounded-full' : 'rounded-md')}>{art}</div>
      <div className="flex w-full min-w-0 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-fg">{title}</span>
        <span className={cn('flex w-full min-w-0 items-center gap-1.5', round && 'justify-center')}>
          {badge}
          <span className="truncate text-caption text-fg-2">{subtitle}</span>
        </span>
      </div>
    </PressableLink>
  );
}

export const LibraryTile = memo(Tile);

/** Row placeholder with the same box as a list tile. */
export function LibraryListSkeleton({ count = 8 }: { count?: number }) {
  return (
    <div className="flex flex-col" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex min-h-16 items-center gap-3 px-1 py-1.5">
          <div className="size-14 shrink-0 rounded-xs bg-surface-high" />
          <div className="flex flex-1 flex-col gap-2">
            <div className="h-3.5 w-3/5 rounded-sm bg-surface-high" />
            <div className="h-3 w-2/5 rounded-sm bg-surface-high" />
          </div>
        </div>
      ))}
    </div>
  );
}

export const GRID = 'grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6';
