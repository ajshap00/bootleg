import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, CSSProperties } from 'react';
import { useNavigate } from 'react-router';
import {
  useDeletePlaylist,
  useRemoveCover,
  useRemoveFromPlaylist,
  useRenamePlaylist,
  useReorderPlaylist,
  useUploadCover,
} from '../../api/mutations';
import type { Playlist } from '../../api/types';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { usePlayerStore } from '../../player/store';
import { usePrepareFirst } from '../../player/usePrepareFirst';
import { playOrToggle, useIsPlayingNow } from '../../player/playSource';
import type { PlaybackContext } from '../../player/store';
import { Button } from '../../ui/Button';
import { ShuffleToggle } from '../../player/ShuffleToggle';
import { CollapsingHeader } from '../../ui/CollapsingHeader';
import { EmptyState } from '../../ui/EmptyState';
import { IconButton } from '../../ui/IconButton';
import { VirtualList } from '../../ui/VirtualList';
import { toast } from '../../ui/toast';
import { formatTotalDuration, pluralSongs } from '../album/format';
import { ActionMenu } from './ActionMenu';
import type { ActionItem } from './ActionMenu';
import { Modal } from './Modal';
import { Mosaic } from './Mosaic';
import { mosaicFrom } from './mosaicFrom';
import { NameForm } from './NameForm';
import { TrackFilter } from '../tracks/TrackFilter';
import { TrackTableHeader } from '../tracks/TrackTable';
import { useTrackColumns } from '../tracks/useTrackColumns';
import { cn } from '../../ui/cn';
import { COLLECTION_COVER, COLLECTION_HEADER, COLLECTION_TITLE, LIST_PAD, TOOLBAR_PAD } from '../../ui/collectionLayout';
import { PlaylistTrackRow, ReorderList } from './PlaylistRows';
import { matchesTrack, queryWords } from '../tracks/filter';
import { useArtworkTint } from '../album/useArtworkTint';
import { shareStore } from '../shares/shareStore';
import { DownloadScope, useCollectionDownload } from '../downloads';
import { CollectionDownloadedMark } from '../downloads/DownloadedMark';
import { SortButton } from '../sort/SortButton';
import { CUSTOM, sortItems, useSort } from '../sort/sort';
import type { SortKey } from '../sort/sort';

const SORT_KEYS: readonly SortKey[] = ['title', 'artist', 'album', 'added', 'duration'];
const MAX_COVER_BYTES = 5 * 1024 * 1024;
const COVER_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export interface PlaylistViewProps {
  playlist: Playlist;
  /** Overrides the default share sheet. */
  onShare?: () => void;
}

