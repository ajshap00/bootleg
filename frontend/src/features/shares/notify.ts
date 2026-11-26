import type { Share } from '../../api/types';

const KEY_PREFIX = 'bootleg.sharesNotified.';

/** localStorage key for the share ids this device already notified about, per signed-in user. */
export function notifiedKey(userId: number): string {
  return `${KEY_PREFIX}${userId}`;
}

/** Stored ids, or null when this device has never recorded any for the user (first run). */
export function readNotified(userId: number): Set<number> | null {
  try {
    const raw = localStorage.getItem(notifiedKey(userId));
    if (raw === null) return null;
    const ids: unknown = JSON.parse(raw);
    return new Set(Array.isArray(ids) ? ids.filter((x): x is number => typeof x === 'number') : []);
  } catch {
    return null;
  }
}

export function writeNotified(userId: number, ids: readonly number[]): void {
  try {
    localStorage.setItem(notifiedKey(userId), JSON.stringify(ids));
  } catch {
    // Storage full or blocked: at worst a share is announced again on a later poll.
  }
}

/**
 * Shares to announce, plus the id list to store next. On first run (`notified` null) nothing is
 * announced and every current id is recorded, so old shares never fire. The stored list is the
 * current inbox ids, which also drops ids of shares that no longer exist.
 */
export function diffNewShares(inbox: readonly Share[], notified: ReadonlySet<number> | null): { fresh: Share[]; next: number[] } {
  const next = inbox.map((s) => s.id);
  if (notified === null) return { fresh: [], next };
  return { fresh: inbox.filter((s) => !s.seen && !notified.has(s.id)), next };
}

/** "alice shared Song Title" (or the playlist name). */
export function shareMessage(s: Share): string {
  return `${s.from.username} shared ${s.track?.title ?? s.playlist?.name ?? 'something'}`;
}
