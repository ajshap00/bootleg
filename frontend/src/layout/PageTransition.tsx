import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useLocation } from 'react-router';
import { pageVariants } from '../design/motion';
import { ScrollRestorer } from './ScrollRestorer';

/**
 * Route wrapper. Applies no opacity or transform. Restores/resets window scroll.
 */
export function PageTransition({ children }: { children: ReactNode }) {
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
