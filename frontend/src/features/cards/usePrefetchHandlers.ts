import { useRef, useState } from 'react';
import type { PointerEvent, RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { usePrefetchOnVisible } from '../../api/queries';

const noHover = () => typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches;

/** Prefetch on mouse hover (desktop) and once when scrolled into view (touch). */
export function usePrefetchHandlers(run: (qc: QueryClient) => void): {
  ref: RefObject<HTMLAnchorElement | null>;
  onPointerEnter: (e: PointerEvent) => void;
} {
  const qc = useQueryClient();
  const ref = useRef<HTMLAnchorElement | null>(null);
  const [touch] = useState(noHover);
  usePrefetchOnVisible(ref, () => run(qc), touch);
  return {
    ref,
    onPointerEnter: (e) => {
      if (e.pointerType === 'mouse') run(qc);
    },
  };
}
