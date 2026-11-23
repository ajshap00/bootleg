import { useEffect, useState } from 'react';
import { useDownloads } from './store';
import type { DownloadedCollection } from './store';

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(0, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 100 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** Downloaded collections, newest first. */
export function useDownloadedCollections(): DownloadedCollection[] {
  const collections = useDownloads((s) => s.collections);
  return Object.values(collections).sort((a, b) => b.addedAt - a.addedAt);
}

/** navigator.storage.estimate(), refreshed whenever the downloaded set changes. */
export function useStorageEstimate(): { usage: number; quota: number } | null {
  const tracks = useDownloads((s) => s.tracks);
  const [est, setEst] = useState<{ usage: number; quota: number } | null>(null);
  useEffect(() => {
    let live = true;
    void navigator.storage
      ?.estimate?.()
      .then((e) => live && setEst({ usage: e.usage ?? 0, quota: e.quota ?? 0 }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [tracks]);
  return est;
}
