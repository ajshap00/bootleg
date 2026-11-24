import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { prefetchPlaylist, useHistory, useLikeIds, usePlaylists, useSavedAlbums, useSavedArtists } from '../../api/queries';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { TrackRow } from '../tracks';
import type { Track, AlbumSummary, ArtistSummary, PlaylistSummary } from '../../api/types';
import { Artwork } from '../../ui/Artwork';
import { SkeletonTrackRow } from '../../ui/Skeleton';
import { ErrorState } from '../../ui/ErrorState';
import { Icon } from '../../ui/Icons';
import { IconButton } from '../../ui/IconButton';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { SettingsButton } from '../auth';
import { useIsOffline } from '../../api/connectivity';
import { OfflineDownloads, useDownloadedCollections } from '../downloads';
import { downloadsSupported } from '../downloads/manager';
import { LibraryTile, LibraryListSkeleton, GRID } from './LibraryTile';
import type { LibraryView } from './LibraryTile';
import { LikedArt } from './LikedArt';
import { PlaylistArt } from './PlaylistArt';
import { CollectionDownloadedMark } from '../downloads/DownloadedMark';
import { collectionKey } from '../downloads/store';
import { albumLinks, albumSubtitle } from './albumLinks';
import { pluralSongs } from './format';
import { CreatePlaylistDialog } from '../playlists/CreatePlaylist';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

const HISTORY_CONTEXT: PlaybackContext = { kind: 'history', label: 'Recently played', route: '/library/history' };

function distinct(tracks: Track[], max: number): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of tracks) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
    if (out.length === max) break;
  }
  return out;
}

/** Recently played, filtered in place. A link opens the full day-grouped history. */
function HistoryList() {
  const q = useHistory(100);
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data)
    return (
      <div aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => (
          <SkeletonTrackRow key={i} />
        ))}
      </div>
    );
  const tracks = distinct(q.data.map((e) => e.track), 40);
  if (tracks.length === 0) return <p className="px-1 py-10 text-center text-body text-fg-2">Nothing played yet.</p>;
  return (
    <div className="-mx-1">
      {tracks.map((t, i) => (
        <TrackRow key={t.id} track={t} onPlay={() => usePlayerStore.getState().play(tracks.slice(), i, HISTORY_CONTEXT)} />
      ))}
      <PressableLink to="/library/history" className="flex min-h-12 items-center justify-center text-body font-semibold text-accent">
        See full history
      </PressableLink>
    </div>
  );
}

type Filter = 'playlists' | 'albums' | 'artists' | 'liked' | 'history';
type Sort = 'recent' | 'az' | 'creator';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'playlists', label: 'Playlists' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'liked', label: 'Liked' },
  { id: 'history', label: 'Recently played' },
];

const SORTS: { id: Sort; label: string }[] = [
  { id: 'recent', label: 'Recent' },
  { id: 'az', label: 'A–Z' },
  { id: 'creator', label: 'Creator' },
];

type Item =
  | { kind: 'playlist'; key: string; title: string; creator: string; data: PlaylistSummary }
  | { kind: 'album'; key: string; title: string; creator: string; data: AlbumSummary }
  | { kind: 'artist'; key: string; title: string; creator: string; data: ArtistSummary };

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const bySortKey = (a: string, b: string) => collator.compare(a, b);

function sortItems(items: Item[], sort: Sort): Item[] {
  if (sort === 'recent') return items;
  const out = items.slice();
  out.sort((a, b) =>
    sort === 'az' ? bySortKey(a.title, b.title) : bySortKey(a.creator, b.creator) || bySortKey(a.title, b.title),
  );
  return out;
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <Pressable
      aria-pressed={active}
      pressScale={0.94}
      onClick={onClick}
      className={cn(
        'inline-flex min-h-11 shrink-0 items-center rounded-full px-4 text-caption font-semibold transition-colors duration-150',
        active ? 'fill-solid' : 'fill-glass text-fg',
      )}
    >
      {children}
    </Pressable>
  );
}

