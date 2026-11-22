import type { ReactNode } from 'react';
import { cn } from '../../ui/cn';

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
        'flex min-h-14 items-center justify-between gap-4 px-4 py-2 not-first:border-t not-first:border-border',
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
