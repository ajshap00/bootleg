import { useEffect, useLayoutEffect, useRef } from 'react';
import type { createBrowserRouter } from 'react-router';

/**
 * Browser back (iOS edge swipe, Android back) closes the top overlay (Now Playing, a sheet) instead
 * of leaving the page under it. Each open overlay owns one extra history entry: a copy of the page's
 * entry (same URL, same react-router key and idx) marked with its depth. The router never sees these
 * entries: their popstates are stopped before it, so nothing re-renders as a page change.
 *
 * One module owns the entries because history.back() is asynchronous while pushes are not: hooks only
 * register, and a microtask brings the entry count in line with the open overlays (so a sheet that
 * swaps for another in one tick reuses the entry). A router navigation first lifts every overlay
 * entry, then runs on the page's own entry, so no dead entry is left behind it.
 */

type AppRouter = ReturnType<typeof createBrowserRouter>;
interface Closer {
  close: () => void;
}

const DEPTH_KEY = 'bootlegOverlay';

const closers: Closer[] = [];
/** A history.go() issued here whose popstate has not arrived yet. */
let traversing = false;
/** A router navigation waiting for the overlay entries to be lifted (or for it to finish). */
let pendingNav: (() => Promise<void>) | null = null;
let navigating = false;
let scheduled = false;

type HistoryState = { key?: string; [DEPTH_KEY]?: number } | null;
const state = () => window.history.state as HistoryState;
const depth = () => state()?.[DEPTH_KEY] ?? 0;
/** Router key of the page under the overlay entries (they copy it); popstates within it are ours. */
let baseKey: string | undefined;
let knownDepth = 0;

function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(reconcile);
}

function reconcile() {
  scheduled = false;
  if (traversing || navigating) return;
  const have = depth();
  const want = pendingNav ? 0 : closers.length;
  if (want > have) {
    if (have === 0) baseKey = state()?.key;
    for (let d = have + 1; d <= want; d++) window.history.pushState({ ...state(), [DEPTH_KEY]: d }, '');
  } else if (want < have) {
    traversing = true;
    window.history.go(want - have);
  } else if (pendingNav) {
    const run = pendingNav;
    pendingNav = null;
    navigating = true;
    void run().finally(() => {
      navigating = false;
      schedule();
    });
  }
  knownDepth = depth();
}

window.addEventListener(
  'popstate',
  (e) => {
    const ownPop = knownDepth > 0 && state()?.key === baseKey;
    const d = depth();
    knownDepth = d;
    if (traversing) {
      traversing = false;
    } else {
      // The user went back (or forward): close what sat above the entry now showing.
      for (const c of closers.splice(d).reverse()) c.close();
    }
    // Registered at import, before the router listens: it, ScrollRestorer and the slide logic in
    // navTransition.ts never see a pop that only moved between this page's overlay entries.
    if (ownPop) e.stopImmediatePropagation();
    schedule();
  },
  { capture: true },
);

/**
 * While `open`, browser back calls onClose (and only that). Closing by any other means removes the
 * overlay's history entry again. Mount it where `open` drops as soon as closing starts, not in a
 * panel that stays mounted for its exit animation.
 */
export function useBackToClose(open: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const closer: Closer = { close: () => onCloseRef.current() };
    closers.push(closer);
    schedule();
    return () => {
      const i = closers.indexOf(closer);
      if (i >= 0) closers.splice(i, 1);
      schedule();
    };
  }, [open]);
}

/** Router navigations (links, navigate()) wait until the overlay entries are off the stack. */
export function installBackToClose(router: AppRouter) {
  const navigate = router.navigate;
  router.navigate = ((...args: Parameters<AppRouter['navigate']>) => {
    if (typeof args[0] === 'number' || (depth() === 0 && !traversing && !pendingNav && !navigating)) {
      return navigate(...args);
    }
    return new Promise<void>((resolve, reject) => {
      // A newer navigation supersedes one still waiting.
      pendingNav = () => navigate(...args).then(resolve, reject);
      schedule();
    });
  }) as AppRouter['navigate'];
  // A reload while an overlay was open lands on its stale entry.
  schedule();
}
