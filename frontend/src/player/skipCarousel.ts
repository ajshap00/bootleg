import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Track } from '../api/types';
import { SETTLE_OMEGA } from '../design/motion';
import { springFrames } from '../design/springFrames';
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

/** A remote skip that brings no new track within this long settles back. */
const PENDING_MS = 3000;
/** Without `scrollend`, the strip counts as settled once it has not scrolled for this long. */
const SETTLE_MS = 140;
/** With nothing before the current slot, a swipe right this far (px) restarts the track, like the button. */
const RESTART_SWIPE = 60;

const hasScrollEnd = typeof window !== 'undefined' && 'onscrollend' in window;

/**
 * The tracks `transport.next()` and `transport.prevTrack()` would land on. `restart`: a remote device
 * past PREV_RESTART_S, where previous restarts the track instead (so there is no previous slot).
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
  /** In strip order: previous (if any), current, next (if any). */
  slots: CarouselSlot[];
  /**
   * Callback ref for the horizontal scroller. Expected markup: scroller (overflow-x auto, mandatory
   * x snapping) > one `relative` row > one element per slot, in `slots` order, each a snap point at
   * its start edge and holding a single child (what slides on a button skip).
   */
  scroller: (el: HTMLDivElement | null) => void;
}

const keysOf = (slots: CarouselSlot[]) => slots.map((s) => s.key).join('|');

function slotEls(el: HTMLElement): HTMLElement[] {
  return Array.from(el.firstElementChild?.children ?? []) as HTMLElement[];
}

/** Scroll offset that shows slot `i`. */
function slotLeft(el: HTMLElement, i: number): number {
  return slotEls(el)[i]?.offsetLeft ?? 0;
}

function place(el: HTMLElement, i: number): void {
  const left = slotLeft(el, i);
  if (Math.abs(el.scrollLeft - left) > 0.5) el.scrollLeft = left;
}

/**
 * Horizontal skip carousel shared by the Now Playing artwork and the mini player: the current track
 * between its neighbours in a natively scrolling, snapping strip. The browser moves it (on iOS on
 * the compositor, with native momentum) and no JS runs per frame. Once it settles on a neighbour,
 * that skip goes through `transport` (so it drives a Connect remote too); when the new track
 * arrives, its slot is already the one on screen, so the strip re-centres on it with no visible
 * change. A skip from a button (or the track ending) slides the covers over by the same spring.
 */