function ViewToggle({ view, onChange }: { view: LibraryView; onChange: (v: LibraryView) => void }) {
  return (
    <div className="hidden items-center lg:flex">
      <IconButton
        icon={view === 'grid' ? 'drag-handle' : 'library'}
        label={view === 'grid' ? 'Switch to list view' : 'Switch to grid view'}
        onClick={() => onChange(view === 'grid' ? 'list' : 'grid')}
      />
    </div>
  );
}

/** Opens the same name sheet/dialog as the sidebar's "+", on every screen size. */
function NewPlaylistTile({ view }: { view: LibraryView }) {
  const [naming, setNaming] = useState(false);
  const create = () => setNaming(true);
  const dialog = <CreatePlaylistDialog open={naming} onClose={() => setNaming(false)} />;

  const art = (
    <div className="flex aspect-square w-full items-center justify-center bg-surface-high text-fg-2">
      <Icon name="plus" size={view === 'list' ? 24 : 36} />
    </div>
  );
  return view === 'list' ? (
    <>
      <Pressable onClick={create} className="flex min-h-16 w-full items-center gap-3 rounded-md px-1 py-1.5 text-left">
        <div className="size-14 shrink-0 overflow-hidden rounded-xs">{art}</div>
        <span className="text-body font-semibold text-fg">New playlist</span>
      </Pressable>
      {dialog}
    </>
  ) : (
    <>
      <Pressable onClick={create} className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left">
        <div className="w-full overflow-hidden rounded-md">{art}</div>
        <span className="truncate text-body font-semibold text-fg">New playlist</span>
      </Pressable>
      {dialog}
    </>
  );
}

function renderItem(item: Item, view: LibraryView, qc: QueryClient) {
  switch (item.kind) {
    case 'playlist': {
      const p = item.data;
      return (
        <LibraryTile
          key={item.key}
          view={view}
          to={`/playlist/${p.id}`}
          pending={p.id < 0}
          title={p.name}
          subtitle={`Playlist · ${pluralSongs(p.trackCount)}`}
          badge={<CollectionDownloadedMark downloadKey={collectionKey('playlist', String(p.id))} />}
          art={<PlaylistArt playlist={p} shape="none" className="w-full" />}
          onIntent={() => prefetchPlaylist(qc, p.id)}
        />
      );
    }
    case 'album': {
      const a = item.data;
      const { to } = albumLinks(a);
      return (
        <LibraryTile
          key={item.key}
          view={view}
          to={to}
          title={a.title}
          subtitle={albumSubtitle(a)}
          badge={<CollectionDownloadedMark downloadKey={collectionKey('album', a.browseId)} />}
          art={<Artwork src={a.artworkUrl} shape="none" />}
        />
      );
    }
    case 'artist': {
      const a = item.data;
      return (
        <LibraryTile
          key={item.key}
          view={view}
          round
          to={`/artist/${a.browseId}`}
          title={a.name}
          subtitle="Artist"
          art={<Artwork src={a.artworkUrl} shape="none" />}
        />
      );
    }
  }
}

function DownloadsArt({ iconSize }: { iconSize: number }) {
  return (
    <div className="flex aspect-square w-full items-center justify-center bg-gradient-to-br from-accent/80 to-accent/30 text-fg">
      <Icon name="downloaded" size={iconSize} />
    </div>
  );
}

