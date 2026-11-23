// Generates the PWA icons and favicons with Node built-ins only (analytic anti-aliased SDF + zlib PNG).
// The mark's geometry comes from src/brand/geometry.ts, the same source the app's Logo uses.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ICON_GRADIENT, bPath, markGlyph } from '../src/brand/geometry.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
mkdirSync(out, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const png = (w, h, rgba) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const mix = (a, b, t) => a + (b - a) * t;

// Signed distances, in glyph units.
const sdCircle = (p, c) => Math.hypot(p[0] - c.cx, p[1] - c.cy) - c.r;
function sdBox(p, x0, y0, x1, y1) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const qx = Math.abs(p[0] - cx) - (x1 - x0) / 2;
  const qy = Math.abs(p[1] - cy) - (y1 - y0) / 2;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
}
// `ext` runs the upper bowl's box 0.4 past its bottom so the bowls overlap: edges that only touch
// would leave an anti-aliased seam. The overlap sits under the stem, inside the lower bowl.
const sdBowl = (p, b, ext = 0) => Math.min(sdBox(p, b.x0, b.top, b.circle.cx, b.top + 2 * b.circle.r + ext), sdCircle(p, b.circle));
/** The reel B: two bowls minus the two hub holes. */
const sdB = (p, g) => Math.max(Math.min(sdBowl(p, g.upper, 0.4), sdBowl(p, g.lower)), -Math.min(sdCircle(p, g.holes[0]), sdCircle(p, g.holes[1])));

/**
 * One icon: brand gradient field and the white reel B.
 * glyph: B height as a share of the icon; corner: rounded-square radius as a share (0 = full bleed).
 */
function render(size, { glyph, corner }) {
  const buf = Buffer.alloc(size * size * 4);
  // 24-unit box -> pixels; the B sits centred at `glyph * 24` units tall.
  const { glyph: g, scale } = markGlyph(glyph * 24, 24);
  const unitsPerPx = 24 / size / scale;
  const [fr, fg, fb] = ICON_GRADIENT.from;
  const [tr, tg, tb] = ICON_GRADIENT.to;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = [(x + 0.5) / size, (y + 0.5) / size];
      const t = clamp01((u[0] + u[1]) / 2) ** 1.1;
      let r = mix(fr, tr, t);
      let gg = mix(fg, tg, t);
      let b = mix(fb, tb, t);
      const bloom = clamp01(1 - Math.hypot(u[0] - 0.2, u[1] - 0.12) / 0.75) ** 2 * 0.2;
      r = mix(r, 255, bloom);
      gg = mix(gg, 255, bloom);
      b = mix(b, 255, bloom);

      const p = [(x + 0.5) * unitsPerPx, (y + 0.5) * unitsPerPx];
      // Soft shadow under the glyph (offset down), then the glyph itself.
      const ds = sdB([p[0], p[1] - 0.5], g);
      const shadow = clamp01(0.5 - ds / 1.6) * 0.22;
      r *= 1 - shadow;
      gg *= 1 - shadow;
      b *= 1 - shadow;
      const cov = clamp01(0.5 - sdB(p, g) / unitsPerPx);
      r = mix(r, 255, cov);
      gg = mix(gg, 251, cov);
      b = mix(b, 252, cov);

      let a = 1;
      if (corner > 0) {
        const q = [Math.abs(u[0] - 0.5) - (0.5 - corner), Math.abs(u[1] - 0.5) - (0.5 - corner)];
        const dBox = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0)) + Math.min(Math.max(q[0], q[1]), 0) - corner;
        a = clamp01(0.5 - dBox * size);
      }
      const i = (y * size + x) * 4;
      buf[i] = Math.round(r);
      buf[i + 1] = Math.round(gg);
      buf[i + 2] = Math.round(b);
      buf[i + 3] = Math.round(a * 255);
    }
  }
  return png(size, size, buf);
}

/** Vector favicon from the same geometry: crisp at any size in browsers that take SVG icons. */
function faviconSvg() {
  const { glyph: g, scale } = markGlyph(0.66 * 24, 24);
  const [fr, fg, fb] = ICON_GRADIENT.from;
  const [tr, tg, tb] = ICON_GRADIENT.to;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="rgb(${fr},${fg},${fb})"/><stop offset="1" stop-color="rgb(${tr},${tg},${tb})"/></linearGradient></defs>
<rect width="24" height="24" rx="5.4" fill="url(#g)"/>
<path fill="#fffbfc" fill-rule="evenodd" transform="scale(${scale})" d="${bPath(g)}"/>
</svg>
`;
}

// Small sizes get a bigger glyph so the hub holes survive; maskable keeps it inside the safe zone.
writeFileSync(join(out, 'icon-16.png'), render(16, { glyph: 0.72, corner: 0.2 }));
writeFileSync(join(out, 'icon-32.png'), render(32, { glyph: 0.68, corner: 0.22 }));
writeFileSync(join(out, 'icon-192.png'), render(192, { glyph: 0.6, corner: 0.225 }));
writeFileSync(join(out, 'icon-512.png'), render(512, { glyph: 0.6, corner: 0.225 }));
writeFileSync(join(out, 'icon-maskable-512.png'), render(512, { glyph: 0.46, corner: 0 }));
writeFileSync(join(out, 'apple-touch-icon.png'), render(180, { glyph: 0.56, corner: 0 }));
writeFileSync(join(out, 'favicon.svg'), faviconSvg());
console.log('icons written to', out);
