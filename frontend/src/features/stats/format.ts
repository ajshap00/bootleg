/** "12h 4m", "42m", "35s". */
export function formatListening(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/** Whole minutes, grouped: "1,284". */
export function minutes(seconds: number): number {
  return Math.round(Math.max(0, seconds) / 60);
}

export function formatMinutes(seconds: number): string {
  return `${minutes(seconds).toLocaleString()} min`;
}

export function formatStreams(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'stream' : 'streams'}`;
}

/** "3 streams", "1 stream", "0.2 streams" (one decimal for small non-whole averages); unit is singular or plural. */
export function formatAmount(n: number, unit: string): string {
  const v = n < 10 && !Number.isInteger(n) ? Math.round(n * 10) / 10 : Math.round(n);
  return `${v.toLocaleString()} ${v === 1 ? unit : `${unit}s`}`;
}

/** Axis ticks: in full under 10,000, compact above (12K, 1.2M). */
export function formatTick(n: number, max: number): string {
  if (max < 10_000) return Math.round(n).toLocaleString();
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

/** "hip hop" -> "Hip Hop", "r&b" -> "R&B". */
export function genreLabel(genre: string): string {
  return genre
    .replace(/(^|[\s\-/])(\p{L})/gu, (_m, sep: string, c: string) => sep + c.toUpperCase())
    .replace(/\b(R&b|Edm|Idm|Ebm|Uk|Dj)\b/g, (w) => w.toUpperCase());
}

export function formatDate(iso: string | null): string {
  if (!iso) return '–';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
