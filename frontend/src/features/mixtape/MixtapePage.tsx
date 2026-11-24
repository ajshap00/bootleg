import { useParams } from 'react-router';
import { ErrorState } from '../../ui/ErrorState';
import { useMixtape } from './api';
import { MixtapeSkeleton } from './MixtapeSkeleton';
import { MixtapeView } from './MixtapeView';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

/** /mixtape/:videoId */
export function MixtapePage() {
  const { videoId } = useParams<{ videoId: string }>();
  const q = useMixtape(videoId);
  useDocumentTitle(q.data?.title);
  if (q.isError) return <ErrorState kind="mixtape" error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <MixtapeSkeleton />;
  return <MixtapeView key={q.data.videoId} mixtape={q.data} route={`/mixtape/${q.data.videoId}`} />;
}
