import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { CONTEXT_CHECK_MS, contextAction } from './interruption';

/**
 * 10-band equalizer on Web Audio.
 *
 * Nothing here touches audio until the user turns the EQ on: no AudioContext exists before that.
 * Once an element is routed through `createMediaElementSource` it cannot be un-routed, so "off"
 * after that point means every gain at 0 dB (a transparent chain), not a removed graph.
 * On iOS this routing can get the context suspended in the background, which is why the UI keeps
 * the EQ behind an opt-in switch there.
 *
 * Each captured element also gets its own GainNode for volume leveling (`setElementLevel`), and a
 * limiter ends the chain so a leveling boost cannot clip.
 */

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_BANDS = EQ_FREQUENCIES.length;
export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;
const PEAK_Q = 1.0;
/** Time constant for gain ramps: short enough to feel live, long enough to avoid zipper noise. */
const RAMP_S = 0.015;
/** Share of the curve's peak boost taken back by the preamp, to keep loud masters from clipping. */
const PREAMP_SHARE = 0.7;
/** Leveling gain ramp time constant: ~95% of the way in 50 ms, so level changes do not click. */
const LEVEL_RAMP_S = 0.016;
// Limiter: catches only peaks above -1 dBFS. The compressor adds automatic makeup gain of
// (1 / gain at 0 dBFS)^0.6 (Web Audio spec, same in Chromium, Gecko and WebKit); LIMITER_TRIM
// takes it back so audio below the threshold passes unchanged.
const LIMITER_THRESHOLD_DB = -1;
const LIMITER_RATIO = 20;
const LIMITER_TRIM = 10 ** ((0.6 * LIMITER_THRESHOLD_DB * (1 - 1 / LIMITER_RATIO)) / 20);
/** Sample rate for the drawn curve; the real context's rate only moves the top octave slightly. */
const CURVE_RATE = 48000;

export const EQ_PRESETS = {
  flat: { label: 'Flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  bassBoost: { label: 'Bass Boost', gains: [6, 5, 4, 2.5, 1, 0, 0, 0, 0, 0] },
  bassReducer: { label: 'Bass Reducer', gains: [-6, -5, -4, -2.5, -1, 0, 0, 0, 0, 0] },
  trebleBoost: { label: 'Treble Boost', gains: [0, 0, 0, 0, 0, 1, 2.5, 4, 5, 6] },
  vocal: { label: 'Vocal', gains: [-2, -2, -1, 0, 2, 3.5, 3.5, 2, 0, -1] },
  rock: { label: 'Rock', gains: [4, 3, 2, 0, -1, -1, 0, 2, 3, 4] },
  hipHop: { label: 'Hip-Hop', gains: [5, 4, 1.5, 3, -1, -1, 1, -0.5, 1.5, 2.5] },
  electronic: { label: 'Electronic', gains: [4.5, 4, 1, 0, -2, 1.5, 1, 1.5, 4, 5] },
  acoustic: { label: 'Acoustic', gains: [4, 3.5, 2.5, 1, 1.5, 1.5, 3, 3.5, 3, 2] },
  loudness: { label: 'Loudness', gains: [6, 4, 0, 0, -2, 0, -1, -1, 5, 3] },
} as const satisfies Record<string, { label: string; gains: readonly number[] }>;

export type EqPresetId = keyof typeof EQ_PRESETS;
export type EqSelection = EqPresetId | 'custom';

const FLAT: number[] = [...EQ_PRESETS.flat.gains];

/** iPhone, iPod and iPad, including iPadOS reporting a desktop Mac user agent. */
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

// ----- settings store (per device) -----

interface EqState {
  /** On iOS this is the "Experimental" switch. */
  enabled: boolean;
  selection: EqSelection;
  gains: number[];
  /** Last hand-edited curve, restored when "Custom" is picked again. */
  custom: number[];
  setEnabled: (on: boolean) => void;
  select: (selection: EqSelection) => void;
  setBand: (index: number, db: number) => void;
  reset: () => void;
}

const clampDb = (db: number) => Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, db));

export const useEq = create<EqState>()(
  persist(
    (set, get) => ({
      enabled: false,
      selection: 'flat',
      gains: FLAT,
      custom: FLAT,
      setEnabled: (enabled) => set({ enabled }),
      select: (selection) =>
        set({ selection, gains: selection === 'custom' ? get().custom : [...EQ_PRESETS[selection].gains] }),
      setBand: (index, db) => {
        const gains = get().gains.slice();
        gains[index] = clampDb(db);
        set({ gains, custom: gains, selection: 'custom' });
      },
      reset: () => set({ selection: 'flat', gains: FLAT }),
    }),
    {
      name: 'bootleg-eq',
      version: 1,
      partialize: (s) => ({ enabled: s.enabled, selection: s.selection, gains: s.gains, custom: s.custom }),
    },
  ),
);

