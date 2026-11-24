import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { animate, useMotionValue } from 'motion/react';
import type { MotionValue } from 'motion/react';
import type { Track } from '../api/types';
import { springs } from '../design/motion';
import { slotIsCurrent } from './connectQueue';
import { transport, useConnect, useDisplayProgress, usePassive, useRemoteQueue } from './connect';
import { PREV_RESTART_S, resolveNext, resolvePrev, usePlayerStore } from './store';

/** Where a slot sits in the strip: the previous track, the current one, the next one. */
export type SlotPos = -1 | 0 | 1;

export interface CarouselSlot {
  /** Queue entry id, so a neighbour's element (and its decoded art) becomes the current one on a skip. */
  key: string;
  track: Track;
  pos: SlotPos;
}

interface Entry {
  uid: string;
  track: Track;
}

/** Past this share of the slot distance, or flung faster than SWIPE_VELOCITY (px/s), a release skips. */
const COMMIT_SHARE = 0.25;
const SWIPE_VELOCITY = 500;
/** Drag towards a side with nothing to land on moves at this fraction of the finger. */
const RUBBER = 0.25;
/** A remote skip that brings no new track within this long settles back. */
const PENDING_MS = 3000;

/**
 * The tracks `transport.next()` and `transport.prev()` would land on. `prev` is the entry before
 * the current one even while prev would restart instead (`restart`, more than PREV_RESTART_S in):
 * its slot stays mounted, so the cover that just slid out is still there when progress catches up.
 */
function useNeighbours(): { current: Entry | null; prev: Entry | null; next: Entry | null; restart: boolean } {
  const passive = usePassive();
  // Local swipes always step back (prevTrack); a remote device applies its own prev rule.
  const pastRestart = useDisplayProgress((p) => p.position > PREV_RESTART_S);
  const restart = passive && pastRestart;
  const localCurrent = usePlayerStore((s) => s.current);
  const localNext = usePlayerStore((s) => resolveNext(s, false)?.current ?? null);
  const localPrev = usePlayerStore((s) => resolvePrev(s, 0)?.current ?? null);
  const remote = useConnect((c) => c.remote);
  const view = useRemoteQueue();
  const remotePrev = useMemo((): Entry | null => {
    if (!remote?.track || remote.index < 1 || !slotIsCurrent({ ...remote, track: remote.track })) return null;
    const track = remote.queue[remote.index - 1];
    return track ? { uid: remote.queueIds[remote.index - 1] ?? `remote-${remote.index - 1}`, track } : null;
  }, [remote]);
  if (passive) {
    return { current: view.current, prev: remotePrev, next: view.nextUp[0] ?? view.rest[0] ?? null, restart };
  }
  return { current: localCurrent, prev: localPrev, next: localNext, restart };
}

export interface SkipCarousel {
  /** Strip offset in the strip's own px: negative shows the next track, positive the previous. */
  x: MotionValue<number>;
  slots: CarouselSlot[];
  /** A gesture starts; false while a skip is still landing (the gesture should be ignored). */
  grab: () => boolean;
  /** Follow the finger 1:1, with resistance towards a side that has no track. */
  drag: (offset: number) => void;
  /** Finger lifted: skip or spring back. */
  release: (velocity: number) => void;
}

/**
 * Horizontal skip carousel shared by the Now Playing artwork and the mini player: the current track
 * between its neighbours, swiped left for next and right for previous through `transport` (so it
 * drives a Connect remote too). On a skip the strip slides one slot over; when the new track
 * arrives its slot is already in place, so the strip re-bases and keeps the release velocity.
 * `distance` gives the slot spacing in the strip's px.
 */
export function useSkipCarousel(reduce: boolean, distance: () => number): SkipCarousel {
  const x = useMotionValue(0);
  const { current, prev, next, restart } = useNeighbours();
  const pending = useRef<{ target: number; timer: number } | null>(null);
  const latest = useRef({ prev, next, restart, reduce, distance });

  // Before paint on a track change. A swipe's slot is now the centre one, so the strip shifts by one
  // slot and carries on to rest from where it was. A skip from a button (or the track ending) that
  // lands on a neighbour slides it in the same way, so every skip looks alike.
  const currentKey = current?.uid;
  useLayoutEffect(() => {
    const p = pending.current;
    const was = latest.current;
    let shift = 0;
    if (p) {
      pending.current = null;
      window.clearTimeout(p.timer);
      shift = -p.target;
    } else if (currentKey && currentKey === was.next?.uid) shift = was.distance();
    else if (currentKey && currentKey === was.prev?.uid) shift = -was.distance();
    if (!shift && !p) return;
    const velocity = x.getVelocity();
    x.jump(reduce ? 0 : x.get() + shift);
    if (!reduce) animate(x, 0, { ...springs.swipe, velocity });
  }, [currentKey, reduce, x]);
  // Declared after the effect above, which needs the neighbours from before the change.
  useLayoutEffect(() => {
    latest.current = { prev, next, restart, reduce, distance };
  });

  const [api] = useState((): Omit<SkipCarousel, 'slots' | 'x'> => ({
    grab() {
      if (pending.current) return false;
      x.stop();
      return true;
    },
    drag(offset) {
      const { next, prev, restart } = latest.current;
      const open = offset < 0 ? next : restart ? null : prev;
      x.set(open ? offset : offset * RUBBER);
    },
    release(velocity) {
      const offset = x.get();
      const side = offset < 0 ? -1 : 1;
      const { next, prev, restart } = latest.current;
      const target = side < 0 ? next : restart ? null : prev;
      // Thresholds scale with the resistance, so a restart (no previous track) takes the same swipe.
      const k = target ? 1 : RUBBER;
      const far = Math.abs(offset) > latest.current.distance() * COMMIT_SHARE * k;
      const flung = velocity * side > SWIPE_VELOCITY * k;
      const dir = offset !== 0 && (far || flung) ? side : 0;
      if (dir === 0 || !target) {
        // Nothing to slide to. Previous still restarts the track, like the button.
        if (dir > 0) transport.prev();
        if (latest.current.reduce) x.jump(0);
        else animate(x, 0, { ...springs.swipe, velocity });
        return;
      }
      const to = dir * latest.current.distance();
      pending.current = {
        target: to,
        timer: window.setTimeout(() => {
          pending.current = null;
          animate(x, 0, springs.swipe);
        }, PENDING_MS),
      };
      // The slide starts before the transport call: a local skip re-renders (and re-bases) at once.
      if (latest.current.reduce) x.jump(0);
      else animate(x, to, { ...springs.swipe, velocity });
      if (dir < 0) transport.next();
      else transport.prevTrack();
    },
  }));

  const slots: CarouselSlot[] = [];
  const used = new Set<string>();
  const add = (e: Entry | null, pos: SlotPos) => {
    if (!e) return;
    const key = used.has(e.uid) ? `${e.uid}:${pos}` : e.uid;
    used.add(key);
    slots.push({ key, track: e.track, pos });
  };
  add(current, 0);
  add(prev, -1);
  add(next, 1);
  return { x, slots, ...api };
}
