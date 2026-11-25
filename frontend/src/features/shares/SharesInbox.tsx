import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useShares } from '../../api/queries';
import type { Share } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { PlaylistArt } from '../library/PlaylistArt';
import { useAcceptShare, useMarkSeen } from './api';
import { relativeTime } from '../library/format';
import { plural } from '../album/format';

function ShareRow({ share, fresh }: { share: Share; fresh: boolean }) {
  const navigate = useNavigate();
  const accept = useAcceptShare();
  const { track, playlist } = share;

  const play = () => {
    if (track) usePlayerStore.getState().play([track], 0, { kind: 'other', label: `Shared by ${share.from.username}`, route: '/shares' });
  };
  const add = () =>
    accept.mutate(share.id, {
      onSuccess: (p) => {
        toast(`Added ${p.name} to your library`);
        void navigate(`/playlist/${p.id}`);
      },
    });

  return (
    <li className="flex items-start gap-3 px-4 py-3 lg:px-8">
      <span className="mt-1 flex w-2 shrink-0 justify-center" aria-hidden="true">
        {fresh && <span className="size-2 rounded-full bg-accent" />}
      </span>
      {track ? (
        <Pressable pressScale={0.96} onClick={play} aria-label={`Play ${track.title}`} className="relative shrink-0 rounded-sm">
          <Artwork src={track.artworkUrl} shape="sm" size={56} />
          <span className="absolute inset-0 flex items-center justify-center rounded-sm bg-black/35 text-white">
            <Icon name="play" size={20} />
          </span>
        </Pressable>
      ) : playlist ? (
        <div className="size-14 shrink-0 overflow-hidden rounded-sm">
          <PlaylistArt playlist={playlist} className="w-full rounded-sm" />
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-body font-semibold text-fg">{track?.title ?? playlist?.name ?? 'Unavailable'}</p>
        <p className="truncate text-caption text-fg-2">
          {track ? `${track.artist} · ` : playlist ? `${plural(playlist.trackCount, 'song')} · ` : ''}
          from {share.from.username} · {relativeTime(share.createdAt)}
        </p>
        {share.message && (
          <p className="mt-1 rounded-md bg-surface-high px-3 py-2 text-caption text-fg-2">{share.message}</p>
        )}
        {playlist && (
          <div className="mt-1">
            <Button size="sm" variant="secondary" icon={accept.isSuccess ? 'check' : 'plus'} loading={accept.isPending} disabled={accept.isSuccess} onClick={add}>
              {accept.isSuccess ? 'Added' : 'Add to my library'}
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

/** Received shares, newest first. Unseen ones keep their dot for this visit, then are marked seen. */
export function SharesInbox() {
  const q = useShares();
  const markSeen = useMarkSeen();
  const [fresh, setFresh] = useState<ReadonlySet<number> | null>(null);

  if (q.data && fresh === null) setFresh(new Set(q.data.filter((s) => !s.seen).map((s) => s.id)));

  useEffect(() => {
    if (!fresh) return;
    fresh.forEach((id) => markSeen.mutate(id));
    // Run once per visit, when the unseen set is captured.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) {
    return (
      <div className="flex flex-col gap-4 px-4 py-3 lg:px-8" aria-hidden="true">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-14 shrink-0 rounded-sm" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-3.5 w-3/5" />
              <Skeleton className="h-3 w-2/5" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (q.data.length === 0) {
    return (
      <EmptyState
        icon="share"
        title="Nothing shared yet"
        description="Songs and playlists your friends send you will show up here."
      />
    );
  }
  return (
    <ul>
      {q.data.map((s) => (
        <ShareRow key={s.id} share={s} fresh={!!fresh?.has(s.id)} />
      ))}
    </ul>
  );
}
