/**
 * Gapless handoff timing, used when crossfade is off (always on iOS).
 *
 * iOS (notably over CarPlay) mutes the first fraction of a second of audio that starts after a
 * silent gap, so a track that only starts once the previous one has ended loses its first beat.
 * The engine loads the next track into its second element ahead of time and starts it a moment
 * before the current one ends, so the audio output never goes quiet.
 */

/** Remaining time at which the next track's source is loaded into the idle element. */
export const GAPLESS_PRELOAD_S = 20;
/** Remaining time at which the next track starts (a short overlap with the current one). */
export const GAPLESS_LEAD_S = 0.2;
/** Below this the start is timed with its own timeout: position checks run only every ~250 ms. */
const SCHEDULE_S = 1.25;

export type GaplessStep =
  | { kind: 'none' }
  | { kind: 'preload' }
  /** Preload, and re-check after `inMs`. */
  | { kind: 'schedule'; inMs: number }
  | { kind: 'start' };

/** What to do with `remaining` seconds left in the current track. */
export function gaplessStep(remaining: number): GaplessStep {
  if (!(remaining > 0) || remaining > GAPLESS_PRELOAD_S) return { kind: 'none' };
  if (remaining > SCHEDULE_S) return { kind: 'preload' };
  if (remaining > GAPLESS_LEAD_S) return { kind: 'schedule', inMs: (remaining - GAPLESS_LEAD_S) * 1000 };
  return { kind: 'start' };
}

let silentUrl: string | null = null;

/** A short silent WAV (8 kHz, 8-bit mono) as a data URI, looped to keep the audio session alive. */
export function silentWav(seconds = 0.5): string {
  if (silentUrl) return silentUrl;
  const samples = Math.round(8000 * seconds);
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, samples, true);
  bytes.fill(0x80, 44); // 8-bit PCM silence is the midpoint
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  silentUrl = `data:audio/wav;base64,${btoa(bin)}`;
  return silentUrl;
}