// ----- frequency response (analytic, matches BiquadFilterNode's formulas) -----

type BandType = 'lowshelf' | 'peaking' | 'highshelf';
const bandType = (i: number): BandType => (i === 0 ? 'lowshelf' : i === EQ_BANDS - 1 ? 'highshelf' : 'peaking');

interface Coeffs {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

/** Web Audio spec (Audio EQ Cookbook) coefficients; shelves use slope S = 1 as the spec does. */
function coefficients(type: BandType, freq: number, gainDb: number): Coeffs {
  const A = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * freq) / CURVE_RATE;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  if (type === 'peaking') {
    const alpha = sin / (2 * PEAK_Q);
    return { b0: 1 + alpha * A, b1: -2 * cos, b2: 1 - alpha * A, a0: 1 + alpha / A, a1: -2 * cos, a2: 1 - alpha / A };
  }
  const k = 2 * Math.sqrt(A) * (sin / Math.SQRT2);
  if (type === 'lowshelf') {
    return {
      b0: A * (A + 1 - (A - 1) * cos + k),
      b1: 2 * A * (A - 1 - (A + 1) * cos),
      b2: A * (A + 1 - (A - 1) * cos - k),
      a0: A + 1 + (A - 1) * cos + k,
      a1: -2 * (A - 1 + (A + 1) * cos),
      a2: A + 1 + (A - 1) * cos - k,
    };
  }
  return {
    b0: A * (A + 1 + (A - 1) * cos + k),
    b1: -2 * A * (A - 1 + (A + 1) * cos),
    b2: A * (A + 1 + (A - 1) * cos - k),
    a0: A + 1 - (A - 1) * cos + k,
    a1: 2 * (A - 1 - (A + 1) * cos),
    a2: A + 1 - (A - 1) * cos - k,
  };
}

