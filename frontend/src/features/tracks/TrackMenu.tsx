import type { ReactNode } from 'react';
import type { Track } from '../../api/types';
import { Artwork } from '../../ui/Artwork';
import { ContextMenu } from '../../ui/ContextMenu';
import type { ContextMenuItem, ContextMenuProps } from '../../ui/ContextMenu';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { useTrackMenuItems } from './trackMenuItems';
import type { TrackMenuOptions } from './trackMenuItems';

/** Song header at the top of the mobile menu sheet, so it is clear what the actions apply to. */
function TrackMenuHeader({ track }: { track: Track }) {
  return (
    <div className="flex items-center gap-3">
      <Artwork src={track.artworkUrl} shape="sm" size={48} />
      <div className="min-w-0 flex-1">
        <span className="block truncate text-body font-semibold text-fg">{track.title}</span>
        <div className="flex min-w-0 items-center gap-1.5">
          <ExplicitBadge explicit={track.explicit} />
          <span className="truncate text-caption text-fg-2">{track.artist}</span>
        </div>
      </div>
    </div>
  );
}

/**
 * Wraps a song row: long-press (touch) and right-click (desktop) open the song menu, and a
 * ContextMenuTrigger placed in the children opens it from a visible button.
 */
export function TrackMenu({
  track,
  children,
  className,
  onHoldDrag,
  extraItems,
  ...opts
}: TrackMenuOptions & {
  track: Track;
  children: ReactNode;
  className?: string;
  onHoldDrag?: ContextMenuProps['onHoldDrag'];
  /** Actions specific to where the menu is shown (Now Playing's sleep timer), after the song's own. */
  extraItems?: ContextMenuItem[];
}) {
  const items = useTrackMenuItems(track, opts);
  return (
    <ContextMenu items={extraItems ? [...items, ...extraItems] : items} header={<TrackMenuHeader track={track} />} className={className} onHoldDrag={onHoldDrag}>
      {children}
    </ContextMenu>
  );
}
