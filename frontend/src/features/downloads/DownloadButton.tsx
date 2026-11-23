import { useEffect, useState } from 'react';
import { isOffline } from '../../api/connectivity';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { cn } from '../../ui/cn';
import { FailedSheet } from './FailedDownloads';
import { downloadCollection, downloadsSupported, removeCollection, retryCollection } from './manager';
import type { CollectionInput } from './manager';
import { collectionKey, useCollectionState, useDownloads, useFailedCount } from './store';

/** Circular progress around a small stop square, sized like the header's filled icon buttons. */
function ProgressRing({ value }: { value: number }) {
  const r = 10;
  const c = 2 * Math.PI * r;
  return (
    <svg width={26} height={26} viewBox="0 0 24 24" aria-hidden="true" className="-rotate-90">
      <circle cx="12" cy="12" r={r} fill="none" stroke="currentColor" strokeOpacity={0.2} strokeWidth={2} />
      <circle
        cx="12"
        cy="12"
        r={r}
        fill="none"
        stroke="rgb(var(--accent-rgb))"
        strokeWidth={2}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.max(0.04, value))}
        className="transition-[stroke-dashoffset] duration-300"
      />
      <rect x="9.25" y="9.25" width="5.5" height="5.5" rx="1" fill="currentColor" />
    </svg>
  );
}

export interface DownloadButtonProps {
  /** Built lazily: the tracks may change while the page is open. */
  collection: () => CollectionInput;
  disabled?: boolean;
  className?: string;
}

/** Header toggle: download, then a progress ring, then a filled check; tapping again offers removal. */
export function DownloadButton({ collection, disabled, className }: DownloadButtonProps) {
  const [sheet, setSheet] = useState(false);
  const [failedSheet, setFailedSheet] = useState(false);
  const input = collection();
  const key = collectionKey(input.kind, input.id);
  const { status, done, total } = useCollectionState(key);
  const failed = useFailedCount(key);
  // Compared as sorted sets: re-sorting the page reorders tracks but changes nothing to download.
  const stored = useDownloads((s) => (s.collections[key] ? [...s.collections[key].videoIds].sort().join(' ') : null));
  const current = [...new Set(input.tracks.map((t) => t.videoId))].sort().join(' ');

  // A downloaded playlist that gained or lost songs: bring the download up to date.
  useEffect(() => {
    if (stored === null || stored === current || isOffline() || current === '') return;
    void downloadCollection(collection(), { quiet: true });
    // `collection` is a fresh closure every render; `current` captures what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored, current]);

  if (!downloadsSupported()) return null;

  const close = () => setSheet(false);
  const base = cn('size-12', className);
  let control;
  if (status === null) {
    control = (
      <IconButton
        icon="download"
        label="Download"
        variant="filled"
        className={base}
        disabled={disabled}
        onClick={() => void downloadCollection(collection())}
      />
    );
  } else if (status === 'downloading') {
    control = (
      <Pressable
        aria-label={`Downloading, ${done} of ${total} songs`}
        pressScale={0.88}
        onClick={() => setSheet(true)}
        className={cn('inline-flex items-center justify-center rounded-full bg-surface-high text-fg hover:bg-surface-hover', base)}
      >
        <ProgressRing value={total ? done / total : 0} />
      </Pressable>
    );
  } else {
    control = (
      <IconButton
        icon={status === 'done' ? 'downloaded' : 'alert'}
        label={status === 'done' ? 'Downloaded' : 'Download incomplete'}
        variant="filled"
        iconSize={status === 'done' ? 26 : 22}
        active={status === 'done'}
        className={base}
        style={{ color: status === 'done' ? 'rgb(var(--accent-rgb))' : 'var(--color-danger)' }}
        onClick={() => setSheet(true)}
      />
    );
  }

  const title = status === 'downloading' ? 'Downloading' : status === 'done' ? 'Downloaded' : 'Download incomplete';
  return (
    <>
      {control}
      <Sheet open={sheet} onClose={close} title={title}>
        <div className="flex flex-col gap-3 px-5 pb-2">
          <p className="text-body text-fg-2">
            {input.title} · {done} of {total} songs on this device
          </p>
          {failed > 0 && (
            <Button
              variant="danger"
              className="w-full"
              onClick={() => {
                close();
                setFailedSheet(true);
              }}
            >
              View {failed} failed {failed === 1 ? 'song' : 'songs'}
            </Button>
          )}
          {status === 'error' && (
            <Button
              variant="primary"
              className="w-full"
              onClick={() => {
                retryCollection(key);
                close();
              }}
            >
              Retry failed songs
            </Button>
          )}
          <Button
            variant="danger"
            className="w-full"
            onClick={() => {
              void removeCollection(key);
              close();
            }}
          >
            {status === 'downloading' ? 'Cancel download' : 'Remove download'}
          </Button>
        </div>
      </Sheet>
      <FailedSheet collectionKey={key} open={failedSheet} onClose={() => setFailedSheet(false)} />
    </>
  );
}
