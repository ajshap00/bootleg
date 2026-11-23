import { memo, useRef } from 'react';
import { useNavigate } from 'react-router';
import type { Label, Track } from '../../api/types';
import { prepareStream } from '../../player/engine';
import { formatTime } from '../../player/format';
import { PlayingIndicator } from '../../player/PlayingIndicator';
import { useToggleLike } from '../../api/mutations';
import { useIsLiked } from '../../api/queries';
import { usePlayerStore } from '../../player/store';
import { Icon } from '../../ui/Icons';
import { pickerStore } from '../playlists/pickerStore';
import { shareStore } from '../shares/shareStore';
import { useIsTrackDownloaded } from '../downloads/store';
import { Artwork } from '../../ui/Artwork';
import { ContextMenu } from '../../ui/ContextMenu';
import type { ContextMenuItem } from '../../ui/ContextMenu';
import { LabelChip } from '../../ui/LabelChip';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { Pressable } from '../../ui/Pressable';
import { SwipeRow } from '../../ui/SwipeRow';
import { toast } from '../../ui/toast';
import { cn } from '../../ui/cn';

/** Optional overrides. Like, Add to Playlist and Share default to the library handlers. */
export interface TrackRowActions {
  onLike?: (track: Track) => void;
  liked?: boolean;
  onAddToPlaylist?: (track: Track) => void;
  onShare?: (track: Track) => void;
}

export interface TrackRowProps extends TrackRowActions {
  track: Track;
  /** Called when the row is tapped. */
  onPlay?: () => void;
  /** Stable alternative to `onPlay`, keeps memo() effective in long lists. */
  onPlayAt?: (index: number) => void;
  index?: number;
  /** 1-based position shown instead of artwork (album tracklists). */
  number?: number;
  hideArtwork?: boolean;
  /** Labels not worth a chip here (e.g. 'official' on official album pages). */
  hideLabels?: readonly Label[];
  /** Extra trailing node, e.g. a drag handle. */
  trailing?: React.ReactNode;
  /** Opaque row background for the swipe layer. */
  className?: string;
}

/** Mouse hover this long before a click starts the stream resolve early. */
const HOVER_PREPARE_MS = 120;

/** "Official" is the norm, so rows only call out unofficial material by default. */
const DEFAULT_HIDDEN_LABELS: readonly Label[] = ['official'];

function TrackRowImpl({
  track,
  onPlay,
  onPlayAt,
  index = 0,
  number,
  hideArtwork,
  hideLabels = DEFAULT_HIDDEN_LABELS,
  trailing,
  className,
  onLike,
  liked,
  onAddToPlaylist,
  onShare,
}: TrackRowProps) {
  const navigate = useNavigate();
  const hoverTimer = useRef<number | undefined>(undefined);
  const active = usePlayerStore((s) => s.current?.track.id === track.id);
  const playing = usePlayerStore((s) => s.current?.track.id === track.id && s.playing);

  const downloaded = useIsTrackDownloaded(track.videoId);
  const likedNow = useIsLiked(track.id);
  const { toggle } = useToggleLike();
  const isLiked = liked ?? likedNow;
  const like = onLike ?? toggle;
  const addToPlaylist = onAddToPlaylist ?? ((t: Track) => pickerStore.getState().open([t]));

  const items: ContextMenuItem[] = [
    {
      label: 'Play Next',
      icon: 'next',
      onSelect: () => {
        usePlayerStore.getState().playNext([track]);
        toast('Playing next');
      },
    },
    {
      label: 'Add to Queue',
      icon: 'queue',
      onSelect: () => {
        usePlayerStore.getState().addToQueue([track]);
        toast('Added to queue');
      },
    },
  ];
  items.push({ label: isLiked ? 'Remove from Liked' : 'Like', icon: isLiked ? 'heart-filled' : 'heart', onSelect: () => like(track) });
  items.push({ label: 'Add to Playlist…', icon: 'plus', onSelect: () => addToPlaylist(track) });
  if (track.artistId) items.push({ label: 'Go to Artist', icon: 'library', onSelect: () => void navigate(`/artist/${track.artistId}`) });
  if (track.albumId) items.push({ label: 'Go to Album', icon: 'library', onSelect: () => void navigate(`/album/${track.albumId}`) });
  items.push({ label: 'Share…', icon: 'share', onSelect: () => (onShare ?? ((t: Track) => shareStore.getState().open('track', t)))(track) });

  return (
    <SwipeRow
      actionLabel="Queue"
      actionIcon="plus"
      className={className}
      onCommit={() => {
        usePlayerStore.getState().addToQueue([track]);
        toast('Added to queue');
      }}
    >
      <ContextMenu items={items}>
        <Pressable
          pressScale={0.985}
          onClick={onPlayAt ? () => onPlayAt(index) : onPlay}
          // Resolve the stream while the finger or mouse is still on the row, so the tap
          // finds it ready. Hover only for a real mouse: touch scrolling must not fire bursts.
          onPointerDown={() => prepareStream(track.videoId)}
          onPointerEnter={(e) => {
            if (e.pointerType !== 'mouse') return;
            window.clearTimeout(hoverTimer.current);
            hoverTimer.current = window.setTimeout(() => prepareStream(track.videoId), HOVER_PREPARE_MS);
          }}
          onPointerLeave={() => window.clearTimeout(hoverTimer.current)}
          aria-label={`Play ${track.title} by ${track.artist}`}
          className="flex min-h-[60px] w-full items-center gap-3 rounded-sm px-3 py-2 text-left transition-colors hover:bg-white/5"
        >
          {number !== undefined && (
            <span className="flex w-6 shrink-0 justify-center text-caption font-medium text-fg-3">
              {active ? <PlayingIndicator playing={playing} /> : <span className="tabular">{number}</span>}
            </span>
          )}
          {!hideArtwork && number === undefined && (
            <span className="relative shrink-0">
              <Artwork src={track.artworkUrl} shape="sm" size={44} />
              {active && (
                <span className="absolute inset-0 flex items-center justify-center rounded-sm bg-black/50">
                  <PlayingIndicator playing={playing} />
                </span>
              )}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn('truncate text-body font-semibold', active ? 'text-accent' : 'text-fg')}>{track.title}</span>
              <ExplicitBadge explicit={track.explicit} />
            </span>
            <span className="flex items-center gap-1.5">
              {track.labels.filter((l) => !hideLabels.includes(l)).slice(0, 2).map((l) => (
                <LabelChip key={l} label={l} />
              ))}
              <span className="truncate text-caption text-fg-2">{track.artist}</span>
            </span>
          </span>
          {downloaded && <Icon name="downloaded" size={13} className="shrink-0 text-accent" aria-label="Downloaded" />}
          {isLiked && <Icon name="heart-filled" size={12} className="shrink-0 text-accent" aria-label="Liked" />}
          <span className="tabular shrink-0 text-caption text-fg-3">{formatTime(track.duration)}</span>
          {trailing}
        </Pressable>
      </ContextMenu>
    </SwipeRow>
  );
}

export const TrackRow = memo(TrackRowImpl);