/** /library */
export function LibraryPage() {
  useDocumentTitle('Your Library');
  const qc = useQueryClient();
  const desktop = useIsDesktop();
  const [filter, setFilter] = useState<Filter | null>(null);
  const [sort, setSort] = useState<Sort>('recent');
  const [deskView, setDeskView] = useState<LibraryView>('grid');
  const view: LibraryView = desktop ? deskView : 'list';

  const playlists = usePlaylists();
  const albums = useSavedAlbums();
  const artists = useSavedArtists();
  const likeIds = useLikeIds();
  const likedCount = likeIds.data?.size;
  const offline = useIsOffline();
  const downloadCount = useDownloadedCollections().length;

  const loading = !playlists.data || !albums.data || !artists.data;
  const error = playlists.error ?? albums.error ?? artists.error;

  const items = useMemo(() => {
    const out: Item[] = [];
    if (!filter || filter === 'playlists')
      for (const p of playlists.data ?? [])
        out.push({ kind: 'playlist', key: `p${p.id}`, title: p.name, creator: 'You', data: p });
    if (!filter || filter === 'albums')
      for (const a of albums.data ?? [])
        out.push({ kind: 'album', key: `a${a.browseId}`, title: a.title, creator: a.artist, data: a });
    if (!filter || filter === 'artists')
      for (const a of artists.data ?? [])
        out.push({ kind: 'artist', key: `r${a.browseId}`, title: a.name, creator: a.name, data: a });
    return sortItems(out, sort);
  }, [filter, sort, playlists.data, albums.data, artists.data]);

  const toggleFilter = (f: Filter) => {
    setFilter((cur) => (cur === f ? null : f));
  };

  const showLiked = !filter || filter === 'liked';
  const showNew = !filter || filter === 'playlists';
  const container = view === 'grid' ? GRID : 'flex flex-col';

  const likedTile = (
    <LibraryTile
      view={view}
      to="/library/liked"
      title="Liked Songs"
      subtitle={`Playlist · ${likedCount === undefined ? '…' : pluralSongs(likedCount)}`}
      art={<LikedArt className="w-full" iconSize={view === 'list' ? 22 : 40} />}
    />
  );

  const downloadsTile = downloadsSupported() && (
    <LibraryTile
      view={view}
      to="/library/downloads"
      title="Downloads"
      subtitle={downloadCount ? `${downloadCount} on this device` : 'Play without a connection'}
      art={<DownloadsArt iconSize={view === 'list' ? 24 : 44} />}
    />
  );

  if (offline) {
    return (
      <div className="px-4 pt-[calc(var(--safe-top)+12px)] pb-8 lg:px-8 lg:pt-8">
        <div className="flex items-center justify-between">
          <h1 className="text-display font-extrabold text-fg">Your Library</h1>
          <SettingsButton className="lg:hidden" />
        </div>
        <OfflineDownloads />
      </div>
    );
  }

  return (
    <div className="px-4 pt-[calc(var(--safe-top)+12px)] pb-8 lg:px-8 lg:pt-8">
      <div className="flex items-center justify-between">
        <h1 className="text-display font-extrabold text-fg">Your Library</h1>
        <SettingsButton className="lg:hidden" />
      </div>

      <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 lg:-mx-8 lg:px-8">
        {FILTERS.map((f) => (
          <Chip key={f.id} active={filter === f.id} onClick={() => toggleFilter(f.id)}>
            {f.label}
          </Chip>
        ))}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="no-scrollbar -ml-2 flex items-center gap-1 overflow-x-auto">
          {SORTS.map((s) => (
            <Pressable
              key={s.id}
              aria-pressed={sort === s.id}
              pressScale={0.94}
              onClick={() => setSort(s.id)}
              className={cn(
                'inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-caption font-semibold transition-colors duration-150',
                sort === s.id ? 'text-accent' : 'text-fg-2 hover:text-fg',
              )}
            >
              {s.label}
            </Pressable>
          ))}
        </div>
        <ViewToggle view={deskView} onChange={setDeskView} />
      </div>

      <div className="mt-2">
        {filter === 'history' ? (
          <HistoryList />
        ) : error ? (
          <ErrorState error={error} onRetry={() => { void playlists.refetch(); void albums.refetch(); void artists.refetch(); }} />
        ) : loading ? (
          view === 'list' ? (
            <LibraryListSkeleton />
          ) : (
            <div className={GRID} aria-hidden="true">
              {Array.from({ length: 12 }, (_, i) => (
                <div key={i} className="flex flex-col gap-3">
                  <div className="aspect-square w-full rounded-md bg-surface-high" />
                  <div className="h-3.5 w-4/5 rounded-sm bg-surface-high" />
                  <div className="h-3 w-3/5 rounded-sm bg-surface-high" />
                </div>
              ))}
            </div>
          )
        ) : (
          <div className={container}>
            {showLiked && likedTile}
            {!filter && downloadsTile}
            {showNew && <NewPlaylistTile view={view} />}
            {items.map((it) => renderItem(it, view, qc))}
          </div>
        )}
      </div>

      {!loading && !error && filter && filter !== 'liked' && filter !== 'history' && items.length === 0 && (
        <p className="px-1 py-10 text-center text-body text-fg-2">Nothing here yet.</p>
      )}
    </div>
  );
}
