import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Track } from '../../api/types';

export type SortKey = 'custom' | 'title' | 'artist' | 'album' | 'added' | 'duration';
export type SortDir = 'asc' | 'desc';
export interface SortState {
  key: SortKey;
  dir: SortDir;
}

export const CUSTOM: SortState = { key: 'custom', dir: 'asc' };

export const SORT_LABEL: Record<SortKey, string> = {
  custom: 'Custom order',
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  added: 'Date added',
  duration: 'Duration',
};

interface SortStore {
  /** Per-playlist choice, keyed by a caller-chosen id (e.g. "pl:12", "yt:PL..."). */
  byId: Record<string, SortState>;
  set: (id: string, sort: SortState) => void;
}

export const useSortStore = create<SortStore>()(
  persist(
    (set) => ({
      byId: {},
      set: (id, sort) =>
        set((s) => {
          const byId = { ...s.byId };
          if (sort.key === 'custom') delete byId[id];
          else byId[id] = sort;
          return { byId };
        }),
    }),
    { name: 'bootleg-sort', version: 1 },
  ),
);

export function useSort(id: string): [SortState, (next: SortState) => void] {
  const stored = useSortStore((s) => s.byId[id]);
  const set = useSortStore((s) => s.set);
  return [stored ?? CUSTOM, (next) => set(id, next)];
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const stripThe = (s: string) => s.replace(/^the\s+/i, '');

export function sortLabel(sort: SortState): string {
  return sort.key === 'custom'
    ? SORT_LABEL.custom
    : `${SORT_LABEL[sort.key]}, ${sort.dir === 'asc' ? 'ascending' : 'descending'}`;
}

/** Returns a new array in display order. Ties and blanks keep the original (custom) order. */
export function sortItems<T>(
  items: readonly T[],
  sort: SortState,
  track: (item: T) => Track,
  addedAt?: (item: T) => string,
): T[] {
  if (sort.key === 'custom') return items.slice();
  const sign = sort.dir === 'asc' ? 1 : -1;
  const text = (item: T): string | null => {
    const t = track(item);
    const v = sort.key === 'title' ? t.title : sort.key === 'artist' ? stripThe(t.artist) : (t.album ?? '');
    return v.trim() === '' ? null : v;
  };
  const num = (item: T): number | null => {
    if (sort.key === 'duration') return track(item).duration || null;
    const n = Date.parse(addedAt?.(item) ?? '');
    return Number.isNaN(n) ? null : n;
  };
  const textual = sort.key === 'title' || sort.key === 'artist' || sort.key === 'album';
  const keyed = items.map((item, i) => ({ item, i, v: textual ? text(item) : num(item) }));
  keyed.sort((a, b) => {
    // Blank values sink to the bottom in both directions.
    if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1;
    const c = typeof a.v === 'string' ? collator.compare(a.v, b.v as string) : a.v - (b.v as number);
    return c !== 0 ? c * sign : a.i - b.i;
  });
  return keyed.map((k) => k.item);
}
