import { useNavigate } from 'react-router';
import type { Track } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { LabelChip } from '../../ui/LabelChip';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { describe, entityOf, unpack } from './topResultView';
import type { RecentEntity } from './recentStore';
import type { TopPick } from './rank';
import { SourceIcon } from './SourceIcon';
import { TrackMenu } from '../tracks/TrackMenu';
import { addToQueueWithUndo } from '../tracks/trackMenuItems';
import { SwipeRow } from '../../ui/SwipeRow';
import { useInNextUp } from '../../player/useInNextUp';




/**
 * Large card for the best match. Track: play (the whole song list from it when `queue` is given).
 * Everything else: navigate.
 */
export function TopResultCard({ pick, queue, context, onInteract }: { pick: TopPick; queue?: readonly Track[]; context: PlaybackContext; onInteract: (entity?: RecentEntity) => void }) {
  const navigate = useNavigate();
  const { top, source: rowSource } = unpack(pick);
  const v = describe(top);
  const queued = useInNextUp(top.type === 'track' ? top.track.id : '');
  const source = rowSource ?? v.source;
  const activate = () => {
    onInteract(entityOf(top));
    if (top.type === 'track') {
      const at = queue ? queue.findIndex((t) => t.id === top.track.id) : -1;
      if (queue && at >= 0) usePlayerStore.getState().play(queue.slice(), at, context);
      else usePlayerStore.getState().play([top.track], 0, context);
    }
    else if (v.to) void navigate(v.to, top.type === 'artist' ? { state: { art: v.art, name: v.title } } : undefined);
  };

  const card = (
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
          {source && <SourceIcon source={source} size={14} className="shrink-0 text-fg-3" />}
          <span className="truncate text-body text-fg-2">{v.subtitle}</span>
        </span>
      </span>
      {top.type === 'track' && (
        <span className="fill-accent flex size-12 shrink-0 items-center justify-center rounded-full">
          <Icon name="play" size={22} />
        </span>
      )}
    </Pressable>
  );

  return (
    <section aria-label="Top result">
      <h2 className="mb-3 flex min-h-11 items-end text-heading font-bold text-fg">Top result</h2>
      {/* A song gets the song menu on right-click / long-press (add to playlist, queue, ...). */}
      {top.type === 'track' ? (
        <SwipeRow
          rounded="rounded-lg"
          right={queued ? undefined : { label: 'Queue', icon: 'queue', kind: 'add', onCommit: () => addToQueueWithUndo(top.track) }}
        >
          <TrackMenu track={top.track}>{card}</TrackMenu>
        </SwipeRow>
      ) : (
        card
      )}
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
