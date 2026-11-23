import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Pressable } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { Shelf } from './Shelf';
import { sortByYear } from './sortByYear';
import type { Sort } from './sortByYear';

const EXPAND_MIN = 6;
const CHUNK = 60;

interface Saved {
  expanded: boolean;
  sort: Sort;
}

function load(key: string): Saved {
  try {
    const v = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Partial<Saved> | null;
    return { expanded: v?.expanded === true, sort: v?.sort === 'oldest' ? 'oldest' : 'newest' };
  } catch {
    return { expanded: false, sort: 'newest' };
  }
}

function save(key: string, v: Saved) {
  try {
    sessionStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}

function SortToggle({ sort, onChange }: { sort: Sort; onChange: (s: Sort) => void }) {
  return (
    <div role="group" aria-label="Sort by year" className="flex rounded-full bg-surface-high p-0.5">
      {(['newest', 'oldest'] as const).map((s) => (
        <Pressable
          key={s}
          onClick={() => onChange(s)}
          aria-pressed={sort === s}
          className={cn(
            'min-h-8 rounded-full px-3 text-caption font-semibold',
            sort === s ? 'bg-fg text-bg' : 'text-fg-2 hover:text-fg',
          )}
        >
          {s === 'newest' ? 'Newest' : 'Oldest'}
        </Pressable>
      ))}
    </div>
  );
}

/** Shelf that expands in place into a sortable grid when it has more than a handful of items. */
export function ReleaseShelf<T extends { year?: string | null }>({
  title,
  storageKey,
  items,
  renderItem,
  gutter = 'px-4 lg:px-8',
}: {
  title: string;
  /** Unique per artist and section; the state lives in sessionStorage under it. */
  storageKey: string;
  items: readonly T[];
  renderItem: (item: T) => ReactNode;
  gutter?: string;
}) {
  const key = `bootleg.shelf.${storageKey}`;
  const [state, setState] = useState(() => load(key));
  const [limit, setLimit] = useState(CHUNK);
  const root = useRef<HTMLDivElement>(null);
  const collapsedNow = useRef(false);
  const expandable = items.length > EXPAND_MIN;
  const expanded = expandable && state.expanded;
  const sorted = useMemo(() => sortByYear(items, state.sort), [items, state.sort]);

  const update = (v: Saved) => {
    setState(v);
    save(key, v);
  };

  useLayoutEffect(() => {
    if (!collapsedNow.current) return;
    collapsedNow.current = false;
    const el = root.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start' });
  }, [expanded]);

  const toggle = () => {
    if (expanded) collapsedNow.current = true;
    else setLimit(CHUNK);
    update({ ...state, expanded: !expanded });
  };

  const shown = expanded ? sorted.slice(0, limit) : items;
  const more = expanded ? sorted.length - shown.length : 0;

  return (
    <div ref={root} className="scroll-mt-4">
      <Shelf
        title={title}
        gutter={gutter}
        expanded={expanded}
        seeAll={
          expandable && (
            <>
              {expanded && <SortToggle sort={state.sort} onChange={(sort) => update({ ...state, sort })} />}
              <Pressable
                onClick={toggle}
                aria-expanded={expanded}
                className="min-h-11 rounded-full px-2 text-caption font-semibold text-fg-2 hover:text-fg"
              >
                {expanded ? 'Collapse' : `Show all (${items.length})`}
              </Pressable>
            </>
          )
        }
      >
        {shown.map(renderItem)}
      </Shelf>
      {more > 0 && (
        <Pressable
          onClick={() => setLimit((l) => l + CHUNK)}
          className={cn('mt-3 min-h-11 rounded-full text-caption font-semibold text-fg-2 hover:text-fg', gutter)}
        >
          Show {Math.min(more, CHUNK)} more
        </Pressable>
      )}
    </div>
  );
}
