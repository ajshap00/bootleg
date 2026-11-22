// Generates the PWA icons with Node built-ins only (analytic anti-aliased SDF + zlib PNG).
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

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

// Signed distance to a triangle (Inigo Quilez).
function sdTriangle(p, a, b, c) {
  const e0 = [b[0] - a[0], b[1] - a[1]];
  const e1 = [c[0] - b[0], c[1] - b[1]];
  const e2 = [a[0] - c[0], a[1] - c[1]];
  const v0 = [p[0] - a[0], p[1] - a[1]];
  const v1 = [p[0] - b[0], p[1] - b[1]];
  const v2 = [p[0] - c[0], p[1] - c[1]];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1];
  const seg = (v, e) => {
    const t = clamp01(dot(v, e) / dot(e, e));
    const q = [v[0] - e[0] * t, v[1] - e[1] * t];
    return dot(q, q);
  };
  const d = Math.min(seg(v0, e0), seg(v1, e1), seg(v2, e2));
  const s = Math.sign(e0[0] * e2[1] - e0[1] * e2[0]);
  const m = Math.min(
    s * (v0[0] * e0[1] - v0[1] * e0[0]),
    s * (v1[0] * e1[1] - v1[1] * e1[0]),
    s * (v2[0] * e2[1] - v2[1] * e2[0]),
  );
  return -Math.sqrt(d) * Math.sign(m);
}

function render(size, { rounded, glyphScale }) {
  const buf = Buffer.alloc(size * size * 4);
  const px = 1 / size;
  const tri = [[0.385, 0.29], [0.385, 0.71], [0.745, 0.5]].map(([x, y]) => [
    0.5 + (x - 0.5) * glyphScale,
    0.5 + (y - 0.5) * glyphScale,
  ]);
  const cen = [(tri[0][0] + tri[1][0] + tri[2][0]) / 3, (tri[0][1] + tri[1][1] + tri[2][1]) / 3];
  const round = 0.05 * glyphScale;
  const inr = 0.118 * glyphScale; // inradius of the triangle above
  const k = (inr - round) / inr;
  const inset = tri.map(([x, y]) => [cen[0] + (x - cen[0]) * k, cen[1] + (y - cen[1]) * k]);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = [(x + 0.5) / size, (y + 0.5) / size];
      // Background: deep rose to plum diagonal, soft light bloom top-left.
      const t = clamp01((p[0] + p[1]) / 2);
      let r = mix(255, 142, t ** 1.1);
      let g = mix(86, 30, t ** 1.1);
      let b = mix(112, 96, t);
      const bloom = clamp01(1 - Math.hypot(p[0] - 0.2, p[1] - 0.12) / 0.7) ** 2 * 0.22;
      r = mix(r, 255, bloom);
      g = mix(g, 255, bloom);
      b = mix(b, 255, bloom);

      // Soft drop shadow under the glyph, then the glyph.
      const dGlyph = sdTriangle(p, ...inset) - round;
      const shadow = clamp01(0.5 - (sdTriangle([p[0], p[1] - 0.012], ...inset) - round) / 0.03) * 0.28;
      r *= 1 - shadow;
      g *= 1 - shadow;
      b *= 1 - shadow;
      const cov = clamp01(0.5 - dGlyph / px);
      r = mix(r, 255, cov);
      g = mix(g, 252, cov);
      b = mix(b, 252, cov);

      let a = 1;
      if (rounded) {
        const q = [Math.abs(p[0] - 0.5) - (0.5 - 0.225), Math.abs(p[1] - 0.5) - (0.5 - 0.225)];
        const dBox = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0)) + Math.min(Math.max(q[0], q[1]), 0) - 0.225;
        a = clamp01(0.5 - dBox / px);
      }
      const i = (y * size + x) * 4;
      buf[i] = Math.round(r);
      buf[i + 1] = Math.round(g);
      buf[i + 2] = Math.round(b);
      buf[i + 3] = Math.round(a * 255);
    }
  }
  return png(size, size, buf);
}

writeFileSync(join(out, 'icon-192.png'), render(192, { rounded: true, glyphScale: 1 }));
writeFileSync(join(out, 'icon-512.png'), render(512, { rounded: true, glyphScale: 1 }));
writeFileSync(join(out, 'icon-maskable-512.png'), render(512, { rounded: false, glyphScale: 0.78 }));
writeFileSync(join(out, 'apple-touch-icon.png'), render(180, { rounded: false, glyphScale: 0.9 }));
console.log('icons written to', out);
