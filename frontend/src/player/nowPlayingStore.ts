import { create } from 'zustand';

/** UI-only state for the full-screen Now Playing overlay. */
interface NowPlayingUi {
  open: boolean;
  setOpen: (open: boolean) => void;
}

export const useNowPlayingUi = create<NowPlayingUi>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
