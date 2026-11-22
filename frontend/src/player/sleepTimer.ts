import { create } from 'zustand';
import { getEngine } from './engine';
import { useProgress } from './progress';
import { usePlayerStore } from './store';

export const SLEEP_FADE_MS = 10_000;
export const SLEEP_MINUTES = [15, 30, 45, 60] as const;

/** `minutes`: counts down to `endsAt`. `track`: stops when the armed track ends. */
export type SleepMode =
  | { kind: 'minutes'; minutes: number; endsAt: number }
  | { kind: 'track'; uid: string };

interface SleepTimerState {
  mode: SleepMode | null;
  /** Seconds left for a `minutes` timer; null otherwise. Updated once a second. */
  remaining: number | null;
  /** True while the volume is ramping down. A fade can't be cancelled. */
  fading: boolean;
  startMinutes: (minutes: number) => void;
  startEndOfTrack: () => void;
  cancel: () => void;
}

let tick = 0;
let unsubs: Array<() => void> = [];
/** Crossfade seconds saved while an end-of-track timer holds crossfade off; null when not held. */
let savedCrossfade: number | null = null;

function teardown(): void {
  if (savedCrossfade !== null) {
    // Restore only if the user did not change the setting meanwhile.
    if (usePlayerStore.getState().crossfadeSeconds === 0) usePlayerStore.getState().setCrossfade(savedCrossfade);
    savedCrossfade = null;
  }
  window.clearInterval(tick);
  unsubs.forEach((u) => u());
  unsubs = [];
}

export const useSleepTimer = create<SleepTimerState>((set, get) => {
  const finish = () => {
    teardown();
    set({ mode: null, remaining: null });
  };

  const expire = () => {
    teardown();
    set({ mode: null, remaining: null });
    if (!usePlayerStore.getState().playing) return;
    set({ fading: true });
    void getEngine()
      .fadeOut(SLEEP_FADE_MS)
      .finally(() => set({ fading: false }));
  };

  return {
    mode: null,
    remaining: null,
    fading: false,

    startMinutes: (minutes) => {
      teardown();
      const endsAt = Date.now() + minutes * 60_000;
      set({ mode: { kind: 'minutes', minutes, endsAt }, remaining: minutes * 60 });
      tick = window.setInterval(() => {
        const left = Math.ceil((endsAt - Date.now()) / 1000);
        if (left <= 0) expire();
        else set({ remaining: left });
      }, 1000);
    },

    startEndOfTrack: () => {
      teardown();
      const armed = usePlayerStore.getState().current;
      if (!armed) return;
      // Crossfade would advance to the next track early and cut the armed one off; hold it off until the timer ends.
      const cf = usePlayerStore.getState().crossfadeSeconds;
      if (cf > 0) {
        savedCrossfade = cf;
        usePlayerStore.getState().setCrossfade(0);
      }
      set({ mode: { kind: 'track', uid: armed.uid }, remaining: null });
      // Pause just before the track rolls over; if it already rolled, pause right away.
      unsubs.push(
        useProgress.subscribe((p) => {
          if (p.duration > 0 && p.duration - p.position <= 0.4 && usePlayerStore.getState().current?.uid === armed.uid) {
            usePlayerStore.getState().pause();
            finish();
          }
        }),
        usePlayerStore.subscribe((s) => {
          if (s.current?.uid !== armed.uid) {
            usePlayerStore.getState().pause();
            finish();
          }
        }),
      );
    },

    cancel: () => {
      if (get().fading) return;
      finish();
    },
  };
});

/** "12:34" / "1:02:03". */
export function formatRemaining(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function useSleepLabel(): string | null {
  const mode = useSleepTimer((s) => s.mode);
  const remaining = useSleepTimer((s) => s.remaining);
  const fading = useSleepTimer((s) => s.fading);
  if (fading) return 'Fading out';
  if (!mode) return null;
  return mode.kind === 'track' ? 'End of track' : formatRemaining(remaining ?? 0);
}
