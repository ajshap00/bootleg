import { formatTime } from '../../player/format';

/** A song's length for display, or null when it is unknown (0 or missing): rows show nothing, not "0:00". */
export function trackDuration(seconds: number | null | undefined): string | null {
  return seconds && seconds > 0 && Number.isFinite(seconds) ? formatTime(seconds) : null;
}
