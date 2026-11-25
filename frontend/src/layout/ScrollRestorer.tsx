import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { pageScroller } from './pageScroll';

const positions = new Map<string, number>();
const MAX_FRAMES = 90;
const HOLD_FRAMES = 12;

/**
 * Scroll to y, retrying while async content grows the page tall enough. Keeps holding the
 * position for a few frames after reaching it: a virtual list mounting late scrolls to the
 * offset it saw at render time (0), which would otherwise undo the restore.
 */
function restore(y: number): () => void {
  let frame = 0;
  let held = 0;
  let raf = 0;
  const el = pageScroller();
  const stop = () => cancelAnimationFrame(raf);
  const tick = () => {
    if (Math.abs(el.scrollTop - y) > 2) {
      el.scrollTo(0, y);
      held = 0;
    } else {
      held++;
    }
    if (held < HOLD_FRAMES && frame++ < MAX_FRAMES) raf = requestAnimationFrame(tick);
  };
  tick();
  return stop;
}

/**
 * Back/forward restores the saved page scroll (pageScroll.ts); a push to a new path starts at
 * the top. Replace navigations (query-string updates) keep the position.
 */
export function ScrollRestorer() {
  const location = useLocation();
  const navType = useNavigationType();
  const keyRef = useRef(location.key);
  const pathRef = useRef(location.pathname);

  useEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    const el = pageScroller();
    const onScroll = () => positions.set(keyRef.current, el.scrollTop);
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      history.scrollRestoration = previous;
    };
  }, []);

  useLayoutEffect(() => {
    keyRef.current = location.key;
    const pathChanged = pathRef.current !== location.pathname;
    pathRef.current = location.pathname;

    let cancel: (() => void) | undefined;
    if (navType === 'POP') {
      const y = positions.get(location.key) ?? 0;
      cancel = restore(y);
      const abort = () => cancel?.();
      window.addEventListener('wheel', abort, { once: true, passive: true });
      window.addEventListener('touchstart', abort, { once: true, passive: true });
    } else if (navType === 'PUSH' && pathChanged) {
      const el = pageScroller();
      el.scrollTo(0, 0);
      // A page VirtualList mounting in this commit read the old page's offset at render time and its
      // first row measurements would scroll back to it; the browser's scroll event comes too late,
      // so tell it the new offset now.
      el.dispatchEvent(new Event('scroll'));
    }
    return () => cancel?.();
  }, [location.key, location.pathname, navType]);

  return null;
}
