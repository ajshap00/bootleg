import type { Track } from '../api/types';

/**
 * Tracks with no audio of their own: imported Spotify history and catalog album tracks YouTube
 * hides (`spotify:<id>`), and Apple catalog tracks (`itunes:<id>`). The server finds a playable match.
 */
const RESOLVE_PREFIXES = ['spotify:', 'itunes:'] as const;

export function isResolveOnPlayId(videoId: string): boolean {
  return RESOLVE_PREFIXES.some((p) => videoId.startsWith(p));
}

export function isResolveOnPlay(track: Pick<Track, 'videoId'>): boolean {
  return isResolveOnPlayId(track.videoId);
}

/** A resolve-on-play track after `withResolvedAudio`: `audioDuration` is the length of what plays. */
export type ResolvedTrack = Track & { audioDuration?: number };

/**
 * Length of the audio that actually plays: the resolved match's upload, which may carry an intro the
 * catalog length lacks. Synced lyrics must be looked up with this, not the catalog `duration`.
 */
export function playedDuration(track: Track): number {
  const d = (track as ResolvedTrack).audioDuration;
  return typeof d === 'number' && d > 0 ? d : track.duration;
}

/**
 * A resolve-on-play track with its playable match folded in. The track keeps its identity (`id`,
 * so likes, history, resume and the playing-row highlight still see the same song) and its own
 * metadata and `source` (the stream follows `videoId`; a Spotify track must not pass for an upload
 * whose credits get rewritten). Only what plays comes from the match (and its length, as
 * `audioDuration`), plus metadata the original lacks.
 */
export function withResolvedAudio(original: Track, match: Track): ResolvedTrack {
  return {
    ...original,
    videoId: match.videoId,
    duration: original.duration > 0 ? original.duration : match.duration,
    audioDuration: match.duration > 0 ? match.duration : undefined,
    artworkUrl: original.artworkUrl ?? match.artworkUrl,
    album: original.album ?? match.album,
    albumId: original.albumId ?? match.albumId,
    artistId: original.artistId ?? match.artistId,
    explicit: original.explicit || match.explicit,
  };
}
