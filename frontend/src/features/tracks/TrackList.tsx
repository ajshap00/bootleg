import { useCallback, useEffect, useMemo, useRef } from 'react';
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
  /** Rows shown are a subset of this list (a filter); tapping one plays this whole list from that song. */
  playTracks?: readonly Track[];
  /** Show 1-based numbers instead of artwork. */
  numbered?: boolean;
  /** Labels to leave off the row chips. */
  hideLabels?: readonly Label[];
  scrollParent?: 'page' | RefObject<HTMLElement | null>;
  className?: string;
  /** Opaque row background; default matches the page. */
  rowClassName?: string;
}

/** Virtualized list of TrackRow. Tapping row i plays the whole list from i. */
export function TrackList({
  tracks,
  context,
  actionsFor,
  playTracks,
  numbered,
  hideLabels,
  scrollParent,
  className,
  rowClassName,
}: TrackListProps) {
  const latest = useRef({ tracks, playTracks, context });
  useEffect(() => {
    latest.current = { tracks, playTracks, context };
  });
  const playFrom = useCallback((index: number) => {
    const l = latest.current;
    const queue = l.playTracks ?? l.tracks;
    const at = l.playTracks ? l.playTracks.findIndex((t) => t.id === l.tracks[index]?.id) : index;
    usePlayerStore.getState().play(queue.slice(), Math.max(0, at), l.context);
  }, []);
  // Key by id plus occurrence so reordering the same tracks (sorting) reuses rows instead of remounting.
  const keys = useMemo(() => {
    const seen = new Map<string, number>();
    return tracks.map((t) => {
      const n = seen.get(t.id) ?? 0;
      seen.set(t.id, n + 1);
      return `${t.id}:${n}`;
    });
  }, [tracks]);
  return (
    <VirtualList
      items={tracks}
      estimateSize={64}
      scrollParent={scrollParent}
      className={className}
      getKey={(_, i) => keys[i] as string}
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
