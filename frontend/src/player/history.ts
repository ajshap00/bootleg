import { api, isApiError } from '../api/client';
import { isOffline, useConnectivity } from '../api/connectivity';
import { queryClient } from '../api/queryClient';
import type { User } from '../api/types';
import { ME_KEY } from '../features/auth/useMe';
import { OUTBOX_MAX, enqueue, entriesFor, isRetryable, parseOutbox, removeEntry } from './outbox';
import type { OutboxEntry } from './outbox';

const OUTBOX_KEY = 'bootleg-history-outbox';
/** Startup flush waits for the app's own first requests. */
const STARTUP_FLUSH_MS = 5_000;

function read(): OutboxEntry[] {
  try {
    return parseOutbox(localStorage.getItem(OUTBOX_KEY));
  } catch {
    return [];
  }
}

function write(list: OutboxEntry[]): void {
  try {
    if (list.length === 0) localStorage.removeItem(OUTBOX_KEY);
    else localStorage.setItem(OUTBOX_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable or full: the play is lost, as before the outbox */
  }
}

const statusOf = (e: unknown): number | null => (isApiError(e) ? e.status : null);

/** The signed-in user's id; undefined while unknown or signed out. */
const currentUserId = (): number | undefined => queryClient.getQueryData<User | null>(ME_KEY)?.id;

let seq = 0;
const newId = () => `${Date.now().toString(36)}-${(++seq).toString(36)}`;

/**
 * Record a play (or a newer report of one, by `body.playId`). Offline, or when the POST fails for
 * lack of a server, it waits in the outbox.
 *
 * `leaving`: the page may be about to die (hidden, pagehide). The report is stored first and sent
 * with `keepalive`, so it survives the page either way; the next flush resends it if needed
 * (the server merges reports of one play, so a repeat is harmless).
 */
export function recordPlay(body: Record<string, unknown>, leaving = false): void {
  // The server stamps played_at itself; playedAt keeps the real time for when it learns to read it.
  const entry: OutboxEntry = { id: newId(), body: { ...body, playedAt: new Date().toISOString() }, userId: currentUserId() };
  if (isOffline()) {
    write(enqueue(read(), entry, OUTBOX_MAX));
    return;
  }
  if (leaving) {
    write(enqueue(read(), entry, OUTBOX_MAX));
    try {
      void fetch('/api/history', {
        method: 'POST',
        keepalive: true,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry.body),
      })
        .then((res) => {
          if (res.ok || (res.status !== 401 && !isRetryable(res.status))) write(removeEntry(read(), entry.id));
        })
        .catch(() => undefined);
    } catch {
      /* the outbox has it */
    }
    return;
  }
  api.post('/api/history', entry.body).catch((e: unknown) => {
    if (isRetryable(statusOf(e))) write(enqueue(read(), entry, OUTBOX_MAX));
  });
}

let flushing = false;

/** Send queued plays oldest first, one at a time. Storage stays the source of truth throughout. */
export async function flushHistoryOutbox(): Promise<void> {
  if (flushing || isOffline()) return;
  // Plays belong to whoever recorded them: wait until the session is known, and drop anyone else's.
  const userId = currentUserId();
  if (userId === undefined) return;
  flushing = true;
  const sent = new Set<string>();
  try {
    const all = read();
    const mine = entriesFor(all, userId);
    if (mine.length !== all.length) write(mine);
    for (;;) {
      // The session ended mid-flush (sign-out, another account): keep the rest for their owner.
      if (currentUserId() !== userId) return;
      const head = read()[0];
      // Seen again: storage refused the removal, so stop rather than resend it in a loop.
      if (!head || sent.has(head.id)) return;
      sent.add(head.id);
      try {
        await api.post('/api/history', head.body);
      } catch (e) {
        const status = statusOf(e);
        if (isRetryable(status)) return; // still unreachable: try again on the next reconnect
        if (status === 401) return; // session expired: keep them for after the next sign-in as this user
        // Rejected (4xx): it would fail the same way forever, so drop it.
      }
      write(removeEntry(read(), head.id));
    }
  } finally {
    flushing = false;
  }
}

/** Plays belong to the signed-in user: drop them on sign-out. */
export function clearHistoryOutbox(): void {
  write([]);
}

let started = false;

/** Flush on startup and whenever the device or server comes back. */
export function startHistoryOutbox(): void {
  if (started) return;
  started = true;
  window.setTimeout(() => void flushHistoryOutbox(), STARTUP_FLUSH_MS);
  useConnectivity.subscribe((s, prev) => {
    const online = s.deviceOnline && s.serverReachable;
    if (online && !(prev.deviceOnline && prev.serverReachable)) void flushHistoryOutbox();
  });
}
