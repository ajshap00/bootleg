import { create } from 'zustand';

export type NowPlayingView = 'art' | 'queue' | 'lyrics';

/** UI-only state for the full-screen Now Playing overlay. */
interface NowPlayingUi {
  open: boolean;
  view: NowPlayingView;
  /** Opening starts on the artwork view. */
  setOpen: (open: boolean) => void;
  /** Open (or switch an open overlay) straight to a view, e.g. lyrics from a track menu. */
  openTo: (view: NowPlayingView) => void;
  /** Selecting the shown view goes back to the artwork. */
  toggleView: (view: NowPlayingView) => void;
}

export const useNowPlayingUi = create<NowPlayingUi>((set) => ({
  open: false,
  view: 'art',
  setOpen: (open) => set(open ? { open, view: 'art' } : { open }),
  openTo: (view) => set({ open: true, view }),
  toggleView: (view) => set((s) => ({ view: s.view === view ? 'art' : view })),
}));
