/**
 * Score `text` against `query`: higher is better, -1 means no match.
 * Substring hits beat subsequence hits; earlier and word-start hits beat later ones.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at >= 0) {
    const wordStart = at === 0 || /[\s\-_/(]/.test(t.charAt(at - 1));
    return 1000 - at + (wordStart ? 200 : 0) - (t.length - q.length) * 0.1;
  }
  let ti = 0;
  let gaps = 0;
  let last = -1;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    if (last >= 0) gaps += found - last - 1;
    last = found;
    ti = found + 1;
  }
  return Math.max(1, 500 - gaps * 8 - t.length * 0.1);
}
