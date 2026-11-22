import { useParams } from 'react-router';
import { ErrorState } from '../../ui/ErrorState';
import { useMixtape } from './api';
import { MixtapeSkeleton } from './MixtapeSkeleton';
import { MixtapeView } from './MixtapeView';

/** /mixtape/:videoId */
export function MixtapePage() {
  const { videoId } = useParams<{ videoId: string }>();
  const q = useMixtape(videoId);
  const layoutId = `art-mixtape-${videoId ?? ''}`;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <MixtapeSkeleton layoutId={layoutId} />;
  return <MixtapeView key={q.data.videoId} mixtape={q.data} route={`/mixtape/${q.data.videoId}`} layoutId={layoutId} />;
}
