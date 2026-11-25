import { useCallback, useSyncExternalStore } from 'react';
import type { LyricLine } from '../../api/types';
import { getEngine } from '../../player/engine';
import { graphLatency } from '../../player/eq';
import { getDisplayProgress, isPassive, subscribeDisplayProgress, useDisplayPlaying, usePassive } from '../../player/connect';
import { isGestureActive } from '../../player/gesture';
import { activeIndex, clampLatency, lyricTime, readDelay, writeDelay } from './timing';

/** Audio latency to hold lines back by: the local EQ graph's buffering, none while another device plays. */
export function currentLatency(): number {
  return isPassive() ? 0 : clampLatency(graphLatency(getEngine().element));
}

/**
 * Lyric time right now. Local playback reads the element itself (segment-relative, live between
 * the ~250 ms progress ticks); Connect passive follows the remote device's extrapolated position.
 */
export function currentLyricTime(delay: number): number {
  const position = isPassive() ? getDisplayProgress().position : getEngine().livePosition();
  return lyricTime(position, currentLatency(), delay);
}

/**
 * One frame loop for every mounted line hook (caption, preview card, full view). Each hook used to
 * run its own loop, and React rendered each one's line change as a separate pass in the same
 * frame; notifying them all from one callback batches those into a single render.
 */
const frameListeners = new Set<() => void>();
let frameRaf = 0;

function frameTick() {
  // The sheet's drag frames come first; the line catches up when it lets go.
  if (!isGestureActive()) frameListeners.forEach((fn) => fn());
  frameRaf = requestAnimationFrame(frameTick);
}

function subscribeFrames(fn: () => void): () => void {
  frameListeners.add(fn);
  if (!frameRaf) frameRaf = requestAnimationFrame(frameTick);
  return () => {
    frameListeners.delete(fn);
    if (frameListeners.size === 0) {
      cancelAnimationFrame(frameRaf);
      frameRaf = 0;
    }
  };
}

/**
 * Active line, read from the element on every render and re-checked each frame while playing. The
 * progress store only moves every ~250 ms, so a line keyed off it switched up to a quarter second
 * late. Reading the position at render time (not a copy kept in state) also means a seek while
 * paused, followed by play, never renders the line from before the seek for a frame.
 * Re-renders only when the index changes.
 */
export function useActiveLine(lines: LyricLine[], delay: number): number {
  // Re-subscribe when Connect passive flips, so the snapshot switches position source.
  const passive = usePassive();
  const playing = useDisplayPlaying();
  const subscribe = useCallback(
    (notify: () => void) => {
      const unsubscribe = subscribeDisplayProgress(notify);
      if (!playing) return unsubscribe;
      const unsubscribeFrames = subscribeFrames(notify);
      return () => {
        unsubscribe();
        unsubscribeFrames();
      };
    },
    [playing, passive],
  );
  return useSyncExternalStore(subscribe, () => activeIndex(lines, currentLyricTime(delay)));
}

/**
 * Per-track timing nudges, shared by every mounted lyrics view (overlay and side panel) and
 * persisted in localStorage. The in-memory copy keeps a nudge for the session when storage is blocked.
 */
const delays = new Map<string, number>();
const delayListeners = new Set<() => void>();

function getDelay(trackKey: string): number {
  let delay = delays.get(trackKey);
  if (delay === undefined) {
    try {
      delay = readDelay(localStorage, trackKey);
    } catch {
      delay = 0;
    }
    delays.set(trackKey, delay);
  }
  return delay;
}

function saveDelay(trackKey: string, delay: number): void {
  delays.set(trackKey, delay);
  try {
    writeDelay(localStorage, trackKey, delay);
  } catch {
    /* storage unavailable */
  }
  delayListeners.forEach((fn) => fn());
}

function subscribeDelays(fn: () => void): () => void {
  delayListeners.add(fn);
  return () => delayListeners.delete(fn);
}

export function useLyricsDelay(trackKey: string): [number, (next: number) => void] {
  const delay = useSyncExternalStore(subscribeDelays, () => getDelay(trackKey));
  const setDelay = useCallback((next: number) => saveDelay(trackKey, next), [trackKey]);
  return [delay, setDelay];
}
