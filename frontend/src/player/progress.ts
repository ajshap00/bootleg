import { create } from 'zustand';

/** High-frequency playback progress. All values are seconds, segment-relative. Written only by the engine. */
export interface ProgressState {
  position: number;
  duration: number;
  /** Buffered end, segment-relative. */
  buffered: number;
}

export const useProgress = create<ProgressState>(() => ({ position: 0, duration: 0, buffered: 0 }));

/** Subscribe-free helpers for the engine. */
export function setProgress(patch: Partial<ProgressState>): void {
  useProgress.setState(patch);
}
