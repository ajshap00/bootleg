import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { StatPoint, StatTimeline } from './api';
import { Segmented } from './controls';
import { formatTick, minutes } from './format';

type Metric = 'streams' | 'minutes';

const H = 168;
const PAD_TOP = 12;
const PAD_BOTTOM = 24;
const AXIS_W = 40;
const BAR_MAX = 24;
const GAP = 2;

function value(p: StatPoint, metric: Metric): number {
  return metric === 'streams' ? p.streams : minutes(p.seconds);
}

function bucketLabel(start: string, bucket: StatTimeline['bucket'], long = false): string {
  const d = new Date(`${start}T00:00:00`);
  if (bucket === 'month') return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  const day = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(long ? { year: 'numeric' } : {}) });
  return bucket === 'week' && long ? `Week of ${day}` : day;
}

/** Clean ticks: 0 and up to 3 round steps covering `max`. */
function ticks(max: number): number[] {
  if (max <= 0) return [0];
  const raw = max / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(Math.round(v * 100) / 100);
  const last = out[out.length - 1] ?? 0;
  if (last < max) out.push(last + step);
  return out;
}

/** Column path: square at the baseline, 4px rounded data end. */
function column(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Listening over time: one column series (streams or minutes per day / week / month), with a
 * per-column tooltip (hover, tap or arrow keys), a text summary and a table view. */
export function TimelineChart({ timeline, title = 'Listening over time' }: { timeline: StatTimeline; title?: string }) {
  const [metric, setMetric] = useState<Metric>('streams');
  const [table, setTable] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [ref, width] = useWidth();
  const { points, bucket } = timeline;

  const values = useMemo(() => points.map((p) => value(p, metric)), [points, metric]);
  const max = Math.max(0, ...values);
  const yTicks = ticks(max);
  const top = yTicks[yTicks.length - 1] || 1;
  const plotW = Math.max(0, width - AXIS_W);
  const plotH = H - PAD_TOP - PAD_BOTTOM;
  const slot = points.length ? plotW / points.length : 0;
  const barW = Math.max(1, Math.min(BAR_MAX, slot - GAP));
  const y = (v: number) => PAD_TOP + plotH - (v / top) * plotH;

  const unit = metric === 'streams' ? 'streams' : 'minutes';
  const per = bucket === 'day' ? 'day' : bucket;
  const peak = points[values.indexOf(max)];
  const total = values.reduce((a, b) => a + b, 0);
  const summary =
    max > 0 && peak
      ? `Peak ${max.toLocaleString()} ${unit} ${bucket === 'day' ? 'on' : bucket === 'week' ? 'in the' : 'in'} ${bucketLabel(peak.start, bucket, true).replace(/^Week of/, 'week of')}. Average ${Math.round(total / points.length).toLocaleString()} ${unit} per ${per}.`
      : `No ${unit} in this range.`;

  const labelIdx = points.length <= 1 ? [0] : [0, Math.floor((points.length - 1) / 2), points.length - 1];

  const onKey = (e: KeyboardEvent) => {
    if (!points.length) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const d = e.key === 'ArrowRight' ? 1 : -1;
      setActive((i) => Math.max(0, Math.min(points.length - 1, (i ?? (d > 0 ? -1 : points.length)) + d)));
    } else if (e.key === 'Escape') setActive(null);
  };

  const tip = active !== null ? (points[active] ?? null) : null;
  const tipX = active !== null ? AXIS_W + active * slot + slot / 2 : 0;

  return (
    <section aria-labelledby="timeline-title" className="flex flex-col gap-3 rounded-lg bg-surface-high/70 p-4 lg:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 id="timeline-title" className="text-sub font-bold text-fg">
            {title}
          </h2>
          <p className="text-caption text-fg-2">{metric === 'streams' ? 'Streams' : 'Minutes'} per {per}</p>
        </div>
        <Segmented
          label="Chart metric"
          value={metric}
          onChange={setMetric}
          options={[
            { value: 'streams', label: 'Streams' },
            { value: 'minutes', label: 'Minutes' },
          ]}
        />
      </div>

      {table ? (
        <div className="max-h-72 overflow-auto rounded-md">
          <table className="w-full text-left text-caption">
            <caption className="sr-only">
              {title}, {unit} per {per}
            </caption>
            <thead className="sticky top-0 bg-surface-high text-fg-2">
              <tr>
                <th scope="col" className="py-2 font-semibold">
                  {bucket === 'day' ? 'Day' : bucket === 'week' ? 'Week of' : 'Month'}
                </th>
                <th scope="col" className="py-2 text-right font-semibold">Streams</th>
                <th scope="col" className="py-2 text-right font-semibold">Minutes</th>
              </tr>
            </thead>
            <tbody className="tabular text-fg">
              {points.map((p) => (
                <tr key={p.start} className="border-t border-line">
                  <td className="py-1.5">{bucketLabel(p.start, bucket === 'week' ? 'day' : bucket, true)}</td>
                  <td className="py-1.5 text-right">{p.streams.toLocaleString()}</td>
                  <td className="py-1.5 text-right">{minutes(p.seconds).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={ref}
          className="relative w-full touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-accent/60 rounded-sm"
          style={{ height: H }}
          tabIndex={0}
          role="img"
          aria-label={`${title}. ${summary} Use the arrow keys to read each ${per}.`}
          onKeyDown={onKey}
          onBlur={() => setActive(null)}
          onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
        >
          {width > 0 && (
            <svg width={width} height={H} className="block overflow-visible" aria-hidden="true">
              {yTicks.map((t) => (
                <g key={t}>
                  <line x1={AXIS_W} x2={width} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth={1} shapeRendering="crispEdges" />
                  <text x={AXIS_W - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-fg-3 tabular text-[11px]">
                    {formatTick(t, top)}
                  </text>
                </g>
              ))}
              {points.map((p, i) => {
                const v = values[i] ?? 0;
                const h = Math.max(0, y(0) - y(v));
                const x = AXIS_W + i * slot + (slot - barW) / 2;
                return (
                  <g key={p.start}>
                    {v > 0 && (
                      <path
                        d={column(x, y(v), barW, Math.max(h, 1))}
                        fill="var(--accent)"
                        opacity={active === null || active === i ? 1 : 0.45}
                        style={{ transition: 'opacity 120ms' }}
                      />
                    )}
                    <rect
                      x={AXIS_W + i * slot}
                      y={0}
                      width={slot}
                      height={H - PAD_BOTTOM}
                      fill="transparent"
                      onPointerEnter={() => setActive(i)}
                      onPointerDown={() => setActive(i)}
                    />
                  </g>
                );
              })}
              {labelIdx.map((i, n) => (
                <text
                  key={i}
                  x={AXIS_W + i * slot + slot / 2}
                  y={H - 6}
                  textAnchor={labelIdx.length > 1 && n === 0 ? 'start' : n === labelIdx.length - 1 && labelIdx.length > 1 ? 'end' : 'middle'}
                  className="fill-fg-3 text-[11px]"
                >
                  {points[i] ? bucketLabel(points[i].start, bucket) : ''}
                </text>
              ))}
            </svg>
          )}
          {tip && (
            <div
              role="status"
              className="glass-float pointer-events-none absolute z-10 rounded-sm border px-3 py-2 whitespace-nowrap"
              style={{
                top: Math.max(y(value(tip, metric)) - 8, 48),
                left: Math.min(Math.max(tipX, 70), width - 70),
                transform: 'translate(-50%, -100%)',
              }}
            >
              <div className="tabular text-body font-bold text-fg">
                {value(tip, metric).toLocaleString()} {unit}
              </div>
              <div className="text-micro text-fg-2">{bucketLabel(tip.start, bucket, true)}</div>
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <p className="text-caption text-fg-2">{summary}</p>
        <button
          type="button"
          onClick={() => setTable((t) => !t)}
          aria-pressed={table}
          className="min-h-11 shrink-0 px-1 text-caption font-semibold text-fg underline-offset-4 hover:underline"
        >
          {table ? 'Show chart' : 'Show table'}
        </button>
      </div>
    </section>
  );
}
