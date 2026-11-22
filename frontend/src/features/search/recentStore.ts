import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const MAX_RECENT = 15;

interface RecentState {
  items: string[];
  add: (q: string) => void;
  remove: (q: string) => void;
  clear: () => void;
}

/** Most-recent-first, case-insensitive de-duplication, capped at MAX_RECENT. */
export const useRecentSearches = create<RecentState>()(
  persist(
    (set) => ({
      items: [],
      add: (q) => {
        const term = q.trim();
        if (!term) return;
        set((s) => ({
          items: [term, ...s.items.filter((i) => i.toLowerCase() !== term.toLowerCase())].slice(0, MAX_RECENT),
        }));
      },
      remove: (q) => set((s) => ({ items: s.items.filter((i) => i !== q) })),
      clear: () => set({ items: [] }),
    }),
    { name: 'bootleg-recent-searches', version: 1 },
  ),
);
