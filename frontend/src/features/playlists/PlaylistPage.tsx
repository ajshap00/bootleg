import { useParams } from 'react-router';
import { isApiError } from '../../api/client';
import { usePlaylist } from '../../api/queries';
import { ErrorState } from '../../ui/ErrorState';
import { PlaylistSkeleton } from './PlaylistSkeleton';
import { PlaylistView } from './PlaylistView';

export interface PlaylistPageProps {
  /** Share is not built yet; pass a handler to show the menu item. */
  onShare?: () => void;
}

/** /playlist/:id */
export function PlaylistPage({ onShare }: PlaylistPageProps = {}) {
  const { id } = useParams<{ id: string }>();
  const pid = Number(id);
  const q = usePlaylist(Number.isInteger(pid) ? pid : undefined);

  if (q.data) return <PlaylistView key={q.data.id} playlist={q.data} onShare={onShare} />;
  if (q.isError) {
    const missing = isApiError(q.error) && q.error.status === 404;
    return (
      <ErrorState
        title={missing ? 'Playlist not found' : undefined}
        message={missing ? 'It may have been deleted.' : undefined}
        error={q.error}
        onRetry={missing ? undefined : () => void q.refetch()}
      />
    );
  }
  return <PlaylistSkeleton />;
}
