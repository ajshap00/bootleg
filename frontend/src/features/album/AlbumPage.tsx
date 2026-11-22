import { useParams } from 'react-router';
import { useAlbum, useYtPlaylist } from '../../api/queries';
import { ErrorState } from '../../ui/ErrorState';
import { AlbumSkeleton } from './AlbumSkeleton';
import { AlbumView } from './AlbumView';

type Query = ReturnType<typeof useAlbum>;

function Body({ q, route, layoutId, onSave, saved }: { q: Query; route: string; layoutId: string; onSave?: () => void; saved?: boolean }) {
  // keepPreviousData would otherwise show the previous album under a new id.
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data || q.isPlaceholderData) return <AlbumSkeleton layoutId={layoutId} />;
  return <AlbumView page={q.data} route={route} layoutId={layoutId} onSave={onSave} saved={saved} />;
}

export interface AlbumPageProps {
  /** Library wiring arrives in phase 5. */
  onSave?: () => void;
  saved?: boolean;
}

/** /album/:id */
export function AlbumPage({ onSave, saved }: AlbumPageProps = {}) {
  const { id } = useParams<{ id: string }>();
  const q = useAlbum(id);
  return <Body q={q} route={`/album/${id ?? ''}`} layoutId={`art-album-${id ?? ''}`} onSave={onSave} saved={saved} />;
}

/** /ytplaylist/:id */
export function YtPlaylistPage({ onSave, saved }: AlbumPageProps = {}) {
  const { id } = useParams<{ id: string }>();
  const q = useYtPlaylist(id);
  return <Body q={q} route={`/ytplaylist/${id ?? ''}`} layoutId={`art-ytplaylist-${id ?? ''}`} onSave={onSave} saved={saved} />;
}
