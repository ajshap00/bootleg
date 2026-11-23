import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useLocation } from 'react-router';
import { springs } from '../design/motion';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icons';
import { PressableLink } from '../ui/Pressable';
import { cn } from '../ui/cn';
import { preloadRoute } from './lazyRoutes';
import { NAV_ITEMS, SECONDARY_NAV_ITEMS, isNavActive } from './nav';
import { ResizeHandle } from './ResizeHandle';
import { useUiStore } from './uiStore';

export interface SidebarProps {
  /** Rendered in the scrollable playlists area. The shell does not fetch data. */
  playlists?: ReactNode;
  onCreatePlaylist?: () => void;
}

function Wordmark({ collapsed }: { collapsed: boolean }) {
  return (
    <div className={cn('flex items-center gap-2.5 pt-6 pb-5', collapsed ? 'justify-center' : 'px-3')}>
      <div className="fill-accent flex size-8 shrink-0 items-center justify-center rounded-[10px]">
        <Icon name="play" size={16} />
      </div>
      {collapsed ? <span className="sr-only">Bootleg</span> : <span className="text-heading font-extrabold text-fg">Bootleg</span>}
    </div>
  );
}

/**
 * Desktop left rail: navigation plus a playlists area filled by the caller. Its right edge drags
 * to resize; below the snap width it collapses to icons only (no labels, no playlists).
 */
export function Sidebar({ playlists, onCreatePlaylist }: SidebarProps) {
  const { pathname } = useLocation();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  return (
    <aside
      data-collapsed={collapsed || undefined}
      className={cn(
        'fixed top-0 bottom-[var(--player-bar-h)] left-0 z-nav glass-panel flex w-[var(--sidebar-w)] flex-col border-r border-line',
        collapsed ? 'px-2' : 'px-3',
      )}
    >
      <ResizeHandle target="sidebar" label="Resize sidebar" edge="right" />
      <Wordmark collapsed={collapsed} />
      <nav aria-label="Primary">
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {[...NAV_ITEMS, ...SECONDARY_NAV_ITEMS].map((item) => {
            const active = isNavActive(item, pathname);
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
                  aria-label={collapsed ? item.label : undefined}
                  title={collapsed ? item.label : undefined}
                  pressScale={0.97}
                  className={cn(
                    'relative flex min-h-11 items-center gap-3 rounded-sm text-body font-semibold transition-colors duration-150',
                    collapsed ? 'justify-center' : 'px-3',
                    active ? 'text-fg' : 'text-fg-2 hover:text-fg',
                  )}
                >
                  <Icon name={item.icon} size={22} strokeWidth={active ? 2.1 : 1.75} />
                  {!collapsed && item.label}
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
            pathname === '/settings' ? 'text-fg' : 'text-fg-2',
          )}
        >
          <Icon name="settings" size={22} />
          {!collapsed && 'Settings'}
        </PressableLink>
      </div>
    </aside>
  );
}
