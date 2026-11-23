import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useLocation, useNavigationType } from 'react-router';
import { noteNavigation, pageVariants } from '../design/motion';
import { ScrollRestorer } from './ScrollRestorer';

/**
 * Route wrapper. Deliberately applies no opacity or transform: shared-element
 * artwork (layoutId) lives inside pages and must not sit under a faded parent.
 * Also restores/resets window scroll.
 */
export function PageTransition({ children }: { children: ReactNode }) {
  const { key } = useLocation();
  const pop = useNavigationType() === 'POP';
  // During render, so the page below sees this navigation's start time on its first render.
  noteNavigation(key, pop);
  return (
    <>
      {children}
      {/* After the page: its layout effect must run after the page's, because a window
          VirtualList scrolls to its render-time offset (0 on back-nav) when it mounts. */}
      <ScrollRestorer />
    </>
  );
}

/**
 * Opacity-only fade-in for the non-shared parts of a page. Re-keys on route
 * change. Never wrap artwork that carries a layoutId in this.
 */
export function PageSection({ children, className }: { children: ReactNode; className?: string }) {
  const { pathname } = useLocation();
  return (
    <motion.div key={pathname} className={className} variants={pageVariants()} initial="initial" animate="animate">
      {children}
    </motion.div>
  );
}
