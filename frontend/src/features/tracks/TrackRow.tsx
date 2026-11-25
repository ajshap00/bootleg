import { memo, useRef } from 'react';
import type { Label, Track } from '../../api/types';
import { prepareStream } from '../../player/engine';
import { trackDuration } from './duration';
import { compactPlays, fullPlays } from './plays';
import { PlayingIndicator } from '../../player/PlayingIndicator';
import { useIsLiked } from '../../api/queries';
import { usePlayerStore } from '../../player/store';
import { Icon } from '../../ui/Icons';
import { useTrackMark } from '../downloads/scope';
import { Artwork } from '../../ui/Artwork';
import { ContextMenuTrigger } from '../../ui/ContextMenu';
import { TrackMenu } from './TrackMenu';
import { addToQueueWithUndo } from './trackMenuItems';
import type { TrackMenuOptions } from './trackMenuItems';
import { LabelChip } from '../../ui/LabelChip';
import { SyncedLyricsChip } from '../lyrics/SyncedLyricsChip';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { DownloadedMark } from '../downloads/DownloadedMark';
import { Pressable } from '../../ui/Pressable';
import { SwipeRow } from '../../ui/SwipeRow';
import { cn } from '../../ui/cn';
import { TrackTableRow } from './TrackTable';
import type { TrackColumns } from './useTrackColumns';

/** Optional overrides. Like, Add to Playlist and Share default to the library handlers. */
export type TrackRowActions = Pick<TrackMenuOptions, 'onLike' | 'liked' | 'onAddToPlaylist' | 'onShare'>;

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
  /** Desktop column layout (# | Title | Album | duration); omit for the compact row. */
  columns?: TrackColumns;
  /** Play count (compact row only): "1.2B plays" under the title, a full-number column on desktop. */
  plays?: number | null;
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
  columns,
  plays,
}: TrackRowProps) {
  const hoverTimer = useRef<number | undefined>(undefined);
  const active = usePlayerStore((s) => s.current?.track.id === track.id);
  const playing = usePlayerStore((s) => s.current?.track.id === track.id && s.playing);

  // The trailing icon follows the row mark: hidden inside a downloaded collection (see useTrackMark).
  const downloaded = useTrackMark(track) === 'downloaded';
  const likedNow = useIsLiked(track.id);
  const isLiked = liked ?? likedNow;

  const press = {
    onClick: onPlayAt ? () => onPlayAt(index) : onPlay,
    // Resolve the stream while the finger or mouse is still on the row, so the tap
    // finds it ready. Hover only for a real mouse: touch scrolling must not fire bursts.
    onPointerDown: () => prepareStream(track.videoId),
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = window.setTimeout(() => prepareStream(track.videoId), HOVER_PREPARE_MS);
    },
    onPointerLeave: () => window.clearTimeout(hoverTimer.current),
    'aria-label': `Play ${track.title} by ${track.artist}`,
  };
  const shownLabels = track.labels.filter((l) => !hideLabels.includes(l));
  const duration = trackDuration(track.duration);
  const playsShort = compactPlays(plays);
  const playsFull = fullPlays(plays);

  return (
    <SwipeRow actionLabel="Queue" actionIcon="queue" className={className} onCommit={() => addToQueueWithUndo(track)}>
      <TrackMenu track={track} onLike={onLike} liked={liked} onAddToPlaylist={onAddToPlaylist} onShare={onShare}>
        {columns ? (
          <TrackTableRow
            track={track}
            columns={columns}
            number={number ?? index + 1}
            active={active}
            playing={playing}
            showArtwork={!hideArtwork && number === undefined}
            labels={shownLabels}
            liked={isLiked}
            downloaded={downloaded}
            press={press}
          />
        ) : (
          <div className="flex items-center rounded-sm pr-1 transition-colors hover:bg-white/5">
            <Pressable
              pressScale={0.985}
              {...press}
              className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 rounded-sm py-2 pl-3 text-left"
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
                <span className={cn('block truncate text-body font-semibold', active ? 'text-accent' : 'text-fg')}>{track.title}</span>
                <span className="flex min-w-0 items-center gap-1.5">
                  {shownLabels.slice(0, 2).map((l) => (
                    <LabelChip key={l} label={l} />
                  ))}
                  <SyncedLyricsChip track={track} />
                  <DownloadedMark track={track} />
                  <ExplicitBadge explicit={track.explicit} />
                  <span className="truncate text-caption text-fg-2">{track.artist}</span>
                  {playsShort && (
                    <span className="tabular shrink-0 text-caption text-fg-2 lg:hidden">· {playsShort}</span>
                  )}
                </span>
              </span>
              {playsFull && (
                <span className="tabular hidden w-32 shrink-0 text-right text-caption text-fg-2 lg:block" aria-label={playsShort ?? undefined}>
                  {playsFull}
                </span>
              )}
              {downloaded && <Icon name="downloaded" size={13} className="shrink-0 text-accent" aria-label="Downloaded" />}
              {isLiked && <Icon name="heart-filled" size={12} className="shrink-0 text-accent" aria-label="Liked" />}
              {duration && <span className="tabular shrink-0 text-caption text-fg-3">{duration}</span>}
              {trailing}
            </Pressable>
            <ContextMenuTrigger label={`More options for ${track.title}`} />
          </div>
        )}
      </TrackMenu>
    </SwipeRow>
  );
}

export const TrackRow = memo(TrackRowImpl);
