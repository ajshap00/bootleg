import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Track } from '../../api/types';

export const MAX_RECENT = 15;

/**
 * A recent search whose answer was one specific thing (artist, album, mixtape, playlist or song):
 * the row opens it (or plays the song) directly instead of re-running the search.
 */
export interface RecentEntity {
  title: string;
  subtitle: string;
  artworkUrl?: string | null;
  round: boolean;
  /** Page to open; absent for a song, which plays. */
  to?: string;
  track?: Track;
}

interface RecentState {
  items: string[];
  /** Keyed by lowercased term. */
  entities: Record<string, RecentEntity>;
  add: (q: string) => void;
  setEntity: (q: string, entity: RecentEntity) => void;
  remove: (q: string) => void;
  clear: () => void;
}

/** Most-recent-first, case-insensitive de-duplication, capped at MAX_RECENT. */
export const useRecentSearches = create<RecentState>()(
  persist(
    (set) => ({
      items: [],
      entities: {},
      setEntity: (q, entity) => {
        const key = q.trim().toLowerCase();
        set((s) => {
          const cur = s.entities[key];
          if (cur && cur.to === entity.to && cur.track?.id === entity.track?.id) return s;
          return { entities: { ...s.entities, [key]: entity } };
        });
      },
      add: (q) => {
        const term = q.trim();
        if (!term) return;
        set((s) => ({
          items: [term, ...s.items.filter((i) => i.toLowerCase() !== term.toLowerCase())].slice(0, MAX_RECENT),
        }));
      },
      remove: (q) => set((s) => ({ items: s.items.filter((i) => i !== q) })),
      clear: () => set({ items: [], entities: {} }),
    }),
    { name: 'bootleg-recent-searches', version: 1 },
  ),
);
