import { create } from 'zustand';

interface PaletteUi {
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  openPalette: () => void;
  closePalette: () => void;
  openShortcuts: () => void;
  closeShortcuts: () => void;
}

/** Open state for the two dialogs owned by PaletteHost. */
export const usePaletteUi = create<PaletteUi>((set) => ({
  paletteOpen: false,
  shortcutsOpen: false,
  openPalette: () => set({ paletteOpen: true, shortcutsOpen: false }),
  closePalette: () => set({ paletteOpen: false }),
  openShortcuts: () => set({ shortcutsOpen: true, paletteOpen: false }),
  closeShortcuts: () => set({ shortcutsOpen: false }),
}));
