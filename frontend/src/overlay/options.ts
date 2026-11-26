/**
 * Stream overlay: query-string options, sizes, and the pure timing rules (position between
 * updates, when to hide). No DOM, React or Vite imports: node-tested (scripts/overlay.test.ts).
 */

export type OverlayStyle = 'card' | 'compact' | 'minimal';
export type OverlayTheme = 'dark' | 'light' | 'glass';

export interface OverlayOptions {
  token: string;
  style: OverlayStyle;
  theme: OverlayTheme;
  progress: boolean;
  hidePaused: boolean;
  /** Six-digit hex without '#', or null for the app accent. */
  accent: string | null;
  scale: number;
}

/** Wire shape of GET /api/overlay/now-playing and the stream's `nowPlaying` event. */
export interface OverlayNowPlaying {
  playing: boolean;
  title?: string;
  artist?: string;
  album?: string | null;
  artworkUrl?: string | null;
  durationMs?: number;
  positionMs?: number;
  rate?: number;
  updatedAt?: number;
  serverTime: number;
}

export const OVERLAY_STYLES: readonly OverlayStyle[] = ['card', 'compact', 'minimal'];
export const OVERLAY_THEMES: readonly OverlayTheme[] = ['dark', 'light', 'glass'];

/** Browser source size per style at scale 1 (the page itself is transparent around it). */
export const STYLE_SIZES: Record<OverlayStyle, { width: number; height: number }> = {
  card: { width: 420, height: 110 },
  compact: { width: 320, height: 72 },
  minimal: { width: 420, height: 40 },
};

/** No update for this long (stream and polling both silent), or paused this long: fade out. */
export const STALE_MS = 5 * 60_000;
export const POLL_MS = 2_000;

export const DEFAULT_OPTIONS: Omit<OverlayOptions, 'token'> = {
  style: 'card',
  theme: 'dark',
  progress: true,
  hidePaused: false,
  accent: null,
  scale: 1,
};

function flag(v: string | null, fallback: boolean): boolean {
  if (v === null) return fallback;
  return !['0', 'false', 'no', 'off'].includes(v.trim().toLowerCase());
}

/** '#f0a', 'f0a', 'FF00AA' -> 'ff00aa'; anything else -> null. */
export function normalizeHex(v: string | null | undefined): string | null {
  if (!v) return null;
  const h = v.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(h)) return h;
  if (/^[0-9a-f]{3}$/.test(h)) return h.replace(/./g, (c) => c + c);
  return null;
}

/** 'ff00aa' -> '255 0 170' (the form --accent-rgb takes). */
export function hexToRgbTriplet(hex: string): string {
  const n = parseInt(hex, 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

export function parseOverlayOptions(search: string): OverlayOptions {
  const q = new URLSearchParams(search);
  const style = q.get('style') as OverlayStyle | null;
  const theme = q.get('theme') as OverlayTheme | null;
  const scale = Number(q.get('scale'));
  return {
    token: q.get('token')?.trim() ?? '',
    style: style && OVERLAY_STYLES.includes(style) ? style : DEFAULT_OPTIONS.style,
    theme: theme && OVERLAY_THEMES.includes(theme) ? theme : DEFAULT_OPTIONS.theme,
    progress: flag(q.get('progress'), DEFAULT_OPTIONS.progress),
    hidePaused: flag(q.get('hidePaused'), DEFAULT_OPTIONS.hidePaused),
    accent: normalizeHex(q.get('accent')),
    scale: Number.isFinite(scale) && scale > 0 ? Math.min(4, Math.max(0.25, scale)) : 1,
  };
}

/** The overlay URL for `origin`; options left at their defaults stay out of the query. */
export function overlayUrl(origin: string, opts: OverlayOptions): string {
  const q = new URLSearchParams({ token: opts.token });
  if (opts.style !== DEFAULT_OPTIONS.style) q.set('style', opts.style);
  if (opts.theme !== DEFAULT_OPTIONS.theme) q.set('theme', opts.theme);
  if (opts.progress !== DEFAULT_OPTIONS.progress) q.set('progress', opts.progress ? '1' : '0');
  if (opts.hidePaused !== DEFAULT_OPTIONS.hidePaused) q.set('hidePaused', opts.hidePaused ? '1' : '0');
  if (opts.accent) q.set('accent', opts.accent);
  if (opts.scale !== 1) q.set('scale', String(opts.scale));
  return `${origin.replace(/\/+$/, '')}/overlay?${q.toString()}`;
}

/** Browser source size for these options (scale applied, rounded up). */
export function sourceSize(opts: Pick<OverlayOptions, 'style' | 'scale'>): { width: number; height: number } {
  const s = STYLE_SIZES[opts.style];
  return { width: Math.ceil(s.width * opts.scale), height: Math.ceil(s.height * opts.scale) };
}

/**
 * Position (ms) at local time `now`, from an update received at local time `receivedAt`.
 * Counted from receipt, not from server timestamps, so a skewed streaming-PC clock cannot shift it.
 */
export function positionAt(np: OverlayNowPlaying, receivedAt: number, now: number): number {
  const base = np.positionMs ?? 0;
  const rate = np.playing ? (np.rate ?? 1) : 0;
  const pos = base + Math.max(0, now - receivedAt) * rate;
  const dur = np.durationMs ?? 0;
  return Math.max(0, dur > 0 ? Math.min(pos, dur) : pos);
}

/** 0..1 for the progress bar. */
export function progressFraction(np: OverlayNowPlaying, receivedAt: number, now: number): number {
  const dur = np.durationMs ?? 0;
  return dur > 0 ? positionAt(np, receivedAt, now) / dur : 0;
}

/** Same song (artwork changes count): drives the change animation. */
export function trackKey(np: OverlayNowPlaying | null): string {
  if (!np || !np.title) return '';
  return `${np.title}\u0000${np.artist ?? ''}\u0000${np.artworkUrl ?? ''}`;
}

export interface VisibilityInput {
  np: OverlayNowPlaying | null;
  /** Local time of the last update from the server (stream event or poll). */
  lastMessageAt: number;
  /** Local time playback was first seen paused, or null while playing. */
  pausedSince: number | null;
  now: number;
}

export function overlayVisible(opts: Pick<OverlayOptions, 'hidePaused'>, v: VisibilityInput): boolean {
  if (!v.np || !v.np.title) return false;
  if (v.now - v.lastMessageAt > STALE_MS) return false;
  if (!v.np.playing) {
    if (opts.hidePaused) return false;
    if (v.pausedSince !== null && v.now - v.pausedSince > STALE_MS) return false;
  }
  return true;
}
