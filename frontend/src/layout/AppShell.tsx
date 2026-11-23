import type { ReactNode } from 'react';
import { Outlet } from 'react-router';
import { AmbientWash } from '../player/ArtworkBackdrop';
import { ToastHost } from '../ui/ToastHost';
import { PageTransition } from './PageTransition';
import { PlayerSlot } from './PlayerSlot';
import { RightPanel } from './RightPanel';
import type { RightPanelProps } from './RightPanel';
import { Sidebar } from './Sidebar';
import { TabBar } from './TabBar';
import { useUiStore } from './uiStore';
import { useIsDesktop } from './useMediaQuery';

export interface AppShellProps {
  /** Desktop sidebar playlists list (rendered as given; no fetching here). */
  sidebarPlaylists?: ReactNode;
  onCreatePlaylist?: () => void;
  rightPanelContent?: RightPanelProps['content'];
}

/**
 * Responsive frame. Mobile: content, mini-player slot, bottom tab bar.
 * Desktop (>= 1024px): sidebar, content, persistent player bar, optional right panel.
 * Page scroll is the window's, so iOS status-bar tap and rubber-banding work.
 */
export function AppShell({ sidebarPlaylists, onCreatePlaylist, rightPanelContent }: AppShellProps) {
  const desktop = useIsDesktop();
  const playerVisible = useUiStore((s) => s.playerVisible);
  const panelOpen = useUiStore((s) => s.rightPanel !== null);

  // Height of fixed chrome under the content; pages and toasts clear it.
  const chromeBottom = desktop
    ? 'var(--player-bar-h)'
    : `calc(var(--tabbar-h) + var(--safe-bottom) + ${playerVisible ? 'var(--mini-player-h)' : '0px'})`;

  return (
    <div className="min-h-dvh" style={{ '--chrome-bottom': chromeBottom } as React.CSSProperties}>
      <AmbientWash />
      {desktop ? (
        <Sidebar playlists={sidebarPlaylists} onCreatePlaylist={onCreatePlaylist} />
      ) : (
        <div aria-hidden="true" className="glass fixed inset-x-0 top-0 z-nav h-[var(--safe-top)]" />
      )}

      <main
        className="min-h-dvh"
        style={{
          paddingBottom: 'var(--chrome-bottom)',
          paddingLeft: desktop ? 'var(--sidebar-w)' : 'var(--safe-left)',
          paddingRight: desktop ? (panelOpen ? 'var(--right-panel-w)' : 0) : 'var(--safe-right)',
        }}
      >
        <div className="mx-auto w-full max-w-[1280px]">
          <PageTransition>
            <Outlet />
          </PageTransition>
        </div>
      </main>

      {desktop && <RightPanel content={rightPanelContent} />}
      <PlayerSlot />
      {!desktop && <TabBar />}
      <ToastHost />
    </div>
  );
}
