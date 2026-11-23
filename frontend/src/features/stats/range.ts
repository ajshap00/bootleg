import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import type { RangeQuery, StatSort } from './api';

/** `0` = all time (the API's `days=0`). */
export const PRESETS = [7, 30, 90, 180, 365, 0] as const;
export type Preset = (typeof PRESETS)[number];
export const PRESET_LABEL: Record<Preset, string> = { 7: '1W', 30: '1M', 90: '3M', 180: '6M', 365: '1Y', 0: 'All' };
export const PRESET_NAME: Record<Preset, string> = {
  7: 'last 7 days',
  30: 'last 30 days',
  90: 'last 3 months',
  180: 'last 6 months',
  365: 'last year',
  0: 'all time',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface StatsParams {
  range: RangeQuery;
  /** The preset in use, or null for a custom range. */
  preset: Preset | null;
  sort: StatSort;
  /** "last 30 days", "Mar 3 – Apr 1, 2025". */
  rangeName: string;
  /** Query string (with leading '?') that carries range + sort onto drill-down links. */
  search: string;
  setPreset: (p: Preset) => void;
  setCustom: (from: string, to: string) => void;
  setSort: (s: StatSort) => void;
}

const fmtDay = (iso: string, withYear: boolean) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
  });

export function customRangeName(from: string, to: string): string {
  if (from === to) return fmtDay(from, true);
  return `${fmtDay(from, from.slice(0, 4) !== to.slice(0, 4))} – ${fmtDay(to, true)}`;
}

/** Range and sort live in the URL (`?range=30`, or `?from=…&to=…`, plus `&sort=minutes`), so
 * drill-down links, back navigation and reloads keep them. */
export function useStatsParams(): StatsParams {
  const [sp, setSp] = useSearchParams();
  const from = sp.get('from') ?? '';
  const to = sp.get('to') ?? '';
  const custom = DATE_RE.test(from) && DATE_RE.test(to) && from <= to;
  const raw = Number(sp.get('range') ?? 30);
  const preset: Preset | null = custom ? null : (PRESETS as readonly number[]).includes(raw) ? (raw as Preset) : 30;
  const sort: StatSort = sp.get('sort') === 'minutes' ? 'minutes' : 'streams';

  const range = useMemo<RangeQuery>(
    () => (preset === null ? { from, to } : { days: preset }),
    [preset, from, to],
  );

  const update = useCallback(
    (edit: (next: URLSearchParams) => void) =>
      setSp(
        (prev) => {
          const next = new URLSearchParams(prev);
          edit(next);
          return next;
        },
        { replace: true, preventScrollReset: true },
      ),
    [setSp],
  );

  const search = useMemo(() => {
    const q = new URLSearchParams();
    if (preset === null) {
      q.set('from', from);
      q.set('to', to);
    } else if (preset !== 30) q.set('range', String(preset));
    if (sort !== 'streams') q.set('sort', sort);
    const s = q.toString();
    return s ? `?${s}` : '';
  }, [preset, from, to, sort]);

  return {
    range,
    preset,
    sort,
    rangeName: preset === null ? customRangeName(from, to) : PRESET_NAME[preset],
    search,
    setPreset: (p) =>
      update((n) => {
        n.delete('from');
        n.delete('to');
        if (p === 30) n.delete('range');
        else n.set('range', String(p));
      }),
    setCustom: (f, t) =>
      update((n) => {
        n.delete('range');
        n.set('from', f);
        n.set('to', t);
      }),
    setSort: (s) =>
      update((n) => {
        if (s === 'streams') n.delete('sort');
        else n.set('sort', s);
      }),
  };
}
