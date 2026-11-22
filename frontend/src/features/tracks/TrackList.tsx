import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Label, Track } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { VirtualList } from '../../ui/VirtualList';
import { TrackRow } from './TrackRow';
import type { TrackRowActions } from './TrackRow';

export interface TrackListProps {
  tracks: readonly Track[];
  /** Becomes "From <label>" in the queue; also where tapping a track plays from. */
  context: PlaybackContext | null;
  /** Per-track handlers for like / playlist / share. */
  actionsFor?: (track: Track, index: number) => TrackRowActions;
  /** Show 1-based numbers instead of artwork. */
  numbered?: boolean;
  /** Labels to leave off the row chips. */
  hideLabels?: readonly Label[];
  scrollParent?: 'window' | RefObject<HTMLElement | null>;
  className?: string;
  /** Opaque row background; default matches the page. */
  rowClassName?: string;
}

/** Virtualized list of TrackRow. Tapping row i plays the whole list from i. */
export function TrackList({
  tracks,
  context,
  actionsFor,
  numbered,
  hideLabels,
  scrollParent,
  className,
  rowClassName,
}: TrackListProps) {
  const latest = useRef({ tracks, context });
  useEffect(() => {
    latest.current = { tracks, context };
  });
  const playFrom = useCallback((index: number) => {
    const l = latest.current;
    usePlayerStore.getState().play(l.tracks.slice(), index, l.context);
  }, []);
  return (
    <VirtualList
      items={tracks}
      estimateSize={64}
      scrollParent={scrollParent}
      className={className}
      getKey={(t, i) => `${t.id}:${i}`}
      renderItem={(track, i) => (
        <TrackRow
          track={track}
          number={numbered ? i + 1 : undefined}
          hideLabels={hideLabels}
          className={rowClassName}
          index={i}
          onPlayAt={playFrom}
          {...actionsFor?.(track, i)}
        />
      )}
    />
  );
}