export function PlaylistView({ playlist, onShare }: PlaylistViewProps) {
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const columns = useTrackColumns(true);
  const rename = useRenamePlaylist();
  const deletePlaylist = useDeletePlaylist();
  const upload = useUploadCover();
  const removeCover = useRemoveCover();
  const removeEntry = useRemoveFromPlaylist();
  const reorder = useReorderPlaylist();

  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [renameSheet, setRenameSheet] = useState(false);
  const [inlineName, setInlineName] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [uploaded, setUploaded] = useState(false);
  const coverBefore = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  // Keep the local preview until the server's new cover has loaded, so it never flashes back to the gradient.
  useEffect(() => {
    if (!preview || !uploaded) return;
    const next = playlist.coverUrl;
    let live = true;
    const done = () => {
      if (!live) return;
      setPreview(null);
      setUploaded(false);
    };
    const fallback = window.setTimeout(done, 4000);
    if (next && next !== coverBefore.current) {
      const img = new Image();
      img.onload = done;
      img.onerror = done;
      img.src = next;
    }
    return () => {
      live = false;
      window.clearTimeout(fallback);
    };
  }, [preview, uploaded, playlist.coverUrl]);

  const { id, name } = playlist;
  const [sort, setSort] = useSort(`pl:${id}`);
  // Display order only; the saved order (playlist.entries) is never rewritten by sorting.
  const entries = useMemo(
    () => sortItems(playlist.entries, sort, (e) => e.track, (e) => e.addedAt),
    [playlist.entries, sort],
  );
  const tracks = entries.map((e) => e.track);
  const [filterOpen, setFilterOpen] = useState(false);
  const [query, setQuery] = useState('');
  const words = useMemo(() => queryWords(query), [query]);
  const filtering = words.length > 0;
  // Each shown row keeps its index in the full sorted list so a tap plays the whole playlist from that song.
  const shownRows = useMemo(
    () => (filtering ? entries.flatMap((entry, i) => (matchesTrack(entry.track, words) ? [{ entry, i }] : [])) : null),
    [entries, words, filtering],
  );
  usePrepareFirst(shownRows ? shownRows.map((r) => r.entry.track.videoId) : tracks.map((t) => t.videoId));
  const empty = entries.length === 0;
  const syncing = entries.some((e) => e.entryId < 0);
  const seconds = tracks.reduce((sum, t) => sum + t.duration, 0);
  const subtitle = [pluralSongs(entries.length), seconds > 0 ? formatTotalDuration(seconds) : null].filter(Boolean).join(' · ');
  const route = `/playlist/${id}`;
  const context: PlaybackContext = { kind: 'playlist', label: name, route };
  const cover = preview ?? playlist.coverUrl;
  const urls = cover ? [cover] : mosaicFrom(tracks.map((t) => t.artworkUrl));
  const tint = useArtworkTint(urls[0]);
  const tintStyle = tint ? ({ '--accent-rgb': tint } as CSSProperties) : undefined;

  const nowPlaying = useIsPlayingNow(context);
  const playAll = () => playOrToggle(tracks, 0, context);

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!COVER_TYPES.includes(file.type)) return void toast('Use a JPG, PNG or WebP image');
    if (file.size > MAX_COVER_BYTES) return void toast('Cover must be under 5 MB');
    setPreview(URL.createObjectURL(file));
    coverBefore.current = playlist.coverUrl ?? null;
    upload.mutate(
      { playlistId: id, file },
      { onSuccess: () => setUploaded(true), onError: () => setPreview(null) },
    );
  };

  const pickCover = () => {
    fileRef.current?.click();
  };

  // Editing keeps the current sort on screen. Removing songs leaves it alone; moving one saves the
  // order as shown as the playlist's own order and switches the view to it (custom order).
  const toggleEdit = () => setEditing((v) => !v);

  const download = useCollectionDownload(
    () => ({
      kind: 'playlist',
      id: String(id),
      title: name,
      subtitle: 'Playlist',
      artworkUrl: playlist.coverUrl ?? urls[0],
      route: `/playlist/${id}`,
      apiPath: `/api/playlists/${id}`,
      tracks,
      artwork: urls,
    }),
    { disabled: empty || id < 0 },
  );

  const items: ActionItem[] = [
    { label: 'Rename', icon: 'edit', onSelect: () => (desktop ? setInlineName(true) : setRenameSheet(true)) },
    { label: 'Change cover', icon: 'image', onSelect: pickCover },
    ...(cover ? [{ label: 'Remove cover', icon: 'close' as const, onSelect: () => removeCover.mutate({ playlistId: id }) }] : []),
    ...(id > 0
      ? [{ label: 'Share…', icon: 'share' as const, onSelect: onShare ?? (() => shareStore.getState().open('playlist', { id, name: playlist.name })) }]
      : []),
    ...download.items,
    { label: 'Delete playlist', icon: 'close', danger: true, onSelect: () => setConfirmDelete(true) },
  ];

  const actions = (
    <div className="mt-2 flex items-center justify-center gap-3 lg:flex-wrap lg:justify-start">
      <Button variant="primary" size="lg" icon={nowPlaying ? 'pause' : 'play'} className="min-[360px]:min-w-38" onClick={playAll} disabled={empty}>
        {nowPlaying ? 'Pause' : 'Play'}
      </Button>
      <ShuffleToggle disabled={empty} />
      {desktop ? (
        <Button
          variant="secondary"
          size="lg"
          className="min-w-24"
          onClick={toggleEdit}
          disabled={entries.length < 2 || syncing || filtering}
          aria-pressed={editing}
        >
          {editing ? 'Done' : 'Edit'}
        </Button>
      ) : (
        // Icon on phones so the header row fits 390 px.
        <IconButton
          icon={editing ? 'check' : 'edit'}
          label={editing ? 'Done' : 'Edit'}
          variant="filled"
          className="size-12"
          onClick={toggleEdit}
          disabled={entries.length < 2 || syncing || filtering}
          active={editing}
        />
      )}
      <ActionMenu items={items} title={name} />
    </div>
  );

  return (
    <DownloadScope value={download.key}>
    <div style={tintStyle}>
      <input ref={fileRef} type="file" accept={COVER_TYPES.join(',')} className="hidden" onChange={onFile} />

      {desktop ? (
        <header
          className={COLLECTION_HEADER}
          style={{ background: 'linear-gradient(to bottom, rgb(var(--accent-rgb) / 0.38), transparent)' }}
        >
          <Mosaic urls={urls} shape="lg" className={COLLECTION_COVER} iconSize={56} />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold uppercase text-fg-2">Playlist</p>
            {inlineName ? (
              <InlineName
                initial={name}
                onDone={(next) => {
                  setInlineName(false);
                  if (next && next !== name) rename.mutate({ id, name: next });
                }}
              />
            ) : (
              <h1 className="mt-1">
                <button
                  type="button"
                  onClick={() => setInlineName(true)}
                  title="Rename"
                  className={cn(COLLECTION_TITLE, 'block max-w-full truncate rounded-sm text-left font-extrabold text-fg hover:bg-white/5')}
                >
                  {name}
                </button>
              </h1>
            )}
            <p className="mt-1 flex items-center gap-1.5 text-body text-fg-2">
              <CollectionDownloadedMark downloadKey={download.key} check />
              {subtitle}
            </p>
            {actions}
          </div>
        </header>
      ) : (
        <CollapsingHeader
          title={name}
          onBack={() => void navigate(-1)}
          artwork={<Mosaic urls={urls} shape="lg" iconSize={56} />}
        >
          <div className="flex flex-col items-center">
            <p className="flex items-center gap-1.5 text-caption text-fg-2">
              <CollectionDownloadedMark downloadKey={download.key} check />
              {subtitle}
            </p>
            {actions}
          </div>
        </CollapsingHeader>
      )}

      {empty ? (
        <EmptyState
          icon="queue"
          title="This playlist is empty"
          description="Find songs you love and add them here."
          action={
            <Button variant="accent" icon="search" onClick={() => void navigate('/search')}>
              Find songs
            </Button>
          }
        />
      ) : (
        <>
          <div className={cn('flex items-center justify-between gap-2', TOOLBAR_PAD)}>
            <TrackFilter
              open={filterOpen}
              query={query}
              shown={shownRows?.length ?? entries.length}
              total={entries.length}
              disabled={editing}
              onOpenChange={setFilterOpen}
              onQueryChange={setQuery}
            />
            <SortButton sort={sort} onChange={setSort} keys={SORT_KEYS} disabled={editing} compact={filterOpen} />
          </div>
          {editing ? (
            <ReorderList
              entries={entries}
              onRemove={(entryId) => removeEntry.mutate(id, entryId)}
              onCommit={(entryIds, done) => {
                if (sort.key !== CUSTOM.key) setSort(CUSTOM);
                reorder.mutate({ playlistId: id, entryIds }, { onSettled: done });
              }}
            />
          ) : shownRows && shownRows.length === 0 ? (
            <EmptyState
              icon="search"
              title="Not in this playlist"
              description={`Nothing matches “${query.trim()}”.`}
              action={
                <Button variant="accent" icon="search" onClick={() => void navigate(`/search?q=${encodeURIComponent(query.trim())}`)}>
                  Search all of BOOTLEG
                </Button>
              }
            />
          ) : (
            <>
              {columns && <TrackTableHeader columns={columns} className={LIST_PAD} />}
              <VirtualList
                items={shownRows ?? entries.map((entry, i) => ({ entry, i }))}
                estimateSize={64}
                className={LIST_PAD}
                getKey={(r) => r.entry.entryId}
                renderItem={(r) => (
                  <PlaylistTrackRow
                    entry={r.entry}
                    columns={columns}
                    number={r.i + 1}
                    onPlay={() => usePlayerStore.getState().play(tracks, r.i, context, entries.map((e) => e.entryId))}
                    onRemove={() => removeEntry.mutate(id, r.entry.entryId)}
                  />
                )}
              />
            </>
          )}
        </>
      )}

      <Modal open={renameSheet} onClose={() => setRenameSheet(false)} title="Rename playlist">
        <NameForm
          initial={name}
          submitLabel="Save"
          onCancel={() => setRenameSheet(false)}
          onSubmit={(next) => {
            setRenameSheet(false);
            if (next !== name) rename.mutate({ id, name: next });
          }}
        />
      </Modal>

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete playlist?">
        <p className="px-5 pb-4 text-body text-fg-2">
          “{name}” will be removed from your library. You can undo right after.
        </p>
        <div className="flex justify-end gap-2 px-5 pb-2">
          <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setConfirmDelete(false);
              void deletePlaylist.mutate(id);
              void navigate('/library', { replace: true });
            }}
          >
            Delete
          </Button>
        </div>
      </Modal>
      {download.sheet}
    </div>
    </DownloadScope>
  );
}

/** Desktop inline rename: Enter or blur saves, Escape cancels. */
function InlineName({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(save ? value.trim() : null);
  };
  return (
    <input
      autoFocus
      value={value}
      maxLength={80}
      aria-label="Playlist name"
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }}
      className={cn(COLLECTION_TITLE, 'mt-1 block w-full rounded-sm bg-white/10 px-0 font-extrabold text-fg outline-none')}
    />
  );
}
