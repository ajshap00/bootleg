import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useLocation } from 'react-router';
import { pageVariants } from '../design/motion';
import { ScrollRestorer } from './ScrollRestorer';

/**
 * Route wrapper. Deliberately applies no opacity or transform: shared-element
 * artwork (layoutId) lives inside pages and must not sit under a faded parent.
 * Also restores/resets window scroll.
 */
export function PageTransition({ children }: { children: ReactNode }) {
  return (
    <>
      <ScrollRestorer />
      {children}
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
