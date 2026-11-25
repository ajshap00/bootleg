import { NavLink } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchPlaylist, usePlaylists } from '../../api/queries';
import { Skeleton } from '../../ui/Skeleton';
import { cn } from '../../ui/cn';
import { pluralSongs } from '../album/format';
import { CreatePlaylistButton } from './CreatePlaylist';
import { CollectionDownloadedMark } from '../downloads/DownloadedMark';
import { collectionKey } from '../downloads/store';
import { Mosaic } from './Mosaic';

const ROW = 'flex min-h-11 items-center gap-3 rounded-sm px-2 py-1 transition-[background-color,transform] active:scale-[0.98]';

/** Desktop sidebar section: header with "+" and one compact row per playlist. */
export function SidebarPlaylists({ className }: { className?: string }) {
  const qc = useQueryClient();
  const { data, isPending } = usePlaylists();
  return (
    <section className={cn('flex min-h-0 flex-col', className)} aria-label="Playlists">
      <div className="flex items-center justify-between pl-2">
        <h2 className="text-caption font-bold uppercase text-fg-3">Playlists</h2>
        <CreatePlaylistButton />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {isPending &&
          [0, 1, 2].map((i) => (
            <div key={i} className="flex min-h-11 items-center gap-3 px-2 py-1" aria-hidden="true">
              <Skeleton className="size-9 shrink-0" />
              <Skeleton className="h-3.5 w-3/5" />
            </div>
          ))}
        {data?.length === 0 && <p className="px-2 py-2 text-caption text-fg-3">Create your first playlist with +</p>}
        {data?.map((p) => {
          const body = (
            <>
              <Mosaic urls={p.coverUrl ? [p.coverUrl] : p.mosaic} size={36} shape="xs" iconSize={16} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{p.name}</span>
                <span className="flex min-w-0 items-center gap-1">
                  <CollectionDownloadedMark downloadKey={collectionKey('playlist', String(p.id))} />
                  <span className="truncate text-micro text-fg-3">{pluralSongs(p.trackCount)}</span>
                </span>
              </span>
            </>
          );
          // Optimistic rows have a negative temp id until the server answers.
          if (p.id < 0) return <div key={p.id} className={cn(ROW, 'opacity-60')}>{body}</div>;
          return (
            <NavLink
              key={p.id}
              to={`/playlist/${p.id}`}
              // A sidebar section switch, not a push: no page slide.
              viewTransition={false}
              onPointerEnter={() => prefetchPlaylist(qc, p.id)}
              onPointerDown={() => prefetchPlaylist(qc, p.id)}
              className={({ isActive }) => cn(ROW, isActive ? 'bg-white/10 text-fg' : 'text-fg-2 hover:bg-white/5 hover:text-fg')}
            >
              {body}
            </NavLink>
          );
        })}
      </div>
    </section>
  );
}
