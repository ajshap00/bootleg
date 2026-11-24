import type { Track } from '../../api/types';
import type { LyricsParams } from '../../api/queries';
import { isResolveOnPlay, playedDuration } from '../../player/resolvedTrack';

/**
 * Lookup for the track that plays. Segment tracks share their parent's videoId, so they are keyed by
 * the segment id instead. A resolve-on-play track waits (null) until its match lands: a lookup made
 * before would be keyed by the placeholder id and catalog length, then refetched once it resolves.
 * The length is the played upload's, so lines line up with an intro the catalog length lacks.
 */
export function lyricsParams(track: Track | undefined): LyricsParams | null {
  if (!track || isResolveOnPlay(track)) return null;
  return {
    videoId: track.segmentStart != null ? track.id : track.videoId,
    title: track.title,
    artist: track.artist,
    duration: playedDuration(track),
  };
}
