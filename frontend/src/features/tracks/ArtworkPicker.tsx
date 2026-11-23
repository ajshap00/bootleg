import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ArtworkSuggestion } from '../../api/types';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { Skeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { artworkKey, fetchArtworkSuggestions, uploadArtwork } from './editDetails';
import type { ArtworkTarget } from './editDetails';

const SOURCE_LABEL: Record<ArtworkSuggestion['source'], string> = {
  original: 'Original', album: 'Album', spotify: 'Spotify', apple: 'Apple Music', youtube: 'YouTube',
  artist: 'Artist release', track: 'Song',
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
  const [uploaded, setUploaded] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const items = q.data ?? [];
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
        {q.isPending &&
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
      {q.isError && <p className="text-caption text-fg-2">Could not load suggestions. You can still upload an image.</p>}
    </div>
  );
}
