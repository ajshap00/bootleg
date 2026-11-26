import type { PlaybackContext } from '../../player/store';
import type { ForYouMix, HomeForYou } from './api';

export const MAIN_MIX_ID = 'for-you';

/** The For you mixes, main mix first. An older cached answer without `mixes` becomes one mix of its tracks. */
export function mixesOf(data: HomeForYou | undefined): ForYouMix[] {
  if (!data) return [];
  const list = data.mixes ?? [{ id: MAIN_MIX_ID, genre: null, tracks: data.tracks }];
  return list.filter((m) => m.tracks.length > 0);
}

const UPPER = new Set(['r&b', 'rnb', 'edm', 'uk', 'us']);

/** Title case for genre names: "hip hop" reads "Hip Hop", "r&b" reads "R&B", "lo-fi" reads "Lo-Fi". */
export function genreTitle(genre: string): string {
  return genre
    .trim()
    .split(/(\s+|-)/)
    .map((w) => {
      const lower = w.toLowerCase();
      if (lower === 'rnb') return 'R&B';
      if (UPPER.has(lower) || lower.includes('&')) return w.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join('');
}

export const NEW_MIX_ID = 'new-for-you';

export type MixKind = NonNullable<ForYouMix['kind']>;
type MixLike = Pick<ForYouMix, 'genre'> & Partial<Pick<ForYouMix, 'id' | 'kind'>>;

/** The mix's kind; answers cached before `kind` existed fall back on the id. */
export function mixKind(mix: MixLike): MixKind {
  if (mix.kind) return mix.kind;
  if (mix.id === NEW_MIX_ID) return 'new_for_you';
  return mix.genre || mix.id?.startsWith('genre:') ? 'genre' : 'for_you';
}

export function mixTitle(mix: MixLike): string {
  const kind = mixKind(mix);
  if (kind === 'new_for_you') return 'New for You';
  return kind === 'genre' && mix.genre ? `${genreTitle(mix.genre)} Mix` : 'For You';
}

/** One line on the mix page saying what the mix is. */
export function mixBlurb(mix: MixLike): string {
  return mixKind(mix) === 'new_for_you'
    ? "Songs you haven't heard yet, picked from your taste"
    : 'Songs you love and new picks from the artists around them';
}

export function mixRoute(id: string): string {
  return `/mix/${encodeURIComponent(id)}`;
}

export function mixContext(mix: ForYouMix): PlaybackContext {
  return { kind: 'other', label: mixTitle(mix), route: mixRoute(mix.id) };
}

const PHOTO_CANDIDATES = 4;

/** Per mix, the first few distinct artist ids in track order: the ones its cover photo may come from. */
export function mixArtistCandidates(mixes: readonly ForYouMix[]): string[][] {
  return mixes.map((m) => [...new Set(m.tracks.flatMap((t) => (t.artistId ? [t.artistId] : [])))].slice(0, PHOTO_CANDIDATES));
}

/**
 * One artist photo per mix (by mix id): the first candidate with an image that no earlier mix
 * already took, else the first with an image, else none (the cover falls back to the mosaic).
 */
export function pickMixPhotos(
  mixes: readonly ForYouMix[],
  images: Record<string, string | null> | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  if (!images) return out;
  const used = new Set<string>();
  const candidates = mixArtistCandidates(mixes);
  mixes.forEach((m, i) => {
    const urls = (candidates[i] ?? []).flatMap((id) => (images[id] ? [images[id]] : []));
    const url = urls.find((u) => !used.has(u)) ?? urls[0];
    if (!url) return;
    used.add(url);
    out.set(m.id, url);
  });
  return out;
}
