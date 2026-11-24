/**
 * Listening time and the stream rule for play history. Pure, so it is unit-testable under node;
 * engine.ts feeds it media times and posts the result (history.ts).
 *
 * A play counts as a stream after 30 s of listening, or half of a track shorter than a minute.
 * Shorter plays are still recorded (as skips) but the server never counts them.
 */

export type EndReason = 'finished' | 'skipped' | 'stopped';

export const STREAM_SECONDS = 30;
const SHORT_TRACK = 60;

/** Listened seconds after which a play counts as a stream. */
export function streamThreshold(duration: number): number {
  return duration > 0 && duration < SHORT_TRACK ? Math.min(STREAM_SECONDS, duration / 2) : STREAM_SECONDS;
}

/** A forward step longer than this between two timeupdates (fired ~4 times a second) is a seek. */
const MAX_STEP = 1.5;
/** Steps are also allowed to cover the wall time that passed (timeupdates throttled in the background), with this slack. */
const WALL_SLACK = 1.1;

/**
 * Seconds actually listened: media time that advanced while playing. Paused time adds nothing, and
 * a jump (seek, restore to a saved spot) is not counted.
 */
export class ListenClock {
  seconds = 0;
  /** Wall time (ms) of the last counted moment; null until something was heard. */
  lastHeardMs: number | null = null;
  /** Media time where listening began (the first counted moment); null until then. */
  firstHeardAt: number | null = null;
  private t: number;
  private wall: number;
  private wasPlaying = false;

  constructor(t: number, wallMs: number) {
    this.t = t;
    this.wall = wallMs;
  }

  /** The element reports media time `t` at wall time `wallMs`; `playing` = not paused. */
  tick(t: number, wallMs: number, playing: boolean): void {
    const step = t - this.t;
    const wall = (wallMs - this.wall) / 1000;
    // Only between two playing reports: a seek while paused (after any wait) is a jump.
    if (playing && this.wasPlaying && step > 0 && step <= Math.max(MAX_STEP, wall * WALL_SLACK)) {
      if (this.firstHeardAt === null) this.firstHeardAt = this.t;
      this.seconds += step;
      this.lastHeardMs = wallMs;
    }
    this.t = t;
    this.wall = wallMs;
    this.wasPlaying = playing;
  }
}

/** Heard this recently before another track replaced it: a skip. Longer ago (paused and left): stopped. */
const SKIP_WINDOW_MS = 30_000;

export function replacedReason(clock: ListenClock, nowMs: number): EndReason {
  return clock.lastHeardMs !== null && nowMs - clock.lastHeardMs <= SKIP_WINDOW_MS ? 'skipped' : 'stopped';
}

/**
 * Listening began past the stream threshold without being heard before it (a Connect hand-over, a
 * server resume): the start was heard elsewhere, so this play also counts once it reaches the end.
 * (A play of this device's own, saved with the position, is continued under its play id instead.)
 */
export function isContinuation(clock: ListenClock, start: number, duration: number): boolean {
  return clock.firstHeardAt !== null && clock.firstHeardAt - start >= streamThreshold(duration);
}

/** An unfinished listen, saved with the player position so a reopened app keeps updating the same play. */
export interface SavedPlay {
  uid: string;
  playId: string;
  seconds: number;
  posted: boolean;
}

/** The saved play if it belongs to queue item `uid` and is well formed; anything else is dropped. */
export function parseSavedPlay(raw: unknown, uid: string): SavedPlay | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<SavedPlay>;
  if (p.uid !== uid || typeof p.playId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.playId)) return null;
  if (typeof p.seconds !== 'number' || !Number.isFinite(p.seconds)) return null;
  return { uid, playId: p.playId, seconds: Math.max(0, p.seconds), posted: p.posted === true };
}
