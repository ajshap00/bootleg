import { create } from 'zustand';
import { resolveNext, usePlayerStore } from './store';
import { isPassive, useConnect } from './connect';

export type Rgb = readonly [number, number, number];

export interface ArtworkColors {
  dominant: Rgb;
  secondary: Rgb;
  /** Identity of the artwork these colors came from; changes trigger gradient crossfades. */
  key: string;
  /** Black/white/grey cover: use a neutral silver accent instead of tinting it. */
  neutral?: boolean;
}

const FALLBACK: ArtworkColors = { dominant: [255, 84, 112], secondary: [60, 40, 90], key: 'default' };
const cache = new Map<string, Promise<ArtworkColors>>();

export const useArtworkColors = create<{ colors: ArtworkColors }>(() => ({ colors: FALLBACK }));

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}

function luminance([r, g, b]: Rgb): number {
  const lin = (v: number) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Relative luminance that keeps accent text >= 4.5:1 on the dark surfaces and glass. */
const MIN_ACCENT_LUMINANCE = 0.22;

const ON_ACCENT_DARK: Rgb = [10, 10, 12];
const ON_ACCENT_LIGHT: Rgb = [255, 255, 255];

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Text colour on an accent fill: near-black or white, whichever contrasts more (WCAG AA needs 4.5:1). */
function onAccent(accent: Rgb): Rgb {
  return contrast(accent, ON_ACCENT_DARK) >= contrast(accent, ON_ACCENT_LIGHT) ? ON_ACCENT_DARK : ON_ACCENT_LIGHT;
}

/** Bright enough to read as an accent on the dark UI. */
function toAccent(c: Rgb): Rgb {
  const [h, s, l0] = rgbToHsl(c);
  const sat = Math.max(s, 0.55);
  // Blues and violets are dark at the same HSL lightness: lift them until they pass contrast.
  let l = Math.min(Math.max(l0, 0.55), 0.68);
  let out = hslToRgb(h, sat, l);
  while (luminance(out) < MIN_ACCENT_LUMINANCE && l < 0.85) {
    l += 0.02;
    out = hslToRgb(h, sat, l);
  }
  return out;
}

/** Deep, muted version for backgrounds. */
function toBackdrop(c: Rgb): Rgb {
  const [h, s, l] = rgbToHsl(c);
  // Near-grey stays grey (neutral covers); colored ones get a floor so the wash reads as a tint.
  const sat = s < 0.08 ? s : Math.min(Math.max(s, 0.3), 0.7);
  return hslToRgb(h, sat, Math.min(l, 0.32));
}

/** Hue bins for dominance; adjacent bins blend so a gradient across a bin edge still counts as one color. */
const HUE_BINS = 24;
/** Below this share of colorful pixels the cover is effectively black/white/grey: keep the default accent. */
const MIN_CHROMATIC_SHARE = 0.03;

/**
 * Dominant color = the hue covering the most area of the cover (not the most saturated spot).
 * Near-grey, near-black and near-white pixels don't vote; the winner is the average of its own
 * pixels, so it keeps the cover's real shade. Secondary = next-largest hue at least ~30° away.
 */
function sample(img: HTMLImageElement, key: string): ArtworkColors {
  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { ...FALLBACK, key };
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);

  const bins = Array.from({ length: HUE_BINS }, () => ({ n: 0, r: 0, g: 0, b: 0 }));
  let total = 0;
  let chromatic = 0;
  for (let i = 0; i < data.length; i += 4) {
    if ((data[i + 3] ?? 0) < 128) continue;
    total += 1;
    const rgb: Rgb = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
    const [h, sat, l] = rgbToHsl(rgb);
    if (sat < 0.2 || l < 0.1 || l > 0.92) continue;
    chromatic += 1;
    const e = bins[Math.min(HUE_BINS - 1, Math.floor(h * HUE_BINS))]!;
    e.n += 1;
    e.r += rgb[0];
    e.g += rgb[1];
    e.b += rgb[2];
  }
  if (!total) return { ...FALLBACK, key };
  if (chromatic / total < MIN_CHROMATIC_SHARE) {
    const grey: Rgb = [128, 128, 132];
    return { dominant: grey, secondary: grey, key, neutral: true };
  }

  const at = (i: number) => bins[(i + HUE_BINS) % HUE_BINS]!;
  const ranked = bins
    .map((e, i) => ({ i, e, area: e.n + 0.5 * (at(i - 1).n + at(i + 1).n) }))
    .filter((x) => x.e.n > 0)
    .sort((x, y) => y.area - x.area);
  const avg = (e: { n: number; r: number; g: number; b: number }): Rgb => [
    Math.round(e.r / e.n),
    Math.round(e.g / e.n),
    Math.round(e.b / e.n),
  ];
  const first = ranked[0]!;
  const binDist = (i: number) => Math.min(Math.abs(i - first.i), HUE_BINS - Math.abs(i - first.i));
  const second = ranked.find((x) => binDist(x.i) >= 2) ?? first;
  return { dominant: avg(first.e), secondary: avg(second.e), key };
}

