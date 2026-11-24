/**
 * List operations for the history outbox: plays whose POST /api/history failed (offline), kept
 * until the server is reachable again. Pure, so it is unit-testable under node; history.ts owns
 * storage and sending.
 */

export const OUTBOX_MAX = 200;

export interface OutboxEntry {
  id: string;
  body: Record<string, unknown>;
  /** The user who played it; only that user's session may send it. */
  userId?: number;
}

const playIdOf = (e: OutboxEntry): unknown => e.body.playId;

/**
 * Append, dropping the oldest entries beyond `max`. A newer report of the same play (same
 * `body.playId`: listened longer, or ended) replaces the queued one.
 */
export function enqueue(list: readonly OutboxEntry[], entry: OutboxEntry, max = OUTBOX_MAX): OutboxEntry[] {
  const id = playIdOf(entry);
  const next = [...(typeof id === 'string' ? list.filter((e) => playIdOf(e) !== id) : list), entry];
  return next.length > max ? next.slice(next.length - max) : next;
}

export function removeEntry(list: readonly OutboxEntry[], id: string): OutboxEntry[] {
  return list.filter((e) => e.id !== id);
}

/** Only entries recorded by `userId`: another account's plays (or unattributed ones) must never post as this user. */
export function entriesFor(list: readonly OutboxEntry[], userId: number): OutboxEntry[] {
  return list.filter((e) => e.userId === userId);
}

/** Parse the stored JSON; anything malformed is dropped rather than retried forever. */
export function parseOutbox(raw: string | null): OutboxEntry[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter(
      (e): e is OutboxEntry =>
        !!e && typeof e === 'object' && typeof (e as OutboxEntry).id === 'string' && !!(e as OutboxEntry).body && typeof (e as OutboxEntry).body === 'object',
    );
  } catch {
    return [];
  }
}

/** Whether a failed POST is worth retrying later: no answer (status 0) or a server-side error. */
export function isRetryable(status: number | null): boolean {
  return status === null || status === 0 || status >= 500;
}
