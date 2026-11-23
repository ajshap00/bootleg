import { useState } from 'react';
import { CHIPS } from './useUnifiedResults';
import type { Chip } from './useUnifiedResults';

const KEY = 'bootleg:search-chip';

function readChip(): Chip {
  try {
    const v = sessionStorage.getItem(KEY);
    return v && (CHIPS as readonly string[]).includes(v) ? (v as Chip) : 'all';
  } catch {
    return 'all';
  }
}

/** Last picked filter, remembered for the browser session. */
export function useSearchChip(): [Chip, (c: Chip) => void] {
  const [chip, setChip] = useState<Chip>(readChip);
  const set = (c: Chip) => {
    setChip(c);
    try {
      sessionStorage.setItem(KEY, c);
    } catch {
      // Storage blocked (private mode): the choice lasts for this page only.
    }
  };
  return [chip, set];
}
