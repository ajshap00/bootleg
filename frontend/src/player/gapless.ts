/**
 * Gapless handoff timing, used when crossfade is off (always on iOS).
 *
 * iOS (notably over CarPlay) mutes the first fraction of a second of audio that starts after a
 * silent gap, so a track that only starts once the previous one has ended loses its first beat.
 * The engine loads the next track into its second element ahead of time and starts it a moment
 * before the current one ends, so the audio output never goes quiet. Elsewhere the overlap is cut
 * to a hair: a longer one doubles the music at the seam of a continuous album.
 */

/** Remaining time at which the next track's source is loaded into the idle element. */
export const GAPLESS_PRELOAD_S = 20;
/** Remaining time at which the next track starts on iOS (a short overlap with the current one). */
export const GAPLESS_LEAD_S = 0.2;
/** The same off iOS: just enough to cover play() settling, without an audible doubled seam. */
export const DESKTOP_GAPLESS_LEAD_S = 0.02;

/** The start lead for this device. */
export function gaplessLead(ios: boolean): number {
  return ios ? GAPLESS_LEAD_S : DESKTOP_GAPLESS_LEAD_S;
}
/** Below this the start is timed with its own timeout: position checks run only every ~250 ms. */
const SCHEDULE_S = 1.25;

export type GaplessStep =
  | { kind: 'none' }
  | { kind: 'preload' }
  /** Preload, and re-check after `inMs`. */
  | { kind: 'schedule'; inMs: number }
  | { kind: 'start' };

/** What to do with `remaining` seconds left in the current track, starting `lead` seconds early. */
export function gaplessStep(remaining: number, lead = GAPLESS_LEAD_S): GaplessStep {
  if (!(remaining > 0) || remaining > GAPLESS_PRELOAD_S) return { kind: 'none' };
  if (remaining > SCHEDULE_S) return { kind: 'preload' };
  if (remaining > lead) return { kind: 'schedule', inMs: (remaining - lead) * 1000 };
  return { kind: 'start' };
}

let silentUrl: string | null = null;

/**
 * Sample rate and channels of the silence: those of YouTube's m4a audio (44.1 kHz stereo). With the
 * EQ on, an element's audio reaches Web Audio through a MediaElementAudioSourceNode that keeps the
 * last format it was told. WebKit tells it the new format on the main thread after the element's
 * new source is already delivering frames, so a format change between silence and a song plays
 * the first frames through a resampler set for the old rate (at the wrong speed and pitch). Silence
 * in the songs' own format makes that hand-over a no-op.
 */
const SILENCE_RATE = 44100;
const SILENCE_CHANNELS = 2;

/** A short silent WAV (44.1 kHz, 8-bit stereo) as a data URI, looped to keep the audio session alive. */
export function silentWav(seconds = 0.5): string {
  if (silentUrl) return silentUrl;
  const size = Math.round(SILENCE_RATE * seconds) * SILENCE_CHANNELS;
  const bytes = new Uint8Array(44 + size);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, SILENCE_CHANNELS, true);
  view.setUint32(24, SILENCE_RATE, true);
  view.setUint32(28, SILENCE_RATE * SILENCE_CHANNELS, true); // byte rate
  view.setUint16(32, SILENCE_CHANNELS, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, size, true);
  bytes.fill(0x80, 44); // 8-bit PCM silence is the midpoint
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  silentUrl = `data:audio/wav;base64,${btoa(bin)}`;
  return silentUrl;
}

/**
 * Whether an audio element is kept muted. iOS picks the Now Playing element (lock screen, CarPlay)
 * among unmuted ones with a source and a past play, and does not prefer a playing one over a
 * paused one: the other element, left paused on the previous track (gapless, crossfade, a skip to
 * the preloaded track) or holding the next one, can win and show "paused" while music plays.
 * Muting makes it ineligible. Never the current element, and never one still sounding (a crossfade's
 * outgoing track, a gapless handoff's last moment): every play unmutes its element first.
 */
export function keepMuted(el: { current: boolean; paused: boolean; ended: boolean }): boolean {
  return !el.current && (el.paused || el.ended);
}
