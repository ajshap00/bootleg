import { useState } from 'react';
import { useIsOffline } from '../../api/connectivity';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { Sheet } from '../../ui/Sheet';
import { PageHeader } from '../../ui/PageHeader';
import { DownloadsList } from './DownloadsList';
import { formatBytes, useDownloadedCollections, useStorageEstimate } from './hooks';
import { downloadsSupported, removeAll } from './manager';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

function StorageMeter() {
  const est = useStorageEstimate();
  if (!est || !est.quota) return null;
  const pct = Math.min(1, est.usage / est.quota);
  return (
    <div className="mb-5 rounded-lg bg-surface p-4">
      <div className="flex items-baseline justify-between gap-3 text-caption">
        <span className="font-semibold text-fg">{formatBytes(est.usage)} used</span>
        <span className="text-fg-2">{formatBytes(Math.max(0, est.quota - est.usage))} available</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(1, Math.round(pct * 100))}%` }} />
      </div>
    </div>
  );
}

/** /library/downloads */
export function DownloadsPage() {
  useDocumentTitle('Downloads');
  const items = useDownloadedCollections();
  const offline = useIsOffline();
  const [confirm, setConfirm] = useState(false);

  return (
    <div className="px-4 pt-[calc(var(--safe-top)+12px)] pb-8 lg:px-8 lg:pt-8">
      <PageHeader title="Downloads" />
      {!downloadsSupported() ? (
        <EmptyState icon="download" title="Downloads unavailable" description="Open BOOTLEG over HTTPS (your Tailscale address) to download music." />
      ) : items.length === 0 ? (
        <EmptyState
          icon="download"
          title={offline ? "You're offline" : 'No downloads yet'}
          description="Tap the download button on an album, playlist or mixtape to keep it on this device. It plays with no connection, even with the server off."
        />
      ) : (
        <>
          <StorageMeter />
          <DownloadsList items={items} />
          <div className="mt-6 flex justify-center">
            <Button variant="ghost" onClick={() => setConfirm(true)}>
              Remove all downloads
            </Button>
          </div>
        </>
      )}
      <Sheet open={confirm} onClose={() => setConfirm(false)} title="Remove all downloads?">
        <div className="flex flex-col gap-3 px-5 pb-2">
          <p className="text-body text-fg-2">Every downloaded song is deleted from this device. You can download them again later.</p>
          <Button
            variant="danger"
            className="w-full"
            onClick={() => {
              void removeAll();
              setConfirm(false);
            }}
          >
            Remove all
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
