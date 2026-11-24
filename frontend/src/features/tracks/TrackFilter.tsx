import { useEffect, useRef } from 'react';
import { Icon } from '../../ui/Icons';
import { IconButton } from '../../ui/IconButton';
import { Pressable } from '../../ui/Pressable';

export interface TrackFilterProps {
  open: boolean;
  query: string;
  /** Rows matching / rows in total; shown while a query is active. */
  shown: number;
  total: number;
  disabled?: boolean;
  /** What is being searched, e.g. "playlist" or "Liked Songs". */
  noun?: string;
  onOpenChange: (open: boolean) => void;
  onQueryChange: (query: string) => void;
}

/** Search icon that expands to a glass field. Ctrl/Cmd+F opens it; Escape and the clear button reset and collapse it. */
export function TrackFilter({ open, query, shown, total, disabled, noun = 'playlist', onOpenChange, onQueryChange }: TrackFilterProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const active = query.trim() !== '';

  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'f') return;
      e.preventDefault();
      onOpenChange(true);
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [disabled, onOpenChange]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const reset = () => {
    onQueryChange('');
    onOpenChange(false);
  };

  if (!open) {
    // Pulled left so the glyph lines up with the rows' artwork edge below.
    return <IconButton icon="search" label={`Search this ${noun}`} disabled={disabled} className="-ml-3" onClick={() => onOpenChange(true)} />;
  }

  return (
    <div className="fill-glass flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full pl-3 ring-1 ring-white/10 focus-within:ring-accent">
      <Icon name="search" size={18} className="shrink-0 text-fg-2" />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            reset();
          }
        }}
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder={`Find in ${noun}`}
        aria-label={`Find in ${noun}`}
        className="min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
      />
      {active && (
        <span role="status" className="tabular shrink-0 text-caption text-fg-2">
          {shown} of {total}
        </span>
      )}
      <Pressable aria-label="Clear search" onClick={reset} className="tap flex shrink-0 items-center justify-center text-fg-2 hover:text-fg">
        <Icon name="close" size={18} />
      </Pressable>
    </div>
  );
}
