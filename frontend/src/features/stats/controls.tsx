import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { springs, useIsReducedMotion } from '../../design/motion';
import { Button } from '../../ui/Button';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { cn } from '../../ui/cn';
import type { StatSort } from './api';
import { PRESETS, PRESET_LABEL, PRESET_NAME, customRangeName } from './range';
import type { StatsParams } from './range';

interface Option<T extends string> {
  value: T;
  label: string;
  /** Accessible name when the visible label is terse. */
  name?: string;
}

/** Pill radio group with a sliding selection. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Option<T>[];
  label: string;
  className?: string;
}) {
  const reduce = useIsReducedMotion();
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cn('relative inline-flex shrink-0 rounded-full bg-surface p-1 pointer-coarse:py-0', className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            role="radio"
            aria-checked={on}
            aria-label={o.name}
            pressScale={0.95}
            onClick={() => onChange(o.value)}
            className={cn(
              // Touch: the button grows to 44 px into the track's padding; the pill keeps its 36 px look.
              'relative min-h-9 rounded-full px-3 text-caption font-semibold transition-colors pointer-coarse:min-h-11',
              on ? 'text-fg' : 'text-fg-2 hover:text-fg',
            )}
          >
            {on && (
              <motion.span
                layoutId={`seg-${id}`}
                className="absolute inset-0 rounded-full bg-surface-hover shadow-[inset_0_0_0_1px_var(--border-strong)] pointer-coarse:inset-y-1"
                transition={reduce ? { duration: 0 } : springs.snappy}
              />
            )}
            <span className="relative">{o.label}</span>
          </Pressable>
        );
      })}
    </div>
  );
}

export function SortToggle({ value, onChange }: { value: StatSort; onChange: (s: StatSort) => void }) {
  return (
    <Segmented
      label="Rank by"
      value={value}
      onChange={onChange}
      options={[
        { value: 'streams', label: 'Streams', name: 'Rank by streams' },
        { value: 'minutes', label: 'Minutes', name: 'Rank by minutes' },
      ]}
    />
  );
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function CustomRangeSheet({
  open,
  onClose,
  params,
}: {
  open: boolean;
  onClose: () => void;
  params: StatsParams;
}) {
  const init = 'from' in params.range ? params.range : null;
  const [from, setFrom] = useState(init?.from ?? '');
  const [to, setTo] = useState(init?.to ?? today());
  const max = today();
  const valid = !!from && !!to && from <= to && to <= max;
  const field = 'min-h-11 w-full rounded-md bg-surface-high px-3 text-body text-fg [color-scheme:dark] outline-none focus-visible:ring-2 focus-visible:ring-accent/60';
  return (
    <Sheet open={open} onClose={onClose} title="Custom range">
      <form
        className="flex flex-col gap-4 px-5 pt-1 pb-[calc(var(--safe-bottom)+20px)]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          params.setCustom(from, to);
          onClose();
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1.5 text-caption font-semibold text-fg-2">
            From
            <input type="date" required value={from} max={to || max} onChange={(e) => setFrom(e.target.value)} className={field} />
          </label>
          <label className="flex flex-col gap-1.5 text-caption font-semibold text-fg-2">
            To
            <input type="date" required value={to} min={from || undefined} max={max} onChange={(e) => setTo(e.target.value)} className={field} />
          </label>
        </div>
        <p className="min-h-5 text-caption text-fg-2" aria-live="polite">
          {valid ? customRangeName(from, to) : from && to && from > to ? 'The start date must be before the end date.' : 'Pick a start and an end date.'}
        </p>
        <Button type="submit" variant="primary" disabled={!valid}>
          Show stats
        </Button>
      </form>
    </Sheet>
  );
}

/** Preset chips plus a "Custom" chip that opens a date-range sheet. Scrolls sideways on a phone. */
export function RangePicker({ params }: { params: StatsParams }) {
  const [open, setOpen] = useState(false);
  const reduce = useIsReducedMotion();
  const chip = (on: boolean) =>
    cn(
      'relative min-h-11 shrink-0 rounded-full px-4 text-caption font-semibold transition-colors',
      on ? 'text-on-accent' : 'fill-glass text-fg-2 hover:text-fg',
    );
  const pill = (
    <motion.span
      layoutId="stats-range-pill"
      className="fill-accent absolute inset-0 rounded-full"
      transition={reduce ? { duration: 0 } : springs.snappy}
    />
  );
  return (
    <>
      <div
        role="radiogroup"
        aria-label="Time range"
        className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:mx-0 lg:px-0"
      >
        {PRESETS.map((p) => {
          const on = params.preset === p;
          return (
            <Pressable key={p} role="radio" aria-checked={on} aria-label={PRESET_NAME[p]} pressScale={0.95} onClick={() => params.setPreset(p)} className={chip(on)}>
              {on && pill}
              <span className="relative">{PRESET_LABEL[p]}</span>
            </Pressable>
          );
        })}
        <Pressable
          role="radio"
          aria-checked={params.preset === null}
          aria-haspopup="dialog"
          pressScale={0.95}
          onClick={() => setOpen(true)}
          className={chip(params.preset === null)}
        >
          {params.preset === null && pill}
          <span className="relative">{params.preset === null ? params.rangeName : 'Custom'}</span>
        </Pressable>
      </div>
      {open && <CustomRangeSheet open={open} onClose={() => setOpen(false)} params={params} />}
    </>
  );
}

export function StatCard({ value, label, sub, className }: { value: ReactNode; label: string; sub?: string; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1 rounded-lg bg-surface-high/70 px-4 py-3.5 lg:px-5 lg:py-4', className)}>
      <span className="text-caption text-fg-2">{label}</span>
      <span className="truncate text-[26px] leading-8 font-extrabold tracking-tight text-fg lg:text-[30px] lg:leading-9">{value}</span>
      {sub && <span className="truncate text-micro text-fg-3">{sub}</span>}
    </div>
  );
}

/** Small unit text after a big number: "1,284<small> min</small>". */
export function Unit({ children }: { children: ReactNode }) {
  return <span className="ml-1 text-[0.55em] font-bold text-fg-2">{children}</span>;
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 px-4 lg:px-0">
      <h2 className="text-heading font-bold text-fg">{children}</h2>
      {action}
    </div>
  );
}
