import { useLayoutEffect, useRef, useState } from 'react';
import type { Key, ReactNode, RefObject } from 'react';
import { useVirtualizer, useWindowVirtualizer } from '@tanstack/react-virtual';
import type { Virtualizer } from '@tanstack/react-virtual';
import { cn } from './cn';

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Estimated row height in px; rows are measured after render. */
  estimateSize: number;
  renderItem: (item: T, index: number) => ReactNode;
  getKey?: (item: T, index: number) => Key;
  overscan?: number;
  /** 'window' (default) or a ref to the scrolling container element. */
  scrollParent?: 'window' | RefObject<HTMLElement | null>;
  className?: string;
}

/** TanStack Virtual wrapper for long lists. Works with page scroll or a scroll container. */
export function VirtualList<T>({ scrollParent = 'window', ...props }: VirtualListProps<T>) {
  return scrollParent === 'window' ? (
    <WindowList {...props} />
  ) : (
    <ElementList {...props} scrollRef={scrollParent} />
  );
}

type InnerProps<T> = Omit<VirtualListProps<T>, 'scrollParent'>;

function WindowList<T>(props: InnerProps<T>) {
  const parentRef = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);

  const count = props.items.length;

  useLayoutEffect(() => {
    const el = parentRef.current;
    if (!el) return;
    const measure = () => setMargin(Math.round(el.getBoundingClientRect().top + window.scrollY));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    ro.observe(el);
    return () => ro.disconnect();
  }, [count]);

  const virtualizer = useWindowVirtualizer({
    count: props.items.length,
    estimateSize: () => props.estimateSize,
    overscan: props.overscan ?? 8,
    scrollMargin: margin,
    getItemKey: props.getKey ? (i) => props.getKey!(props.items[i] as T, i) : undefined,
  });

  return <Rows {...props} virtualizer={virtualizer} containerRef={parentRef} scrollMargin={margin} />;
}

function ElementList<T>({ scrollRef, ...props }: InnerProps<T> & { scrollRef: RefObject<HTMLElement | null> }) {
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual is used as documented
  const virtualizer = useVirtualizer({
    count: props.items.length,
    estimateSize: () => props.estimateSize,
    overscan: props.overscan ?? 8,
    getScrollElement: () => scrollRef.current,
    getItemKey: props.getKey ? (i) => props.getKey!(props.items[i] as T, i) : undefined,
  });

  return <Rows {...props} virtualizer={virtualizer} scrollMargin={0} />;
}

function Rows<T>({
  items,
  renderItem,
  className,
  virtualizer,
  containerRef,
  scrollMargin,
}: InnerProps<T> & {
  virtualizer: Virtualizer<Window, Element> | Virtualizer<HTMLElement, Element>;
  containerRef?: RefObject<HTMLDivElement | null>;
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
