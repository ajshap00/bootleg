import { useRef, useState } from 'react';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { cn } from '../../ui/cn';

/** The dashed drop / tap-to-choose box of the file import cards. */
export function FileDrop({
  accept,
  multiple = false,
  label,
  title,
  hint,
  onFiles,
}: {
  accept: string;
  multiple?: boolean;
  /** Accessible name of the box. */
  label: string;
  title: string;
  hint: string;
  onFiles: (files: File[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <Pressable
        pressScale={0.99}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          onFiles(Array.from(e.dataTransfer.files));
        }}
        aria-label={label}
        className={cn(
          'flex min-h-36 w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-4 text-center transition-colors',
          over ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-white/5',
        )}
      >
        <Icon name="plus" size={26} className="text-fg-2" />
        <span className="text-body font-semibold text-fg">{title}</span>
        <span className="text-caption text-fg-3">{hint}</span>
      </Pressable>
    </>
  );
}
