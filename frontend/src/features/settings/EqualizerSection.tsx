import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import {
  EQ_FREQUENCIES,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EQ_PRESETS,
  isIOS,
  logFrequencies,
  preampDb,
  responseDb,
  useEq,
} from '../../player/eq';
import type { EqPresetId, EqSelection } from '../../player/eq';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icons';
import { cn } from '../../ui/cn';
import { INSET_DIVIDER, Row, Section } from './Section';
import { Toggle } from './Toggle';

const SELECTIONS: Array<{ id: EqSelection; label: string }> = [
  ...(Object.keys(EQ_PRESETS) as EqPresetId[]).map((id) => ({ id, label: EQ_PRESETS[id].label })),
  { id: 'custom', label: 'Custom' },
];

const shortFreq = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);
const spokenFreq = (f: number) => (f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`);
/** "+3", "−2.5", "0" for display; ASCII minus for screen readers. */
const showDb = (db: number) => (db > 0 ? `+${db}` : db < 0 ? `−${-db}` : '0');
const spokenDb = (db: number) => (db > 0 ? `+${db}` : `${db}`);

// Curve x axis spans exactly 10 octaves centred on the bands, so each band sits over its slider column.
const CURVE_LO = 32 / Math.SQRT2;
const CURVE_HI = 16000 * Math.SQRT2;
const CURVE_FREQS = logFrequencies(CURVE_LO, CURVE_HI, 160);
const VB_W = 1000;
const VB_H = 120;
const CURVE_PAD = 8;
const xOf = (f: number) => (Math.log2(f / CURVE_LO) / Math.log2(CURVE_HI / CURVE_LO)) * VB_W;
const yOf = (db: number) => VB_H / 2 - (Math.max(-15, Math.min(15, db)) / EQ_MAX_DB) * (VB_H / 2 - CURVE_PAD);

function ResponseCurve({ gains, active }: { gains: number[]; active: boolean }) {
  const { line, area } = useMemo(() => {
    const db = responseDb(gains, CURVE_FREQS);
    const pts = CURVE_FREQS.map((f, i) => `${xOf(f).toFixed(1)},${yOf(db[i] ?? 0).toFixed(1)}`);
    const zero = yOf(0).toFixed(1);
    return { line: `M${pts.join('L')}`, area: `M0,${zero}L${pts.join('L')}L${VB_W},${zero}Z` };
  }, [gains]);

  return (
    <div className="relative mx-2 h-28" aria-hidden="true">
      <svg viewBox={`0 0 ${VB_W} ${VB_H}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <defs>
          <linearGradient id="eq-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.32" />
            <stop offset="0.5" stopColor="var(--accent)" stopOpacity="0.04" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0.32" />
          </linearGradient>
        </defs>
        {[EQ_MAX_DB, EQ_MAX_DB / 2, -EQ_MAX_DB / 2, EQ_MIN_DB].map((db) => (
          <line
            key={db}
            x1="0"
            x2={VB_W}
            y1={yOf(db)}
            y2={yOf(db)}
            stroke="var(--border)"
            strokeDasharray="2 6"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <line x1="0" x2={VB_W} y1={yOf(0)} y2={yOf(0)} stroke="var(--border-strong)" vectorEffect="non-scaling-stroke" />
        {active && <path d={area} fill="url(#eq-fill)" />}
        <path
          d={line}
          fill="none"
          stroke={active ? 'var(--accent)' : 'var(--text-tertiary)'}
          strokeWidth="2.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span className="pointer-events-none absolute left-0 top-0 text-micro tabular-nums text-fg-3">+12</span>
      <span className="pointer-events-none absolute bottom-0 left-0 text-micro tabular-nums text-fg-3">{'−'}12</span>
    </div>
  );
}

const STEP = 0.5;
const toFrac = (db: number) => (db - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB);

function BandSlider({
  index,
  freq,
  value,
  disabled,
  onChange,
}: {
  index: number;
  freq: number;
  value: number;
  disabled: boolean;
  onChange: (index: number, db: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const frac = toFrac(value);

  const commit = (clientY: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return;
    const f = Math.min(1, Math.max(0, 1 - (clientY - rect.top) / rect.height));
    const db = Math.round((EQ_MIN_DB + f * (EQ_MAX_DB - EQ_MIN_DB)) / STEP) * STEP;
    if (db !== value) onChange(index, db);
  };
  // Touch waits for a vertical move (or a plain tap): a sideways swipe that scrolls the strip must not set the band.
  const pendingTouch = useRef(false);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    pendingTouch.current = e.pointerType === 'touch';
    if (!pendingTouch.current) commit(e.clientY);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    pendingTouch.current = false;
    commit(e.clientY);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    // A tap that never moved still sets the band; a cancel (the browser took the swipe) does not.
    if (pendingTouch.current && e.type === 'pointerup') commit(e.clientY);
    pendingTouch.current = false;
    setDragging(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const next: Record<string, number> = {
      ArrowUp: value + 1,
      ArrowRight: value + 1,
      ArrowDown: value - 1,
      ArrowLeft: value - 1,
      PageUp: value + 3,
      PageDown: value - 3,
      Home: EQ_MIN_DB,
      End: EQ_MAX_DB,
      '0': 0,
    };
    const target = next[e.key];
    if (target === undefined) return;
    e.preventDefault();
    const db = Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, target));
    if (db !== value) onChange(index, db);
  };

  return (
    <div className="flex min-w-0 flex-col items-center">
      <span
        className={cn(
          'h-5 text-micro font-semibold tabular-nums',
          value !== 0 && !disabled ? 'text-fg' : 'text-fg-3',
        )}
      >
        {showDb(value)}
      </span>
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={`${spokenFreq(freq)} band`}
        aria-orientation="vertical"
        aria-valuemin={EQ_MIN_DB}
        aria-valuemax={EQ_MAX_DB}
        aria-valuenow={value}
        aria-valuetext={`${spokenDb(value)} dB at ${spokenFreq(freq)}`}
        aria-disabled={disabled || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={() => !disabled && onChange(index, 0)}
        onKeyDown={onKeyDown}
        // pan-x: a vertical drag moves the band, a sideways swipe scrolls the band strip.
        className="group relative h-44 w-full touch-pan-x select-none rounded-md outline-none focus-visible:bg-surface-high"
      >
        <div ref={trackRef} className="absolute inset-x-0 top-3 bottom-3">
          <div className="absolute inset-y-0 left-1/2 w-1 -translate-x-1/2 rounded-full bg-surface-hover" />
          <div className="absolute left-1/2 top-1/2 h-px w-3 -translate-x-1/2 bg-line-strong" />
          <div
            className={cn('absolute left-1/2 w-1 -translate-x-1/2 rounded-full', disabled ? 'bg-fg-3' : 'bg-accent')}
            style={{ top: `${(1 - Math.max(frac, 0.5)) * 100}%`, bottom: `${Math.min(frac, 0.5) * 100}%` }}
          />
          <div
            className={cn(
              'absolute left-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_2px_8px_rgb(0_0_0/0.45)]',
              'motion-safe:transition-[scale] motion-safe:duration-150 group-focus-visible:ring-2 group-focus-visible:ring-accent',
              dragging && 'scale-125',
            )}
            style={{ top: `${(1 - frac) * 100}%` }}
          />
        </div>
      </div>
      <span className="h-5 pt-1 text-micro tabular-nums text-fg-3">{shortFreq(freq)}</span>
    </div>
  );
}

export function EqualizerSection() {
  const ios = useMemo(() => isIOS(), []);
  const enabled = useEq((s) => s.enabled);
  const selection = useEq((s) => s.selection);
  const gains = useEq((s) => s.gains);
  const setEnabled = useEq((s) => s.setEnabled);
  const select = useEq((s) => s.select);
  const setBand = useEq((s) => s.setBand);
  const reset = useEq((s) => s.reset);
  const preamp = useMemo(() => preampDb(gains), [gains]);
  const isFlat = gains.every((g) => g === 0);
  const off = !enabled;
  const showControls = !ios || enabled;

  return (
    <Section
      title="Equalizer"
      footer={ios ? undefined : 'Double-click a band to reset it. Saved on this device.'}
    >
      {ios ? (
        <Row
          label="Equalizer (Experimental)"
          detail="While on, playback may stop in the background, on the lock screen or in CarPlay."
        >
          <Toggle label="Experimental equalizer" checked={enabled} onChange={setEnabled} />
        </Row>
      ) : (
        <Row label="Equalizer" detail={enabled ? SELECTIONS.find((s) => s.id === selection)?.label : 'Off'}>
          <Toggle label="Equalizer" checked={enabled} onChange={setEnabled} />
        </Row>
      )}

      {ios && enabled && (
        <p className={`flex gap-2 px-4 py-3 text-caption text-fg-2 ${INSET_DIVIDER}`}>
          <Icon name="alert" size={16} className="mt-px shrink-0 text-fg-3" />
          Turn off and reopen the app to restore normal background playback.
        </p>
      )}

      {showControls && (
        <div className={cn('pb-2', INSET_DIVIDER)}>
          <div
            role="group"
            aria-label="Equalizer presets"
            className="flex gap-2 overflow-x-auto px-4 py-3 [scrollbar-width:none] lg:flex-wrap"
          >
            {SELECTIONS.map(({ id, label }) => {
              const on = id === selection;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={on}
                  disabled={off}
                  onClick={() => select(id)}
                  className={cn(
                    'min-h-11 shrink-0 whitespace-nowrap rounded-full px-4 text-caption font-semibold',
                    'motion-safe:transition-colors motion-safe:duration-150 disabled:opacity-40',
                    on ? 'bg-fg text-bg' : 'bg-surface-high text-fg-2 hover:bg-surface-hover hover:text-fg',
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Touch: every band is at least 44 px wide; on a phone the curve and bands scroll sideways together. */}
          <div className={cn('no-scrollbar overflow-x-auto overscroll-x-contain px-2 pt-1', off && 'opacity-50')}>
            <div className="pointer-coarse:min-w-[440px]">
              <ResponseCurve gains={gains} active={enabled} />
              <div className="mt-2 grid grid-cols-10">
                {EQ_FREQUENCIES.map((freq, i) => (
                  <BandSlider key={freq} index={i} freq={freq} value={gains[i] ?? 0} disabled={off} onChange={setBand} />
                ))}
              </div>
            </div>
          </div>

          <div className="flex min-h-11 items-center justify-between gap-4 px-4 pt-1">
            <span className="text-caption tabular-nums text-fg-3">
              Preamp {preamp === 0 ? '0' : `−${(-preamp).toFixed(1)}`} dB
            </span>
            <Button variant="ghost" size="sm" disabled={off || isFlat} onClick={reset}>
              Reset
            </Button>
          </div>
        </div>
      )}
    </Section>
  );
}
