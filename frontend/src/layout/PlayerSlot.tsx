import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useUiStore } from './uiStore';
import { useIsDesktop } from './useMediaQuery';

/**
 * The shell's player mount point. Mobile: floats above the tab bar (mini player).
 * Desktop: full-width bar pinned to the bottom. Renders nothing visible until
 * the player phase portals into it with <PlayerPortal/>.
 */
export function PlayerSlot() {
  const setSlot = useUiStore((s) => s.setPlayerSlot);
  const desktop = useIsDesktop();
  return (
    <div
      ref={setSlot}
      id="player-slot"
      data-slot={desktop ? 'bar' : 'mini'}
      className={
        desktop
          ? 'glass fixed inset-x-0 bottom-0 z-player h-[var(--player-bar-h)] border-t border-line'
          : 'fixed inset-x-0 z-player'
      }
      style={desktop ? undefined : { bottom: 'calc(var(--tabbar-h) + var(--safe-bottom))' }}
    />
  );
}

/** Render the player UI into the shell slot. Use once from the player phase. */
export function PlayerPortal({ children }: { children: ReactNode }) {
  const slot = useUiStore((s) => s.playerSlot);
  return slot ? createPortal(children, slot) : null;
}
