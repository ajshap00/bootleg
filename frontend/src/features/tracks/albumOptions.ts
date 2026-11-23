import type { AlbumSuggestion } from '../../api/types';

export type Source = AlbumSuggestion['source'] | 'search';
export type Option = Omit<AlbumSuggestion, 'source'> & { source: Source };

const SOURCE_ORDER: Source[] = ['custom', 'artist', 'library', 'search'];

/** Groups in the order of their best match, then source; each group keeps the given ranking and
 * knows the flat index of its first item (for keyboard navigation). */
export function groupOptions(options: readonly Option[]): { source: Source; start: number; items: Option[] }[] {
  const groups = new Map<Source, Option[]>();
  for (const o of options) {
    const list = groups.get(o.source) ?? [];
    list.push(o);
    groups.set(o.source, list);
  }
  const sorted = [...groups.entries()]
    .map(([source, items]) => ({ source, items }))
    .sort(
      (a, b) =>
        Math.min(...a.items.map((i) => i.match)) - Math.min(...b.items.map((i) => i.match)) ||
        SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source),
    );
  let start = 0;
  return sorted.map((g) => {
    const out = { ...g, start };
    start += g.items.length;
    return out;
  });
}

/** Case, accents and punctuation ignored. */
export function normAlbum(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
