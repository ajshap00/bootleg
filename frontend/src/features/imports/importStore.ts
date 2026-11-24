import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { SpotifyImportPreview } from '../../api/types';
import { preselect, reduce } from './reviewState';
import type { Action, Decisions } from './reviewState';

interface ImportState {
  preview: SpotifyImportPreview | null;
  decisions: Decisions;
  name: string;
  setPreview: (p: SpotifyImportPreview) => void;
  setName: (name: string) => void;
  dispatch: (a: Action) => void;
  /** Drops the preview and every decision. */
  clear: () => void;
  /** Puts back a cleared review (Undo). */
  restore: (s: Pick<ImportState, 'preview' | 'decisions' | 'name'>) => void;
}

/** A full or blocked localStorage must not break the review: it just stops surviving reloads. */
const safeStorage = createJSONStorage<Pick<ImportState, 'preview' | 'decisions' | 'name'>>(() => ({
  getItem: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* storage full or unavailable */
    }
  },
  removeItem: (k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      /* storage unavailable */
    }
  },
}));

/** Persisted: a pending review survives a reload. Cleared on sign-out (see resetUserState). */
export const useImportStore = create<ImportState>()(
  persist(
    (set) => ({
      preview: null,
      decisions: {},
      name: '',
      setPreview: (preview) => set({ preview, decisions: preselect(preview), name: preview.name }),
      setName: (name) => set({ name }),
      dispatch: (a) => set((s) => ({ decisions: reduce(s.decisions, a) })),
      clear: () => set({ preview: null, decisions: {}, name: '' }),
      restore: (s) => set({ preview: s.preview, decisions: s.decisions, name: s.name }),
    }),
    {
      name: 'bootleg-import-review',
      version: 1,
      storage: safeStorage,
      partialize: (s) => ({ preview: s.preview, decisions: s.decisions, name: s.name }),
    },
  ),
);
