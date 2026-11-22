import { create } from 'zustand';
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

export const useImportStore = create<ImportState>((set) => ({
  preview: null,
  decisions: {},
  name: '',
  setPreview: (preview) => set({ preview, decisions: preselect(preview), name: preview.name }),
  setName: (name) => set({ name }),
  dispatch: (a) => set((s) => ({ decisions: reduce(s.decisions, a) })),
  clear: () => set({ preview: null, decisions: {}, name: '' }),
  restore: (s) => set({ preview: s.preview, decisions: s.decisions, name: s.name }),
}));
