import type { Track } from '../../api/types';

/** Lowercase, accent-free, punctuation turned into spaces. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    // Only Latin-style combining accents; kana voicing marks (U+3099/309A) must survive recomposition.
    .replace(/[\u0300-\u036f]+/g, '')
    .normalize('NFKC')
    // Any marks left (Devanagari, Arabic, Hebrew, Thai...) go too; kana is recomposed by now.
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
  // Each field squashed on its own lets "acdc" find "AC/DC" without joining title and artist.
  const squashed = [track.title, track.artist, track.album ?? ''].map((f) => fold(f).replace(/ /g, ''));
  return words.every((w) => hay.includes(w) || squashed.some((f) => f.includes(w)));
}
