import { useMemo } from 'react';
import { usePassive, useRemoteQueue } from './connect';
import type { RemoteQueueView } from './connect';
import { usePlayerStore } from './store';

/** The queue the player shows: the active device's while passive, else the local one. */
export function useQueueView(): RemoteQueueView {
  const passive = usePassive();
  const remote = useRemoteQueue();
  const current = usePlayerStore((s) => s.current);
  const nextUp = usePlayerStore((s) => s.nextUp);
  const queue = usePlayerStore((s) => s.queue);
  const index = usePlayerStore((s) => s.index);
  const rest = useMemo(() => queue.slice(index + 1), [queue, index]);
  return passive ? remote : { current, nextUp, rest, more: 0, editable: true };
}
