/**
 * Volume leveling math (pure, no imports: unit-tested with `node --test`).
 *
 * The server reports a track's loudness in dB relative to YouTube's target (about -14 LUFS);
 * positive means louder. Leveling plays every track at that target.
 */

/** Most a loud track is turned down. */
export const LEVEL_MIN_DB = -12;
/** Most a quiet track is turned up (Web Audio path only; a limiter catches the peaks). */
export const LEVEL_MAX_DB = 6;

/** Gain in dB that brings a track to the target. Unknown loudness (null) means no change. */
export function levelGainDb(loudnessDb: number | null | undefined): number {
  if (loudnessDb == null || !Number.isFinite(loudnessDb)) return 0;
  return Math.min(LEVEL_MAX_DB, Math.max(LEVEL_MIN_DB, -loudnessDb));
}

export const dbToLinear = (db: number): number => 10 ** (db / 20);

/** Multiplier for `element.volume` when no Web Audio graph carries the gain: it can only cut. */
export function volumeFactor(gainDb: number): number {
  return Math.min(1, dbToLinear(gainDb));
}
