import { useConnect, usePassive } from './connect';
import { usePlayerStore } from './store';
import type { QueueItem } from './store';

// One id set per Next Up array, shared by every row: the store keeps the same array until Next Up changes.
const idSets = new WeakMap<QueueItem[], Set<string>>();
function idsOf(items: QueueItem[]): Set<string> {
  let ids = idSets.get(items);
  if (!ids) {
    ids = new Set(items.map((i) => i.track.id));
    idSets.set(items, ids);
  }
  return ids;
}

type ConnectState = ReturnType<typeof useConnect.getState>;

/** The active device's Next Up (its published window, or a pending optimistic edit) holds `id`. */
function remoteHas(c: ConnectState, id: string): boolean {
  const r = c.remote;
  if (!r) return false;
  const edit = c.queueEdit;
  if (edit && edit.rev === r.queueRev) return edit.nextUp.some((i) => i.track.id === id);
  const end = Math.min(r.queue.length, r.index + 1 + Math.max(0, r.nextUpCount ?? 0));
  for (let i = r.index + 1; i < end; i++) if (r.queue[i]?.id === id) return true;
  return false;
}

/**
 * Whether the song is in the user's Next Up (the active device's while passive). Selects a boolean,
 * so a row re-renders only when its own membership flips, not on every player tick.
 */
export function useInNextUp(trackId: string): boolean {
  const passive = usePassive();
  const local = usePlayerStore((s) => idsOf(s.nextUp).has(trackId));
  const remote = useConnect((c) => passive && remoteHas(c, trackId));
  return passive ? remote : local;
}
