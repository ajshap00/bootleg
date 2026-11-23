/**
 * When a whole-file track has ended, judged from its known length as well as the media element.
 *
 * The element's `ended` event is the normal signal, but a media duration can overstate the audio
 * (a wrong-length container, an upload longer than the song) and iOS has no crossfade fallback.
 * The track's metadata duration bounds that: the scrubber shows it and playback stops at it once
 * the media claims to be much longer. Media close to the metadata is trusted, so a song is never
 * cut short by a few seconds of rounding or a slightly longer matched upload.
 */

/** Played this far past the known end, the track is over even without `ended`. */
export const END_GRACE_S = 3;
/**
 * Media longer than the metadata by more than this is overstated. It sits above the widest gap the
 * matchers accept between a track and the audio it plays (Spotify pairing 3 s, downloaded copy 5 s,
 * stand-in upload 7 s, a resolve-on-play match up to 30 s when played offline under its catalog id).
 */
export const INFLATED_SLACK_S = 35;
/** No progress this long within END_STUCK_WINDOW_S of the end: the audio has run out. */
export const END_STUCK_MS = 4_000;
export const END_STUCK_WINDOW_S = 1;

const known = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 0);

/** The media duration, unless it overstates the metadata duration; 0 when neither is known. */
export function effectiveDuration(metaDuration: number, mediaDuration: number): number {
  const meta = known(metaDuration);
  const media = known(mediaDuration);
  if (!media) return meta;
  if (meta && media > meta + INFLATED_SLACK_S) return meta;
  return media;
}

/**
 * True when a playing whole-file track should be treated as ended at `position` (seconds into the
 * track): past the end plus END_GRACE_S, or stuck near the end for END_STUCK_MS.
 * `sinceProgressMs` is the time since `position` last moved forward.
 */
export function pastEnd(position: number, metaDuration: number, mediaDuration: number, sinceProgressMs: number): boolean {
  const end = effectiveDuration(metaDuration, mediaDuration);
  if (!end) return false;
  if (position > Math.max(known(metaDuration), end) + END_GRACE_S) return true;
  return position >= end - END_STUCK_WINDOW_S && sinceProgressMs >= END_STUCK_MS;
}
