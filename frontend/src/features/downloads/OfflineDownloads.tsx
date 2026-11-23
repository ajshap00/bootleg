import { Icon } from '../../ui/Icons';
import { DownloadsList } from './DownloadsList';
import { useDownloadedCollections } from './hooks';

/** Offline: only downloaded music can play, so Home and Library show just that. */
export function OfflineDownloads() {
  const items = useDownloadedCollections();
  return (
    <div className="mt-3">
      <div className="mb-3 flex items-center gap-3 rounded-lg bg-surface px-4 py-3 text-caption text-fg-2">
        <Icon name="offline" size={20} className="shrink-0 text-fg" />
        <span>You're offline. Showing music downloaded to this device.</span>
      </div>
      {items.length > 0 ? (
        <DownloadsList items={items} />
      ) : (
        <p className="px-1 py-10 text-center text-body text-fg-2">Nothing downloaded yet. Downloads play without a connection.</p>
      )}
    </div>
  );
}
