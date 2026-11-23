import { useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useArtist, useArtistUnofficial, useSearch } from '../../api/queries';
import type { AlbumSuggestion } from '../../api/types';
import { Artwork } from '../../ui/Artwork';
import { useDebounced } from '../search/useDebounced';
import { groupOptions, normAlbum } from './albumOptions';
import type { Option, Source } from './albumOptions';
import { albumSuggestKey, fetchAlbumSuggestions } from './editDetails';

/** A picked album: sets both the album name and its id (the song then links to that page). */
export interface AlbumPick {
  id: string;
  title: string;
}

const SOURCE_LABEL: Record<Source, string> = {
  custom: 'Your custom albums',
  artist: 'Linked artist',
  library: 'Your library',
  search: 'Search',
};
const KIND_LABEL: Record<AlbumSuggestion['kind'], string> = {
  album: 'Album', single: 'Single', ep: 'EP', playlist: 'Playlist', mixtape: 'Mixtape',
};

function subtitle(o: Option): string {
  if (o.source === 'custom') return `Custom · ${o.trackCount ?? 0} ${o.trackCount === 1 ? 'song' : 'songs'}`;
  return [KIND_LABEL[o.kind], o.artist, o.year].filter(Boolean).join(' · ');
}

/**
 * Album text field with a suggestion list under it (inline, so it is a tappable list on phones).
 * Up/Down move, Enter picks, Escape closes. Typing after a pick drops the pick: the name alone
 * makes a custom album.
 */
export function AlbumField({
  value,
  onChange,
  onPick,
  artistIds,
  placeholder,
  inputClassName,
}: {
  value: string;
  onChange: (v: string) => void;
  onPick: (p: AlbumPick) => void;
  artistIds: readonly string[];
  placeholder: string;
  inputClassName: string;
}) {
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const q = useDebounced(value.trim(), 150);
  const searchTerm = useDebounced(value.trim(), 400);
  // Warm the primary artist's cached releases once (the suggestion endpoint never calls upstream).
  const primary = focused ? artistIds[0] : undefined;
  const artistQ = useArtist(primary);
  // A Spotify artist from search (`spotify:<id>`) answers with its YT artist page: use that id.
  const resolved = primary?.startsWith('spotify:') ? artistQ.data?.browseId : primary;
  const unofficialQ = useArtistUnofficial(resolved?.startsWith('spotify:') ? undefined : resolved);
  const ids = useMemo(
    () => (resolved && resolved !== artistIds[0] ? [resolved, ...artistIds.slice(1)] : artistIds),
    [resolved, artistIds],
  );
  const warm = (artistQ.data ? 1 : 0) + (unofficialQ.data ? 2 : 0);
  const suggest = useQuery({
    queryKey: albumSuggestKey(q, ids, warm),
    queryFn: () => fetchAlbumSuggestions(q, ids),
    enabled: focused,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
  const search = useSearch(focused && searchTerm.length >= 3 ? searchTerm : '');

  const options = useMemo<Option[]>(() => {
    const own = suggest.data ?? [];
    const seen = new Set(own.map((o) => o.albumId));
    const fromSearch: Option[] = (search.data?.albums ?? [])
      .filter((a) => a.kind !== 'playlist' && !seen.has(a.browseId))
      .slice(0, 5)
      .map((a) => ({
        albumId: a.browseId, title: a.title, artist: a.artist, year: a.year, artworkUrl: a.artworkUrl,
        kind: a.kind, source: 'search', match: 5,
      }));
    return [...own, ...fromSearch];
  }, [suggest.data, search.data]);
  const groups = useMemo(() => groupOptions(options), [options]);
  const flat = groups.flatMap((g) => g.items);
  const shown = open && flat.length > 0;

  const pick = (o: Option) => {
    onPick({ id: o.albumId, title: o.title });
    setOpen(false);
    setActive(-1);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <input
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => {
          setFocused(true);
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          // A typed name that is a real album's name links to it instead of making a duplicate.
          const typed = normAlbum(value);
          // Only the linked artist's releases: a same-named album by someone else is not this song's.
          const real = typed && flat.find((o) => o.source === 'artist' && normAlbum(o.title) === typed);
          if (real) onPick({ id: real.albumId, title: real.title });
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!flat.length) return;
            e.preventDefault();
            setOpen(true);
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive((i) => (i < 0 ? (step > 0 ? 0 : flat.length - 1) : (i + step + flat.length) % flat.length));
          } else if (e.key === 'Enter' && shown && active >= 0 && flat[active]) {
            e.preventDefault();
            pick(flat[active]);
          } else if (e.key === 'Escape' && shown) {
            // Close the list only; the sheet stays open.
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            setActive(-1);
          }
        }}
        maxLength={300}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-label="Album"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={listId}
        aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
        className={inputClassName}
      />
      {shown && (
        <div
          id={listId}
          role="listbox"
          aria-label="Album suggestions"
          className="flex max-h-72 flex-col overflow-y-auto overscroll-contain rounded-md border border-line bg-surface-high py-1"
        >
          {groups.map((g) => (
            <div key={g.source} role="group" aria-label={SOURCE_LABEL[g.source]}>
              <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-fg-3">
                {SOURCE_LABEL[g.source]}
              </p>
              {g.items.map((o, k) => {
                const i = g.start + k;
                return (
                  <div
                    key={`${o.source}:${o.albumId}`}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    // Keep focus in the input so blur does not close the list before the tap lands.
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(o)}
                    className={
                      'flex min-h-12 cursor-pointer items-center gap-3 px-3 py-1.5 text-left ' +
                      (i === active ? 'bg-white/10' : 'hover:bg-white/5')
                    }
                  >
                    <Artwork src={o.artworkUrl} shape="sm" size={36} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-body font-semibold text-fg">{o.title}</span>
                      <span className="truncate text-caption text-fg-2">{subtitle(o)}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
          {normAlbum(value) && !flat.some((o) => normAlbum(o.title) === normAlbum(value)) && (
            <p className="px-3 pb-1.5 pt-2 text-caption text-fg-3">
              Not listed? Save to make “{value.trim()}” a custom album.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
