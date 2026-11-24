import { useReducedMotion } from 'motion/react';
import type { Transition, Variants } from 'motion/react';
import { durations, easings } from './tokens';

/** Tuned springs. All settle in roughly 150-350ms. */
export const springs = {
  /** Press feedback and small state flips. */
  snappy: { type: 'spring', stiffness: 700, damping: 40, mass: 0.8 },
  /** Default UI movement. */
  smooth: { type: 'spring', stiffness: 420, damping: 38, mass: 0.9 },
  /** Sheets and panels: critically damped (damping = 2 * sqrt(stiffness * mass)), so they never overshoot. */
  sheet: { type: 'spring', stiffness: 380, damping: 39, mass: 1 },
  /** Gentle overshoot for commits (swipe actions, toasts). */
  bouncy: { type: 'spring', stiffness: 520, damping: 28, mass: 0.8 },
  /** Settling after a drag (sheet snap-back, mini player lift): critically damped, takes the finger's velocity. */
  settle: { type: 'spring', stiffness: 400, damping: 40, mass: 1 },
} as const satisfies Record<string, Transition>;

/**
 * Natural frequency of springs.settle (sqrt(stiffness / mass)), for the compositor-run version of
 * the same spring (springFrames): about 400 ms from a sheet-sized offset to rest.
 */
export const SETTLE_OMEGA = 20;

export const fade = {
  duration: durations.base,
  ease: easings.out,
} as const satisfies Transition;

export const fadeFast = {
  duration: durations.fast,
  ease: easings.out,
} as const satisfies Transition;

/** Route enter: fade plus a short rise. Enter-only, so content is never held behind an exit. */
export const pageEnter = {
  duration: 0.34,
  ease: easings.out,
} as const satisfies Transition;

/** Tab switches and back navigation: a softer fade (tabs add a small rise). */
export const pageFade = {
  duration: 0.28,
  ease: easings.out,
} as const satisfies Transition;

/** Rise distance for route enters, in px. */
export const PAGE_RISE = 16;
/** Smaller rise for tab switches, in px. */
export const TAB_RISE = 8;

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
 * Page section variants: opacity only.
 */
export const pageVariants = (): Variants => ({
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: fade },
});
