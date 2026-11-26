import { useEffect } from 'react';
import { prepareStream } from './engine';
import { createLimiter } from './limit';

/** Wait this long after the list settles, so a list still loading or a page passed through costs nothing. */
const SETTLE_MS = 400;

/** Shared by every list: on-screen prefetch runs two at a time, however fast pages change. */
const limit = createLimiter(2);

/** Save-Data is not in the DOM lib types. */
const saveData = (): boolean =>
  (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/**
 * Prepare the first `count` tracks of a list on screen (by videoId), so their first play starts
 * fast; resolve-on-play ids get their match search done too. Already prepared ids are skipped by
 * prepareStream's own dedupe. Nothing new starts once the list unmounts or changes.
 */
export function usePrepareFirst(videoIds: readonly string[], count = 8): void {
  const key = [...new Set(videoIds)].slice(0, count).join('\n');
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (document.hidden || saveData()) return;
      for (const id of key.split('\n')) {
        limit.run(() => (cancelled || document.hidden ? undefined : prepareStream(id)));
      }
    }, SETTLE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [key]);
}
