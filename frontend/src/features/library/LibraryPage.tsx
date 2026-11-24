import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { prefetchPlaylist, useArtistImages, usePlaylists, useSavedAlbums, useSavedArtists } from '../../api/queries';
import type { AlbumSummary, ArtistSummary, PlaylistSummary } from '../../api/types';
import { Artwork } from '../../ui/Artwork';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Icon } from '../../ui/Icons';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { TAB_RISE, pageFade, useIsReducedMotion } from '../../design/motion';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { SettingsButton } from '../auth';
import { useIsOffline } from '../../api/connectivity';
import { OfflineDownloads, useDownloadedCollections } from '../downloads';
import { downloadsSupported } from '../downloads/manager';
import { CollectionDownloadedMark } from '../downloads/DownloadedMark';
import { collectionKey } from '../downloads/store';
import { LibraryTile, LibraryListSkeleton, GRID } from './LibraryTile';
import type { LibraryView } from './LibraryTile';
import { PlaylistArt } from './PlaylistArt';
import { DownloadsCard, LikedHero, NewPlaylistCard, RecentlyPlayedShelf } from './LibraryHighlights';
import { useLibraryPrefs } from './libraryPrefs';
import type { LibrarySort } from './libraryPrefs';
import { albumLinks, albumSubtitle } from './albumLinks';
import { pluralSongs } from './format';
import { CreatePlaylistDialog } from '../playlists/CreatePlaylist';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

type Kind = 'playlists' | 'albums' | 'artists';
type Filter = Kind | null;

const KINDS: { id: Kind; label: string; one: string }[] = [
  { id: 'playlists', label: 'Playlists', one: 'playlist' },
  { id: 'albums', label: 'Albums', one: 'album' },
  { id: 'artists', label: 'Artists', one: 'artist' },
];

