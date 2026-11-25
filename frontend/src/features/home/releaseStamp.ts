const DAY = 24 * 3600 * 1000;

/** "Today" / "Yesterday" / "3 days ago" / "Nov 5", counted in local calendar days. */
export function releaseStamp(date: string, now = Date.now()): string {
  const t = new Date(`${date}T12:00:00`).getTime();
  const midnight = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((midnight(now) - midnight(t)) / DAY);
  if (days <= 0) return 'Today';
  if (days < 7) return days === 1 ? 'Yesterday' : `${days} days ago`;
  return new Date(t).toLocaleDateString('en', { month: 'short', day: 'numeric' });
}
