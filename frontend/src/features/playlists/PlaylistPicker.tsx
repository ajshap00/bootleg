import { useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useAddToPlaylist, useCreatePlaylist, useRemoveFromPlaylist } from '../../api/mutations';
import { qk, usePlaylists } from '../../api/queries';
import type { Playlist, PlaylistEntry, PlaylistSummary, Track } from '../../api/types';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { Modal } from './Modal';
import { Mosaic } from './Mosaic';
import { NameForm } from './NameForm';
import { usePlaylistPicker } from './pickerStore';
import { pluralSongs } from '../album/format';

/** Mount once in the shell. Opens when `pickerStore.open(tracks)` is called. */
export function PlaylistPickerHost() {
  const isOpen = usePlaylistPicker((s) => s.isOpen);
  const tracks = usePlaylistPicker((s) => s.tracks);
  const close = usePlaylistPicker((s) => s.close);
  return (
    <Modal open={isOpen} onClose={close} title="Add to playlist">
      <PickerBody tracks={tracks} close={close} />
    </Modal>
  );
}

/** Only the first playlists get the "already added" check; each one costs a request. */
const CHECK_LIMIT = 12;

const ROW = 'flex min-h-[60px] w-full items-center gap-3 rounded-md px-3 text-left transition-colors hover:bg-white/5';

function PickerBody({ tracks, close }: { tracks: Track[]; close: () => void }) {
  const [creating, setCreating] = useState(false);
  const { data: playlists, isPending } = usePlaylists();
  const add = useAddToPlaylist();
  const remove = useRemoveFromPlaylist();
  const create = useCreatePlaylist();

  const single = tracks.length === 1 ? tracks[0] : undefined;
  const details = useQueries({
    queries: (playlists ?? []).map((p, i) => ({
      queryKey: qk.playlist(p.id),
      queryFn: () => api.get<Playlist>(`/api/playlists/${p.id}`),
      enabled: !!single && p.id > 0 && i < CHECK_LIMIT,
      staleTime: 30_000,
    })),
  });
  /** The single track's entry in playlist i, when it is already there. */
  const entryIn = (i: number) => (single ? details[i]?.data?.entries.find((e) => e.track.id === single.id) : undefined);

  // A playlist that already has the song toggles it off (the removal toast offers Undo).
  const toggle = (p: PlaylistSummary, entry: PlaylistEntry | undefined) => {
    close();
    if (!entry) {
      add.mutate({ playlistId: p.id, tracks });
      return;
    }
    // A just-added entry has a temporary negative id until the server confirms it.
    if (entry.entryId > 0) remove.mutate(p.id, entry.entryId);
    else toast(`Already in ${p.name}`);
  };

  if (creating) {
    return (
      <NameForm
        initial={tracks[0]?.title ?? ''}
        submitLabel="Create"
        onCancel={() => setCreating(false)}
        onSubmit={(name) => {
          close();
          create.mutate({ name, tracks });
          toast(`Added to ${name}`);
        }}
      />
    );
  }

  return (
    <div className="flex flex-col px-2">
      <Pressable pressScale={0.98} className={ROW} onClick={() => setCreating(true)}>
        <span className="flex size-12 shrink-0 items-center justify-center rounded-sm bg-surface-high text-fg">
          <Icon name="plus" size={22} />
        </span>
        <span className="text-body font-semibold text-fg">New playlist</span>
      </Pressable>
      {isPending &&
        [0, 1, 2].map((i) => (
          <div key={i} className="flex min-h-[60px] items-center gap-3 px-3" aria-hidden="true">
            <Skeleton className="size-12 shrink-0" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-3.5 w-1/2" />
              <Skeleton className="h-3 w-1/4" />
            </div>
          </div>
        ))}
      {playlists?.map((p, i) => {
        const entry = entryIn(i);
        return (
          <Pressable
            key={p.id}
            pressScale={0.98}
            className={ROW}
            onClick={() => toggle(p, entry)}
            aria-label={entry ? `Remove from ${p.name}` : `Add to ${p.name}`}
          >
            <Mosaic urls={p.coverUrl ? [p.coverUrl] : p.mosaic} size={48} shape="sm" iconSize={20} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-semibold text-fg">{p.name}</span>
              <span className="block truncate text-caption text-fg-2">{pluralSongs(p.trackCount)}</span>
            </span>
            {entry && <Icon name="check" size={20} className="shrink-0 text-accent" aria-label="Already added" />}
          </Pressable>
        );
      })}
    </div>
  );
}
