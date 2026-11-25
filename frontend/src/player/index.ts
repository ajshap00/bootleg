import { getEngine } from './engine';
import { eqDebug } from './eq';
import { startColorWatcher } from './color';
import { startMediaSession } from './mediaSession';
import { startConnect, useConnect } from './connect';
import { startDesktopBridge } from './desktopBridge';
import { useProgress } from './progress';
import { usePlayerStore } from './store';
import type { Track } from '../api/types';

let initialised = false;

/** Start the audio engine, Media Session and color watcher. Safe to call repeatedly. */
export function initPlayer(): void {
  if (initialised) {
    startConnect(); // reopens after a sign-out
    return;
  }
  initialised = true;
  getEngine().start();
  startMediaSession();
  startColorWatcher();
  startConnect();
  startDesktopBridge();

  if (import.meta.env.DEV) {
    (window as unknown as { __bootleg: unknown }).__bootleg = {
      play: (tracks: Track[], index = 0) => usePlayerStore.getState().play(tracks, index, { kind: 'other', label: 'Test' }),
      store: usePlayerStore,
      progress: useProgress,
      engine: getEngine(),
      eq: eqDebug,
      connect: useConnect,
    };
  }
}

export { stopConnect } from './connect';
export { usePlayerStore } from './store';
export type { PlaybackContext, QueueItem, RepeatMode, PlayerStatus } from './store';
export { useProgress } from './progress';
export { crossfadeAvailable, getEngine } from './engine';
