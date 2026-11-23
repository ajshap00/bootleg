import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const MAX_RECENT = 15;

/** A recent search whose answer was an artist: the row opens the profile directly. */
export interface RecentArtist {
  browseId: string;
  name: string;
  artworkUrl?: string | null;
}

interface RecentState {
  items: string[];
  /** Keyed by lowercased term. */
  artists: Record<string, RecentArtist>;
  add: (q: string) => void;
  setArtist: (q: string, artist: RecentArtist) => void;
  remove: (q: string) => void;
  clear: () => void;
}

/** Most-recent-first, case-insensitive de-duplication, capped at MAX_RECENT. */
export const useRecentSearches = create<RecentState>()(
  persist(
    (set) => ({
      items: [],
      artists: {},
      setArtist: (q, artist) => {
        const key = q.trim().toLowerCase();
        set((s) => (s.artists[key]?.browseId === artist.browseId ? s : { artists: { ...s.artists, [key]: artist } }));
      },
      add: (q) => {
        const term = q.trim();
        if (!term) return;
        set((s) => ({
          items: [term, ...s.items.filter((i) => i.toLowerCase() !== term.toLowerCase())].slice(0, MAX_RECENT),
        }));
      },
      remove: (q) => set((s) => ({ items: s.items.filter((i) => i !== q) })),
      clear: () => set({ items: [], artists: {} }),
    }),
    { name: 'bootleg-recent-searches', version: 1 },
  ),
);
