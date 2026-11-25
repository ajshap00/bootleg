/**
 * Opening sequence: steps <html data-intro> (set to "0" in index.html) through the stages styled in
 * tokens.css, then removes it so nothing lingers. Call once, right after the first render.
 */
const STEPS: [stage: string, atMs: number][] = [
  ['1', 0],
  ['2', 300],
  ['3', 760],
];
const DONE_MS = 1400;
const START_MS = 60;

export function playIntro(): void {
  const html = document.documentElement;
  if (!html.hasAttribute('data-intro')) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    html.removeAttribute('data-intro');
    return;
  }
  // Timers, not animation frames: a stalled frame loop must never leave the app hidden.
  // The first step waits a beat so React has committed and stage 0 has painted.
  for (const [stage, at] of STEPS) window.setTimeout(() => html.setAttribute('data-intro', stage), START_MS + at);
  window.setTimeout(() => html.removeAttribute('data-intro'), START_MS + DONE_MS);
}
