import type { YoutubeImportReport } from '../../api/types';
import { plural } from '../album/format';

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);

/** Returns an error message, or null when the URL carries a playlist id (`list=`). */
export function validatePlaylistUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return 'That does not look like a link.';
  }
  if (!YT_HOSTS.has(url.hostname.toLowerCase())) return 'Use a youtube.com or music.youtube.com link.';
  if (!url.searchParams.get('list')) return 'This link has no playlist in it. Open the playlist and copy its link.';
  return null;
}

const SC_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);

/** Returns an error message, or null for a SoundCloud set (playlist / album) link. */
export function validateSoundcloudUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return 'That does not look like a link.';
  }
  if (!SC_HOSTS.has(url.hostname.toLowerCase())) return 'Use a soundcloud.com link.';
  if (!url.pathname.includes('/sets/')) return 'Use a playlist or album link (it has /sets/ in it).';
  return null;
}

export function confidenceLabel(c: number): string {
  return `${Math.round(c * 100)}%`;
}

/** "Imported Rock (120 songs) · 14 upgraded to official songs · 3 replaced · 2 not found". */
export function youtubeImportSummary(name: string, trackCount: number, r: YoutubeImportReport): string {
  const parts = [`Imported ${name} (${plural(trackCount, 'song')})`];
  if (r.upgraded) parts.push(`${r.upgraded} upgraded to official songs`);
  if (r.replaced) parts.push(`${r.replaced} replaced`);
  if (r.missing) parts.push(`${r.missing} not found`);
  return parts.join(' · ');
}
