import { useEffect, useState } from 'react';
import { isOffline } from '../../api/connectivity';
import type { ActionItem } from '../playlists/ActionMenu';
import { FailedSheet } from './FailedDownloads';
import { downloadCollection, downloadsSupported, removeCollection, retryCollection } from './manager';
import type { CollectionInput } from './manager';
import { collectionKey, useCollectionState, useDownloads, useFailedCount } from './store';
import { plural } from '../album/format';

/**
 * Download controls for a collection page's "More" menu, plus the failed-songs sheet the page must mount.
 * Also keeps a downloaded collection in step with the page: songs added or removed are downloaded or dropped.
 * `collection` is built lazily because the tracks may change while the page is open.
 */
export function useCollectionDownload(collection: () => CollectionInput, { disabled = false }: { disabled?: boolean } = {}) {
  const [failedOpen, setFailedOpen] = useState(false);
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

  const items: ActionItem[] = [];
  if (downloadsSupported()) {
    if (status === null) {
      if (!disabled) items.push({ label: 'Download', icon: 'download', onSelect: () => void downloadCollection(collection()) });
    } else {
      if (status === 'downloading') {
        items.push({ label: `Downloading ${done} of ${plural(total, 'song')}`, icon: 'download', disabled: true, onSelect: () => undefined });
      }
      if (failed > 0) {
        items.push({ label: `View ${failed} failed ${failed === 1 ? 'song' : 'songs'}`, icon: 'alert', danger: true, onSelect: () => setFailedOpen(true) });
      }
      if (status === 'error') {
        items.push({ label: 'Retry failed songs', icon: 'download', onSelect: () => retryCollection(key) });
      }
      items.push({
        label: status === 'downloading' ? 'Cancel download' : 'Remove download',
        icon: 'close',
        danger: true,
        onSelect: () => void removeCollection(key),
      });
    }
  }

  const sheet = <FailedSheet collectionKey={key} open={failedOpen} onClose={() => setFailedOpen(false)} />;
  return { key, items, sheet };
}
