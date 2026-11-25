import { useEffect, useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { initPlayer } from '../player';
import { MiniPlayer } from '../player/MiniPlayer';
import { NowPlaying } from '../player/NowPlaying';
import { PlayerBar } from '../player/PlayerBar';
import { usePlayerKeyboard } from '../player/keyboard';
import { useDisplayTrack } from '../player/connect';
import { useUiStore } from './uiStore';
import { useIsDesktop } from './useMediaQuery';

/**
 * The shell's player mount point. Mobile: mini player floating above the tab bar.
 * Desktop: full-width bar pinned to the bottom. Also boots the audio engine and
 * mounts the Now Playing overlay (portaled to <body>).
 */
export function PlayerSlot() {
  const setSlot = useUiStore((s) => s.setPlayerSlot);
  const setPlayerVisible = useUiStore((s) => s.setPlayerVisible);
  const setHasTrack = useUiStore((s) => s.setHasTrack);
  const desktop = useIsDesktop();
  const hasTrack = !!useDisplayTrack();

  useEffect(() => initPlayer(), []);
  usePlayerKeyboard();

  // Layout effects: a restored track must reach the shell before first paint, or the right panel
  // and mini-player space pop in a frame late.
  useLayoutEffect(() => {
    setHasTrack(hasTrack);
    return () => setHasTrack(false);
  }, [hasTrack, setHasTrack]);

  useLayoutEffect(() => {
    setPlayerVisible(hasTrack && !desktop);
    return () => setPlayerVisible(false);
  }, [hasTrack, desktop, setPlayerVisible]);

  return (
    <>
      <div
        ref={setSlot}
        id="player-slot"
        data-vt="player"
        data-slot={desktop ? 'bar' : 'mini'}
        className={
          desktop
            ? 'glass fixed inset-x-0 bottom-0 z-player h-[var(--player-bar-h)] border-t border-[var(--glass-edge)]'
            : 'fixed inset-x-0 z-player'
        }
        // Mobile: exactly --mini-player-h tall, so the page padding (--chrome-bottom) clears it; the shell's dock paints the glass.
        style={desktop ? undefined : { bottom: 'calc(var(--tabbar-h) + var(--safe-bottom))', height: hasTrack ? 'var(--mini-player-h)' : 0 }}
      >
        {desktop ? <PlayerBar /> : <AnimatePresence>{hasTrack && <MiniPlayer key="mini" />}</AnimatePresence>}
      </div>
      <NowPlaying />
    </>
  );
}

/** Render extra UI into the shell slot. */
export function PlayerPortal({ children }: { children: ReactNode }) {
  const slot = useUiStore((s) => s.playerSlot);
  return slot ? createPortal(children, slot) : null;
}
