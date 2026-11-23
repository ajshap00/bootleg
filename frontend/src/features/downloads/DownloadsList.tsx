import { useShallow } from 'zustand/react/shallow';
import { Artwork } from '../../ui/Artwork';
import { IconButton } from '../../ui/IconButton';
import { PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { FailedChip } from './FailedDownloads';
import { removeCollection, retryCollection } from './manager';
import { formatBytes } from './hooks';
import { progressOf, useDownloads } from './store';
import type { DownloadedCollection } from './store';

const KIND: Record<DownloadedCollection['kind'], string> = {
  album: 'Album',
  ytplaylist: 'Playlist',
  playlist: 'Playlist',
  mixtape: 'Mixtape',
  unofficial: 'Mixtape',
};

function Row({ c }: { c: DownloadedCollection }) {
  const { done, total, bytes } = useDownloads(useShallow((s) => progressOf(c, s.tracks)));
  const pct = total ? done / total : 0;
  const detail =
    c.status === 'done'
      ? c.kind === 'mixtape' // segments share one audio file, so a count would read "1 song"
        ? `${KIND[c.kind]} · ${formatBytes(bytes)}`
        : `${KIND[c.kind]} · ${total} ${total === 1 ? 'song' : 'songs'} · ${formatBytes(bytes)}`
      : c.status === 'downloading'
        ? `Downloading ${done} of ${total} · ${formatBytes(bytes)}`
        : `${c.error ?? 'Incomplete'} · ${done} of ${total}`;
  return (
    <li className="flex items-center gap-1">
      <PressableLink to={c.route} className="flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-md px-1 py-1.5 text-left">
        <div className="size-14 shrink-0 overflow-hidden rounded-xs">
          <Artwork src={c.artworkUrl} shape="none" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-body font-semibold text-fg">{c.title}</span>
          <span className={cn('truncate text-caption', c.status === 'error' ? 'text-danger' : 'text-fg-2')}>{detail}</span>
          {c.status === 'downloading' && (
            <span className="h-1 w-full max-w-48 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
              <span className="block h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${Math.round(pct * 100)}%` }} />
            </span>
          )}
        </div>
      </PressableLink>
      <FailedChip collectionKey={c.key} />
      {c.status === 'error' && <IconButton icon="repeat" label={`Retry ${c.title}`} onClick={() => retryCollection(c.key)} />}
      <IconButton icon="close" label={`Remove ${c.title}`} onClick={() => void removeCollection(c.key)} />
    </li>
  );
}

export function DownloadsList({ items }: { items: DownloadedCollection[] }) {
  return (
    <ul className="flex flex-col">
      {items.map((c) => (
        <Row key={c.key} c={c} />
      ))}
    </ul>
  );
}
