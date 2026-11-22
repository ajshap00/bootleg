import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';

const positions = new Map<string, number>();
const MAX_FRAMES = 90;

/** Scroll to y, retrying while async content grows the page tall enough. */
function restore(y: number): () => void {
  let frame = 0;
  let raf = 0;
  const stop = () => cancelAnimationFrame(raf);
  const tick = () => {
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) > 2 && frame++ < MAX_FRAMES) raf = requestAnimationFrame(tick);
  };
  tick();
  return stop;
}

/**
 * Back/forward restores the saved window scroll; a push to a new path starts at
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
    const onScroll = () => positions.set(keyRef.current, window.scrollY);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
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
      window.scrollTo(0, 0);
    }
    return () => cancel?.();
  }, [location.key, location.pathname, navType]);

  return null;
}