const SORTS: { id: LibrarySort; label: string }[] = [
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

function sortItems(items: Item[], sort: LibrarySort): Item[] {
  if (sort === 'recent') return items;
  const out = items.slice();
  out.sort((a, b) =>
    sort === 'az' ? bySortKey(a.title, b.title) : bySortKey(a.creator, b.creator) || bySortKey(a.title, b.title),
  );
  return out;
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

function Chip({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count?: number }) {
  return (
    <Pressable
      aria-pressed={active}
      pressScale={0.94}
      onClick={onClick}
      className={cn(
        'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-4 text-caption font-semibold transition-colors duration-150',
        active ? 'fill-solid' : 'fill-glass text-fg',
      )}
    >
      {label}
      {count !== undefined && count > 0 && (
        <span aria-hidden="true" className={cn('tabular-nums', active ? 'text-bg/55' : 'text-fg-3')}>
          {count}
        </span>
      )}
    </Pressable>
  );
}

/** Grid / list switch: two pressed-state buttons, 44px each. */
function ViewToggle({ view, onChange }: { view: LibraryView; onChange: (v: LibraryView) => void }) {
  const option = (v: LibraryView, label: string) => (
    <Pressable
      aria-pressed={view === v}
      aria-label={label}
      pressScale={0.92}
      onClick={() => onChange(v)}
      className={cn(
        'flex size-11 items-center justify-center rounded-full transition-colors duration-150',
        view === v ? 'bg-white/14 text-fg' : 'text-fg-3 hover:text-fg',
      )}
    >
      <Icon name={v} size={20} />
    </Pressable>
  );
  return (
    <div role="group" aria-label="Layout" className="flex shrink-0 items-center">
      {option('grid', 'Grid view')}
      {option('list', 'List view')}
    </div>
  );
}

/** Opens the same name sheet/dialog as the sidebar's "+", on every screen size. */
function NewPlaylistTile({ view }: { view: LibraryView }) {
  const [naming, setNaming] = useState(false);
  const create = () => setNaming(true);
  const dialog = <CreatePlaylistDialog open={naming} onClose={() => setNaming(false)} />;

  const art = (
    <div className="fill-glass flex aspect-square w-full items-center justify-center text-fg-2">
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

function NewPlaylistButton() {
  const [naming, setNaming] = useState(false);
  return (
    <>
      <Button variant="primary" icon="plus" onClick={() => setNaming(true)}>
        New playlist
      </Button>
      <CreatePlaylistDialog open={naming} onClose={() => setNaming(false)} />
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

/** A titled block of one kind on the "All" view, cut to a couple of rows with a "See all" button. */
function Section({ title, total, onSeeAll, children }: { title: string; total: number; onSeeAll?: () => void; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h2 className="flex items-baseline gap-2 text-heading font-bold text-fg">
          {title}
          <span className="text-caption font-semibold text-fg-3 tabular-nums">{total}</span>
        </h2>
        {onSeeAll && (
          <Pressable
            onClick={onSeeAll}
            aria-label={`See all ${title.toLowerCase()}`}
            className="-mr-2 inline-flex min-h-11 items-center gap-0.5 rounded-full px-2 text-caption font-semibold text-fg-2 hover:text-fg"
          >
            See all
            <Icon name="chevron-left" size={16} className="rotate-180" />
          </Pressable>
        )}
      </div>
      {children}
    </section>
  );
}

function GridSkeleton() {
  return (
    <div className={GRID} aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => (
        <div key={i} className="flex flex-col gap-3">
          <div className="aspect-square w-full rounded-md bg-surface-high" />
          <div className="h-3.5 w-4/5 rounded-sm bg-surface-high" />
          <div className="h-3 w-3/5 rounded-sm bg-surface-high" />
        </div>
      ))}
    </div>
  );
}

/** /library */
export function LibraryPage() {
  useDocumentTitle('Your Library');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const reduce = useIsReducedMotion();
  // The filter lives in the URL (?show=albums) so coming back from an album returns to the same tab.
  const [params, setParams] = useSearchParams();
  const shown = params.get('show');
  const filter: Filter = KINDS.some((k) => k.id === shown) ? (shown as Kind) : null;
  const setFilter = (next: Filter) => {
    if (next === filter) return;
    setParams(next ? { show: next } : {}, { replace: true });
  };
  const [{ view, sort }, setPrefs] = useLibraryPrefs();

  const playlists = usePlaylists();
  const albums = useSavedAlbums();
  const artists = useSavedArtists();
  const offline = useIsOffline();
  const downloadCount = useDownloadedCollections().length;

  // One batched request for saved artists that came without a picture.
  const missingArt = useMemo(() => (artists.data ?? []).filter((a) => !a.artworkUrl).map((a) => a.browseId), [artists.data]);
  const images = useArtistImages(missingArt).data;

  const loading = !playlists.data || !albums.data || !artists.data;
  const error = playlists.error ?? albums.error ?? artists.error;

  const byKind = useMemo(() => {
    const p: Item[] = (playlists.data ?? []).map((x) => ({ kind: 'playlist', key: `p${x.id}`, title: x.name, creator: 'You', data: x }));
    const a: Item[] = (albums.data ?? []).map((x) => ({ kind: 'album', key: `a${x.browseId}`, title: x.title, creator: x.artist, data: x }));
    const r: Item[] = (artists.data ?? []).map((x) => {
      const pic = x.artworkUrl ?? images?.[x.browseId] ?? null;
      return { kind: 'artist', key: `r${x.browseId}`, title: x.name, creator: x.name, data: pic === x.artworkUrl ? x : { ...x, artworkUrl: pic } };
    });
    return { playlists: sortItems(p, sort), albums: sortItems(a, sort), artists: sortItems(r, sort) };
  }, [sort, playlists.data, albums.data, artists.data, images]);

  const counts = { playlists: byKind.playlists.length, albums: byKind.albums.length, artists: byKind.artists.length };
  const summary = loading
    ? null
    : KINDS.map((k) => (counts[k.id] ? plural(counts[k.id], k.one) : null))
        .filter(Boolean)
        .join(' · ');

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

  const cap = view === 'list' ? (desktop ? 8 : 5) : desktop ? 12 : 6;
  // Desktop list: two columns of rows, so wide screens are not one thin stripe.
  const container = view === 'grid' ? GRID : 'grid grid-cols-1 lg:grid-cols-2 lg:gap-x-6';
  const findMusic = (
    <Button variant="primary" icon="search" onClick={() => void navigate('/search')}>
      Find music
    </Button>
  );

  const allView = () => {
    const nonEmpty = KINDS.filter((k) => counts[k.id] > 0);
    if (nonEmpty.length === 0)
      return (
        <EmptyState
          icon="library"
          title="Start your library"
          description="Like songs, save albums and follow artists, and they will collect here."
          action={findMusic}
        />
      );
    return (
      <div className="flex flex-col gap-8">
        {nonEmpty.map((k) => {
          const items = byKind[k.id];
          return (
            <Section key={k.id} title={k.label} total={items.length} onSeeAll={items.length > cap ? () => setFilter(k.id) : undefined}>
              <div className={container}>{items.slice(0, cap).map((it) => renderItem(it, view, qc))}</div>
            </Section>
          );
        })}
      </div>
    );
  };

  const kindView = (kind: Kind) => {
    const items = byKind[kind];
    if (items.length === 0) {
      if (kind === 'playlists')
        return (
          <EmptyState
            icon="queue"
            title="Make your first playlist"
            description="Collect songs for any mood, then play or download them in one tap."
            action={<NewPlaylistButton />}
          />
        );
      return kind === 'albums' ? (
        <EmptyState icon="disc" title="No saved albums yet" description="Save an album from its page and it will show up here." action={findMusic} />
      ) : (
        <EmptyState icon="artist" title="No artists yet" description="Follow an artist from their page to keep them close." action={findMusic} />
      );
    }
    return (
      <div className={container}>
        {kind === 'playlists' && <NewPlaylistTile view={view} />}
        {items.map((it) => renderItem(it, view, qc))}
      </div>
    );
  };

  return (
    <div className="px-4 pt-[calc(var(--safe-top)+12px)] pb-8 lg:px-8 lg:pt-8">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-display font-extrabold text-fg">Your Library</h1>
          <p className="mt-1 min-h-[17px] truncate text-caption text-fg-2">{summary}</p>
        </div>
        <SettingsButton className="lg:hidden" />
      </header>

      <div className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4 lg:-mx-8 lg:px-8">
        <Chip active={filter === null} onClick={() => setFilter(null)} label="All" />
        {KINDS.map((k) => (
          <Chip
            key={k.id}
            active={filter === k.id}
            onClick={() => setFilter(filter === k.id ? null : k.id)}
            label={k.label}
            count={counts[k.id]}
          />
        ))}
      </div>

      {filter === null && (
        <>
          <div className="mt-4 flex flex-col gap-3 lg:grid lg:grid-cols-3 lg:gap-4">
            <LikedHero className="lg:col-span-2" />
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-1 lg:grid-rows-2 lg:gap-4">
              {downloadsSupported() && <DownloadsCard count={downloadCount} />}
              <div className={cn(!downloadsSupported() && 'col-span-2 lg:col-span-1')}>
                <NewPlaylistCard />
              </div>
            </div>
          </div>

          <RecentlyPlayedShelf
            seeAll={
              <PressableLink to="/library/history" className="-mr-2 inline-flex min-h-11 items-center rounded-full px-2 hover:text-fg">
                See all
              </PressableLink>
            }
          />
        </>
      )}

      <div className={cn('flex items-center justify-between gap-2', filter === null ? 'mt-6' : 'mt-2')}>
        <div role="group" aria-label="Sort" className="no-scrollbar -ml-2 flex items-center gap-1 overflow-x-auto">
          {SORTS.map((s) => (
            <Pressable
              key={s.id}
              aria-pressed={sort === s.id}
              pressScale={0.94}
              onClick={() => setPrefs({ sort: s.id })}
              className={cn(
                'inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-caption font-semibold transition-colors duration-150',
                sort === s.id ? 'text-accent' : 'text-fg-2 hover:text-fg',
              )}
            >
              {s.label}
            </Pressable>
          ))}
        </div>
        <ViewToggle view={view} onChange={(v) => setPrefs({ view: v })} />
      </div>

      <motion.div
        key={`${filter ?? 'all'}-${view}`}
        initial={{ opacity: 0, y: reduce ? 0 : TAB_RISE }}
        animate={{ opacity: 1, y: 0, transition: pageFade }}
        className="mt-3"
      >
        {error ? (
          <ErrorState
            error={error}
            onRetry={() => {
              void playlists.refetch();
              void albums.refetch();
              void artists.refetch();
            }}
          />
        ) : loading ? (
          view === 'list' ? <LibraryListSkeleton /> : <GridSkeleton />
        ) : filter ? (
          kindView(filter)
        ) : (
          allView()
        )}
      </motion.div>
    </div>
  );
}
