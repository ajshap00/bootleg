import { useEffect, useId, useLayoutEffect, useRef } from 'react';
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
 *
 * A push drops the browser's forward entries. So when the page has real forward history (the user
 * went back, then opened an overlay) and the entry behind is this app's, overlays push nothing:
 * a back closes the top one and steps forward again onto the page (both pops stopped before the
 * router). This needs the Navigation API to see the forward entries; without it (and on iOS, see
 * IOS) the push stays.
 *
 * Closing an overlay leaves its entry ahead as forward history; forward onto it reopens the
 * overlay when it registered a way to (Now Playing). A sheet's stale entry steps back instead.
 */

type AppRouter = ReturnType<typeof createBrowserRouter>;
interface Closer {
  close: () => void;
  /** Key in `reopeners`, kept on the overlay's entry so forward onto it can reopen it. */
  reopen?: string;
}

const DEPTH_KEY = 'bootlegOverlay';
const REOPEN_KEY = 'bootlegReopen';

const closers: Closer[] = [];
const reopeners = new Map<string, () => void>();
/** Forward reopened an overlay; its hook registers it on the entry already showing. */
let reopening = false;
let reopenTimer: number | undefined;
/** A history.go() issued here whose popstate has not arrived yet. */
let traversing = false;
/** A router navigation waiting for the overlay entries to be lifted (or for it to finish). */
let pendingNav: (() => Promise<void>) | null = null;
let navigating = false;
let scheduled = false;

type HistoryState = { key?: string; [DEPTH_KEY]?: number; [REOPEN_KEY]?: string } | null;
const state = () => window.history.state as HistoryState;
const depth = () => state()?.[DEPTH_KEY] ?? 0;
/** Router key of the page under the overlay entries (they copy it); popstates within it are ours. */
let baseKey: string | undefined;
let knownDepth = 0;

/** The part of the Navigation API used here (not in every browser, nor yet in lib.dom). */
interface NavEntry {
  key: string;
  index: number;
  sameDocument: boolean;
}
const navigationApi = () =>
  (window as unknown as { navigation?: { currentEntry: NavEntry | null; entries: () => NavEntry[] } }).navigation;
/** Navigation API keys of the overlay entries pushed here: one left ahead is not real forward history. */
const pushedKeys = new Set<string>();
/** Index of the page's entry while the open overlays hold no entries of their own; else null. */
let entrylessAt: number | null = null;

/**
 * iOS edge swipe back shows the previous page sliding in before the step forward would bring this
 * one back, so there overlays always push (as before; forward history is dropped). Not checked on
 * a real device: remove this to try the forward-keeping mode on iPhone.
 */
const IOS =
  typeof navigator !== 'undefined' &&
  (/iPhone|iPod|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/** The page's entry index when it has real forward history and an in-app entry behind; else null. */
function forwardKeepingIndex(): number | null {
  if (IOS) return null;
  const nav = navigationApi();
  const cur = nav?.currentEntry;
  if (!nav || !cur) return null;
  const entries = nav.entries();
  if (!entries[cur.index - 1]?.sameDocument) return null;
  return entries.slice(cur.index + 1).some((e) => !pushedKeys.has(e.key)) ? cur.index : null;
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(reconcile);
}

function reconcile() {
  scheduled = false;
  if (traversing || navigating || reopening) return;
  const have = depth();
  const want = pendingNav ? 0 : closers.length;
  if (want === 0) entrylessAt = null;
  if (want > have) {
    if (have === 0) {
      entrylessAt ??= forwardKeepingIndex();
      if (entrylessAt !== null) return;
      baseKey = state()?.key;
    }
    for (let d = have + 1; d <= want; d++) {
      window.history.pushState({ ...state(), [DEPTH_KEY]: d, [REOPEN_KEY]: closers[d - 1]?.reopen }, '');
      const key = navigationApi()?.currentEntry?.key;
      if (key) pushedKeys.add(key);
    }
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
    if (entrylessAt !== null) {
      const at = navigationApi()?.currentEntry?.index;
      if (traversing) {
        // Back on the page's entry after a back closed an overlay.
        traversing = false;
        e.stopImmediatePropagation();
      } else if (at !== undefined && at < entrylessAt && closers.length > 0) {
        // Back: close the top overlay and return to the page, which never left.
        e.stopImmediatePropagation();
        closers.pop()?.close();
        traversing = true;
        window.history.go(entrylessAt - at);
      } else {
        // Forward (or a jump): a real navigation; the overlays close and the router takes it.
        for (const c of closers.splice(0).reverse()) c.close();
        entrylessAt = null;
      }
      schedule();
      return;
    }
    const d = depth();
    const ownPop = state()?.key === baseKey && (knownDepth > 0 || d > 0);
    knownDepth = d;
    if (traversing) {
      traversing = false;
    } else {
      // The user went back (or forward): close what sat above the entry now showing.
      for (const c of closers.splice(d).reverse()) c.close();
      // Forward onto the entry of an overlay closed earlier: open it again rather than step back.
      const reopen = d === closers.length + 1 ? reopeners.get(state()?.[REOPEN_KEY] ?? '') : undefined;
      if (reopen) {
        reopening = true;
        // Should the overlay not open after all, its stale entry is lifted as usual.
        reopenTimer = window.setTimeout(() => {
          reopening = false;
          schedule();
        }, 500);
        reopen();
      }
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
 * panel that stays mounted for its exit animation. With onReopen, browser forward onto the entry
 * of the closed overlay calls it (keep the hook mounted while closed).
 */
export function useBackToClose(open: boolean, onClose: () => void, onReopen?: () => void) {
  const id = useId();
  const onCloseRef = useRef(onClose);
  const onReopenRef = useRef(onReopen);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    onReopenRef.current = onReopen;
  });
  const canReopen = !!onReopen;
  useEffect(() => {
    if (!canReopen) return;
    reopeners.set(id, () => onReopenRef.current?.());
    return () => {
      reopeners.delete(id);
    };
  }, [id, canReopen]);
  useEffect(() => {
    if (!open) return;
    const closer: Closer = { close: () => onCloseRef.current(), reopen: canReopen ? id : undefined };
    closers.push(closer);
    if (reopening) {
      reopening = false;
      window.clearTimeout(reopenTimer);
    }
    schedule();
    return () => {
      const i = closers.indexOf(closer);
      if (i >= 0) closers.splice(i, 1);
      schedule();
    };
  }, [open, id, canReopen]);
}

/** Router navigations (links, navigate()) wait until the overlay entries are off the stack. */
export function installBackToClose(router: AppRouter) {
  const navigate = router.navigate;
  router.navigate = ((...args: Parameters<AppRouter['navigate']>) => {
    if (typeof args[0] === 'number') return navigate(...args);
    if (depth() === 0 && !traversing && !pendingNav && !navigating) {
      if (entrylessAt === null) return navigate(...args);
      // The push drops the forward history the open overlays kept: they take entries again.
      return navigate(...args).then(() => {
        entrylessAt = null;
        schedule();
      });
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
