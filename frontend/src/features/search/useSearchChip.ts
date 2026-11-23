import { useState } from 'react';
import type { Chip } from './useUnifiedResults';

/** Result filter; every new query starts on All. */
export function useSearchChip(query: string): [Chip, (c: Chip) => void] {
  const [state, setState] = useState<{ query: string; chip: Chip }>({ query, chip: 'all' });
  const chip = state.query === query ? state.chip : 'all';
  return [chip, (c: Chip) => setState({ query, chip: c })];
}
