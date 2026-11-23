import type { Track } from '../../api/types';
import { Icon } from '../../ui/Icons';
import { useCollectionState, useFailedCount, useIsTrackDownloaded, useTrackFailed } from './store';

/** Small accent "downloaded" dot for song rows, before the artist line. Counts a downloaded copy of the same recording under another id. A red alert dot replaces it when this id's download failed. Renders nothing otherwise. */
export function DownloadedMark({ track }: { track: Track }) {
  const done = useIsTrackDownloaded(track);
  const failed = useTrackFailed(track.videoId);
  if (failed) {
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
  if (!done) return null;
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
 */
export function CollectionDownloadedMark({ downloadKey }: { downloadKey: string }) {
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
      <Icon name="download" size={10} strokeWidth={3} />
    </span>
  );
}
