import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useLocation } from 'react-router';
import { springs } from '../design/motion';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icons';
import { PressableLink } from '../ui/Pressable';
import { cn } from '../ui/cn';
import { LogoMark, Wordmark } from '../ui/Logo';
import { preloadRoute } from './lazyRoutes';
import { NAV_ITEMS, SECONDARY_NAV_ITEMS, activeSidebarTo } from './nav';
import { toggleSidebar } from './panelSizes';
import { ResizeHandle } from './ResizeHandle';
import { useUiStore } from './uiStore';

/** Routes that a sidebar playlist row lights (its NavLink target). */
const PLAYLIST_ROW = /^\/playlist\/\d+\/?$/;

export interface SidebarProps {
  /** Rendered in the scrollable playlists area. The shell does not fetch data. */
  playlists?: ReactNode;
  /** Unread counts by nav item path; a count above 0 draws a pill (a dot in the icon rail). */
  badges?: Readonly<Record<string, number>>;
  onCreatePlaylist?: () => void;
}

/** Logo plus the collapse toggle: beside the wordmark when open, under the mark in the icon rail. */
function Brand({ collapsed }: { collapsed: boolean }) {
  return (
    <div className={cn('flex pt-6 pb-5', collapsed ? 'flex-col items-center gap-2' : 'items-center gap-3 pl-3')}>
      <LogoMark size={32} />
      {collapsed ? <span className="sr-only">BOOTLEG</span> : <Wordmark height={15} className="min-w-0 text-fg" />}
      <IconButton
        icon="chevron-left"
        label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-expanded={!collapsed}
        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        iconSize={20}
        onClick={toggleSidebar}
        className={cn(collapsed ? '' : 'ml-auto -mr-1', collapsed && '[&_svg]:rotate-180')}
      />
    </div>
  );
}

/**
 * Desktop left rail: navigation plus a playlists area filled by the caller. Its right edge drags
 * to resize; below the snap width it collapses to icons only (no labels, no playlists).
 */
export function Sidebar({ playlists, badges, onCreatePlaylist }: SidebarProps) {
  const { pathname } = useLocation();
  // Most specific match, else the tab the user came from; a playlist route or Settings lights only its own row.
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const settingsActive = pathname === '/settings';
  // The icon rail draws no playlist rows, so there a playlist route falls back like any pushed screen.
  const playlistRowActive = !collapsed && PLAYLIST_ROW.test(pathname);
  const activeTo = activeSidebarTo([...NAV_ITEMS, ...SECONDARY_NAV_ITEMS], pathname, settingsActive || playlistRowActive);
  return (
    <aside
      data-vt="sidebar"
      data-collapsed={collapsed || undefined}
      className={cn(
        'fixed top-0 bottom-[var(--player-bar-h)] left-0 z-nav glass-panel flex w-[var(--sidebar-w)] flex-col border-r border-line',
        collapsed ? 'px-2' : 'px-3',
      )}
    >
      <ResizeHandle target="sidebar" label="Resize sidebar" edge="right" />
      <Brand collapsed={collapsed} />
      <nav aria-label="Primary">
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {[...NAV_ITEMS, ...SECONDARY_NAV_ITEMS].map((item) => {
            const active = item.to === activeTo;
            const badge = badges?.[item.to] ?? 0;
            const label = badge > 0 ? `${item.label}, ${badge} new` : item.label;
            return (
              <li key={item.to} className="relative">
                {active && (
                  <motion.span
                    layoutId="sidebar-active"
                    className="fill-glass absolute inset-0 rounded-sm"
                    transition={springs.smooth}
                  />
                )}
                <PressableLink
                  to={item.to}
                  onPointerEnter={() => preloadRoute(item.to)}
                  aria-current={active ? 'page' : undefined}
                  aria-label={collapsed || badge > 0 ? label : undefined}
                  title={collapsed ? label : undefined}
                  pressScale={0.97}
                  className={cn(
                    'relative flex min-h-11 items-center gap-3 rounded-sm text-body font-semibold transition-colors duration-150',
                    collapsed ? 'justify-center' : 'px-3',
                    active ? 'text-fg' : 'text-fg-2 hover:text-fg',
                  )}
                >
                  <span className="relative inline-flex">
                    <Icon name={item.icon} size={22} strokeWidth={active ? 2.1 : 1.75} />
                    {collapsed && badge > 0 && (
                      <span aria-hidden="true" className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-accent" />
                    )}
                  </span>
                  {!collapsed && item.label}
                  {!collapsed && badge > 0 && (
                    <span aria-hidden="true" className="ml-auto rounded-full bg-accent px-2 py-0.5 text-micro font-bold text-on-accent tabular">
                      {badge}
                    </span>
                  )}
                </PressableLink>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* A playlists component brings its own heading; render the default one only without it. */}
      {!playlists && !collapsed && (
        <div className="mt-6 mb-1 flex items-center justify-between pl-3">
          <h2 className="text-caption font-semibold text-fg-3">Playlists</h2>
          {onCreatePlaylist && (
            <IconButton icon="plus" label="New playlist" iconSize={18} onClick={onCreatePlaylist} />
          )}
        </div>
      )}
      <div className="no-scrollbar mt-6 -mx-1 min-h-0 flex-1 overflow-y-auto px-1">{!collapsed && playlists}</div>

      <div className="border-t border-line py-2">
        <PressableLink
          to="/settings"
          aria-label={collapsed ? 'Settings' : undefined}
          title={collapsed ? 'Settings' : undefined}
          pressScale={0.97}
          className={cn(
            'flex min-h-11 items-center gap-3 rounded-sm text-body font-semibold transition-colors hover:text-fg',
            collapsed ? 'justify-center' : 'px-3',
            settingsActive ? 'text-fg' : 'text-fg-2',
          )}
        >
          <Icon name="settings" size={22} />
          {!collapsed && 'Settings'}
        </PressableLink>
      </div>
    </aside>
  );
}
