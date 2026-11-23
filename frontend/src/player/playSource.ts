import type { Track } from '../api/types';
import { transport, useDisplayContext, useDisplayPlaying, useDisplayTrack, isPassive, useConnect } from './connect';
import { usePlayerStore } from './store';
import type { PlaybackContext } from './store';

function sameSource(a: PlaybackContext | null | undefined, b: PlaybackContext): boolean {
  if (!a) return false;
  if (a.route || b.route) return a.route === b.route;
  return a.kind === b.kind && a.label === b.label;
}

/** True when the collection `context` is the source of the session the player UI shows. */
export function useIsPlayingFrom(context: PlaybackContext): boolean {
  const shown = useDisplayContext();
  const hasTrack = !!useDisplayTrack();
  return hasTrack && sameSource(shown, context);
}

/** Header button state: this collection is the source and audio is running. */
export function useIsPlayingNow(context: PlaybackContext): boolean {
  const from = useIsPlayingFrom(context);
  const playing = useDisplayPlaying();
  return from && playing;
}

/** Header play: toggle the existing queue when `context` is the current source, else start a new one. */
export function playOrToggle(tracks: Track[], startIndex: number, context: PlaybackContext): void {
  const passive = isPassive();
  const shown = passive ? ((useConnect.getState().remote?.context ?? null) as PlaybackContext | null) : usePlayerStore.getState().context;
  const hasTrack = passive ? !!useConnect.getState().remote?.track : !!usePlayerStore.getState().current;
  if (hasTrack && sameSource(shown, context)) transport.toggle();
  else {
    const s = usePlayerStore.getState();
    const start = s.shuffle && startIndex === 0 && tracks.length > 0 ? Math.floor(Math.random() * tracks.length) : startIndex;
    s.play(tracks, start, context);
  }
}
