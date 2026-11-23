import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { qk, useSearch } from '../../api/queries';
import type { ArtistPage, Track, TrackOverride } from '../../api/types';
import { Artwork } from '../../ui/Artwork';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { Skeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { useDebounced } from '../search/useDebounced';
import { Toggle } from '../settings/Toggle';
import {
  applySavedDetails,
  fetchOverride,
  overrideKey,
  resetOverride,
  saveOverride,
  useEditDetailsStore,
} from './editDetails';

const INPUT =
  'min-h-12 w-full rounded-md border border-line bg-surface-high px-4 text-[16px] text-fg outline-none placeholder:text-fg-3 focus:border-accent';
const LABEL = 'text-caption font-semibold text-fg-2';

interface LinkedArtist {
  id: string;
  name: string;
}

/** Mount once in the shell. Opens when `editDetailsStore.getState().open(track)` is called. */
export function EditDetailsHost() {
  const track = useEditDetailsStore((s) => s.track);
  const close = useEditDetailsStore((s) => s.close);
  // Keep the last track while the exit animation plays.
  const [last, setLast] = useState<Track | null>(null);
  if (track && track !== last) setLast(track);
  return (
    <Sheet open={!!track} onClose={close} title="Edit Details">
      {last && <EditLoader key={last.id} track={last} close={close} />}
    </Sheet>
  );
}

function EditLoader({ track, close }: { track: Track; close: () => void }) {
  const q = useQuery({ queryKey: overrideKey(track.id), queryFn: () => fetchOverride(track.id), staleTime: 0 });
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-3 px-5 pb-2">
        <Skeleton className="h-12 w-full rounded-md" />
        <Skeleton className="h-12 w-full rounded-md" />
        <Skeleton className="h-12 w-full rounded-md" />
      </div>
    );
  }
  if (q.isError) return <p className="px-5 py-4 text-caption text-fg-2">Could not load the details. Close and try again.</p>;
  return <EditForm track={track} ov={q.data} close={close} />;
}

