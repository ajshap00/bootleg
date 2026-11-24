import { Fragment } from 'react';
import type { ReactNode, RefObject } from 'react';
import { motion, useScroll, useTransform } from 'motion/react';
import { useIsReducedMotion } from '../design/motion';
import { pageScrollRef } from '../layout/pageScroll';
import { IconButton } from './IconButton';

export interface CollapsingHeaderProps {
  title: string;
  subtitle?: string;
  /** Inline node after the expanded title, e.g. <ExplicitBadge/>. */
  titleBadge?: ReactNode;
  /** Big artwork shown while expanded (usually <Artwork/>). */
  artwork?: ReactNode;
  /** Buttons shown on the right of the compact bar. */
  actions?: ReactNode;
  onBack?: () => void;
  /** Scroll distance in px over which the header collapses. */
  collapseDistance?: number;
  /** Scroll container; defaults to the shell's page scroller. */
  scrollContainer?: RefObject<HTMLElement | null>;
  /** Content placed under the title in the expanded header (play buttons, meta). */
  children?: ReactNode;
}

const BAR_H = 52;

/**
 * Large artwork header that collapses into a compact sticky bar while scrolling.
 * Every animated property is transform or opacity.
 */
export function CollapsingHeader({
  title,
  subtitle,
  titleBadge,
  artwork,
  actions,
  onBack,
  collapseDistance = 240,
  scrollContainer,
  children,
}: CollapsingHeaderProps) {
  const reduce = useIsReducedMotion();
  const { scrollY } = useScroll({ container: scrollContainer ?? pageScrollRef });
  const d = collapseDistance;

  const artScale = useTransform(scrollY, [0, d], [1, reduce ? 1 : 0.72]);
  const artOpacity = useTransform(scrollY, [0, d * 0.7], [1, 0]);
  const artY = useTransform(scrollY, [0, d], [0, reduce ? 0 : d * 0.25]);
  const titleOpacity = useTransform(scrollY, [d * 0.35, d * 0.75], [1, 0]);
  const barBg = useTransform(scrollY, [d * 0.6, d], [0, 1]);
  const barTitle = useTransform(scrollY, [d * 0.8, d], [0, 1]);
  const barTitleY = useTransform(scrollY, [d * 0.8, d], [reduce ? 0 : 8, 0]);

  return (
    <Fragment>
      {/* Sibling of the expanded header, not nested: a sticky child unsticks once its parent scrolls away. */}
      <div
        className="sticky top-0 z-sticky flex items-center gap-1 px-2"
        style={{ height: `calc(${BAR_H}px + var(--safe-top))`, paddingTop: 'var(--safe-top)', marginBottom: `calc(-1 * (${BAR_H}px + var(--safe-top)))` }}
      >
        <motion.div
          aria-hidden="true"
          className="glass absolute inset-0 border-b border-[var(--glass-edge)]"
          style={{ opacity: barBg }}
        />
        <div className="relative z-10 flex size-11 items-center justify-center">
          {onBack && <IconButton icon="chevron-left" label="Back" variant="filled" onClick={onBack} />}
        </div>
        <motion.p
          className="relative z-10 min-w-0 flex-1 truncate text-center text-sub font-bold text-fg"
          style={{ opacity: barTitle, y: barTitleY }}
        >
          {title}
        </motion.p>
        <div className="relative z-10 flex min-w-11 justify-end">{actions}</div>
      </div>

      <div
        className="flex flex-col items-center px-6 pb-6 text-center"
        style={{
          paddingTop: `calc(${BAR_H}px + var(--safe-top) + 12px)`,
          background: 'linear-gradient(to bottom, rgb(var(--accent-rgb) / 0.32), transparent 92%)',
        }}
      >
        {artwork && (
          <motion.div
            // The shadow sits on the art itself so it follows the art's own radius (round, md or lg).
            className="w-[min(62vw,260px)] *:shadow-[0_24px_60px_rgb(0_0_0/0.5)]"
            style={{ scale: artScale, opacity: artOpacity, y: artY, transformOrigin: 'center top' }}
          >
            {artwork}
          </motion.div>
        )}
        <motion.div className="mt-5 w-full" style={{ opacity: titleOpacity }}>
          <h1 className={`line-clamp-2 font-extrabold text-balance text-fg ${title.length > 40 ? 'text-sub' : 'text-title'}`}>
            {title}
            {titleBadge && <span className="ml-2 inline-flex align-middle">{titleBadge}</span>}
          </h1>
          {subtitle && <p className="mt-1 text-body text-fg-2">{subtitle}</p>}
        </motion.div>
        {children}
      </div>
    </Fragment>
  );
}
