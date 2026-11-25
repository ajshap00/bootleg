import { motion } from 'motion/react';
import { useLocation } from 'react-router';
import { springs } from '../design/motion';
import { PressableLink } from '../ui/Pressable';
import { Icon } from '../ui/Icons';
import { cn } from '../ui/cn';
import { NAV_ITEMS, activeTabTo } from './nav';

/** Mobile bottom navigation. */
export function TabBar() {
  const { pathname } = useLocation();
  const activeTo = activeTabTo(NAV_ITEMS, pathname);
  return (
    // No background of its own: the shell's bottom dock (AppShell) paints behind it and the mini player.
    // The bottom safe-area inset is applied here and nowhere else.
    <nav
      aria-label="Primary"
      data-vt="tabbar"
      className="fixed inset-x-0 bottom-0 z-nav pb-safe"
      style={{ paddingLeft: 'var(--safe-left)', paddingRight: 'var(--safe-right)' }}
    >
      <ul className="m-0 flex h-[var(--tabbar-h)] list-none p-0">
        {NAV_ITEMS.map((item) => {
          const active = item.to === activeTo;
          return (
            <li key={item.to} className="relative flex-1">
              <PressableLink
                to={item.to}
                viewTransition={false}
                aria-current={active ? 'page' : undefined}
                pressScale={0.92}
                className={cn(
                  'flex h-full min-h-11 flex-col items-center justify-center gap-0.5 transition-colors duration-150',
                  // fg-2, not fg-3: labels sit on translucent glass and must stay AA over bright artwork.
                  active ? 'text-fg' : 'text-fg-2',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="tab-indicator"
                    className="absolute top-0 h-0.5 w-8 rounded-full bg-accent shadow-[0_2px_10px_rgb(var(--accent-rgb)/0.9)]"
                    transition={springs.smooth}
                  />
                )}
                <Icon name={item.icon} size={24} strokeWidth={active ? 2.1 : 1.75} />
                <span className="text-micro font-semibold">{item.label}</span>
              </PressableLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Gear link to /settings (44pt). Place it in a page header; the tab bar stays at three tabs. */
export function SettingsButton({ className }: { className?: string }) {
  return (
    <PressableLink
      to="/settings"
      aria-label="Settings"
      pressScale={0.88}
      className={cn(
        'inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-fg-2 transition-colors duration-150 hover:text-fg',
        className,
      )}
    >
      <Icon name="settings" size={22} />
    </PressableLink>
  );
}
