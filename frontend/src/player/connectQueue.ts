import type { Track } from '../api/types';
import type { QueueItem } from './store';

/**
 * What the active device last sent of its queue window. Entry ids alone are not enough: a
 * resolve-on-play entry keeps its id when its audio resolves, and the server must get the new track.
 */
export function queueKeyOf(items: readonly QueueItem[]): string {
  return items.map((i) => `${i.uid}|${i.track.id}|${i.track.videoId}`).join(',');
}

type Published = { track: Track; queue: Track[]; queueIds: readonly string[]; index: number };

/**
 * Whether the published queue's slot at `index` is the current entry: the same track, or the
 * publisher's entry for it (a parallel entry id at `index`) holding an older copy of the track.
 */
export function slotIsCurrent(r: Published): boolean {
  const slot = r.queue[r.index];
  if (!slot) return false;
  return slot.id === r.track.id || (r.queueIds.length === r.queue.length && r.queueIds[r.index] !== undefined);
}

/** The queue a device takes over from the active one: the whole published window when it lines up, else the current track alone. */
export function adoptionFor(r: Published): { tracks: Track[]; index: number } {
  if (!slotIsCurrent(r)) return { tracks: [r.track], index: 0 };
  return { tracks: r.queue.map((t, i) => (i === r.index ? r.track : t)), index: r.index };
}

/**
 * The session lost its device: another device held it (`prevActiveId`) and the server timed it
 * out (a paused tab or phone stops sending heartbeats). This device should then hold the
 * session's track paused, so Play, Next or the lock screen continue that session here instead
 * of this device's own older track.
 */
export function sessionOrphaned(
  prevActiveId: string | null | undefined,
  next: { activeDeviceId: string | null; track: Track | null },
  me: string,
): boolean {
  return !!prevActiveId && prevActiveId !== me && next.activeDeviceId === null && next.track !== null;
}

/**
 * What a device that is playing does with the first session state after it reconnects (it may
 * have played while offline, unseen by the server): `yield` to another device that is playing,
 * else `claim` the session, since this device is the one playing.
 */
export function afterReconnect(
  localPlaying: boolean,
  me: string,
  next: { activeDeviceId: string | null; playing: boolean },
): 'none' | 'yield' | 'claim' {
  if (!localPlaying || next.activeDeviceId === me) return 'none';
  return next.activeDeviceId !== null && next.playing ? 'yield' : 'claim';
}
