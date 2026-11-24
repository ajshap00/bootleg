import { useNavigate } from 'react-router';
import { useSavedAlbums, useSavedArtists } from '../../api/queries';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { AlbumCard, ArtistCard, CardGridSkeleton } from '../cards';
import { GRID } from './LibraryTile';
import { PageHeader } from '../../ui/PageHeader';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

const PAGE = 'px-4 pt-[calc(var(--safe-top)+8px)] pb-8 lg:px-8 lg:pt-8';

/** /library/albums */
export function SavedAlbumsPage() {
  useDocumentTitle('Albums');
  const navigate = useNavigate();
  const q = useSavedAlbums();
  return (
    <div className={PAGE}>
      <PageHeader title="Albums" />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <div className="-mx-4 lg:-mx-8">
          <CardGridSkeleton />
        </div>
      ) : q.data.length === 0 ? (
        <EmptyState
          icon="library"
          title="No saved albums yet"
          description="Save an album from its page and it will show up here."
          action={<Button variant="primary" icon="search" onClick={() => void navigate('/search')}>Find music</Button>}
        />
      ) : (
        <div className={GRID}>
          {q.data.map((a) => (
            <AlbumCard key={a.browseId} album={a} />
          ))}
        </div>
      )}
    </div>
  );
}

/** /library/artists */
export function SavedArtistsPage() {
  useDocumentTitle('Artists');
  const navigate = useNavigate();
  const q = useSavedArtists();
  return (
    <div className={PAGE}>
      <PageHeader title="Artists" />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <div className="-mx-4 lg:-mx-8">
          <CardGridSkeleton round />
        </div>
      ) : q.data.length === 0 ? (
        <EmptyState
          icon="library"
          title="No followed artists yet"
          description="Follow an artist from their page to keep them close."
          action={<Button variant="primary" icon="search" onClick={() => void navigate('/search')}>Find artists</Button>}
        />
      ) : (
        <div className={GRID}>
          {q.data.map((a) => (
            <ArtistCard key={a.browseId} artist={a} />
          ))}
        </div>
      )}
    </div>
  );
}
