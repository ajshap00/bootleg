export type Sort = 'newest' | 'oldest';

function yearOf(y: string | null | undefined): number | null {
  const n = parseInt(y ?? '', 10);
  return Number.isFinite(n) ? n : null;
}

/** Stable sort by year; undated releases last in both directions. */
export function sortByYear<T extends { year?: string | null }>(items: readonly T[], sort: Sort): T[] {
  const dir = sort === 'oldest' ? 1 : -1;
  return items
    .map((item, i) => ({ item, i, y: yearOf(item.year) }))
    .sort((a, b) => {
      if (a.y === null || b.y === null) return a.y === b.y ? a.i - b.i : a.y === null ? 1 : -1;
      return (a.y - b.y) * dir || a.i - b.i;
    })
    .map((e) => e.item);
}
