// Release spring for SwipeRow: one continuous damped spring that glides the row back to rest and
// lands it with a single soft overshoot. Pure, so scripts/spring.test.ts can check it.

/** Stiffness (1/s², mass 1). With the damping ratio below it settles in roughly 0.5s. */
export const SPRING_STIFFNESS = 220;
/** Slightly underdamped: one soft overshoot of a few px, the second swing too small to see. */
export const SPRING_DAMPING = 0.72;
/** Fastest inward release velocity (px/s) the spring starts with. */
export const MAX_RETURN_VELOCITY = 1500;
/** Overshoot past rest never shows more than this (px). */
export const OVERSHOOT_CAP = 10;

const SUBSTEP = 1 / 240;

/**
 * Advance the spring by `dt` seconds (semi-implicit Euler in small substeps). `x` is the offset from
 * rest in px (positive = towards the revealed action), `v` its velocity in px/s.
 */
export function springStep(x: number, v: number, dt: number): [number, number] {
  const c = 2 * SPRING_DAMPING * Math.sqrt(SPRING_STIFFNESS);
  let left = dt;
  while (left > 0) {
    const h = Math.min(SUBSTEP, left);
    v += (-SPRING_STIFFNESS * x - c * v) * h;
    x += v * h;
    left -= h;
  }
  return [x, v];
}

export function springAtRest(x: number, v: number): boolean {
  return Math.abs(x) < 0.3 && Math.abs(v) < 20;
}

/** Shown offset for spring offset `x`: unchanged on the reveal side, softly capped past rest. */
export function overshootPx(x: number): number {
  return x >= 0 ? x : -OVERSHOOT_CAP * Math.tanh(-x / OVERSHOOT_CAP);
}

/**
 * Starting spring velocity (px/s) from the release velocity measured along `x` (px/ms). A finger
 * still moving outward starts from 0, so the row never flings further out.
 */
export function releaseVelocity(outwardPxPerMs: number): number {
  return Math.max(-MAX_RETURN_VELOCITY, Math.min(0, outwardPxPerMs * 1000));
}
