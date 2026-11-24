/**
 * Whether a finger is moving the Now Playing sheet (or it is still settling from a release).
 * Work that can wait (progress repaints, the lyrics clock, the ambient drift) holds off meanwhile,
 * so the gesture's frames have the main thread to themselves. A module flag plus a root attribute,
 * never React state: flipping it must not render anything.
 */
let active = false;
const resumers = new Set<() => void>();

export function setGestureActive(on: boolean): void {
  if (on === active) return;
  active = on;
  document.documentElement.toggleAttribute('data-gesture', on);
  if (!on) resumers.forEach((fn) => fn());
}

export function isGestureActive(): boolean {
  return active;
}

/** Call `fn` when the gesture ends (to catch up on what it skipped meanwhile). */
export function onGestureEnd(fn: () => void): () => void {
  resumers.add(fn);
  return () => resumers.delete(fn);
}
