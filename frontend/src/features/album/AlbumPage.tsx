import { useLocation, useParams } from 'react-router';
import { useToggleSaveAlbum } from '../../api/mutations';
import { useAlbum, useIsAlbumSaved, useYtPlaylist } from '../../api/queries';
import { ErrorState } from '../../ui/ErrorState';
import { AlbumSkeleton } from './AlbumSkeleton';
import { AlbumView } from './AlbumView';
import { albumVisit, useRecordVisit } from '../home/visits';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

type Query = ReturnType<typeof useAlbum>;

function Body({ q, route }: { q: Query; route: string }) {
  const { toggle } = useToggleSaveAlbum();
  const saved = useIsAlbumSaved(q.data?.browseId);
  const art = (useLocation().state as { art?: string } | null)?.art;
  useDocumentTitle(q.isPlaceholderData ? undefined : q.data?.title);
  useRecordVisit(albumVisit(route, q.isPlaceholderData ? undefined : q.data));
  // keepPreviousData would otherwise show the previous album under a new id.
  if (q.isError) return <ErrorState kind={route.startsWith('/ytplaylist/') ? 'playlist' : 'album'} error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data || q.isPlaceholderData) return <AlbumSkeleton artworkUrl={art} />;
  const p = q.data;
  const onSave = () =>
    toggle({ browseId: p.browseId, title: p.title, artist: p.artist, year: p.year, artworkUrl: p.artworkUrl, kind: p.kind, explicit: p.tracks.some((t) => t.explicit) });
  return <AlbumView page={p} route={route} onSave={onSave} saved={saved} />;
}

/** /album/:id */
export function AlbumPage() {
  const { id } = useParams<{ id: string }>();
  const q = useAlbum(id);
  return <Body q={q} route={`/album/${id ?? ''}`} />;
}

/** /ytplaylist/:id */
export function YtPlaylistPage() {
  const { id } = useParams<{ id: string }>();
  const q = useYtPlaylist(id);
  return <Body q={q} route={`/ytplaylist/${id ?? ''}`} />;
}
