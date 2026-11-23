/**
 * BOOTLEG brand geometry: the single source for the logo in the app (Logo.tsx) and the PWA icons
 * (scripts/gen-icons.mjs, which imports this file directly). Plain data and functions only.
 *
 * The mark is a heavy "B" whose two bowls are tape reels: round hub holes punched through them.
 * The wordmark is drawn letter by letter on an 18-unit cap height; its OO are reels too.
 */

export interface Circle {
  cx: number;
  cy: number;
  r: number;
}

/** A "D" bowl: the box from the stem to the circle's centre, plus the circle. */
export interface Bowl {
  x0: number;
  top: number;
  circle: Circle;
}

export interface BGlyph {
  upper: Bowl;
  lower: Bowl;
  holes: [Circle, Circle];
}

/** The B on a cap height of 18, its stem at x = 0. */
export function bGlyph(x = 0, y = 0): BGlyph {
  return {
    upper: { x0: x, top: y, circle: { cx: x + 5.7, cy: y + 4.3, r: 4.3 } },
    lower: { x0: x, top: y + 8.6, circle: { cx: x + 6.5, cy: y + 13.3, r: 4.7 } },
    holes: [
      { cx: x + 5.7, cy: y + 4.3, r: 1.6 },
      { cx: x + 6.5, cy: y + 13.3, r: 1.8 },
    ],
  };
}

export const B_WIDTH = 11.2;
export const CAP = 18;

const f = (n: number) => String(Math.round(n * 1000) / 1000);

/** A full circle as two arcs; `cw` picks the winding. */
function circlePath({ cx, cy, r }: Circle, cw: boolean): string {
  const s = cw ? 1 : 0;
  return `M${f(cx - r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 ${s} ${f(cx + r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 ${s} ${f(cx - r)} ${f(cy)}Z`;
}

/** B outline plus its two hub holes; fill with `fill-rule="evenodd"`. */
export function bPath(g: BGlyph): string {
  const u = g.upper.circle;
  const l = g.lower.circle;
  const outline =
    `M${f(g.upper.x0)} ${f(g.upper.top)}H${f(u.cx)}` +
    `A${f(u.r)} ${f(u.r)} 0 0 1 ${f(u.cx)} ${f(u.cy + u.r)}` +
    `H${f(l.cx)}A${f(l.r)} ${f(l.r)} 0 0 1 ${f(l.cx)} ${f(l.cy + l.r)}` +
    `H${f(g.lower.x0)}Z`;
  return outline + circlePath(g.holes[0], false) + circlePath(g.holes[1], false);
}

const rect = (x: number, y: number, w: number, h: number) => `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}Z`;

/** Reel O: a ring with a hub dot. evenodd. */
function oPath(cx: number, r = 9.25, wall = 3.8, hub = 1.9): string {
  const cy = CAP / 2;
  return circlePath({ cx, cy, r }, true) + circlePath({ cx, cy, r: r - wall }, false) + circlePath({ cx, cy, r: hub }, true);
}

/** G: a ring open at the upper right, with a bar into the centre. Two paths (ring, bar). */
function gPaths(cx: number, r = 9.25, wall = 3.8): string[] {
  const cy = CAP / 2;
  const a = (-38 * Math.PI) / 180;
  const ri = r - wall;
  const p = (rad: number, ang: number) => `${f(cx + rad * Math.cos(ang))} ${f(cy + rad * Math.sin(ang))}`;
  const ring =
    `M${p(r, a)}A${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)}` +
    `L${f(cx + ri)} ${f(cy)}A${f(ri)} ${f(ri)} 0 1 1 ${p(ri, a)}Z`;
  const bar = rect(cx + 0.6, cy - 0.2, r - 0.6, 3.9);
  return [ring, bar];
}

export interface Wordmark {
  width: number;
  /** Each path is filled on its own (evenodd), so overlapping parts never cancel out. */
  paths: string[];
}

/** "BOOTLEG" on a cap height of 18 (y 0..18, round letters overshoot by 0.25). */
export function wordmark(): Wordmark {
  const W = 3.8;
  let x = 0;
  const paths: string[] = [];
  paths.push(bPath(bGlyph(x, 0)));
  x += B_WIDTH + 2.4;
  paths.push(oPath(x + 9.25));
  x += 18.5 + 1.8;
  paths.push(oPath(x + 9.25));
  x += 18.5 + 2.0;
  // T
  paths.push(rect(x, 0, 14, W), rect(x + 7 - 1.95, 0, 3.9, CAP));
  x += 14 + 1.4;
  // L
  paths.push(rect(x, 0, W, CAP), rect(x, CAP - W, 11, W));
  x += 11 + 1.6;
  // E
  paths.push(rect(x, 0, W, CAP), rect(x, 0, 11.5, W), rect(x, CAP / 2 - W / 2, 10.2, W), rect(x, CAP - W, 11.5, W));
  x += 11.5 + 2.4;
  // G
  paths.push(...gPaths(x + 9.25));
  x += 18.5;
  return { width: x, paths };
}

/**
 * The mark centred in a `box`-unit square with glyph height `h`: the glyph in cap units plus the
 * scale to apply (SVG `transform="scale(s)"`, or divide sample points by it).
 */
export function markGlyph(h = 18, box = 24): { glyph: BGlyph; scale: number } {
  const scale = h / CAP;
  // Bounding box of the B: x 0..B_WIDTH, y 0..CAP.
  return { glyph: bGlyph((box / scale - B_WIDTH) / 2, (box / scale - CAP) / 2), scale };
}

/** Brand gradient behind the app icon: deep rose to plum, light from the top left. */
export const ICON_GRADIENT = { from: [255, 78, 108], to: [120, 26, 92] } as const;

const rgb = (c: readonly number[]) => `rgb(${c.join(' ')})`;
/** The app icon's field: fixed brand colours (the song-following accent is for play controls). */
export const BRAND_TILE = {
  background: `radial-gradient(90% 90% at 20% 12%, rgb(255 255 255 / 0.2), transparent 60%), linear-gradient(135deg, ${rgb(ICON_GRADIENT.from)}, ${rgb(ICON_GRADIENT.to)})`,
  boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.25), 0 8px 22px -10px rgb(0 0 0 / 0.7)',
} as const;
