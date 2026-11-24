/** First retry delay for a result the server says is still loading (`degraded` / `stale`). */
const FIRST_MS = 2_000;
/** Longest wait between retries. */
const MAX_MS = 30_000;
/** Give up after this many still-loading answers in a row (about five minutes). */
export const MAX_TRIES = 14;

/**
 * Delay before asking again for a result the server marked as still loading, after `answers`
 * such answers in a row: 2 s, 4 s, 8 s, 16 s, then every 30 s; false once the result is
 * complete, or after `maxTries` (the server keeps a failed source from retrying for ever too).
 */
export function pendingRetryDelay(pending: boolean | undefined, answers: number, maxTries = MAX_TRIES): number | false {
  if (!pending || answers > maxTries) return false;
  return Math.min(MAX_MS, FIRST_MS * 2 ** Math.max(0, answers - 1));
}

/** Still-loading answers in a row per query, since its last complete answer (this tab only). */
const runs = new Map<string, number>();

/** Record an answer for `key`; returns how many answers in a row were still loading. */
export function notePending(key: string, pending: boolean | undefined): number {
  const n = pending ? (runs.get(key) ?? 0) + 1 : 0;
  runs.set(key, n);
  return n;
}

/** Still-loading answers in a row for `key` (0 before any was recorded, e.g. restored from disk). */
export function pendingRun(key: string): number {
  return runs.get(key) ?? 0;
}
