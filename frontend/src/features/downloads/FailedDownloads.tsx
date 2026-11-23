import { useMemo, useState } from 'react';
import { usePlayerStore } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Button } from '../../ui/Button';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { retryCollection } from './manager';
import { failedIdsOf, useDownloads, useFailedCount } from './store';

/** Red "N failed" chip; tapping opens the list of songs that did not download. Renders nothing when none failed. */
export function FailedChip({ collectionKey }: { collectionKey: string }) {
  const [open, setOpen] = useState(false);
  const count = useFailedCount(collectionKey);
  if (count === 0) return null;
  return (
    <>
      <Pressable
        aria-label={`${count} failed, view songs`}
        onClick={() => setOpen(true)}
        className="shrink-0 rounded-full bg-danger/15 px-2.5 py-1 text-caption font-semibold text-danger"
      >
        {count} failed
      </Pressable>
      <FailedSheet collectionKey={collectionKey} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Sheet listing a collection's failed songs with the reason, plus "Retry failed". */
export function FailedSheet({ collectionKey, open, onClose }: { collectionKey: string; open: boolean; onClose: () => void }) {
  const collection = useDownloads((s) => s.collections[collectionKey]);
  const tracks = useDownloads((s) => s.tracks);
  const rows = useMemo(() => {
    if (!collection) return [];
    return failedIdsOf(collection, tracks).map((id) => ({
      id,
      track: collection.items?.find((t) => t.videoId === id),
      reason: tracks[id]?.error ?? 'Download failed',
    }));
  }, [collection, tracks]);

  const play = (index: number) => {
    const playable = rows.flatMap((r) => (r.track ? [r.track] : []));
    const track = rows[index]?.track;
    if (!track || !collection) return;
    usePlayerStore.getState().play(playable, playable.indexOf(track), { kind: 'other', label: `${collection.title} (failed)`, route: collection.route });
    onClose();
  };

  return (
    <Sheet open={open} onClose={onClose} title="Failed downloads">
      <div className="flex flex-col gap-3 px-5 pb-2">
        <p className="text-body text-fg-2">
          {rows.length} {rows.length === 1 ? 'song' : 'songs'} didn’t download{collection ? ` from ${collection.title}` : ''}. Tap one to stream it.
        </p>
        <ul className="flex max-h-[45dvh] flex-col overflow-y-auto">
          {rows.map((r, i) => (
            <li key={r.id}>
              <Pressable
                onClick={() => play(i)}
                disabled={!r.track}
                className="flex min-h-14 w-full items-center gap-3 rounded-md py-1.5 text-left"
              >
                <div className="size-11 shrink-0 overflow-hidden rounded-xs">
                  <Artwork src={r.track?.artworkUrl} shape="none" />
                </div>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body font-semibold text-fg">{r.track?.title ?? 'Unknown song'}</span>
                  <span className="truncate text-caption text-fg-2">{r.track?.artist ?? r.id}</span>
                  <span className="truncate text-caption text-danger">{r.reason}</span>
                </span>
              </Pressable>
            </li>
          ))}
        </ul>
        {rows.length > 0 && (
          <Button
            variant="primary"
            className="w-full"
            onClick={() => {
              retryCollection(collectionKey);
              onClose();
            }}
          >
            Retry failed
          </Button>
        )}
      </div>
    </Sheet>
  );
}
