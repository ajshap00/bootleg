import type { LyricLine } from '../../api/types';

/**
 * Lines switch this many seconds before their timestamp. The eye has to land on a line before the
 * voice starts it, and the 150 ms fade-in begins at the switch, so the lead covers both.
 */
export const LYRIC_LEAD_S = 0.25;
/** Step and bound for the per-track timing nudge in the lyrics view. */
export const DELAY_STEP_S = 0.25;
export const DELAY_MAX_S = 10;
/** Web Audio buffering above this is a bogus report, not something to compensate. */
export const MAX_LATENCY_S = 0.5;

/**
 * Song position (segment-relative seconds, as the player reports it) -> lyric time to look up.
 * `latency`: seconds the audio reaches the speaker after `position` (Web Audio graph); it holds
 * lines back. `delay`: the user's per-track nudge; positive shows lyrics later.
 */
export function lyricTime(position: number, latency: number, delay: number): number {
  return position - latency + LYRIC_LEAD_S - delay;
}

/**
 * Song position to seek to so line `t` lights up as its first word is heard. The line lights
 * LYRIC_LEAD_S before it is heard, so only latency beyond that lead needs skipping ahead for;
 * seeking past `t` by the full latency would cut off the first word.
 */
export function seekPositionFor(t: number, latency: number, delay: number): number {
  return Math.max(0, t + delay + Math.max(0, latency - LYRIC_LEAD_S));
}

/** Reported output latency, trusted only within 0..MAX_LATENCY_S; a bogus larger report counts as 0. */
export function clampLatency(latency: number): number {
  return Number.isFinite(latency) && latency > 0 && latency <= MAX_LATENCY_S ? latency : 0;
}

/** Index of the last line whose time has passed, or -1 before the first line. */
export function activeIndex(lines: readonly LyricLine[], time: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((lines[mid]?.t ?? Infinity) <= time) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Next delay after one step (sign -1 earlier, +1 later), snapped to the step and bounded. */
export function stepDelay(delay: number, sign: 1 | -1): number {
  const next = Math.round((delay + sign * DELAY_STEP_S) / DELAY_STEP_S) * DELAY_STEP_S;
  return Math.min(DELAY_MAX_S, Math.max(-DELAY_MAX_S, next)) || 0;
}

/** "+0.25s", "−1s"; empty at zero. */
export function formatDelay(delay: number): string {
  if (!delay) return '';
  return `${delay > 0 ? '+' : '−'}${Math.abs(delay)}s`;
}

// ---- per-track delay storage ----

export const DELAY_KEY = 'bootleg-lyrics-delay';
/** Oldest nudges drop off past this many tracks. */
export const DELAY_LIMIT = 300;

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

function readAll(store: KeyValueStore): Record<string, number> {
  try {
    const raw: unknown = JSON.parse(store.getItem(DELAY_KEY) ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function readDelay(store: KeyValueStore, trackKey: string): number {
  const v = readAll(store)[trackKey];
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(DELAY_MAX_S, Math.max(-DELAY_MAX_S, v)) : 0;
}

/** Saves (or clears, at 0) a track's delay. Most recent last, so trimming drops the oldest. */
export function writeDelay(store: KeyValueStore, trackKey: string, delay: number): void {
  const all = readAll(store);
  delete all[trackKey];
  if (delay) all[trackKey] = delay;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - DELAY_LIMIT))) delete all[k];
  try {
    store.setItem(DELAY_KEY, JSON.stringify(all));
  } catch {
    /* storage full or unavailable: the nudge lasts for this session only */
  }
}
