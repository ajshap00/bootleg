import { useMemo } from 'react';
import { useIsDesktop } from '../../layout/useMediaQuery';

/**
 * Desktop track-list columns: # | Title | Album | duration | menu. Sizes follow the main column
 * (the shell's @container), not the viewport, so dragging the side panels reflows them.
 */
export interface TrackColumns {
  /** Album column; off on album pages, where every row has the same album. */
  album: boolean;
}

/** Columns on desktop, undefined (compact phone rows, no header) below it. Stable per value, for memo'd rows. */
export function useTrackColumns(album: boolean): TrackColumns | undefined {
  const desktop = useIsDesktop();
  return useMemo(() => (desktop ? { album } : undefined), [desktop, album]);
}