export function extractColors(url: string): Promise<ArtworkColors> {
  const hit = cache.get(url);
  if (hit) return hit;
  const p = new Promise<ArtworkColors>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        resolve(sample(img, url));
      } catch {
        resolve({ ...FALLBACK, key: url });
      }
    };
    img.onerror = () => resolve({ ...FALLBACK, key: url });
    img.src = url;
  });
  cache.set(url, p);
  return p;
}

/** Grey covers: silver accent (passes contrast on the dark UI) over charcoal backdrops. */
const NEUTRAL_ACCENT: Rgb = [214, 214, 220];
const NEUTRAL_BACKDROP_1: Rgb = [58, 58, 62];
const NEUTRAL_BACKDROP_2: Rgb = [30, 30, 34];

const join = (c: Rgb) => `${c[0]} ${c[1]} ${c[2]}`;

function applyColors(colors: ArtworkColors): void {
  const root = document.documentElement.style;
  const accent = colors.neutral ? NEUTRAL_ACCENT : toAccent(colors.dominant);
  root.setProperty('--accent-rgb', join(accent));
  root.setProperty('--on-accent', `rgb(${join(onAccent(accent))})`);
  if (colors.neutral) {
    root.setProperty('--np-grad-1', join(NEUTRAL_BACKDROP_1));
    root.setProperty('--np-grad-2', join(NEUTRAL_BACKDROP_2));
  } else {
    root.setProperty('--np-grad-1', join(toBackdrop(colors.dominant)));
    root.setProperty('--np-grad-2', join(toBackdrop(colors.secondary)));
  }
  useArtworkColors.setState({ colors });
}

let started = false;
let warmTimer: number | undefined;
/** Wait before warming the next track's colours, so the image does not compete with the stream start. */
const WARM_DELAY_MS = 2000;
/** About the length of the skip carousel's slide (springs.swipe). */
const APPLY_DELAY_MS = 400;

/** Follow the current track's artwork and publish its colors as CSS variables on :root. */
export function startColorWatcher(): void {
  if (started) return;
  started = true;
  let lastUrl: string | null | undefined;
  const sync = () => {
    const remote = isPassive() ? useConnect.getState().remote?.track : null;
    const url = (remote ?? usePlayerStore.getState().current?.track)?.artworkUrl ?? null;
    if (url === lastUrl) return;
    lastUrl = url;
    if (!url) return applyColors(FALLBACK);
    void extractColors(url).then((c) => {
      // Once the skip slide has settled: the :root variables restyle the whole page, and that work
      // must not land in the slide's frames. The backdrop crossfade that follows hides the delay.
      window.setTimeout(() => {
        if (lastUrl === url) applyColors(c);
      }, APPLY_DELAY_MS);
    });
    // Warm the next track's colours once this one has started, so its change has them ready.
    window.clearTimeout(warmTimer);
    warmTimer = window.setTimeout(() => {
      const next = resolveNext(usePlayerStore.getState(), false)?.current?.track.artworkUrl;
      if (next) void extractColors(next);
    }, WARM_DELAY_MS);
  };
  usePlayerStore.subscribe(sync);
  useConnect.subscribe(sync);
  sync();
}

export { toBackdrop };
