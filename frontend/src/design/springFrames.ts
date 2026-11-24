/**
 * Keyframes for a critically damped spring, for animations the compositor runs (WAAPI) instead of
 * a per-frame JS loop on the main thread. Critical damping never overshoots, and the release
 * velocity carries straight in, like a native iOS settle. To leave the screen, aim past the edge and
 * clamp at it: the spring then crosses the edge at speed instead of creeping up to it.
 */
export interface SpringFrames {
  /** Positions, one per 1/60 s, ending exactly at `to` (or the clamp it stopped at). */
  frames: number[];
  /** Milliseconds. */
  duration: number;
}

const STEP = 1 / 60;
/** Never longer than this, whatever the velocity. */
const MAX_S = 0.9;

/**
 * `omega` is the natural frequency (sqrt(stiffness / mass)); 20 settles a sheet-sized move in
 * about 400 ms. `velocity` is in units per second. Positions stay within [min, max]; the spring
 * stops early once it reaches a clamp it is heading into (a dismiss that has left the screen).
 */
export function springFrames(
  from: number,
  to: number,
  velocity: number,
  { omega = 20, min = -Infinity, max = Infinity }: { omega?: number; min?: number; max?: number } = {},
): SpringFrames {
  const d0 = from - to;
  const b = velocity + omega * d0;
  const frames: number[] = [];
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  for (let t = 0; t <= MAX_S; t += STEP) {
    const e = Math.exp(-omega * t);
    const x = to + (d0 + b * t) * e;
    const v = (b - omega * (d0 + b * t)) * e;
    frames.push(clamp(x));
    const atClamp = (x >= max && v > 0) || (x <= min && v < 0);
    if (t > 0 && (atClamp || (Math.abs(x - to) < 0.5 && Math.abs(v) < 20))) break;
  }
  frames[frames.length - 1] = clamp(to);
  return { frames, duration: Math.max(1, frames.length - 1) * STEP * 1000 };
}
