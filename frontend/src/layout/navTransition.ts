import { useContext, useLayoutEffect } from 'react';
import { UNSAFE_ViewTransitionContext } from 'react-router';
import type { To, createBrowserRouter } from 'react-router';
import { popSlide, pushSlide } from './nav';
import type { NavSlide } from './nav';

type AppRouter = ReturnType<typeof createBrowserRouter>;

const DESKTOP = '(min-width: 1024px)';
/** A touch starting this close to the left edge can be iOS's swipe-back. */
const EDGE_PX = 30;
const EDGE_SWIPE_PX = 40;
/** How long after such a swipe a popstate counts as the browser's own animated back. */
const EDGE_WINDOW_MS = 1200;
/** A native back's popstate disables the view transition react-router starts right after it. */
const SKIP_WINDOW_MS = 600;

/** Slide for the navigation now committing; applied to <html data-nav> while its view transition runs. */
let pending: NavSlide = 'none';
/** History entries (by location key) that were opened with a slide, so back/forward can mirror it. */
const slidIn = new Set<string>();

/** True while a page slide is running: page-level enter animations stay off so the incoming page shows at once. */
export function isSliding(): boolean {
  return document.documentElement.dataset.nav === 'push' || document.documentElement.dataset.nav === 'back';
}

function targetPath(to: To | null, current: string): string {
  if (to === null) return current;
  const path = typeof to === 'string' ? to : (to.pathname ?? '');
  if (path === '' || path.startsWith('?') || path.startsWith('#')) return current;
  return new URL(path, `${window.location.origin}${current.endsWith('/') ? current : `${current}/`}`).pathname;
}

const historyIdx = (): number | null => (window.history.state as { idx?: number } | null)?.idx ?? null;

/**
 * iOS-style page slides through the View Transitions API (react-router's `viewTransition`).
 * Every link and navigate() goes through router.navigate, so this turns the option on for pushes
 * to detail screens (pushSlide) unless the caller passed `viewTransition` itself (the tab bar and
 * sidebar pass false). Back/forward steps get a transition from react-router for paths that slid
 * before; `pending` decides whether it actually slides. Without the API nothing changes.
 */
export function installNavTransitions(router: AppRouter) {
  if (typeof document.startViewTransition !== 'function') return;
  const desktop = window.matchMedia(DESKTOP);

  const navigate = router.navigate;
  router.navigate = ((to: number | To | null, opts?: { replace?: boolean; viewTransition?: boolean }) => {
    if (typeof to === 'number') return navigate(to);
    const from = router.state.location.pathname;
    const viewTransition =
      opts?.viewTransition ?? (!opts?.replace && pushSlide(from, targetPath(to, from), desktop.matches) !== 'none');
    return navigate(to, { ...opts, viewTransition });
  }) as AppRouter['navigate'];

  // iOS Safari's own edge-swipe back already animates the page away; sliding again on the popstate
  // that follows plays the transition twice. Skip the slide when the browser says it animated
  // (`hasUAVisualTransition`), or right after a rightward swipe that started at the left edge.
  let uaAnimated = false;
  // Set at popstate time (the swipe flags are fresh then); react-router starts its transition right after.
  let skipUntil = 0;
  let edgeSwipeAt = 0;
  let edgeStart: { x: number; y: number } | null = null;
  window.addEventListener(
    'popstate',
    (e) => {
      uaAnimated = (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition === true;
      if (nativeBack()) skipUntil = performance.now() + SKIP_WINDOW_MS;
    },
    { capture: true },
  );
  window.addEventListener(
    'touchstart',
    (e) => {
      const t = e.touches[0];
      edgeStart = t && e.touches.length === 1 && t.clientX < EDGE_PX ? { x: t.clientX, y: t.clientY } : null;
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    'touchend',
    (e) => {
      const t = e.changedTouches[0];
      if (
        edgeStart &&
        t &&
        t.clientX - edgeStart.x > EDGE_SWIPE_PX &&
        Math.abs(t.clientY - edgeStart.y) < t.clientX - edgeStart.x
      ) {
        edgeSwipeAt = performance.now();
      }
      edgeStart = null;
    },
    { capture: true, passive: true },
  );
  // iOS cancels the page's touch when its own swipe-back takes over.
  window.addEventListener(
    'touchcancel',
    () => {
      if (edgeStart) edgeSwipeAt = performance.now();
      edgeStart = null;
    },
    { capture: true, passive: true },
  );
  const nativeBack = () => uaAnimated || edgeStart !== null || performance.now() - edgeSwipeAt < EDGE_WINDOW_MS;

  // After iOS's own swipe-back the previous page is already on screen. A view transition would
  // still freeze on a snapshot of the page being left (the flash back), so skip it entirely: run the
  // DOM update at once and hand react-router an already-finished transition.
  const start = document.startViewTransition.bind(document);
  document.startViewTransition = ((arg?: ViewTransitionUpdateCallback | StartViewTransitionOptions) => {
    const skip = performance.now() < skipUntil;
    skipUntil = 0;
    if (!skip) return start(arg as ViewTransitionUpdateCallback);
    const update = typeof arg === 'function' ? arg : arg?.update;
    const done = Promise.resolve().then(() => update?.());
    return {
      ready: Promise.reject(new DOMException('Skipped', 'AbortError')).catch(() => undefined) as Promise<undefined>,
      finished: done.then(() => undefined),
      updateCallbackDone: done.then(() => undefined),
      skipTransition() {},
      types: new Set<string>(),
    } as unknown as ViewTransition;
  }) as typeof document.startViewTransition;

  let last = router.state.location;
  let lastIdx = historyIdx();
  router.subscribe((state, { viewTransitionOpts }) => {
    const next = state.location;
    if (next.key === last.key) return;
    const idx = historyIdx();
    if (state.historyAction === 'POP') {
      const back = idx !== null && lastIdx !== null && idx < lastIdx;
      pending = nativeBack() ? 'none' : popSlide(back, slidIn.has(back ? last.key : next.key));
      uaAnimated = false;
      edgeSwipeAt = 0;
    } else if (viewTransitionOpts) {
      pending = pushSlide(last.pathname, next.pathname, desktop.matches);
      if (pending === 'none') pending = 'push';
      slidIn.add(next.key);
    } else {
      pending = 'none';
      // A replace (query-string update) keeps the history entry, so it keeps the way that entry slid in.
      if (state.historyAction === 'REPLACE' && slidIn.has(last.key)) slidIn.add(next.key);
    }
    last = next;
    lastIdx = idx;
  });
}

/**
 * Mirrors react-router's view transition state onto <html data-nav>, which names the sliding page
 * and the still chrome and picks the keyframes (tokens.css). Set before the old page is captured,
 * removed when the transition ends, so at rest nothing carries a view-transition-name.
 */
export function useNavTransitionAttr() {
  const { isTransitioning } = useContext(UNSAFE_ViewTransitionContext);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (isTransitioning) root.dataset.nav = pending;
    else delete root.dataset.nav;
  }, [isTransitioning]);
}
