import { useNavigate } from 'react-router';
import { useSavedAlbums, useSavedArtists } from '../../api/queries';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { IconButton } from '../../ui/IconButton';
import { AlbumCard, ArtistCard, CardGridSkeleton } from '../cards';
import { GRID } from './LibraryTile';

const PAGE = 'px-4 pt-[calc(var(--safe-top)+8px)] pb-8 lg:px-8 lg:pt-8';

function Header({ title }: { title: string }) {
  const navigate = useNavigate();
  return (
    <div className="mb-4 flex items-center gap-1 lg:mb-6">
      <IconButton icon="chevron-left" label="Back" className="-ml-2 lg:hidden" onClick={() => void navigate(-1)} />
      <h1 className="text-display font-extrabold text-fg">{title}</h1>
    </div>
  );
}

/** /library/albums */
export function SavedAlbumsPage() {
  const navigate = useNavigate();
  const q = useSavedAlbums();
  return (
    <div className={PAGE}>
      <Header title="Albums" />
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
  const navigate = useNavigate();
  const q = useSavedArtists();
  return (
    <div className={PAGE}>
      <Header title="Artists" />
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
