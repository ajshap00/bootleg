import type { Track } from '../../api/types';
import type { LyricsParams } from '../../api/queries';

/** Segment tracks share their parent's videoId, so key lookups by the segment id instead. */
export function lyricsParams(track: Track | undefined): LyricsParams | null {
  if (!track) return null;
  return {
    videoId: track.segmentStart != null ? track.id : track.videoId,
    title: track.title,
    artist: track.artist,
    duration: track.duration,
  };
}
