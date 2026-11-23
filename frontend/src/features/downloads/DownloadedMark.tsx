import { Icon } from '../../ui/Icons';
import { useIsTrackDownloaded, useTrackFailed } from './store';

/** Small accent "downloaded" dot for song rows, before the artist line. A red alert dot replaces it when the download failed. Renders nothing otherwise. */
export function DownloadedMark({ videoId }: { videoId: string }) {
  const done = useIsTrackDownloaded(videoId);
  const failed = useTrackFailed(videoId);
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
