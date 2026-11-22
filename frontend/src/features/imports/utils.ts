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

export function confidenceLabel(c: number): string {
  return `${Math.round(c * 100)}%`;
}