function EditForm({ track, ov, close }: { track: Track; ov: TrackOverride; close: () => void }) {
  const qc = useQueryClient();
  // The original comes from the server once it saved the track; until then the row's copy is it.
  const original = ov.original ?? track;
  const shown = ov.track ?? track;
  const originalLinks = original.artistId ? [original.artistId] : [];
  const nameFor = (id: string, i: number): string =>
    qc.getQueryData<ArtistPage>(qk.artist(id))?.name ??
    (i === 0 ? (id === original.artistId ? original.artist : shown.artist) : id);

  const [title, setTitle] = useState(shown.title);
  const [artist, setArtist] = useState(shown.artist);
  const [album, setAlbum] = useState(shown.album ?? '');
  const [explicit, setExplicit] = useState(shown.explicit === true);
  const [links, setLinks] = useState<LinkedArtist[]>(() =>
    (ov.artistIds ?? originalLinks).map((id, i) => ({ id, name: nameFor(id, i) })),
  );
  const [picking, setPicking] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const ids = links.map((l) => l.id);
      const linksChanged = ids.join('\n') !== originalLinks.join('\n');
      const text = (v: string, orig: string | null | undefined) => (v.trim() === (orig ?? '').trim() ? null : v.trim());
      return saveOverride(track.id, {
        track: ov.original ? undefined : track,
        title: text(title, original.title),
        // Linking needs a name to show (and to group stats by): send it even when unchanged.
        artist: linksChanged && ids.length > 0 ? artist.trim() : text(artist, original.artist),
        artistIds: linksChanged ? ids : null,
        album: text(album, original.album),
        explicit: explicit === (original.explicit === true) ? null : explicit,
      });
    },
    onSuccess: (result) => {
      applySavedDetails(qc, result);
      toast('Details saved');
      close();
    },
    onError: (e) => toast(e.message || 'Could not save'),
  });

  const reset = useMutation({
    mutationFn: () => resetOverride(track.id),
    onSuccess: (result) => {
      applySavedDetails(qc, result);
      toast('Restored original details');
      close();
    },
    onError: (e) => toast(e.message || 'Could not reset'),
  });

  const pick = (a: LinkedArtist) => {
    if (links.some((l) => l.id === a.id)) return;
    const next = [...links, a];
    // Artist text that still reads as the original (or as the links so far) follows the links.
    const auto = artist.trim() === original.artist.trim() || artist.trim() === links.map((l) => l.name).join(', ');
    if (auto || !artist.trim()) setArtist(next.map((l) => l.name).join(', '));
    setLinks(next);
    setPicking(false);
  };

  return (
    <form
      className="flex flex-col gap-4 px-5 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (artist.trim() && title.trim()) save.mutate();
      }}
    >
      <div className="flex items-center gap-3">
        <Artwork src={track.artworkUrl} shape="sm" size={48} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-semibold text-fg">{shown.title}</p>
          <p className="truncate text-caption text-fg-2">{shown.artist}</p>
        </div>
        {ov.edited && (
          <span
            className="shrink-0 rounded-full bg-accent-soft px-2.5 py-1 text-[12px] font-semibold text-accent"
            title={ov.updatedBy ? `Edited by ${ov.updatedBy}` : undefined}
          >
            Edited
          </span>
        )}
      </div>

      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Title</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} placeholder={original.title}
          autoComplete="off" className={INPUT} />
      </label>

      <div className="flex flex-col gap-1.5">
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Artist</span>
          <input value={artist} onChange={(e) => setArtist(e.target.value)} maxLength={300} placeholder={original.artist}
            autoComplete="off" className={INPUT} />
        </label>
        <div className="flex flex-wrap items-center gap-2 pt-1" aria-label="Linked artists">
          {links.map((l) => (
            <span key={l.id} className="flex min-h-9 items-center gap-1 rounded-full bg-surface-high pl-3 pr-1 text-caption font-semibold text-fg">
              <Icon name="artist" size={14} className="text-fg-2" />
              <span className="max-w-[180px] truncate">{l.name}</span>
              <Pressable
                aria-label={`Unlink ${l.name}`}
                onClick={() => setLinks(links.filter((x) => x.id !== l.id))}
                className="flex size-9 items-center justify-center rounded-full text-fg-2 hover:text-fg"
              >
                <Icon name="close" size={14} />
              </Pressable>
            </span>
          ))}
          {!picking && links.length < 10 && (
            <Button size="sm" variant="ghost" icon="plus" onClick={() => setPicking(true)}>
              Link to Artist
            </Button>
          )}
        </div>
        {picking && <ArtistPicker initial={artist} onPick={pick} onCancel={() => setPicking(false)} />}
      </div>

      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Album</span>
        <input value={album} onChange={(e) => setAlbum(e.target.value)} maxLength={300} placeholder={original.album ?? 'None'}
          autoComplete="off" className={INPUT} />
      </label>

      <div className="flex min-h-11 items-center justify-between gap-3">
        <span className="text-body font-semibold text-fg">Explicit</span>
        <Toggle checked={explicit} onChange={setExplicit} label="Explicit" />
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {ov.edited && (
          <Button variant="danger" size="sm" className="mr-auto" loading={reset.isPending} onClick={() => reset.mutate()}>
            Reset to Original
          </Button>
        )}
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" variant="accent" disabled={!artist.trim() || !title.trim()} loading={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** Artist search (the regular search API's artist results) to link the song to a profile. */
function ArtistPicker({ initial, onPick, onCancel }: { initial: string; onPick: (a: LinkedArtist) => void; onCancel: () => void }) {
  const [term, setTerm] = useState(initial);
  const debounced = useDebounced(term.trim(), 300);
  const search = useSearch(debounced);
  const artists = (search.data?.artists ?? []).slice(0, 6);
  return (
    <div className="flex flex-col gap-1 rounded-md border border-line p-2">
      <div className="flex items-center gap-2">
        <input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Search artists"
          aria-label="Search artists"
          autoComplete="off"
          enterKeyHint="search"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
          className={INPUT}
        />
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {search.isFetching && artists.length === 0 && <Skeleton className="h-12 w-full rounded-md" />}
      {debounced && !search.isFetching && artists.length === 0 && (
        <p className="px-2 py-2 text-caption text-fg-2">No artists found.</p>
      )}
      {artists.map((a) => (
        <Pressable
          key={a.browseId}
          pressScale={0.98}
          onClick={() => onPick({ id: a.browseId, name: a.name })}
          className="flex min-h-12 w-full items-center gap-3 rounded-md px-2 text-left hover:bg-white/5"
        >
          <Artwork src={a.artworkUrl} shape="full" size={36} />
          <span className="min-w-0 flex-1 truncate text-body font-semibold text-fg">{a.name}</span>
          {a.subscribers && <span className="shrink-0 text-caption text-fg-3">{a.subscribers}</span>}
        </Pressable>
      ))}
    </div>
  );
}
