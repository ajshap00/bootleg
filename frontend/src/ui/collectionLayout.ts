/**
 * Desktop collection pages (playlist, album, mixtape, liked). Sizes are clamped to the main
 * column (cqw of the shell's @container), so dragging the sidebar or right panel rescales the
 * header and list instead of jumping at viewport breakpoints.
 */

/**
 * Header row: cover beside title, actions. Pulled up over the shell's top offset (-mt-6, see
 * AppShell) so its tinted gradient runs to the top edge under the back bar, then padded to start
 * below the bar (--page-top) plus a gap that follows the column.
 */
export const COLLECTION_HEADER =
  'flex items-end gap-[clamp(16px,3.5cqw,32px)] px-[clamp(16px,3.5cqw,32px)] -mt-6 pt-[calc(var(--page-top,0px)+clamp(8px,2cqw,24px))] pb-[clamp(20px,3.5cqw,32px)]';

/** Cover art: about 128 px in a narrow main column, up to 232 px in a wide one. */
export const COLLECTION_COVER = 'w-[clamp(128px,24cqw,232px)] shrink-0 rounded-lg shadow-[0_24px_60px_rgb(0_0_0/0.5)]';

/** Page title: replaces text-display (34 px) with a size that follows the column. */
export const COLLECTION_TITLE = 'text-[clamp(26px,4.4cqw,52px)] leading-[1.08] tracking-[-0.03em]';

/** Side padding for track lists, lined up with the header's text edge (phone keeps px-1). */
export const LIST_PAD = 'px-1 lg:px-[clamp(4px,3.5cqw_-_12px,20px)]';

/** Side padding for the filter / sort row above a list. */
export const TOOLBAR_PAD = 'px-3 lg:px-[clamp(12px,3.5cqw_-_4px,28px)]';
