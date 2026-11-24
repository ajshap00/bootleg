/**
 * A copy of `data` in which every track object with id `id` and no artwork has `art`; the same
 * object (by reference) when nothing changed, so untouched queries do not re-render.
 */
export function withArtwork<T>(data: T, id: string, art: string): T {
  return patch(data, id, art) as T;
}

function patch(value: unknown, id: string, art: string): unknown {
  if (Array.isArray(value)) {
    let out: unknown[] | null = null;
    value.forEach((v, i) => {
      const next = patch(v, id, art);
      if (next !== v) (out ??= value.slice())[i] = next;
    });
    return out ?? value;
  }
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  if (obj.id === id && 'artworkUrl' in obj && !obj.artworkUrl) return { ...obj, artworkUrl: art };
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(obj)) {
    const next = patch(v, id, art);
    if (next !== v) (out ??= { ...obj })[k] = next;
  }
  return out ?? value;
}
