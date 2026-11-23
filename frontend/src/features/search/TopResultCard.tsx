import { useNavigate } from 'react-router';
import type { TopResult } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { LabelChip } from '../../ui/LabelChip';
import { ExplicitBadge } from '../../ui/ExplicitBadge';

interface View {
  title: string;
  subtitle: string;
  art?: string | null;
  round: boolean;
  to?: string;
}

function describe(top: TopResult): View {
  switch (top.type) {
    case 'track':
      return { title: top.track.title, subtitle: `Song · ${top.track.artist}`, art: top.track.artworkUrl, round: false };
    case 'album':
      return {
        title: top.album.title,
        subtitle: `${top.album.kind === 'playlist' ? 'Playlist' : 'Album'} · ${top.album.artist}`,
        art: top.album.artworkUrl,
        round: false,
        to: top.album.kind === 'playlist' ? `/ytplaylist/${top.album.browseId}` : `/album/${top.album.browseId}`,
      };
    case 'artist':
      return { title: top.artist.name, subtitle: `Artist${top.artist.subscribers ? ` · ${top.artist.subscribers}` : ''}`, art: top.artist.artworkUrl, round: true, to: `/artist/${top.artist.browseId}` };
    case 'playlist':
      return { title: top.playlist.title, subtitle: `Playlist${top.playlist.author ? ` · ${top.playlist.author}` : ''}`, art: top.playlist.artworkUrl, round: false, to: `/ytplaylist/${top.playlist.playlistId}` };
  }
}

/** Large card for the best match. Track: play. Everything else: navigate. */
export function TopResultCard({ top, context, onInteract }: { top: TopResult; context: PlaybackContext; onInteract: () => void }) {
  const navigate = useNavigate();
  const v = describe(top);
  const activate = () => {
    onInteract();
    if (top.type === 'track') usePlayerStore.getState().play([top.track], 0, context);
    else if (v.to) void navigate(v.to);
  };

  return (
    <section aria-label="Top result">
      <h2 className="mb-3 flex min-h-11 items-end text-heading font-bold text-fg">Top result</h2>
      <Pressable
        onClick={activate}
        pressScale={0.98}
        aria-label={top.type === 'track' ? `Play ${v.title}` : `Open ${v.title}`}
        className="relative flex w-full items-center gap-4 rounded-lg bg-surface p-4 text-left transition-colors hover:bg-surface-high lg:gap-5 lg:p-5"
      >
        <Artwork src={v.art} alt="" shape={v.round ? 'full' : 'md'} size={96} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-title font-extrabold text-fg">{v.title}</span>
            <ExplicitBadge
              size="md"
              explicit={top.type === 'track' ? top.track.explicit : top.type === 'album' ? top.album.explicit : false}
            />
          </span>
          <span className="mt-1 flex items-center gap-1.5">
            {top.type === 'track' && top.track.labels.filter((l) => l !== 'official').slice(0, 2).map((l) => <LabelChip key={l} label={l} />)}
            <span className="truncate text-body text-fg-2">{v.subtitle}</span>
          </span>
        </span>
        {top.type === 'track' && (
          <span className="fill-accent flex size-12 shrink-0 items-center justify-center rounded-full">
            <Icon name="play" size={22} />
          </span>
        )}
      </Pressable>
    </section>
  );
}

export function TopResultSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="mb-3 flex min-h-11 items-end"><Skeleton className="h-5 w-28" /></div>
      <div className="flex items-center gap-4 rounded-lg bg-surface p-4 lg:gap-5 lg:p-5">
        <Skeleton className="size-24 shrink-0 rounded-md" />
        <div className="flex flex-1 flex-col gap-2.5">
          <Skeleton className="h-6 w-3/5" />
          <Skeleton className="h-3.5 w-2/5" />
        </div>
      </div>
    </div>
  );
}
