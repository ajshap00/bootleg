/**
 * Bounds what the player store writes to localStorage. Autoplay keeps appending to the queue, and
 * the whole persisted state is re-serialised on every write, so only a window around the current
 * entry is kept. Pure: no store or DOM imports, so it is unit-testable under node.
 */

/** Queue entries kept across launches. */
export const PERSIST_QUEUE_MAX = 500;
/** Of those, how many already-played entries before the current one. */
export const PERSIST_QUEUE_HISTORY = 100;

interface Keyed {
  uid: string;
}

export interface QueueSlice<T extends Keyed> {
  queue: T[];
  index: number;
  nextUp: T[];
  unshuffled: T[] | null;
}

/** Keep at most `max` queue entries around `index`; `index` still names the same entry. */
export function windowQueue<T extends Keyed>(s: QueueSlice<T>, max = PERSIST_QUEUE_MAX, history = PERSIST_QUEUE_HISTORY): QueueSlice<T> {
  const nextUp = s.nextUp.length > max ? s.nextUp.slice(0, max) : s.nextUp;
  if (s.queue.length <= max) return nextUp === s.nextUp ? s : { ...s, nextUp };
  const start = Math.max(0, Math.min(s.index - history, s.queue.length - max));
  const queue = s.queue.slice(start, start + max);
  const kept = new Set(queue.map((i) => i.uid));
  return {
    queue,
    index: s.index - start,
    nextUp,
    // setShuffle(false) finds the current entry in here by uid, so keep the same entries.
    unshuffled: s.unshuffled ? s.unshuffled.filter((i) => kept.has(i.uid)) : null,
  };
}

/** True when every key of `a` holds the same value (by reference) as in `b`. */
export function shallowSame(a: Record<string, unknown>, b: Record<string, unknown> | null): boolean {
  if (!b) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.is(a[k], b[k]));
}
