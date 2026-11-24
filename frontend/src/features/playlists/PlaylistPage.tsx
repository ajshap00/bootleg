import { useNavigate, useParams } from 'react-router';
import { isApiError } from '../../api/client';
import { usePlaylist } from '../../api/queries';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { IconButton } from '../../ui/IconButton';
import { PlaylistSkeleton } from './PlaylistSkeleton';
import { PlaylistView } from './PlaylistView';
import { useRecordVisit } from '../home/visits';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

export interface PlaylistPageProps {
  /** Share is not built yet; pass a handler to show the menu item. */
  onShare?: () => void;
}

function NotFound() {
  const navigate = useNavigate();
  return (
    <div className="px-2 pt-[calc(var(--safe-top)+8px)] lg:px-8 lg:pt-8">
      <IconButton icon="chevron-left" label="Back" variant="filled" className="bg-black/35 lg:hidden" onClick={() => void navigate(-1)} />
      <EmptyState
        icon="close"
        title="Playlist not found"
        description="It may have been deleted."
        action={<Button variant="primary" onClick={() => void navigate('/library', { replace: true })}>Go to Library</Button>}
      />
    </div>
  );
}

/** /playlist/:id */
export function PlaylistPage({ onShare }: PlaylistPageProps = {}) {
  const { id } = useParams<{ id: string }>();
  const pid = Number(id);
  const valid = Number.isInteger(pid);
  const q = usePlaylist(valid ? pid : undefined);
  useDocumentTitle(q.data?.name);
  useRecordVisit(q.data ? { kind: 'playlist', id: String(q.data.id), title: q.data.name, artworkUrl: q.data.coverUrl ?? q.data.mosaic[0] } : null);

  if (!valid) return <NotFound />;

  if (q.data) return <PlaylistView key={q.data.id} playlist={q.data} onShare={onShare} />;
  if (q.isError) {
    const missing = isApiError(q.error) && q.error.status === 404;
    if (missing) return <NotFound />;
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  }
  return <PlaylistSkeleton />;
}
