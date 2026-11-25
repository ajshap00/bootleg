import type { Track } from '../../api/types';
import { Icon } from '../../ui/Icons';
import { useTrackMark } from './scope';
import { useCollectionState, useFailedCount } from './store';

/**
 * Small dot for song rows, before the artist line (see `useTrackMark`). Red alert when this id's download
 * failed. Inside a downloaded collection: a muted download dot on songs not on the device yet, the accent dot on the rest.
 * Elsewhere: an accent dot when a copy of the recording is on the device. Renders nothing otherwise.
 */
export function DownloadedMark({ track }: { track: Track }) {
  const mark = useTrackMark(track);
  if (mark === 'failed') {
    return (
      <span
        role="img"
        aria-label="Download failed"
        title="Download failed"
        className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-danger text-[10px] leading-none font-extrabold text-white"
      >
        !
      </span>
    );
  }
  if (mark === 'missing') {
    return (
      <span
        role="img"
        aria-label="Not downloaded yet"
        title="Not downloaded yet"
        className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-surface-high text-fg-2"
      >
        <Icon name="download" size={10} strokeWidth={3} />
      </span>
    );
  }
  if (mark !== 'downloaded') return null;
  return (
    <span
      role="img"
      aria-label="Downloaded"
      title="Downloaded"
      className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent"
    >
      <Icon name="download" size={10} strokeWidth={3} />
    </span>
  );
}

/**
 * Same mark for a whole album/playlist (`collectionKey`): accent when downloaded, a dimmed mark while
 * downloading, red when some songs failed. Renders nothing when the collection isn't downloaded.
 * `check` draws the downloaded state as a check mark (collection page headers).
 */
export function CollectionDownloadedMark({ downloadKey, check = false }: { downloadKey: string; check?: boolean }) {
  const { status, done, total } = useCollectionState(downloadKey);
  const failed = useFailedCount(downloadKey);
  if (!status) return null;
  if (failed > 0) {
    return (
      <span
        role="img"
        aria-label={`${failed} downloads failed`}
        title={`${failed} failed`}
        className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-danger text-[10px] leading-none font-extrabold text-white"
      >
        !
      </span>
    );
  }
  const downloading = status === 'downloading';
  return (
    <span
      role="img"
      aria-label={downloading ? `Downloading ${done} of ${total}` : 'Downloaded'}
      title={downloading ? `Downloading ${done}/${total}` : 'Downloaded'}
      className={
        downloading
          ? 'inline-flex size-3.5 shrink-0 animate-pulse items-center justify-center rounded-full bg-fg-3 text-bg'
          : 'inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent'
      }
    >
      <Icon name={check && !downloading ? 'check' : 'download'} size={10} strokeWidth={3} />
    </span>
  );
}