function magnitudeDb(c: Coeffs, freq: number): number {
  const w = (2 * Math.PI * freq) / CURVE_RATE;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * c1 + c.b2 * c2;
  const ni = -(c.b1 * s1 + c.b2 * s2);
  const dr = c.a0 + c.a1 * c1 + c.a2 * c2;
  const di = -(c.a1 * s1 + c.a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

/** Combined response in dB at each of `freqs`. */
export function responseDb(gains: readonly number[], freqs: readonly number[]): number[] {
  const bands = EQ_FREQUENCIES.map((f, i) => {
    const g = gains[i] ?? 0;
    return g === 0 ? null : coefficients(bandType(i), f, g);
  });
  return freqs.map((f) => bands.reduce((sum, c) => (c ? sum + magnitudeDb(c, f) : sum), 0));
}

/** Log-spaced frequencies from `lo` to `hi`. */
export function logFrequencies(lo: number, hi: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => lo * (hi / lo) ** (i / (count - 1)));
}

const PEAK_PROBE = logFrequencies(20, 20000, 96);

/** Automatic preamp in dB: pulls back most of the curve's highest boost. Never boosts. */
export function preampDb(gains: readonly number[]): number {
  const peak = Math.max(0, ...responseDb(gains, PEAK_PROBE));
  return peak === 0 ? 0 : -peak * PREAMP_SHARE;
}

// ----- Web Audio graph -----

interface Graph {
  ctx: AudioContext;
  /** Summing bus: every captured element connects here (fan-in sums, stereo intact). */
  input: GainNode;
  filters: BiquadFilterNode[];
  preamp: GainNode;
  limiter: DynamicsCompressorNode;
  /** Last node before the speakers: held at 0 while nothing plays (see `muteIfIdle`). */
  out: GainNode;
}

let graph: Graph | null = null;
/** Every media element the engine owns, captured or not. */
const elements = new Set<HTMLAudioElement>();
/** Captured elements and their leveling gain (element -> level -> summing bus). */
const levels = new WeakMap<HTMLAudioElement, GainNode>();
/** Called after the graph captures elements, so their leveling moves from `volume` to the GainNode. */
let onCapture: (() => void) | null = null;

function capture(g: Graph, el: HTMLAudioElement): void {
  if (levels.has(el)) return;
  try {
    const source = g.ctx.createMediaElementSource(el);
    const level = g.ctx.createGain();
    source.connect(level).connect(g.input);
    levels.set(el, level);
  } catch {
    /* already captured elsewhere or unsupported: the element keeps playing directly */
  }
}

const anyPlaying = () => [...elements].some((el) => !el.paused);
/** A captured element plays: only those go silent with the context (a failed capture plays directly). */
const capturedPlaying = () => [...elements].some((el) => !el.paused && levels.has(el));

function resume(): void {
  if (graph && graph.ctx.state !== 'running') graph.ctx.resume().catch(() => undefined);
}

/** Called when the context will not run while an element plays (see `watchContext`). */
let onStuck: (() => void) | null = null;
let watchTimer: number | undefined;

/**
 * Resume the context now, then check that it really runs while something plays: a resume can be
 * refused or left pending (iOS after a call, or a start with no gesture), and a captured element
 * then plays silence. A few retries, then the engine is told (it pauses, so a tap brings sound back).
 */
function watchContext(): void {
  resume();
  if (!graph || watchTimer !== undefined) return;
  let attempts = 0;
  const step = () => {
    watchTimer = undefined;
    const g = graph;
    if (!g) return;
    const action = contextAction(g.ctx.state, capturedPlaying(), attempts);
    if (action === 'give-up') onStuck?.();
    if (action !== 'resume') return;
    attempts += 1;
    resume();
    watchTimer = window.setTimeout(step, CONTEXT_CHECK_MS);
  };
  watchTimer = window.setTimeout(step, CONTEXT_CHECK_MS);
}

/** While something plays, make sure the context runs (any start, return to the app, state change). */
function keepRunning(): void {
  if (anyPlaying()) watchContext();
}

/**
 * While no element plays, hold the graph's output at silence. WebKit can keep a stalled graph's
 * last buffer and render it again when the context runs (after a pause, or when the context is
 * resumed on leaving the app): heard as a second of the paused song. Sound returns on the next play.
 */
function muteIfIdle(g: Graph): void {
  if (anyPlaying()) return;
  const now = g.ctx.currentTime;
  g.out.gain.cancelScheduledValues(now);
  g.out.gain.setValueAtTime(0, now);
}

function unmute(g: Graph): void {
  const now = g.ctx.currentTime;
  g.out.gain.cancelScheduledValues(now);
  g.out.gain.setValueAtTime(LIMITER_TRIM, now);
}

function applyGains(): void {
  if (!graph) return;
  const { enabled, gains } = useEq.getState();
  const target = enabled ? gains : FLAT;
  const now = graph.ctx.currentTime;
  graph.filters.forEach((f, i) => f.gain.setTargetAtTime(target[i] ?? 0, now, RAMP_S));
  graph.preamp.gain.setTargetAtTime(10 ** (preampDb(target) / 20), now, RAMP_S);
}

function buildGraph(): Graph | null {
  const Ctor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  const ctx = new Ctor({ latencyHint: 'playback' });
  const filters = EQ_FREQUENCIES.map((freq, i) => {
    const f = ctx.createBiquadFilter();
    f.type = bandType(i);
    f.frequency.value = freq;
    f.Q.value = PEAK_Q;
    f.gain.value = 0;
    return f;
  });
  const input = ctx.createGain();
  const preamp = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = LIMITER_THRESHOLD_DB;
  limiter.knee.value = 0;
  limiter.ratio.value = LIMITER_RATIO;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.25;
  const trim = ctx.createGain();
  trim.gain.value = LIMITER_TRIM;
  filters.reduce<AudioNode>((prev, f) => prev.connect(f), input).connect(preamp);
  preamp.connect(limiter).connect(trim).connect(ctx.destination);
  const g: Graph = { ctx, input, filters, preamp, limiter, out: trim };
  // iOS and Chrome suspend or interrupt the context (backgrounding, calls, autoplay policy).
  ctx.addEventListener('statechange', () => {
    if (ctx.state !== 'running') keepRunning();
  });
  window.addEventListener('pageshow', keepRunning);
  window.addEventListener('focus', keepRunning);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') keepRunning();
    // Leaving the app while paused: undo eqAfterPause's suspend, so a lock-screen play has a running
    // context, but silent: a resumed context would otherwise replay the paused song's last buffer.
    if (document.visibilityState === 'hidden') {
      muteIfIdle(g);
      resume();
    }
  });
  graph = g;
  for (const el of elements) capture(g, el);
  applyGains();
  onCapture?.();
  return g;
}

