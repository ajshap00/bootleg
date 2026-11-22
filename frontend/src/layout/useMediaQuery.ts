import { useSyncExternalStore } from 'react';

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', notify);
      return () => mql.removeEventListener('change', notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** True at >= 1024px: desktop layout with sidebar and persistent player bar. */
export function useIsDesktop(): boolean {
  return useMediaQuery('(min-width: 1024px)');
}
