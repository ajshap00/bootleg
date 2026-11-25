const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('en-US');

/** "1.2B plays" (K/M/B, at most one decimal); null when the count is unknown. */
export function compactPlays(n: number | null | undefined): string | null {
  return n && n > 0 ? `${compact.format(n)} ${n === 1 ? 'play' : 'plays'}` : null;
}

/**
 * Desktop column: YouTube only gives rounded counts ("345M"), so spelling them out ("345,000,000")
 * would fake precision. Exact numbers below 10K, compact above; null when unknown.
 */
export function fullPlays(n: number | null | undefined): string | null {
  if (!n || n <= 0) return null;
  return n < 10_000 ? full.format(n) : compact.format(n);
}
