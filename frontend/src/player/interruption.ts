/**
 * Rules for pauses the user did not ask for (a call, Siri, another app's audio) and for resuming
 * after them. Pure, so they are unit-testable under node; engine.ts owns the element and the events.
 */

/** Coming back within this long after an interruption resumes playback by itself. */
export const AUTO_RESUME_WINDOW_MS = 10 * 60_000;
/** After play, a paused element that has not moved for this long gets its source reloaded. */
export const RESUME_STALL_MS = 3_000;

/** HTMLMediaElement constants (not available under node). */
const HAVE_FUTURE_DATA = 3;
const NETWORK_NO_SOURCE = 3;

export interface PauseSignals {
  /** The engine paused the element itself (user pause, track change, silence swap). */
  expected: boolean;
  /** `navigator.audioSession.state` when the browser has the API (Safari 17+), else undefined. */
  audioSessionState: string | undefined;
  /** The page was hidden when the pause arrived. */
  hidden: boolean;
}

/**
 * Whether a pause is an interruption that may be undone by itself. User pauses (app, headset,
 * lock screen, CarPlay) go through the store, so the engine expects them and they never count.
 * Where the audio session API exists it says exactly when the OS interrupted us. Without it, only
 * a pause while the page was hidden counts: a visible pause from outside is more likely the user
 * (headphones unplugged), and resuming that would play out loud.
 */
export function isInterruption({ expected, audioSessionState, hidden }: PauseSignals): boolean {
  if (expected) return false;
  if (audioSessionState !== undefined) return audioSessionState === 'interrupted';
  return hidden;
}

/** Whether to try playing again now, `now - interruptedAt` ms after an interruption (null: none pending). */
export function shouldAutoResume(interruptedAt: number | null, now: number): boolean {
  return interruptedAt !== null && now - interruptedAt >= 0 && now - interruptedAt <= AUTO_RESUME_WINDOW_MS;
}

export interface ElementHealth {
  hasError: boolean;
  readyState: number;
  networkState: number;
}

/** A source that can never play again as it is (errored, or the browser dropped it): reload it in place. */
export function isDeadSource({ hasError, networkState }: ElementHealth): boolean {
  return hasError || networkState === NETWORK_NO_SOURCE;
}

/**
 * Playing was asked for `sinceMs` ago and the position has not moved: after a long suspension the
 * stream connection is often gone without an error event, so reload rather than wait out the stall timer.
 */
export function isStalledAfterResume(health: ElementHealth, advanced: boolean, sinceMs: number): boolean {
  if (isDeadSource(health)) return true;
  return !advanced && health.readyState < HAVE_FUTURE_DATA && sinceMs >= RESUME_STALL_MS;
}
