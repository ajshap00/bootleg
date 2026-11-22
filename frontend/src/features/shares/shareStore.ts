import { create } from 'zustand';
import type { Track } from '../../api/types';

export type SharePayload =
  | { kind: 'track'; track: Track }
  | { kind: 'playlist'; playlist: { id: number; name: string } };

export interface ShareOpen {
  (kind: 'track', payload: Track): void;
  (kind: 'playlist', payload: { id: number; name: string }): void;
}

interface ShareState {
  payload: SharePayload | null;
  open: ShareOpen;
  close: () => void;
}

export const useShareStore = create<ShareState>((set) => ({
  payload: null,
  open: ((kind: 'track' | 'playlist', payload: Track | { id: number; name: string }) =>
    set({
      payload:
        kind === 'track'
          ? { kind: 'track', track: payload as Track }
          : { kind: 'playlist', playlist: payload as { id: number; name: string } },
    })) as ShareOpen,
  close: () => set({ payload: null }),
}));

/** Opens the share sheet from anywhere: `shareStore.getState().open('track', track)`. */
export const shareStore = useShareStore;
