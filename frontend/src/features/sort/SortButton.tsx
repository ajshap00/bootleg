import { useState } from 'react';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { cn } from '../../ui/cn';
import { SORT_LABEL, sortLabel } from './sort';
import type { SortKey, SortState } from './sort';

export interface SortButtonProps {
  sort: SortState;
  onChange: (next: SortState) => void;
  /** Keys offered besides Custom order. */
  keys: readonly SortKey[];
  disabled?: boolean;
  className?: string;
  /** Icon only (label hidden), e.g. while a search field needs the row width. */
  compact?: boolean;
}

/** Sort control: a compact pill that opens a radio sheet. Tap the active key again to flip direction. */
export function SortButton({ sort, onChange, keys, disabled, className, compact }: SortButtonProps) {
  const [open, setOpen] = useState(false);
  const all: SortKey[] = ['custom', ...keys];
  const pick = (key: SortKey) => {
    if (key === 'custom') onChange({ key, dir: 'asc' });
    else onChange({ key, dir: sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc' });
  };
  return (
    <>
      <Pressable
        aria-label={`Sort: ${sortLabel(sort)}`}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={cn(
          'inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-3 text-caption font-semibold text-fg-2 transition-colors hover:text-fg disabled:opacity-40',
          sort.key !== 'custom' && 'text-fg',
          className,
        )}
      >
        <Icon name="sort" size={18} />
        {!compact && <span>{SORT_LABEL[sort.key]}</span>}
        {sort.key !== 'custom' && <Icon name={sort.dir === 'asc' ? 'arrow-up' : 'arrow-down'} size={16} />}
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title="Sort by">
        <div role="radiogroup" aria-label="Sort by" className="flex flex-col px-2 pb-2">
          {all.map((key) => {
            const active = sort.key === key;
            return (
              <Pressable
                key={key}
                role="radio"
                aria-checked={active}
                pressScale={0.98}
                onClick={() => pick(key)}
                className={cn(
                  'flex min-h-11 w-full items-center gap-3 rounded-sm px-3 text-left text-body font-medium transition-colors hover:bg-white/8',
                  active ? 'text-accent' : 'text-fg',
                )}
              >
                <span className="flex-1">{SORT_LABEL[key]}</span>
                {active && key !== 'custom' && (
                  <Icon name={sort.dir === 'asc' ? 'arrow-up' : 'arrow-down'} size={18} />
                )}
                {active && key === 'custom' && <Icon name="check" size={18} />}
              </Pressable>
            );
          })}
        </div>
      </Sheet>
    </>
  );
}
