// Range handling for audio served from Cache Storage. Pure: no service worker globals, so
// `node --test sw/` can exercise it. The build concatenates this file into /sw.js and
// strips the `export` keywords (see the bootleg-sw plugin in vite.config.ts).

const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

/**
 * Interpret a Range header against a body of `size` bytes (RFC 9110, single range only).
 * Returns null to serve the whole body (absent, malformed or multi-range header),
 * 'unsatisfiable' for a 416, or the inclusive byte span to serve.
 */
export function parseRange(header, size) {
  const m = header ? RANGE_RE.exec(header.trim()) : null;
  if (!m) return null;
  const [, first, last] = m;
  if (!first && !last) return null; // "bytes=-" is malformed: ignore it
  if (!first) {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(size - suffix, 0), end: size - 1 };
  }
  const start = Number(first);
  if (last && start > Number(last)) return 'unsatisfiable';
  if (start >= size) return 'unsatisfiable';
  const end = last ? Math.min(Number(last), size - 1) : size - 1;
  return { start, end };
}

/** Answer a (possibly ranged) request from a fully cached response, slicing its Blob. */
export async function rangeResponse(cached, rangeHeader) {
  const blob = await cached.blob();
  const size = blob.size;
  const type = cached.headers.get('Content-Type') || blob.type || 'audio/mp4';
  const base = { 'Accept-Ranges': 'bytes', 'Content-Type': type, 'Cache-Control': 'no-store' };
  const span = parseRange(rangeHeader, size);
  if (span === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } });
  }
  if (span === null) {
    return new Response(blob, { status: 200, headers: { ...base, 'Content-Length': String(size) } });
  }
  const { start, end } = span;
  return new Response(blob.slice(start, end + 1, type), {
    status: 206,
    headers: { ...base, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` },
  });
}
