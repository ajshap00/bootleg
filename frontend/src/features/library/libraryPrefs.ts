import { useState } from 'react';
import type { LibraryView } from './LibraryTile';

export type LibrarySort = 'recent' | 'az' | 'creator';

interface Prefs {
  view: LibraryView;
  sort: LibrarySort;
}

const KEY = 'bootleg-library-prefs';
const DEFAULTS: Prefs = { view: 'grid', sort: 'recent' };

function read(): Prefs {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (!v || typeof v !== 'object') return DEFAULTS;
    const { view, sort } = v as Partial<Record<keyof Prefs, unknown>>;
    return {
      view: view === 'list' || view === 'grid' ? view : DEFAULTS.view,
      sort: sort === 'az' || sort === 'creator' || sort === 'recent' ? sort : DEFAULTS.sort,
    };
  } catch {
    return DEFAULTS;
  }
}

/** Library grid/list view and sort, remembered on this device. */
export function useLibraryPrefs(): [Prefs, (patch: Partial<Prefs>) => void] {
  const [prefs, setPrefs] = useState(read);
  const update = (patch: Partial<Prefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: the choice lasts for this visit only.
    }
  };
  return [prefs, update];
}
