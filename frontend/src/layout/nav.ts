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
  { to: '/stats', label: 'Stats', icon: 'clock' },
  { to: '/import', label: 'Import', icon: 'plus' },
  { to: '/shares', label: 'Shares', icon: 'share' },
];

export function isNavActive(item: NavItem, pathname: string): boolean {
  return item.prefix ? pathname.startsWith(item.prefix) : pathname === item.to;
}

/** Tab the user was last in; kept while they are on a screen pushed from it (a playlist, an album). */
let lastTab = '/';

/**
 * The item to show active for `pathname`: the matching tab, or, on a non-tab route, the tab the user
 * came from. Tapping a tab still goes to its root; this only drives the highlight.
 */
export function activeNavTo(items: readonly NavItem[], pathname: string): string {
  const hit = items.find((item) => isNavActive(item, pathname));
  if (hit) lastTab = hit.to;
  return hit?.to ?? (items.some((item) => item.to === lastTab) ? lastTab : '/');
}
