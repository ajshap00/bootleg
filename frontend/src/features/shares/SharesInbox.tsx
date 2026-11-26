import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useSentShares, useShares } from '../../api/queries';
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

/** Cover for a share row: a song's art plays it (labelled with who it plays for), a playlist's is static. */
function ShareArt({ share, playLabel }: { share: Share; playLabel: string }) {
  const { track, playlist } = share;
  const play = () => {
    if (track) usePlayerStore.getState().play([track], 0, { kind: 'other', label: playLabel, route: '/shares' });
  };
  if (track) {
    return (
      <Pressable pressScale={0.96} onClick={play} aria-label={`Play ${track.title}`} className="relative shrink-0 rounded-sm">
        <Artwork src={track.artworkUrl} shape="sm" size={56} />
        <span className="absolute inset-0 flex items-center justify-center rounded-sm bg-black/35 text-white">
          <Icon name="play" size={20} />
        </span>
      </Pressable>
    );
  }
  if (playlist) {
    return (
      <div className="size-14 shrink-0 overflow-hidden rounded-sm">
        <PlaylistArt playlist={playlist} className="w-full rounded-sm" />
      </div>
    );
  }
  return null;
}

function ListSkeleton() {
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

function ShareRow({ share, fresh }: { share: Share; fresh: boolean }) {
  const navigate = useNavigate();
  const accept = useAcceptShare();
  const { track, playlist } = share;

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
      <ShareArt share={share} playLabel={`Shared by ${share.from.username}`} />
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

/**
 * Received shares, newest first. Unseen ones keep their dot for this visit, then are marked seen;
 * a share that arrives (by the background poll) while the inbox is open gets the same treatment.
 */
export function SharesInbox() {
  const q = useShares();
  const markSeen = useMarkSeen();
  const [fresh, setFresh] = useState<ReadonlySet<number> | null>(null);
  const marked = useRef(new Set<number>());

  if (q.data) {
    const arrived = q.data.filter((s) => !s.seen && !fresh?.has(s.id)).map((s) => s.id);
    if (fresh === null || arrived.length > 0) setFresh(new Set([...(fresh ?? []), ...arrived]));
  }

  useEffect(() => {
    fresh?.forEach((id) => {
      if (marked.current.has(id)) return;
      marked.current.add(id);
      markSeen.mutate(id);
    });
    // Marks each unseen share once, when it joins the captured set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <ListSkeleton />;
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

function SentRow({ share }: { share: Share }) {
  const { track, playlist } = share;
  return (
    <li className="flex items-start gap-3 px-4 py-3 lg:px-8">
      <span className="mt-1 w-2 shrink-0" aria-hidden="true" />
      <ShareArt share={share} playLabel="Shared by you" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-body font-semibold text-fg">{track?.title ?? playlist?.name ?? 'Unavailable'}</p>
        <p className="truncate text-caption text-fg-2">
          {track ? `${track.artist} · ` : playlist ? `${plural(playlist.trackCount, 'song')} · ` : ''}
          To {share.to?.username ?? 'someone'} · {relativeTime(share.createdAt)}
        </p>
        <p className="text-caption text-fg-3">{share.seen ? 'Seen' : 'Not seen yet'}</p>
        {share.message && (
          <p className="mt-1 rounded-md bg-surface-high px-3 py-2 text-caption text-fg-2">{share.message}</p>
        )}
      </div>
    </li>
  );
}

/** Shares this user sent, newest first, with whether each recipient has seen it. */
export function SentShares() {
  const q = useSentShares();
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <ListSkeleton />;
  if (q.data.length === 0) {
    return (
      <EmptyState icon="share" title="Nothing sent yet" description="Songs and playlists you share with friends will show up here." />
    );
  }
  return (
    <ul>
      {q.data.map((s) => (
        <SentRow key={s.id} share={s} />
      ))}
    </ul>
  );
}
