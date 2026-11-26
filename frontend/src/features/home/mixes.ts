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

/** Mix ids with a fixed kind, for answers cached before `kind` existed. */
const KIND_BY_ID: Record<string, MixKind> = {
  [MAIN_MIX_ID]: 'for_you',
  [NEW_MIX_ID]: 'new_for_you',
  'on-repeat': 'on_repeat',
  'release-radar': 'release_radar',
  'repeat-rewind': 'repeat_rewind',
};

/** The mix's kind; answers cached before `kind` existed fall back on the id. */
export function mixKind(mix: MixLike): MixKind {
  if (mix.kind) return mix.kind;
  const byId = mix.id ? KIND_BY_ID[mix.id] : undefined;
  if (byId) return byId;
  return mix.genre || mix.id?.startsWith('genre:') ? 'genre' : 'for_you';
}

const KIND_TITLE: Record<Exclude<MixKind, 'genre'>, string> = {
  for_you: 'For You',
  new_for_you: 'New for You',
  on_repeat: 'On Repeat',
  release_radar: 'Release Radar',
  repeat_rewind: 'Repeat Rewind',
};

export function mixTitle(mix: MixLike): string {
  const kind = mixKind(mix);
  if (kind === 'genre') return mix.genre ? `${genreTitle(mix.genre)} Mix` : KIND_TITLE.for_you;
  return KIND_TITLE[kind];
}

const KIND_BLURB: Record<Exclude<MixKind, 'genre'>, string> = {
  for_you: 'Your favorites mixed with new picks',
  new_for_you: "Songs you haven't heard yet · Updated Monday",
  on_repeat: "Songs you can't stop playing",
  release_radar: 'New music from artists you listen to · Updated Friday',
  repeat_rewind: 'Songs you used to love',
};

/** One line on the mix page saying what the mix is. */
export function mixBlurb(mix: MixLike): string {
  const kind = mixKind(mix);
  if (kind === 'genre') return mix.genre ? `${genreTitle(mix.genre)} you love, plus new finds` : KIND_BLURB.for_you;
  return KIND_BLURB[kind];
}

/** The blurb for a card's one line: without its schedule note ("· Updated Monday"). */
export function mixShortBlurb(mix: MixLike): string {
  return mixBlurb(mix).split(' · ')[0]!;
}

/** Cover band colors ("r g b"), one per mix kind; they read under white text on the dark UI. */
export const KIND_COLOR: Record<Exclude<MixKind, 'genre'>, string> = {
  for_you: '226 62 92', // the app accent, a shade deeper
  new_for_you: '13 148 136', // teal
  on_repeat: '205 52 150', // magenta
  release_radar: '226 96 52', // coral orange
  repeat_rewind: '118 78 222', // violet
};

/** Genre mixes: one of these by a hash of the genre, so each genre keeps its color and genres differ. */
export const GENRE_COLORS: readonly string[] = [
  '37 99 235', // blue
  '5 140 100', // emerald
  '176 118 16', // gold
  '3 125 190', // ocean
  '178 74 58', // terracotta
  '84 76 214', // indigo
];

function hashString(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h;
}

/** The mix's cover color, "r g b" for `rgb(var / alpha)` use. */
export function mixColor(mix: MixLike): string {
  const kind = mixKind(mix);
  if (kind !== 'genre') return KIND_COLOR[kind];
  const key = (mix.genre ?? mix.id ?? '').trim().toLowerCase();
  return GENRE_COLORS[hashString(key) % GENRE_COLORS.length]!;
}

/** The mix's last rebuild time; accepts the snake-case spelling too. */
export function mixUpdatedAt(mix: Pick<ForYouMix, 'updatedAt' | 'updated_at'>): string | null {
  return mix.updatedAt ?? mix.updated_at ?? null;
}

const DAY_MS = 86_400_000;

/**
 * "Updated today", "Updated yesterday", "Updated Monday" within the last week, else
 * "Updated Nov 3" (with the year when it is not this year). Null for a missing or bad date.
 */
export function updatedLabel(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null;
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return null;
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(then)) / DAY_MS);
  if (days <= 0) return 'Updated today';
  if (days === 1) return 'Updated yesterday';
  if (days < 7) return `Updated ${then.toLocaleDateString('en-US', { weekday: 'long' })}`;
  const sameYear = then.getFullYear() === now.getFullYear();
  return `Updated ${then.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })}`;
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
