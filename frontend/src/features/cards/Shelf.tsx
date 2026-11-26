import { Children, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { Pressable } from '../../ui/Pressable';
import { SkeletonCard } from '../../ui/Skeleton';
import { fade, useIsReducedMotion } from '../../design/motion';
import { cn } from '../../ui/cn';

const ITEM_WIDTH = 'w-36 sm:w-40 lg:w-44';
/** Desktop: the right edge fades out while more cards lie past it; scrolled to the end, it is crisp. */
const SHELF_FADE =
  'lg:[-webkit-mask-image:linear-gradient(to_right,black_90%,transparent)] lg:[mask-image:linear-gradient(to_right,black_90%,transparent)]';

function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={dir === 'left' ? 'm15 5-7 7 7 7' : 'm9 5 7 7-7 7'} />
    </svg>
  );
}

export interface ShelfProps {
  title: string;
  /** Unread count shown as an accent pill after the title (hidden at 0). */
  badge?: number;
  /** Optional "See all" slot, e.g. a link. */
  seeAll?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Horizontal gutter classes; pages with a wider desktop gutter pass `px-4 lg:px-8`. */
  gutter?: string;
  /** Show children as a wrapping grid instead of a scroller. */
  expanded?: boolean;
  /** Scroller item width classes, for shelves with larger cards. */
  itemWidth?: string;
}

/** Titled horizontal scroller: snap, momentum, hover arrows on desktop. */
export function Shelf({ title, badge = 0, seeAll, children, className, gutter = 'px-4', expanded = false, itemWidth = ITEM_WIDTH }: ShelfProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const reduce = useIsReducedMotion();
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setEdges((p) => (p.left === left && p.right === right ? p : { left, right }));
  }, []);

  useEffect(() => {
    measure();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, children]);

  const scrollBy = (dir: -1 | 1) => {
    const el = scroller.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: reduce ? 'auto' : 'smooth' });
  };

  const arrow = (dir: 'left' | 'right', visible: boolean) => (
    <Pressable
      aria-label={dir === 'left' ? 'Scroll left' : 'Scroll right'}
      tabIndex={visible ? 0 : -1}
      onClick={() => scrollBy(dir === 'left' ? -1 : 1)}
      className={cn(
        'absolute top-[calc(var(--shelf-art,5.5rem)-1.375rem)] z-10 hidden size-11 items-center justify-center rounded-full bg-elevated/90 text-fg shadow-lg ring-1 ring-white/10 transition-opacity duration-200 lg:flex',
        dir === 'left' ? 'left-2' : 'right-2',
        visible ? 'opacity-0 group-hover/shelf:opacity-100 focus-visible:opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      <Chevron dir={dir} />
    </Pressable>
  );

  return (
    <section className={cn('group/shelf flex flex-col gap-3', className)}>
      <div className={cn('flex min-h-11 items-center justify-between gap-3', gutter)}>
        <h2 className="flex min-w-0 items-center gap-2 text-heading font-bold text-fg">
          <span className="truncate">{title}</span>
          {badge > 0 && (
            <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-micro font-bold text-on-accent tabular">
              <span className="sr-only">, </span>
              {badge}
              <span className="sr-only"> new</span>
            </span>
          )}
        </h2>
        {seeAll && <div className="flex shrink-0 items-center gap-2 text-caption font-semibold text-fg-2">{seeAll}</div>}
      </div>
      {expanded ? (
        <motion.div
          key="grid"
          initial={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
          animate={reduce ? { opacity: 1, transition: fade } : { opacity: 1, height: 'auto', transition: fade }}
          style={{ overflow: 'hidden' }}
          onAnimationComplete={(d) => {
            const el = grid.current;
            if (el && typeof d === 'object' && 'height' in d) el.style.overflow = 'visible';
          }}
          ref={grid}
          className={cn('grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 lg:gap-x-4', gutter)}
        >
          {Children.map(children, (child) => (
            <div className="min-w-0">{child}</div>
          ))}
        </motion.div>
      ) : (
      <div className="relative">
        {arrow('left', edges.left)}
        {arrow('right', edges.right)}
        <div
          ref={scroller}
          onScroll={measure}
          className={cn('no-scrollbar -mt-2 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overscroll-x-contain pt-2 pb-1 [-webkit-overflow-scrolling:touch] lg:gap-4', gutter, gutter.includes('lg:px-8') && 'lg:scroll-px-8', edges.right && SHELF_FADE)}
        >
          {Children.map(children, (child) => (
            <div className={cn('shrink-0 snap-start', itemWidth)}>{child}</div>
          ))}
        </div>
      </div>
      )}
    </section>
  );
}

/** Shelf-shaped placeholder: same header height, same item widths. */
export function ShelfSkeleton({ count = 8, round }: { count?: number; round?: boolean }) {
  return (
    <div className="flex flex-col gap-3" aria-hidden="true">
      <div className="flex min-h-11 items-end px-4">
        <div className="h-5 w-40 rounded-sm bg-surface-high" />
      </div>
      <div className="no-scrollbar flex gap-3 overflow-hidden px-4 pb-1 lg:gap-4">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className={cn('shrink-0', ITEM_WIDTH)}>
            <SkeletonCard round={round} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Grid placeholder matching the card grid used on search/artist pages. */
export function CardGridSkeleton({ count = 12, round }: { count?: number; round?: boolean }) {
  return (
    <div className="grid grid-cols-2 gap-4 px-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <SkeletonCard key={i} round={round} />
      ))}
    </div>
  );
}
