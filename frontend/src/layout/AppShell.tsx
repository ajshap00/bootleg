import { useEffect, useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { IconButton } from '../ui/IconButton';
import { NAV_ITEMS, SECONDARY_NAV_ITEMS } from './nav';
import { AmbientWash } from '../player/ArtworkBackdrop';
import { useIsOffline } from '../api/connectivity';
import { FpsHud } from '../ui/FpsHud';
import { Icon } from '../ui/Icons';
import { ToastHost } from '../ui/ToastHost';
import { cn } from '../ui/cn';
import { PageTransition } from './PageTransition';
import { useNavTransitionAttr } from './navTransition';
import { PAGE_SCROLL_ID } from './pageScroll';
import { watchSizes } from './panelSizes';
import { PlayerSlot } from './PlayerSlot';
import { RightPanel } from './RightPanel';
import type { RightPanelProps } from './RightPanel';
import { Sidebar } from './Sidebar';
import type { SidebarProps } from './Sidebar';
import { TabBar } from './TabBar';
import { panelVisible, useUiStore } from './uiStore';
import { useIsDesktop } from './useMediaQuery';

export interface AppShellProps {
  /** Desktop sidebar playlists list (rendered as given; no fetching here). */
  sidebarPlaylists?: ReactNode;
  /** Desktop sidebar unread counts by nav item path (e.g. `{'/shares': 2}`); passed in, not fetched here. */
  sidebarBadges?: SidebarProps['badges'];
  onCreatePlaylist?: () => void;
  rightPanelContent?: RightPanelProps['content'];
}

/**
 * iOS can still pan the (unscrollable) document to reveal a focused input, and does not always
 * pan it back when the keyboard closes or the app resumes, leaving the fixed bars floating.
 * Snap the document back once nothing is focused / the keyboard is gone.
 */
function useDocumentPinned() {
  useEffect(() => {
    const snap = () => {
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    };
    const onFocusOut = () => requestAnimationFrame(() => {
      const el = document.activeElement;
      if (!el || el === document.body || !el.matches('input, textarea, [contenteditable]')) snap();
    });
    const vv = window.visualViewport;
    const onViewport = () => {
      if (vv && vv.height >= window.innerHeight - 1) snap();
    };
    const onVisible = () => document.visibilityState === 'visible' && snap();
    window.addEventListener('focusout', onFocusOut);
    vv?.addEventListener('resize', onViewport);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focusout', onFocusOut);
      vv?.removeEventListener('resize', onViewport);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}

/** Top-level pages: no back arrow there. */
const ROOTS = new Set([...NAV_ITEMS, ...SECONDARY_NAV_ITEMS].map((i) => i.to));

/**
 * Desktop back arrow, pinned to the top-left of the page column on every pushed page (phone
 * headers carry their own). With no in-app history (a deep link) it goes home.
 */
function DesktopBack() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  if (ROOTS.has(pathname)) return null;
  const back = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    void (idx > 0 ? navigate(-1) : navigate('/'));
  };
  return (
    <div className="sticky top-0 z-sticky h-0">
      <IconButton icon="chevron-left" label="Back" variant="filled" className="absolute top-3 left-3 bg-black/35" onClick={back} />
    </div>
  );
}

/**
 * Responsive frame. Mobile: content, mini-player slot, bottom tab bar.
 * Desktop (>= 1024px): sidebar, content, persistent player bar, optional right panel.
 * The shell is a fixed full-viewport box; <main id="page-scroll"> is the only scroller
 * (see pageScroll.ts), so the fixed chrome is never moved by document scrolling.
 */
export function AppShell({ sidebarPlaylists, sidebarBadges, onCreatePlaylist, rightPanelContent }: AppShellProps) {
  const desktop = useIsDesktop();
  const offline = useIsOffline();
  const playerVisible = useUiStore((s) => s.playerVisible);
  const panelOpen = useUiStore(panelVisible);
  useDocumentPinned();
  useNavTransitionAttr();
  useEffect(() => (desktop ? watchSizes() : undefined), [desktop]);

  // Height of fixed chrome under the content; pages and toasts clear it.
  const chromeBottom = desktop
    ? 'var(--player-bar-h)'
    : `calc(var(--tabbar-h) + var(--safe-bottom) + ${playerVisible ? 'var(--mini-player-h)' : '0px'})`;
  // On <html>, not the shell: body-portaled UI (toasts) reads it too.
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--chrome-bottom', chromeBottom);
    return () => {
      root.removeProperty('--chrome-bottom');
    };
  }, [chromeBottom]);

  return (
    // data-vt: still chrome during a page slide (navTransition.ts, tokens.css); the page scroller slides.
    <div className="app-shell">
      {/* Desktop: a second wash under the sidebar and panel, which a page slide does not cover (in step with the one in <main>). */}
      {desktop && <AmbientWash />}
      <FpsHud />
      {desktop ? (
        <Sidebar playlists={sidebarPlaylists} badges={sidebarBadges} onCreatePlaylist={onCreatePlaylist} />
      ) : (
        <div aria-hidden="true" data-vt="safe-top" className="glass fixed inset-x-0 top-0 z-nav h-[var(--safe-top)]" />
      )}

      <main
        id={PAGE_SCROLL_ID}
        className="relative h-full overflow-x-hidden overflow-y-auto overscroll-contain"
        style={{
          // Margins, not padding: the scrollbar then sits beside the sidebar/panel, not under them.
          marginLeft: desktop ? 'var(--sidebar-w)' : 0,
          marginRight: desktop && panelOpen ? 'var(--right-panel-w)' : 0,
        }}
      >
        {/* Fixed, so it stays put at rest; inside the scroller so a page slide carries it and each page is opaque. */}
        <AmbientWash />
        {/* 1px taller than the scroller, so short pages still scroll here and never chain to the document. */}
        {/* Desktop: a size container, so pages scale with the main column as the side panels are dragged. */}
        <div
          className={cn('mx-auto min-h-[calc(100%+1px)] w-full max-w-[1280px]', desktop && '@container/main')}
          style={{
            paddingBottom: 'var(--chrome-bottom)',
            paddingLeft: desktop ? 0 : 'var(--safe-left)',
            paddingRight: desktop ? 0 : 'var(--safe-right)',
          }}
        >
          {desktop && <DesktopBack />}
          <PageTransition>
            <Outlet />
          </PageTransition>
        </div>
      </main>

      {desktop && <RightPanel content={rightPanelContent} />}
      {/* Mobile: one glass surface behind the mini player and tab bar, from the player's top edge to the screen bottom. */}
      {!desktop && (
        <div
          aria-hidden="true"
          data-vt="dock"
          className="glass fixed inset-x-0 bottom-0 z-nav border-t border-[var(--glass-edge)]"
          style={{ height: 'var(--chrome-bottom)' }}
        />
      )}
      {/* Pages already open keep showing what they loaded: this says it may be stale. Under overlays and toasts. */}
      {offline && (
        <p
          data-vt="offline"
          className="glass-float pointer-events-none fixed left-1/2 z-nav flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1 text-caption font-semibold text-fg-2"
          style={{ bottom: 'calc(var(--chrome-bottom, var(--safe-bottom)) + 12px)', marginLeft: desktop ? `calc((var(--sidebar-w) - ${panelOpen ? 'var(--right-panel-w)' : '0px'}) / 2)` : 0 }}
        >
          <Icon name="offline" size={14} />
          Offline
        </p>
      )}
      <PlayerSlot />
      {!desktop && <TabBar />}
      <ToastHost />
    </div>
  );
}