export function useSkipCarousel(reduce: boolean): SkipCarousel {
  const { current, prev, next, restart } = useNeighbours();
  // While a finger is down or the strip is settling, the slots stay as they were: a track change
  // meanwhile (the song ending, a remote update) must not reorder them under the finger.
  const [held, setHeld] = useState<CarouselSlot[] | null>(null);
  const slots = held ?? buildSlots(current, restart ? null : prev, next);
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  /** The slots the DOM shows, as of the last commit. */
  const shown = useRef(slots);
  const placedOn = useRef<HTMLDivElement | null>(null);
  /** A skip sent from a swipe, until its track arrives: `from` is the current key it left, `to` the slot it landed on. */
  const pending = useRef<{ from: string; to: string; timer: number } | null>(null);
  const slides = useRef<Animation[]>([]);
  const reduceRef = useRef(reduce);

  // Every commit, before paint: keep the current track's slot on screen.
  useLayoutEffect(() => {
    reduceRef.current = reduce;
    const was = shown.current;
    shown.current = slots;
    if (!el || (el === placedOn.current && keysOf(was) === keysOf(slots))) return;
    placedOn.current = el;
    const centre = slots.findIndex((s) => s.pos === 0);
    const key = slots[centre]?.key;
    if (key === undefined) return;
    const p = pending.current;
    if (p) {
      // A remote skip not landed yet: stay on the slot the swipe went to.
      if (key === p.from) return;
      window.clearTimeout(p.timer);
      pending.current = null;
      place(el, centre);
      return;
    }
    // The new current track was a neighbour (button skip, track end): re-centre, then slide the
    // covers from where they were, on the compositor.
    const came = was.find((s) => s.key === key)?.pos ?? 0;
    const oldKey = was.find((s) => s.pos === 0)?.key;
    const oldIdx = slots.findIndex((s) => s.key === oldKey);
    place(el, centre);
    if (came === 0 || oldIdx < 0 || reduce) return;
    const d = slotLeft(el, centre) - slotLeft(el, oldIdx);
    const { frames, duration } = springFrames(d, 0, 0, { omega: SETTLE_OMEGA });
    const keyframes = frames.map((x) => ({ transform: `translateX(${x}px)` }));
    slides.current.forEach((a) => a.finish());
    slides.current = slotEls(el).flatMap((s) => {
      const layer = s.firstElementChild;
      return layer ? [layer.animate(keyframes, { duration, easing: 'linear' })] : [];
    });
  });

  useEffect(() => {
    if (!el) return;
    let touch: { x: number; y: number; left: number } | null = null;
    /** Scrolled since the last settle. */
    let moving = false;
    /**
     * A finger or wheel moved the strip since the last settle. Only then does landing on a
     * neighbour mean a skip: a resize (rotating the phone) re-snaps the strip too, and WebKit
     * re-snaps to whichever slot is nearest the stale offset, often a neighbour.
     */
    let gesture = false;
    let timer = 0;
    const centreIndex = () => shown.current.findIndex((s) => s.pos === 0);
    /** The slot the strip should rest on: where a swipe landed while its skip is pending, else the current one. */
    const restIndex = () => {
      const p = pending.current;
      const i = p ? shown.current.findIndex((s) => s.key === p.to) : -1;
      return i >= 0 ? i : centreIndex();
    };
    const settle = () => {
      window.clearTimeout(timer);
      if (touch) return;
      moving = false;
      const list = shown.current;
      let at = -1;
      let off = Infinity;
      for (let i = 0; i < list.length; i++) {
        const d = Math.abs(el.scrollLeft - slotLeft(el, i));
        if (d < off) [at, off] = [i, d];
      }
      // Between snap points: the browser is still moving it.
      if (off > 1) return;
      const slot = list[at];
      const user = gesture;
      gesture = false;
      setHeld(null);
      if (!user) {
        // Moved by layout, not by the user: put it back where it belongs, without skipping.
        place(el, restIndex());
        return;
      }
      if (pending.current || !slot || slot.pos === 0) return;
      const from = list[centreIndex()]?.key ?? '';
      pending.current = {
        from,
        to: slot.key,
        timer: window.setTimeout(() => {
          pending.current = null;
          el.scrollTo({ left: slotLeft(el, centreIndex()), behavior: reduceRef.current ? 'instant' : 'smooth' });
        }, PENDING_MS),
      };
      if (slot.pos > 0) transport.next();
      else transport.prevTrack();
    };
    const onTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      touch = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, left: el.scrollLeft } : touch;
      gesture = true;
      slides.current.forEach((a) => a.finish());
      slides.current = [];
      setHeld((h) => h ?? shown.current);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length) return;
      const start = touch;
      const t = e.changedTouches[0];
      touch = null;
      // Nothing before the current slot (first track, or a remote past the restart point): a
      // swipe right restarts the track, like the previous button.
      if (start && t && centreIndex() === 0 && start.left <= 1 && el.scrollLeft <= 1) {
        const dx = t.clientX - start.x;
        if (dx > RESTART_SWIPE && dx > Math.abs(t.clientY - start.y) * 1.5) transport.prev();
      }
      if (!moving) settle();
      else if (!hasScrollEnd) timer = window.setTimeout(settle, SETTLE_MS);
    };
    // A trackpad's horizontal swipe on desktop scrolls the strip with no touch events.
    const onWheel = (e: WheelEvent) => {
      if (e.deltaX !== 0 || e.shiftKey) gesture = true;
    };
    // Slot widths follow the strip's, so a resize leaves the offset stale: re-place it on the slot
    // it was showing before the browser's re-snap can land it on a neighbour.
    let width = el.clientWidth;
    const resize = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      if (!touch) place(el, restIndex());
    });
    resize.observe(el);
    const onScroll = () => {
      moving = true;
      if (hasScrollEnd) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(settle, SETTLE_MS);
    };
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    if (hasScrollEnd) el.addEventListener('scrollend', settle);
    return () => {
      window.clearTimeout(timer);
      resize.disconnect();
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('scrollend', settle);
    };
  }, [el]);

  useEffect(
    () => () => {
      if (pending.current) window.clearTimeout(pending.current.timer);
    },
    [],
  );

  return { slots, scroller: setEl };
}

function buildSlots(current: Entry | null, prev: Entry | null, next: Entry | null): CarouselSlot[] {
  const slots: CarouselSlot[] = [];
  const used = new Set<string>();
  const add = (e: Entry | null, pos: SlotPos) => {
    if (!e) return;
    const key = used.has(e.uid) ? `${e.uid}:${pos}` : e.uid;
    used.add(key);
    slots.push({ key, track: e.track, pos });
  };
  // The current entry first, so it keeps the plain key when a neighbour is the same entry.
  add(current, 0);
  add(prev, -1);
  add(next, 1);
  return slots.sort((a, b) => a.pos - b.pos);
}
