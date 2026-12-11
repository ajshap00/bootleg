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
  /** iPhone app: the native shell reported an audio session interruption (call, Siri) that has not ended. */
  nativeInterrupted: boolean;
}

/**
 * Whether a pause is an interruption that may be undone by itself. User pauses (app, headset,
 * lock screen, CarPlay) go through the store, so the engine expects them and they never count.
 * Only an interruption reported by the audio session counts (a call, Siri): the web API's
 * `interrupted` state, or the iPhone app's native interruption event (WKWebView may lack the API).
 * Without either, a pause from outside is never resumed: it may be a lost output route (CarPlay
 * unplugged, headphones pulled out, often while the phone is locked), and resuming that would play
 * out loud. `hidden` is kept in the signals for callers but no longer decides anything.
 */
export function isInterruption({ expected, audioSessionState, nativeInterrupted }: PauseSignals): boolean {
  if (expected) return false;
  return audioSessionState === 'interrupted' || nativeInterrupted;
}

/** A native interruption that begins this soon after an outside pause caused that pause. */
export const LATE_BEGIN_MS = 2_000;

export interface LateBegin {
  /** Date.now() of the last outside pause not followed by any play or pause since, else null. */
  outsidePauseAt: number | null;
  now: number;
  /** The store's `playing`. */
  playing: boolean;
  /** An interruption is already pending (interruptedAt set). */
  pending: boolean;
  /** The output route was lost since the last play. */
  holdPaused: boolean;
}

/**
 * The native `began` event may arrive after the pause it caused. When an outside pause came at
 * most LATE_BEGIN_MS before it and nothing happened since, that pause was the interruption: return
 * its time to arm the auto-resume with, else null. Never after a lost route.
 */
export function lateInterruptionAt({ outsidePauseAt, now, playing, pending, holdPaused }: LateBegin): number | null {
  if (outsidePauseAt === null || playing || pending || holdPaused) return null;
  const since = now - outsidePauseAt;
  return since >= 0 && since <= LATE_BEGIN_MS ? outsidePauseAt : null;
}

/** No progress this long after play (or a `waiting`): reload the source in place once. */
export const STALL_RELOAD_MS = 10_000;

export type StallAction = 'ok' | 'reload' | 'wait' | 'fail';

/**
 * What the stall watchdog does when its timer fires. `final`: this is the last check (after a
 * reload, or after a reload was not allowed) and a stall there gives the track up. Otherwise a
 * stall reloads the source at the same spot when that spot has not been retried yet, else waits
 * out the rest of the stall time.
 */
export function stallAction(progressed: boolean, final: boolean, canRetry: boolean): StallAction {
  if (progressed) return 'ok';
  if (final) return 'fail';
  return canRetry ? 'reload' : 'wait';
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

export interface PlayState {
  /** The store's `playing` (the user's intent as the UI shows it). */
  storePlaying: boolean;
  /** The current track's element is playing (not paused, not ended). */
  elementPlaying: boolean;
  /** The engine is mid-change (nothing loaded, resolving, crossfade, gapless handoff): leave it alone. */
  busy: boolean;
  /** The output route was lost since the last play: nothing may start out loud by itself. */
  holdPaused: boolean;
}

export type Reconcile = 'none' | 'adopt-playing' | 'adopt-paused' | 'stop';

/**
 * The element is the truth about sound; the store must follow it. The OS starts and stops the
 * element by itself (WebKit resumes media after a call; a pause event can be lost while the app is
 * suspended), so on return to the app and on every start, line the two up:
 * - element playing, store paused: show playing (or, after a lost route, stop it again: `stop`);
 * - store playing, element paused: show paused, so one tap plays (never start playback here).
 */
export function reconcile({ storePlaying, elementPlaying, busy, holdPaused }: PlayState): Reconcile {
  if (busy || storePlaying === elementPlaying) return 'none';
  if (elementPlaying) return holdPaused ? 'stop' : 'adopt-playing';
  return 'adopt-paused';
}

/** Gap between checks that the EQ graph's context runs while a captured element plays. */
export const CONTEXT_CHECK_MS = 700;
/** Resume attempts before giving up on a context that will not run. */
export const CONTEXT_RETRIES = 3;

export type ContextAction = 'ok' | 'resume' | 'give-up';

/**
 * A captured element plays into its AudioContext: while that context is not running (iOS leaves it
 * `suspended` or `interrupted` after a call or another app's audio), the element plays silence.
 * Resume it a few times; if it still will not run, give up (the engine pauses, so a tap, a gesture
 * that may start the context, brings the sound back) rather than play on in silence.
 */
export function contextAction(state: string | null, playing: boolean, attempts: number): ContextAction {
  if (state === null || state === 'running' || state === 'closed' || !playing) return 'ok';
  return attempts < CONTEXT_RETRIES ? 'resume' : 'give-up';
}
