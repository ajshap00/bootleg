/**
 * Single source of truth for design values consumed from TypeScript.
 * tokens.css mirrors the CSS-facing subset; keep both in sync.
 */

export const colors = {
  bg: '#09090b',
  bgElevated: '#121216',
  surface: '#17171c',
  surfaceHigh: '#1f1f26',
  surfaceHover: '#26262e',
  border: 'rgba(255,255,255,0.08)',
  borderStrong: 'rgba(255,255,255,0.16)',
  text: '#f5f5f7',
  textSecondary: 'rgba(245,245,247,0.68)',
  textTertiary: 'rgba(245,245,247,0.46)',
  accentRgb: '255 84 112',
  danger: '#ff5a5f',
  success: '#34d399',
  themeColor: '#09090b',
} as const;

/** 4px base grid. */
export const space = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
  16: 64,
} as const;

export const radii = {
  xs: 6,
  sm: 10,
  md: 14,
  lg: 20,
  xl: 28,
  full: 9999,
} as const;

/** Type scale: [size px, line-height px, weight, tracking em]. */
export const type = {
  display: { size: 34, line: 38, weight: 800, tracking: -0.03 },
  title: { size: 26, line: 30, weight: 750, tracking: -0.025 },
  heading: { size: 20, line: 25, weight: 700, tracking: -0.02 },
  subheading: { size: 17, line: 22, weight: 650, tracking: -0.012 },
  body: { size: 15, line: 21, weight: 450, tracking: -0.006 },
  caption: { size: 13, line: 17, weight: 500, tracking: 0 },
  micro: { size: 11, line: 14, weight: 600, tracking: 0.02 },
} as const;

export const fontStack =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Inter", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export const zIndex = {
  base: 0,
  sticky: 10,
  nav: 30,
  player: 40,
  panel: 45,
  overlay: 50,
  sheet: 60,
  menu: 70,
  toast: 80,
} as const;

export const breakpoints = { desktop: 1024 } as const;

export const layout = {
  tabBarHeight: 56,
  miniPlayerHeight: 64,
  playerBarHeight: 84,
  sidebarWidth: 248,
  rightPanelWidth: 360,
  minTarget: 44,
} as const;

/** Safe-area helpers as CSS env() strings. */
export const safeArea = {
  top: 'env(safe-area-inset-top, 0px)',
  right: 'env(safe-area-inset-right, 0px)',
  bottom: 'env(safe-area-inset-bottom, 0px)',
  left: 'env(safe-area-inset-left, 0px)',
} as const;

/** Durations in seconds (motion units), all within 150-350ms. */
export const durations = {
  press: 0.12,
  fast: 0.15,
  base: 0.22,
  slow: 0.32,
} as const;

export const easings = {
  /** Exponential ease-out. */
  out: [0.16, 1, 0.3, 1],
  inOut: [0.65, 0, 0.35, 1],
} as const;

export const layoutIds = {
  album: (id: string) => `art-album-${id}`,
  playlist: (id: string | number) => `art-playlist-${id}`,
  artist: (id: string) => `art-artist-${id}`,
  mixtape: (id: string) => `art-mixtape-${id}`,
  nowPlaying: 'art-nowplaying',
} as const;
