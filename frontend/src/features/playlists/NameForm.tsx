import { useState } from 'react';
import { Button } from '../../ui/Button';

export interface NameFormProps {
  initial?: string;
  submitLabel: string;
  placeholder?: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}

/** Single name field; Enter submits. Shared by create, rename and the picker's "New playlist". */
export function NameForm({ initial = '', submitLabel, placeholder = 'Playlist name', onSubmit, onCancel }: NameFormProps) {
  const [name, setName] = useState(initial);
  const trimmed = name.trim();
  return (
    <form
      className="flex flex-col gap-4 px-5 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (trimmed) onSubmit(trimmed);
      }}
    >
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        maxLength={80}
        placeholder={placeholder}
        aria-label={placeholder}
        enterKeyHint="done"
        autoComplete="off"
        className="min-h-12 w-full rounded-md border border-line bg-surface-high px-4 text-[16px] text-fg outline-none placeholder:text-fg-3 focus:border-accent"
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="accent" disabled={!trimmed}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
