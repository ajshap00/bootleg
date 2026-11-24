import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ArtworkSuggestion } from '../../api/types';
import { Artwork } from '../../ui/Artwork';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icons';
import { Skeleton } from '../../ui/Skeleton';
import { Pressable } from '../../ui/Pressable';
import { toast } from '../../ui/toast';
import { useDebounced } from '../search/useDebounced';
import { artworkKey, fetchArtworkSearch, fetchArtworkSuggestions, uploadArtwork } from './editDetails';
import type { ArtworkTarget } from './editDetails';

const SOURCE_LABEL: Record<ArtworkSuggestion['source'], string> = {
  original: 'Original', album: 'Album', spotify: 'Spotify', apple: 'Apple Music', youtube: 'YouTube',
  artist: 'Artist release', track: 'Song', soundcloud: 'SoundCloud', genius: 'Genius',
};

/**
 * Grid of alternative artwork (original, catalog matches, YouTube thumbnails, the linked artists'
 * releases) plus "Upload image…". `selected` is the chosen URL; the original tile selects null.
 */
export function ArtworkPicker({
  target,
  selected,
  onSelect,
}: {
  target: ArtworkTarget;
  selected: string | null;
  onSelect: (url: string | null) => void;
}) {
  const q = useQuery({ queryKey: artworkKey(target), queryFn: () => fetchArtworkSuggestions(target), staleTime: 5 * 60_000 });
  const [expanded, setExpanded] = useState(false);
  const more = useQuery({
    queryKey: artworkKey(target, true),
    queryFn: () => fetchArtworkSuggestions(target, true),
    staleTime: 5 * 60_000,
    enabled: expanded,
  });
  const [text, setText] = useState('');
  const term = useDebounced(text.trim(), 350);
  const searching = term.length >= 2 && text.trim().length >= 2;
  const found = useQuery({
    queryKey: ['artwork-search', term],
    queryFn: () => fetchArtworkSearch(term),
    staleTime: 5 * 60_000,
    enabled: searching,
  });
  const [uploaded, setUploaded] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const base = q.data ?? [];
  const seen = new Set(base.map((i) => i.url));
  const items = searching ? (found.data ?? []) : [...base, ...(more.data ?? []).filter((i) => !seen.has(i.url) && seen.add(i.url))];
  const addedNothing = !searching && expanded && more.isSuccess && items.length === base.length;
  const original = items.find((i) => i.source === 'original');
  const tiles: ArtworkSuggestion[] = [
    ...uploaded.map((url) => ({ url, label: 'Uploaded', source: 'original' as const })),
    ...items,
  ];
  if (selected && !tiles.some((t) => t.url === selected)) tiles.unshift({ url: selected, label: 'Current', source: 'original' });

  const upload = async (f: File) => {
    setUploading(true);
    try {
      const { url } = await uploadArtwork(f);
      setUploaded((u) => [url, ...u]);
      onSelect(url);
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'Could not upload the image');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="fill-glass flex h-11 min-w-0 items-center gap-2 rounded-full pl-3 ring-1 ring-white/10 focus-within:ring-accent">
        <Icon name="search" size={18} className="shrink-0 text-fg-2" />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={200}
          placeholder="Search artwork"
          aria-label="Search artwork"
          className="min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
        />
        {text && (
          <Pressable aria-label="Clear artwork search" onClick={() => setText('')} className="tap flex shrink-0 items-center justify-center text-fg-2 hover:text-fg">
            <Icon name="close" size={18} />
          </Pressable>
        )}
      </div>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Artwork suggestions">
        <li>
          <button
            type="button"
            onClick={() => file.current?.click()}
            disabled={uploading}
            className="flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-caption font-semibold text-fg-2 hover:text-fg disabled:opacity-50"
          >
            <Icon name="plus" size={20} />
            {uploading ? 'Uploading…' : 'Upload image…'}
          </button>
          <input
            ref={file}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void upload(f);
            }}
          />
        </li>
        {(searching ? found.isPending || term !== text.trim() : q.isPending || (expanded && more.isPending)) &&
          [0, 1, 2, 3, 4].map((i) => (
            <li key={`sk${i}`}>
              <Skeleton className="aspect-square w-full rounded-md" />
            </li>
          ))}
        {tiles.map((t) => {
          const isOriginal = t === original;
          const on = isOriginal ? selected === null || selected === t.url : selected === t.url;
          return (
            <li key={t.url}>
              <button
                type="button"
                aria-pressed={on}
                aria-label={`${SOURCE_LABEL[t.source]}: ${t.label}`}
                onClick={() => onSelect(isOriginal ? null : t.url)}
                className="flex w-full min-w-0 flex-col gap-1 text-left"
              >
                <span className={'relative block rounded-md ' + (on ? 'ring-2 ring-accent ring-offset-2 ring-offset-elevated' : '')}>
                  <Artwork src={t.url} shape="md" />
                  {on && (
                    <span className="absolute right-1 top-1 flex size-6 items-center justify-center rounded-full bg-accent text-on-accent">
                      <Icon name="check" size={14} />
                    </span>
                  )}
                </span>
                <span className="truncate text-[11px] font-semibold text-fg-2">{SOURCE_LABEL[t.source]}</span>
                {t.label !== SOURCE_LABEL[t.source] && <span className="-mt-1 truncate text-[11px] text-fg-3">{t.label}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {searching && found.isSuccess && term === text.trim() && items.length === 0 && <p className="text-center text-caption text-fg-3">No results</p>}
      {searching && found.isError && <p className="text-caption text-fg-2">Could not search artwork.</p>}
      {!searching && q.isSuccess && !expanded && (
        <Button variant="secondary" size="sm" className="self-center" onClick={() => setExpanded(true)}>
          Show more
        </Button>
      )}
      {addedNothing && <p className="text-center text-caption text-fg-3">No more suggestions</p>}
      {!searching && more.isError && <p className="text-caption text-fg-2">Could not load more suggestions.</p>}
      {!searching && q.isError && <p className="text-caption text-fg-2">Could not load suggestions. You can still upload an image.</p>}
    </div>
  );
}
