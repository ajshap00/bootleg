import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useLocation, useNavigationType } from 'react-router';
import { PAGE_RISE, TAB_RISE, pageEnter, pageFade, pageVariants, useIsReducedMotion } from '../design/motion';
import { NAV_ITEMS, SECONDARY_NAV_ITEMS } from './nav';
import { isSliding } from './navTransition';
import { ScrollRestorer } from './ScrollRestorer';

const TAB_ROOTS = new Set([...NAV_ITEMS, ...SECONDARY_NAV_ITEMS].map((i) => i.to));

/**
 * Route wrapper. Eases each new path in on one persistent element (no remount, no exit, so the
 * page is interactive at once). A push rises and fades; a tab switch rises a little; back
 * navigation only fades, which keeps transforms off the scroll-restore path. Query-string updates do not animate.
 * Where the View Transitions API runs a page slide instead, this enter is skipped.
 * Restores/resets page scroll.
 */
export function PageTransition({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const navType = useNavigationType();
  const reduce = useIsReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const pathRef = useRef(pathname);
  const running = useRef<Animation | null>(null);

  // Layout effect: the first keyframe applies before paint, so the new page never flashes in at rest.
  // Only a new path restarts the enter; a replace on the same path (Search writing its query
  // string) leaves it running. Plain WAAPI with fill "none": at rest the wrapper carries no inline
  // opacity or transform (an identity transform would still trap fixed descendants).
  useLayoutEffect(() => {
    if (pathRef.current === pathname) return;
    pathRef.current = pathname;
    const el = ref.current;
    if (!el?.animate) return;
    running.current?.cancel();
    // A view-transition slide (navTransition.ts) already moves the page; an enter on top would blank it.
    if (isSliding()) return;
    const tab = TAB_ROOTS.has(pathname);
    const rise = reduce || navType === 'POP' ? 0 : tab ? TAB_RISE : PAGE_RISE;
    const t = rise && !tab ? pageEnter : pageFade;
    running.current = el.animate(
      rise
        ? { opacity: [0, 1], transform: [`translateY(${rise}px)`, 'none'] }
        : { opacity: [0, 1] },
      { duration: t.duration * 1000, easing: `cubic-bezier(${t.ease.join(',')})` },
    );
  }, [pathname, navType, reduce]);

  useLayoutEffect(() => () => running.current?.cancel(), []);

  return (
    <>
      <div ref={ref}>{children}</div>
      {/* After the page: its layout effect must run after the page's, because a page
          VirtualList scrolls to its render-time offset (0 on back-nav) when it mounts. */}
      <ScrollRestorer />
    </>
  );
}

/**
 * Opacity-only fade-in for page content. Re-keys on route change.
 */
export function PageSection({ children, className }: { children: ReactNode; className?: string }) {
  const { pathname } = useLocation();
  return (
    <motion.div key={pathname} className={className} variants={pageVariants()} initial="initial" animate="animate">
      {children}
    </motion.div>
  );
}
