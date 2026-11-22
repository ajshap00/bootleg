import { create } from 'zustand';
import type { Track } from '../../api/types';

interface PickerState {
  isOpen: boolean;
  tracks: Track[];
  open: (tracks: Track[]) => void;
  close: () => void;
}

/** Opens the "Add to playlist" sheet for the given tracks. The sheet UI reads this store. */
export const usePlaylistPicker = create<PickerState>((set) => ({
  isOpen: false,
  tracks: [],
  open: (tracks) => set({ isOpen: true, tracks }),
  close: () => set({ isOpen: false }),
}));

export const pickerStore = usePlaylistPicker;
