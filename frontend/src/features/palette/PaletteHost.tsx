import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useToggleLike } from '../../api/mutations';
import { usePlayerStore } from '../../player/store';
import { useNowPlayingUi } from '../../player/nowPlayingStore';
import { useUiStore } from '../../layout/uiStore';
import { CommandPalette } from './CommandPalette';
import { ShortcutsSheet } from './ShortcutsSheet';
import { usePaletteUi } from './paletteStore';

const TEXT_INPUT =
  'input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=""], [contenteditable="true"]';

function focusSearchInput(tries = 20): void {
  const el = document.querySelector<HTMLInputElement>('input[type=search]');
  if (el) {
    el.focus();
    el.select();
  } else if (tries > 0) {
    requestAnimationFrame(() => focusSearchInput(tries - 1));
  }
}

/**
 * Mount once, inside the router. Owns the command palette, the "?" cheat sheet and the
 * global shortcuts that are not already handled by player/keyboard.ts (Space, arrows).
 */
export function PaletteHost() {
  const navigate = useNavigate();
  const { toggle: toggleLike } = useToggleLike();
  const paletteOpen = usePaletteUi((s) => s.paletteOpen);
  const shortcutsOpen = usePaletteUi((s) => s.shortcutsOpen);
  const likeRef = useRef(toggleLike);
  const navRef = useRef(navigate);
  useEffect(() => {
    likeRef.current = toggleLike;
    navRef.current = navigate;
  });
  const mutedFrom = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      const ui = usePaletteUi.getState();
      const target = e.target instanceof Element ? e.target : null;

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (ui.paletteOpen) ui.closePalette();
        else ui.openPalette();
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      if (ui.paletteOpen || ui.shortcutsOpen) return;
      if (target?.closest(TEXT_INPUT)) return;
      if (document.querySelector('[role=dialog][aria-modal=true]:not([aria-label="Now Playing"])')) return;

      const s = usePlayerStore.getState();
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const withTrack = (fn: () => void) => {
        if (s.current) {
          e.preventDefault();
          fn();
        }
      };
      switch (key) {
        case '?':
          e.preventDefault();
          ui.openShortcuts();
          return;
        case '/':
          e.preventDefault();
          if (window.location.pathname !== '/search') void navRef.current('/search');
          focusSearchInput();
          return;
        case 'l':
          if (e.shiftKey) {
            e.preventDefault();
            if (window.matchMedia('(min-width: 1024px)').matches) useUiStore.getState().toggleRightPanel('lyrics');
            else useNowPlayingUi.getState().setOpen(true);
          } else withTrack(() => likeRef.current(s.current!.track));
          return;
        case 's':
          withTrack(() => s.setShuffle(!s.shuffle));
          return;
        case 'r':
          withTrack(() => s.cycleRepeat());
          return;
        case 'm':
          e.preventDefault();
          if (s.volume > 0) {
            mutedFrom.current = s.volume;
            s.setVolume(0);
          } else s.setVolume(mutedFrom.current ?? 1);
          return;
        case 'n':
          withTrack(() => s.next(false));
          return;
        case 'p':
          withTrack(() => s.prev());
          return;
        case 'q':
          e.preventDefault();
          useUiStore.getState().toggleRightPanel('queue');
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <CommandPalette open={paletteOpen} onClose={usePaletteUi.getState().closePalette} />
      <ShortcutsSheet open={shortcutsOpen} onClose={usePaletteUi.getState().closeShortcuts} />
    </>
  );
}
