/**
 * Volume leveling math (pure, no imports: unit-tested with `node --test`).
 *
 * The server reports a track's loudness in dB relative to YouTube's target (about -14 LUFS);
 * positive means louder. Leveling plays every track at a common level TARGET_OFFSET_DB above
 * YouTube's: -14 LUFS is quiet next to how most music is mastered, so leveling there sounded
 * like turning the volume down.
 */

/** The leveling target in dB over YouTube's reference: about -9 LUFS. */
export const TARGET_OFFSET_DB = 5;

/** Most a loud track is turned down. */
export const LEVEL_MIN_DB = -12;
/** Most a quiet track is turned up (Web Audio path only; a limiter catches the peaks). */
export const LEVEL_MAX_DB = 6;

/** Gain in dB that brings a track to the target. Unknown loudness (null) means no change. */
export function levelGainDb(loudnessDb: number | null | undefined): number {
  if (loudnessDb == null || !Number.isFinite(loudnessDb)) return 0;
  return Math.min(LEVEL_MAX_DB, Math.max(LEVEL_MIN_DB, TARGET_OFFSET_DB - loudnessDb));
}

export const dbToLinear = (db: number): number => 10 ** (db / 20);

/** Multiplier for `element.volume` when no Web Audio graph carries the gain: it can only cut. */
export function volumeFactor(gainDb: number): number {
  return Math.min(1, dbToLinear(gainDb));
}

/** Loudness curve of the volume slider: ears hear level in dB, so a linear slider is loud almost to 0. */
const SLIDER_EXPONENT = 2.5;

/** `element.volume` for a slider position 0..1 (10% is about -50 dB, 50% about -15 dB). */
export function sliderGain(volume: number): number {
  if (!(volume > 0)) return 0;
  return Math.min(1, volume) ** SLIDER_EXPONENT;
}
