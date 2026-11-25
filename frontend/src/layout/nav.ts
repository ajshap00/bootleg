import type { IconName } from '../ui/Icons';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Path prefix that also counts as active. */
  prefix?: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { to: '/', label: 'Home', icon: 'home' },
  { to: '/search', label: 'Search', icon: 'search', prefix: '/search' },
  { to: '/library', label: 'Library', icon: 'library', prefix: '/library' },
];

/** Desktop sidebar only (mobile tab bar stays at three tabs); reached on mobile via in-page links. */
export const SECONDARY_NAV_ITEMS: readonly NavItem[] = [
  { to: '/stats', label: 'Stats', icon: 'clock', prefix: '/stats' },
  { to: '/import', label: 'Import', icon: 'plus', prefix: '/import' },
  { to: '/shares', label: 'Shares', icon: 'share', prefix: '/shares' },
];

/** Exact path, or a path under the item's prefix on a segment boundary ("/stats/artist/x", not "/statsx"). */
export function isNavActive(item: NavItem, pathname: string): boolean {
  if (!item.prefix) return pathname === item.to;
  return pathname === item.prefix || pathname.startsWith(`${item.prefix}/`);
}

/** The matching item with the longest path, or null. */
function bestMatch(items: readonly NavItem[], pathname: string): NavItem | null {
  let best: NavItem | null = null;
  for (const item of items) {
    if (!isNavActive(item, pathname)) continue;
    if (!best || (item.prefix ?? item.to).length > (best.prefix ?? best.to).length) best = item;
  }
  return best;
}

/** Tab the user was last in; kept while they are on a screen pushed from it (a playlist, an album). Null before any tab. */
let lastTab: string | null = null;
/** Same for the desktop sidebar, where Stats, Import and Shares count as tabs too (kept apart so the tab bar never gets one). */
let lastSidebarItem: string | null = null;

/**
 * Desktop sidebar: the most specific matching item, or, on a pushed screen, the tab the user came
 * from (same rule as the tab bar). `otherRowActive` is true when a sidebar row outside `items` (a
 * playlist, Settings) lights for this route; then that row is the only highlight. A deep link with no tab history lights nothing.
 */
export function activeSidebarTo(
  items: readonly NavItem[],
  pathname: string,
  otherRowActive = false,
): string | null {
  const hit = bestMatch(items, pathname);
  if (hit && NAV_ITEMS.includes(hit)) lastTab = hit.to;
  if (hit) lastSidebarItem = hit.to;
  if (hit) return hit.to;
  if (otherRowActive) return null;
  return lastSidebarItem !== null && items.some((item) => item.to === lastSidebarItem) ? lastSidebarItem : null;
}

/**
 * Mobile tab bar: the matching tab, or, on a pushed screen, the tab the user came from. A deep link
 * with no tab visited yet lights nothing. Tapping a tab still goes to its root; this only drives the highlight.
 */
export function activeTabTo(items: readonly NavItem[], pathname: string): string | null {
  const hit = bestMatch(items, pathname);
  if (hit) lastTab = hit.to;
  if (hit) return hit.to;
  return lastTab !== null && items.some((item) => item.to === lastTab) ? lastTab : null;
}

/** How a page change animates: the new page slides in over the old ('push'), the reverse ('back'), or no slide. */
export type NavSlide = 'push' | 'back' | 'none';

/**
 * Screens that switching to never slides: the tab roots (mobile) or sidebar sections (desktop,
 * where Stats, Import, Shares and Settings are sections too; on mobile they are pushed screens).
 */
function isSectionRoot(pathname: string, desktop: boolean): boolean {
  if (pathname === '/login') return true;
  if (NAV_ITEMS.some((i) => i.to === pathname)) return true;
  return desktop && (pathname === '/settings' || SECONDARY_NAV_ITEMS.some((i) => i.to === pathname));
}

/**
 * Slide for a link or navigate() from `from` to `to` (pathnames). Same path (query-string tabs)
 * and section roots do not slide; a link up the hierarchy ("/stats/artist/x" to "/stats", when
 * that is not a section root) slides back; everything else is a pushed detail screen.
 */
export function pushSlide(from: string, to: string, desktop: boolean): NavSlide {
  if (from === to || isSectionRoot(to, desktop)) return 'none';
  return from.startsWith(`${to}/`) ? 'back' : 'push';
}

/**
 * Slide for a history step (back/forward button, navigate(-1)): it mirrors how the page being
 * left (back) or re-entered (forward) was first opened, so only entries that slid in slide out.
 */
export function popSlide(back: boolean, slidIn: boolean): NavSlide {
  if (!slidIn) return 'none';
  return back ? 'back' : 'push';
}
