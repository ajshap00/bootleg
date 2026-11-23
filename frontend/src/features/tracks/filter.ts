import type { Track } from '../../api/types';

/** Lowercase, accent-free, punctuation turned into spaces. */
export function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Folded words of a query; empty when there is nothing to filter by. */
export function queryWords(query: string): string[] {
  const f = fold(query);
  return f ? f.split(' ') : [];
}

/** True when every query word appears in the title, artist or album. */
export function matchesTrack(track: Track, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const hay = fold(`${track.title} ${track.artist} ${track.album ?? ''}`);
  return words.every((w) => hay.includes(w));
}
