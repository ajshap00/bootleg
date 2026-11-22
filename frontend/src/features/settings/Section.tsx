import type { ReactNode } from 'react';
import { cn } from '../../ui/cn';

/** Hairline inset to the row padding, as iOS grouped lists draw it. Apply to every row but the first. */
export const INSET_DIVIDER =
  'relative before:pointer-events-none before:absolute before:inset-x-4 before:top-0 before:border-t before:border-line';

export function Section({ title, footer, children }: { title: string; footer?: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-2 px-4 text-caption font-semibold uppercase tracking-wide text-fg-3">{title}</h2>
      <div className="overflow-hidden rounded-lg bg-surface">{children}</div>
      {footer && <p className="mt-2 px-4 text-caption text-fg-3">{footer}</p>}
    </section>
  );
}

export function Row({
  label,
  detail,
  children,
  className,
}: {
  label: string;
  detail?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex min-h-14 items-center justify-between gap-4 px-4 py-2 not-first:relative not-first:before:pointer-events-none not-first:before:absolute not-first:before:inset-x-4 not-first:before:top-0 not-first:before:border-t not-first:before:border-line',
        className,
      )}
    >
      <div className="min-w-0">
        <div className="text-body text-fg">{label}</div>
        {detail && <div className="text-caption text-fg-3">{detail}</div>}
      </div>
      {children}
    </div>
  );
}
