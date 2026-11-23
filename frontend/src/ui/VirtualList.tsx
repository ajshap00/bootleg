import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { Key, ReactNode, RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Virtualizer } from '@tanstack/react-virtual';
import { pageScroller } from '../layout/pageScroll';
import { cn } from './cn';

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Estimated row height in px; rows are measured after render. */
  estimateSize: number;
  renderItem: (item: T, index: number) => ReactNode;
  getKey?: (item: T, index: number) => Key;
  overscan?: number;
  /** 'page' (default): the shell's page scroller (pageScroll.ts). Or a ref to another scrolling container. */
  scrollParent?: 'page' | RefObject<HTMLElement | null>;
  className?: string;
}

/** TanStack Virtual wrapper for long lists. Works with page scroll or a scroll container. */
/**
 * Top of el inside scroller's content. Walks offsetTop (layout only), so an ancestor mid-transform
 * (a page easing in) cannot skew it; falls back to client rects when scroller is not an offsetParent.
 */
function offsetIn(el: HTMLElement, scroller: HTMLElement): number {
  let y = 0;
  let node: HTMLElement | null = el;
  while (node && node !== scroller) {
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  if (node === scroller) return Math.round(y);
  return Math.round(el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop);
}

export function VirtualList<T>({ scrollParent = 'page', ...props }: VirtualListProps<T>) {
  const getScroller = useCallback(
    () => (scrollParent === 'page' ? pageScroller() : scrollParent.current),
    [scrollParent],
  );
  return <ScrollerList {...props} getScroller={getScroller} />;
}

type InnerProps<T> = Omit<VirtualListProps<T>, 'scrollParent'>;

function ScrollerList<T>({ getScroller, ...props }: InnerProps<T> & { getScroller: () => HTMLElement | null }) {
  const parentRef = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  const [scrollerReady, markReady] = useReducer(() => true, false);
  const count = props.items.length;

  // A scroller passed by ref is usually an ancestor, and React attaches ancestor refs after this
  // list's layout effects: the virtualizer's first look finds null and, with nothing re-rendering
  // the list, it would stay empty. Effects run after refs attach, so render once more from here.
  useEffect(() => {
    if (getScroller()) markReady();
  }, [getScroller]);

  // Offset of the list inside the scroller (headers above it); re-measured when anything there resizes.
  useLayoutEffect(() => {
    const el = parentRef.current;
    const scroller = getScroller();
    if (!el || !scroller) return;
    const measure = () => setMargin(offsetIn(el, scroller));
    measure();
    // Measure on the next frame: setting state inside the observer callback can re-trigger it
    // in the same frame ("ResizeObserver loop completed with undelivered notifications").
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    for (const child of scroller.children) ro.observe(child);
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [count, scrollerReady, getScroller]);

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual is used as documented
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: getScroller,
    // Mount at the current offset (as useWindowVirtualizer does), or a back-nav restore gets reset to 0.
    initialOffset: () => getScroller()?.scrollTop ?? 0,
    estimateSize: () => props.estimateSize,
    overscan: props.overscan ?? 8,
    scrollMargin: margin,
    getItemKey: props.getKey ? (i) => props.getKey!(props.items[i] as T, i) : undefined,
  });

  return <Rows {...props} virtualizer={virtualizer} containerRef={parentRef} scrollMargin={margin} />;
}

function Rows<T>({
  items,
  renderItem,
  className,
  virtualizer,
  containerRef,
  scrollMargin,
}: InnerProps<T> & {
  virtualizer: Virtualizer<HTMLElement, Element>;
  containerRef: RefObject<HTMLDivElement | null>;
  scrollMargin: number;
}) {
  return (
    <div ref={containerRef} className={cn('relative w-full', className)} style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((row) => (
        <div
          key={row.key}
          ref={virtualizer.measureElement}
          data-index={row.index}
          className="absolute top-0 left-0 w-full"
          style={{ transform: `translateY(${row.start - scrollMargin}px)` }}
        >
          {renderItem(items[row.index] as T, row.index)}
        </div>
      ))}
    </div>
  );
}