/** Engine hook: every media element is announced here when created. */
export function registerEqElement(el: HTMLAudioElement): void {
  elements.add(el);
  if (graph) capture(graph, el);
  // Any start, including one the OS makes itself after an interruption, brings the sound back:
  // that start skipped eqBeforePlay, so the context may still be suspended from the pause.
  el.addEventListener('playing', () => {
    if (!graph || el.paused) return; // stale, or the engine stopped it again (lost route)
    unmute(graph);
    watchContext();
  });
}

/** Engine hook: run `fn` whenever elements get captured into the graph. */
export function setEqCaptureListener(fn: () => void): void {
  onCapture = fn;
}

/** Engine hook: run `fn` when the context will not run while an element plays (it plays silence). */
export function setEqStuckListener(fn: () => void): void {
  onStuck = fn;
}

/**
 * Engine hook: set an element's leveling gain. Returns false when the element is not in the graph
 * (no EQ, or capture failed); the engine then applies the cut through `element.volume` instead.
 * `ramp` smooths a change during playback; a new source gets its gain at once.
 */
export function setElementLevel(el: HTMLAudioElement, gainDb: number, ramp: boolean): boolean {
  const level = levels.get(el);
  if (!graph || !level) return false;
  const value = 10 ** (gainDb / 20);
  const now = graph.ctx.currentTime;
  level.gain.cancelScheduledValues(now);
  if (ramp && graph.ctx.state === 'running') level.gain.setTargetAtTime(value, now, LEVEL_RAMP_S);
  else level.gain.setValueAtTime(value, now);
  return true;
}

/**
 * Engine hook, called right before `el.play()` (inside the user gesture when there is one).
 * Builds the graph on the first play after a reload with the EQ on, and keeps the context running:
 * a captured element plays silence while its context is suspended.
 */
export function eqBeforePlay(): void {
  if (!graph && useEq.getState().enabled) buildGraph();
  watchContext();
  if (graph) unmute(graph);
}

/**
 * Engine hook, called after a pause silenced every element. Suspends the context so WebKit's
 * render thread stops: with it running, a stalled graph can keep repeating its last buffer after
 * the pause (heard as a short loop that only killing the app stops). Only after the user's own
 * pause while the app is on screen: there the next play is a tap, a gesture that may resume the
 * context. A lock-screen or CarPlay play has no gesture, nor does the resume after an interruption
 * (`userPause` false), and iOS may refuse to resume then, which would play silence.
 */
export function eqAfterPause(userPause: boolean): void {
  const g = graph;
  if (!g) return;
  // A beat later, so the element's pause lands first and a quick pause/play does not churn.
  window.setTimeout(() => {
    if (graph !== g || anyPlaying()) return;
    muteIfIdle(g); // also a lock-screen pause, where the context keeps running
    // Visibility read now: a pause just before leaving the app must not suspend in the background.
    const visible = document.visibilityState === 'visible';
    if (userPause && visible && g.ctx.state === 'running') g.ctx.suspend().catch(() => undefined);
  }, 150);
}

useEq.subscribe((s, p) => {
  if (s.enabled && !p.enabled) {
    // Turned on from the Settings switch: a user gesture, so the context may start now.
    if (!graph) buildGraph();
    resume();
  }
  if (s.enabled !== p.enabled || s.gains !== p.gains) applyGains();
});

/**
 * Seconds a captured element's audio spends in the Web Audio graph before the speaker
 * (baseLatency + outputLatency), for lining up synced lyrics. 0 when the element plays directly
 * (EQ never turned on), and only what the browser reports: Safari may leave outputLatency out.
 */
export function graphLatency(el: HTMLAudioElement): number {
  if (!graph || !levels.has(el)) return 0;
  const n = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return n(graph.ctx.baseLatency) + n((graph.ctx as Partial<AudioContext>).outputLatency);
}

/** Dev-only diagnostics for tests. */
export function eqDebug() {
  return {
    graph,
    state: graph?.ctx.state ?? null,
    gains: graph?.filters.map((f) => f.gain.value) ?? null,
    preamp: graph?.preamp.gain.value ?? null,
    elements: elements.size,
    captured: [...elements].filter((el) => levels.has(el)).length,
    levels: [...elements].map((el) => levels.get(el)?.gain.value ?? null),
    limiterReduction: graph?.limiter.reduction ?? null,
  };
}
