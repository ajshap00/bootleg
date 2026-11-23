import { Icon } from '../../ui/Icons';
import { useIsTrackDownloaded } from './store';

/** Small accent "downloaded" dot for song rows, before the artist line. Renders nothing otherwise. */
export function DownloadedMark({ videoId }: { videoId: string }) {
  const done = useIsTrackDownloaded(videoId);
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
