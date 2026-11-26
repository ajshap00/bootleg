// Which swipe actions a queue row offers. Pure, so scripts/queueRowSwipes.test.ts can check it.

export type QueueRowSection = 'current' | 'nextUp' | 'rest';

export interface QueueRowSwipes {
  /** Swipe right: add the song to Next Up. */
  add: boolean;
  /** Swipe left: remove the entry from the queue. */
  remove: boolean;
}

/**
 * The playing row and a read-only (other device) queue never swipe. Next Up rows only remove (they
 * are already queued). The rest of the context removes, and adds unless the song is already in Next Up.
 */
export function queueRowSwipes(section: QueueRowSection, editable: boolean, inNextUp: boolean): QueueRowSwipes {
  if (section === 'current' || !editable) return { add: false, remove: false };
  if (section === 'nextUp') return { add: false, remove: true };
  return { add: !inNextUp, remove: true };
}
