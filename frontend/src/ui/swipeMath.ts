// Pure gesture math for SwipeRow: direction lock, finger follow with rubber-banding, and the
// release decision. Pure, so scripts/swipeMath.test.ts can check it.

/** Movement (px) before the gesture picks a direction. */
export const LOCK_SLOP = 8;
/** Horizontal wins only when |dx| beats |dy| by this factor. */
export const LOCK_RATIO = 1.2;
/** Past the arm distance the row moves this share of the extra finger travel. */
export const RUBBER = 0.3;
/** Soft cap (px) on the rubber-banded travel past the arm distance. */
export const RUBBER_CAP = 60;
/** Most a row moves (px) towards a side that has no action. */
export const NO_ACTION_MAX = 12;
/** Released moving outward faster than this (px/ms) with enough travel, it counts as armed. */
export const FLICK_VELOCITY = 0.6;
/** Share of the arm distance a flick must have travelled. */
export const FLICK_TRAVEL = 0.3;
/** Fastest inward return velocity (px/s) the spring-back starts with. */
export const MAX_RETURN_VELOCITY = 1200;
/** Inward return velocity is also held under this many px/s per px of offset, so it lands softly. */
export const RETURN_VELOCITY_PER_PX = 12;

export type Side = 'left' | 'right';
export type Lock = 'pending' | 'horizontal' | 'vertical';

/** Travel (px) at which a swipe arms: 36% of the row, at most 140px. */
export function armDistance(width: number): number {
  return Math.min(width * 0.36, 140);
}

/**
 * Direction of a touch that moved (dx, dy) from its start. `canGo(side)` says whether that
 * horizontal direction has an action; without one the touch is left to the page (vertical).
 */
export function lockDirection(dx: number, dy: number, canGo: (side: Side) => boolean): Lock {
  if (Math.hypot(dx, dy) <= LOCK_SLOP) return 'pending';
  if (Math.abs(dx) > Math.abs(dy) * LOCK_RATIO && canGo(dx > 0 ? 'right' : 'left')) return 'horizontal';
  return 'vertical';
}

/** Soft cap: about linear for small `v`, never past `cap`. */
function soft(v: number, cap: number): number {
  return cap * Math.tanh(v / cap);
}

/**
 * Row offset for finger travel `d` (px, positive = right). 1:1 up to the arm distance, rubber-banded
 * past it; towards a side with no action it barely moves.
 */
export function follow(d: number, arm: number, hasAction: (side: Side) => boolean): number {
  if (d === 0) return 0;
  const s = Math.sign(d);
  const a = Math.abs(d);
  if (!hasAction(d > 0 ? 'right' : 'left')) return s * soft(a * RUBBER, NO_ACTION_MAX);
  if (a <= arm) return d;
  return s * (arm + soft((a - arm) * RUBBER, RUBBER_CAP));
}

/** The side a row offset `x` reveals (the side it has moved towards), or null at rest. */
export function sideOf(x: number): Side | null {
  return x > 0 ? 'right' : x < 0 ? 'left' : null;
}

/** Offset `x` has reached the arm distance on a side with an action. */
export function isArmed(x: number, arm: number, hasAction: (side: Side) => boolean): boolean {
  const side = sideOf(x);
  return !!side && hasAction(side) && Math.abs(x) >= arm;
}

/**
 * On release at offset `x` with velocity `v` (px/ms, positive = right): the side whose action
 * commits, or null to spring back. Armed, or a flick outward with enough travel.
 */
export function releaseSide(x: number, v: number, arm: number, hasAction: (side: Side) => boolean): Side | null {
  const side = sideOf(x);
  if (!side || !hasAction(side)) return null;
  if (Math.abs(x) >= arm) return side;
  const outward = side === 'right' ? v : -v;
  return outward > FLICK_VELOCITY && Math.abs(x) > arm * FLICK_TRAVEL ? side : null;
}

/**
 * Starting velocity (px/s) for the spring back to 0 from offset `x`, given the release velocity `v`
 * (px/s). Outward motion is kept (the row eases out a touch further first); inward motion is capped
 * so a fast flick back does not overshoot rest by more than a few px.
 */
export function returnVelocity(x: number, v: number): number {
  if (x === 0) return 0;
  const inward = x > 0 ? -v : v;
  if (inward <= 0) return Math.max(-MAX_RETURN_VELOCITY, Math.min(MAX_RETURN_VELOCITY, v));
  const cap = Math.min(MAX_RETURN_VELOCITY, Math.abs(x) * RETURN_VELOCITY_PER_PX);
  return Math.sign(v) * Math.min(Math.abs(v), cap);
}
