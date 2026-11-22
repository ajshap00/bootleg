import { useReducedMotion } from 'motion/react';
import type { Transition, Variants } from 'motion/react';
import { durations, easings } from './tokens';

/** Tuned springs. All settle in roughly 150-350ms. */
export const springs = {
  /** Press feedback and small state flips. */
  snappy: { type: 'spring', stiffness: 700, damping: 40, mass: 0.8 },
  /** Default UI movement. */
  smooth: { type: 'spring', stiffness: 420, damping: 38, mass: 0.9 },
  /** Sheets, panels, shared-element moves. */
  sheet: { type: 'spring', stiffness: 380, damping: 36, mass: 1 },
  /** Gentle overshoot for commits (swipe actions, toasts). */
  bouncy: { type: 'spring', stiffness: 520, damping: 28, mass: 0.8 },
} as const satisfies Record<string, Transition>;

export const fade = {
  duration: durations.base,
  ease: easings.out,
} as const satisfies Transition;

export const fadeFast = {
  duration: durations.fast,
  ease: easings.out,
} as const satisfies Transition;

/** Ambient colour drift (track-change backdrops): slower than UI motion by design. */
export const ambient = {
  duration: 0.6,
  ease: easings.out,
} as const satisfies Transition;

/** Press scale used by every pressable. */
export const PRESS_SCALE = 0.96;

/** Returns a spring, or a fade when the user prefers reduced motion. */
export function useSpring(spring: Transition = springs.smooth): Transition {
  const reduce = useReducedMotion();
  return reduce ? fade : spring;
}

export function useIsReducedMotion(): boolean {
  return useReducedMotion() ?? false;
}

/**
 * Page section variants: opacity only. RULE: never fade or translate an
 * ancestor of a shared-element `layoutId` (art-album-*, art-playlist-*,
 * art-artist-*, art-mixtape-*). Wrap only the non-shared content of a page in
 * `PageSection`; keep artwork outside it so the morph stays visible.
 */
export const pageVariants = (): Variants => ({
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: fade },
});

export const sheetVariants = (reduce: boolean): Variants => ({
  hidden: reduce ? { opacity: 0 } : { y: '100%' },
  visible: reduce ? { opacity: 1, transition: fade } : { y: 0, transition: springs.sheet },
});
